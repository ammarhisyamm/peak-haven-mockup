import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { decodeStream } from './streams';

/** A PDF function: numbers in, numbers out. */
export type Fn = (input: number[]) => number[];

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function numbers(ctx: PDFContext, obj: PDFObject | undefined): number[] | null {
  const arr = ctx.lookup(obj);
  if (!(arr instanceof PDFArray)) return null;
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const n = arr.lookup(i);
    if (!(n instanceof PDFNumber)) return null;
    out.push(n.asNumber());
  }
  return out;
}

export function dictOf(obj: PDFObject | undefined): PDFDict | null {
  if (obj instanceof PDFDict) return obj;
  if (obj instanceof PDFRawStream) return obj.dict;
  return null;
}

/** Reads any PDF function, including PostScript calculator ones. */
export async function readFunction(ctx: PDFContext, ref: PDFObject | undefined): Promise<Fn> {
  const obj = ctx.lookup(ref);
  if (obj instanceof PDFArray) {
    const parts: Fn[] = [];
    for (let i = 0; i < obj.size(); i++) parts.push(await readFunction(ctx, obj.get(i)));
    return (x) => parts.map((f) => f(x)[0]);
  }
  const dict = dictOf(obj);
  if (!dict) throw new Error('A gradient in this file could not be read.');
  const type = (dict.lookup(PDFName.of('FunctionType')) as PDFNumber).asNumber();
  const domain = numbers(ctx, dict.get(PDFName.of('Domain'))) ?? [0, 1];
  const range = numbers(ctx, dict.get(PDFName.of('Range')));
  const wrap =
    (f: Fn): Fn =>
    (x) => {
      const y = f(x.map((v, i) => clamp(v, domain[i * 2] ?? v, domain[i * 2 + 1] ?? v)));
      return range ? y.map((v, i) => clamp(v, range[i * 2] ?? v, range[i * 2 + 1] ?? v)) : y;
    };

  if (type === 2) {
    const c0 = numbers(ctx, dict.get(PDFName.of('C0'))) ?? [0];
    const c1 = numbers(ctx, dict.get(PDFName.of('C1'))) ?? [1];
    const n = (dict.lookup(PDFName.of('N')) as PDFNumber).asNumber();
    return wrap(([x]) => {
      const p = n === 1 ? x : x ** n;
      return c0.map((v, i) => v + p * (c1[i] - v));
    });
  }

  if (type === 3) {
    const list = dict.lookup(PDFName.of('Functions')) as PDFArray;
    const parts: Fn[] = [];
    for (let i = 0; i < list.size(); i++) parts.push(await readFunction(ctx, list.get(i)));
    const bounds = numbers(ctx, dict.get(PDFName.of('Bounds'))) ?? [];
    const encode = numbers(ctx, dict.get(PDFName.of('Encode'))) ?? [];
    return wrap(([x]) => {
      let i = 0;
      while (i < bounds.length && x >= bounds[i]) i++;
      const lo = i === 0 ? domain[0] : bounds[i - 1];
      const hi = i === bounds.length ? domain[1] : bounds[i];
      const e0 = encode[i * 2] ?? 0;
      const e1 = encode[i * 2 + 1] ?? 1;
      return parts[i]([hi === lo ? e0 : e0 + ((x - lo) * (e1 - e0)) / (hi - lo)]);
    });
  }

  if (!(obj instanceof PDFRawStream) || !range) throw new Error('A gradient in this file could not be read.');
  const { data } = await decodeStream(ctx, obj);

  if (type === 0) {
    const size = numbers(ctx, dict.get(PDFName.of('Size')))!;
    const bits = (dict.lookup(PDFName.of('BitsPerSample')) as PDFNumber).asNumber();
    const encode = numbers(ctx, dict.get(PDFName.of('Encode'))) ?? size.flatMap((s) => [0, s - 1]);
    const decode = numbers(ctx, dict.get(PDFName.of('Decode'))) ?? range;
    const outs = range.length / 2;
    const max = 2 ** bits - 1;
    const read = (index: number) => {
      let value = 0;
      let bit = index * bits;
      for (let left = bits; left > 0; ) {
        const have = 8 - (bit & 7);
        const take = Math.min(have, left);
        value = value * 2 ** take + ((data[bit >> 3] >> (have - take)) & (2 ** take - 1));
        bit += take;
        left -= take;
      }
      return value / max;
    };
    return wrap((x) => {
      const pos = size.map((s, i) => {
        const [d0, d1] = [domain[i * 2], domain[i * 2 + 1]];
        const e = encode[i * 2] + ((x[i] - d0) * (encode[i * 2 + 1] - encode[i * 2])) / (d1 - d0 || 1);
        return clamp(e, 0, s - 1);
      });
      const out = new Array<number>(outs).fill(0);
      for (let corner = 0; corner < 1 << size.length; corner++) {
        let weight = 1;
        let index = 0;
        let stride = 1;
        for (let i = 0; i < size.length; i++) {
          const lo = Math.min(Math.floor(pos[i]), Math.max(0, size[i] - 2));
          const f = pos[i] - lo;
          const up = (corner >> i) & 1;
          weight *= up ? f : 1 - f;
          index += Math.min(lo + up, size[i] - 1) * stride;
          stride *= size[i];
        }
        if (weight === 0) continue;
        for (let j = 0; j < outs; j++) out[j] += weight * read(index * outs + j);
      }
      return out.map((v, j) => decode[j * 2] + v * (decode[j * 2 + 1] - decode[j * 2]));
    });
  }

  if (type === 4) return wrap(calculator(new TextDecoder('latin1').decode(data)));
  throw new Error('A gradient in this file could not be read.');
}

