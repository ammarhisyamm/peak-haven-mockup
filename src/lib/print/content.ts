/** Reads a page's drawing instructions one at a time, so single ones can be replaced. */

export type Operand =
  | { type: 'number'; value: number }
  | { type: 'name'; value: string }
  | { type: 'other' };

export interface InlineImage {
  /** The dictionary text between BI and ID. */
  dict: string;
  data: Uint8Array;
}

/** Returns the instruction's replacement, or null to leave it as it is. */
export type Rewrite = (op: string, operands: Operand[], image: InlineImage | null) => string | null | Promise<string | null>;

const WHITE = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WHITE[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

const latin = new TextDecoder('latin1');
const encoder = new TextEncoder();

export async function rewriteContent(src: Uint8Array, rewrite: Rewrite): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let at = 0;
  let start = -1;
  let operands: Operand[] = [];
  const end = src.length;

  const skipString = () => {
    let depth = 0;
    for (; at < end; at++) {
      const c = src[at];
      if (c === 92) at++;
      else if (c === 40) depth++;
      else if (c === 41 && --depth === 0) {
        at++;
        return;
      }
    }
  };
  /** Steps over one value (used inside arrays and dictionaries). */
  const skipNested = (close: 'array' | 'dict') => {
    while (at < end) {
      const c = src[at];
      if (c === 40) skipString();
      else if (c === 37) while (at < end && src[at] !== 10 && src[at] !== 13) at++;
      else if (c === 91) {
        at++;
        skipNested('array');
      } else if (c === 93) {
        at++;
        if (close === 'array') return;
      } else if (c === 60 && src[at + 1] === 60) {
        at += 2;
        skipNested('dict');
      } else if (c === 60) {
        while (at < end && src[at] !== 62) at++;
        at++;
      } else if (c === 62 && src[at + 1] === 62) {
        at += 2;
        if (close === 'dict') return;
      } else at++;
    }
  };

  while (at < end) {
    const c = src[at];
    if (WHITE[c]) {
      at++;
      continue;
    }
    if (c === 37) {
      while (at < end && src[at] !== 10 && src[at] !== 13) at++;
      continue;
    }
    if (start < 0) start = at;
    if (c === 40) {
      skipString();
      operands.push({ type: 'other' });
    } else if (c === 91) {
      at++;
      skipNested('array');
      operands.push({ type: 'other' });
    } else if (c === 60) {
      if (src[at + 1] === 60) {
        at += 2;
        skipNested('dict');
      } else {
        while (at < end && src[at] !== 62) at++;
        at++;
      }
      operands.push({ type: 'other' });
    } else if (c === 47) {
      const from = ++at;
      while (at < end && !WHITE[src[at]] && !DELIM[src[at]]) at++;
      operands.push({ type: 'name', value: latin.decode(src.subarray(from, at)) });
    } else if (DELIM[c]) {
      at++;
    } else {
      const from = at;
      while (at < end && !WHITE[src[at]] && !DELIM[src[at]]) at++;
      const first = src[from];
      if ((first >= 48 && first <= 57) || first === 43 || first === 45 || first === 46) {
        operands.push({ type: 'number', value: parseFloat(latin.decode(src.subarray(from, at))) || 0 });
        continue;
      }
      const op = latin.decode(src.subarray(from, at));
      if (op === 'true' || op === 'false' || op === 'null') {
        operands.push({ type: 'other' });
        continue;
      }
      let image: InlineImage | null = null;
      if (op === 'BI') image = inlineImage();
      const next = await rewrite(op, operands, image);
      if (next !== null) {
        chunks.push(src.subarray(kept, start), encoder.encode(next));
        kept = at;
      }
      operands = [];
      start = -1;
    }
  }
  chunks.push(src.subarray(kept));
  return join(chunks);

  function inlineImage(): InlineImage {
    const from = at;
    // Find ID as its own word; dictionary values are names, numbers and arrays, never that word.
    while (at < end && !(src[at] === 73 && src[at + 1] === 68 && WHITE[src[at - 1]] && WHITE[src[at + 2]])) at++;
    const dict = latin.decode(src.subarray(from, at));
    at += 3;
    const dataFrom = at;
    for (; at < end; at++) {
      if (src[at] !== 69 || src[at + 1] !== 73 || !WHITE[src[at - 1]]) continue;
      if (at + 2 < end && !WHITE[src[at + 2]]) continue;
      // Picture bytes can spell EI by chance; real instructions after it are plain text.
      const after = src.subarray(at + 2, at + 12);
      if (after.every((b) => WHITE[b] || (b > 31 && b < 127))) break;
    }
    const data = src.slice(dataFrom, Math.max(dataFrom, at - 1));
    at += 2;
    return { dict, data };
  }
}

export function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