type Step = number | string | Step[];

function calculator(source: string): Fn {
  const tokens = source.replace(/%[^\r\n]*/g, ' ').match(/[{}]|[^\s{}]+/g) ?? [];
  let at = 0;
  const block = (): Step[] => {
    const out: Step[] = [];
    while (at < tokens.length) {
      const t = tokens[at++];
      if (t === '}') break;
      out.push(t === '{' ? block() : Number.isNaN(Number(t)) ? t : Number(t));
    }
    return out;
  };
  at = 1;
  const program = block();
  const run = (steps: Step[], s: number[]) => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (typeof step === 'number') s.push(step);
      else if (typeof step !== 'string') {
        // One or two blocks followed by "if" or "ifelse".
        const next = steps[i + 1];
        if (next === 'if') {
          if (s.pop()) run(step, s);
          i += 1;
        } else {
          run(s.pop() ? step : (next as Step[]), s);
          i += 2;
        }
      } else operate(step, s);
    }
  };
  return (x) => {
    const s = [...x];
    run(program, s);
    return s;
  };
}

const DEG = Math.PI / 180;

function operate(op: string, s: number[]): void {
  const pop = () => s.pop() ?? 0;
  const one = (f: (a: number) => number) => s.push(f(pop()));
  const two = (f: (a: number, b: number) => number) => {
    const b = pop();
    s.push(f(pop(), b));
  };
  switch (op) {
    case 'add': return void two((a, b) => a + b);
    case 'sub': return void two((a, b) => a - b);
    case 'mul': return void two((a, b) => a * b);
    case 'div': return void two((a, b) => a / b);
    case 'idiv': return void two((a, b) => Math.trunc(a / b));
    case 'mod': return void two((a, b) => a % b);
    case 'exp': return void two((a, b) => a ** b);
    case 'atan': return void two((a, b) => (Math.atan2(a, b) / DEG + 360) % 360);
    case 'neg': return void one((a) => -a);
    case 'abs': return void one(Math.abs);
    case 'ceiling': return void one(Math.ceil);
    case 'floor': return void one(Math.floor);
    case 'round': return void one((a) => Math.floor(a + 0.5));
    case 'truncate':
    case 'cvi': return void one(Math.trunc);
    case 'cvr': return;
    case 'sqrt': return void one(Math.sqrt);
    case 'sin': return void one((a) => Math.sin(a * DEG));
    case 'cos': return void one((a) => Math.cos(a * DEG));
    case 'ln': return void one(Math.log);
    case 'log': return void one(Math.log10);
    case 'eq': return void two((a, b) => +(a === b));
    case 'ne': return void two((a, b) => +(a !== b));
    case 'gt': return void two((a, b) => +(a > b));
    case 'ge': return void two((a, b) => +(a >= b));
    case 'lt': return void two((a, b) => +(a < b));
    case 'le': return void two((a, b) => +(a <= b));
    case 'and': return void two((a, b) => a & b);
    case 'or': return void two((a, b) => a | b);
    case 'xor': return void two((a, b) => a ^ b);
    case 'not': return void one((a) => (a === 0 || a === 1 ? 1 - a : ~a));
    case 'bitshift': return void two((a, b) => (b > 0 ? a << b : a >> -b));
    case 'true': return void s.push(1);
    case 'false': return void s.push(0);
    case 'pop': return void pop();
    case 'exch': {
      const b = pop();
      const a = pop();
      s.push(b, a);
      return;
    }
    case 'dup': return void s.push(s[s.length - 1]);
    case 'copy': {
      const n = pop();
      if (n > 0) s.push(...s.slice(-n));
      return;
    }
    case 'index': {
      const n = pop();
      s.push(s[s.length - 1 - n]);
      return;
    }
    case 'roll': {
      const j = pop();
      const n = pop();
      if (n <= 0) return;
      const part = s.splice(-n);
      const k = ((j % n) + n) % n;
      s.push(...part.slice(n - k), ...part.slice(0, n - k));
      return;
    }
    default:
      throw new Error('A gradient in this file uses something this converter does not know.');
  }
}
