"""Packs the renders of shot.py for the app: python3 pack.py RENDER_DIR OUT_DIR SET ITEM...

ITEM `plate` first: the others are compared with the empty room. Grey webp pictures (see src/lib/photo.ts): light / limit,
square root, with a little noise that keeps soft gradients free of steps. A product also gets `mask`, its outline, and
`glow`: how much of the light on the table, on the wall and in the reflections is left around it, half white for all of it,
the three pictures above each other.
"""
import os
import sys
import bpy
import numpy as np
from PIL import Image

ALBEDO = .8
LIMITS = dict(shine=2.5, table=1.6, wall=1.6, print=1.6, cap=4.5, depth=6)
ROOM = ('table', 'wall', 'shine')
PLATE = (-16, -6, 16, 16)
ITEMS = {'metal': (1, 58.6 / 12), 'flip': (1, 59.8 / 12), 'dropper': (1.2, 7.3), 'nasal': (1.15, 7.6), 'pills': (1.85, 6.8), 'carton': (32 / 24, 80 / 12)}
GLOW_PX = 50  # per unit


def frame(room, item):
    """As in shot.py."""
    if item == 'plate':
        return PLATE
    r, h = ITEMS[item]
    return (-r - 1.6, -3, r + h * 1.1 + .8, h + .9) if room == 'ledge' else (-r - 2.6, -2.8, r + 2.6, h + .9)


def load(path):
    i = bpy.data.images.load(os.path.abspath(path))
    w, h = i.size
    a = np.empty(w * h * 4, np.float32)
    i.pixels.foreach_get(a)
    return a.reshape(h, w, 4)[::-1, :, :3]


def split(room, item):
    a, b = (load(f'{sys.argv[1]}/{room}-{item}-{n}.exr') for n in 'ab')
    shine = b[..., 0]
    layers = dict(shine=shine, table=a[..., 0], wall=a[..., 1], print=a[..., 2], cap=b[..., 1])
    for k in layers:
        if k != 'shine':
            layers[k] = np.maximum(layers[k] - shine, 0) / ALBEDO
    whole = shine + ALBEDO * sum(v for k, v in layers.items() if k != 'shine')
    depth = -np.log(np.clip((b[..., 2] + .004) / (whole + .004), 1e-3, 1)) / (3 if item == 'dropper' else .5)
    layers['depth'] = np.maximum(depth - .06, 0)
    if room == 'gloss':
        # Seen this flat, the table mirrors so much wall that it loses its own color; a polarising filter would do this.
        t = np.clip((layers['table'] - .1) / .2, 0, 1)
        layers['wall'] = layers['wall'] * (1 - .72 * t * t * (3 - 2 * t))
    return layers


def resize(a, size, box=None, how=Image.BOX):
    return np.asarray(Image.fromarray(a.astype(np.float32), 'F').resize(size, how, box))


def blur(a, r):
    """Box blur, twice."""
    for axis in (0, 1, 0, 1):
        pad = [(r + 1, r) if i == axis else (0, 0) for i in (0, 1)]
        c = np.cumsum(np.pad(a, pad, 'edge'), axis)
        n = a.shape[axis]
        a = (np.take(c, range(2 * r + 1, 2 * r + 1 + n), axis) - np.take(c, range(0, n), axis)) / (2 * r + 1)
    return a


def glow(room, item, layers, mask, plate):
    x0, z0, x1, z1 = frame(room, item)
    size = round((x1 - x0) * GLOW_PX), round((z1 - z0) * GLOW_PX)
    h, w = plate['wall'].shape
    k = w / (PLATE[2] - PLATE[0])
    box = ((x0 - PLATE[0]) * k, (PLATE[3] - z1) * k, (x1 - PLATE[0]) * k, (PLATE[3] - z0) * k)
    seen = resize(1 - mask, size)
    out = []
    for name in ROOM:
        now = resize(layers[name] * (1 - mask), size)
        before = resize(plate[name], size, box, Image.BILINEAR)
        weight = seen * (seen > .15)
        ratio = (now + .01 * seen) / np.maximum((before + .01) * seen, 1e-4)
        # Far from the product nothing changes: a difference there only means the edge of the table fell between two rows.
        ratio = ratio / np.clip(np.median(ratio[:, :12], axis=1, keepdims=True), .3, 3)
        # Differences this small are only noise.
        d = np.clip(ratio, 0, 1.99) - 1
        ratio = 1 + np.sign(d) * np.maximum(np.abs(d) - .012, 0)
        # Behind the product the light around it goes on, so no edge shows.
        filled, have = ratio * weight, weight
        for r in (1, 3, 8, 24):
            f, g = blur(ratio * weight, r), blur(weight, r)
            hole = have < .5
            filled = np.where(hole & (g > .02), f / np.maximum(g, 1e-4), filled)
            have = np.where(hole & (g > .02), 1, have)
            ratio, weight = np.where(have >= .5, np.where(weight > .5, ratio, filled), 1), np.where(have >= .5, 1, 0)
        out.append(ratio)
    return np.concatenate(out)


rng = np.random.default_rng(1)


def straight(layers):
    """The edges of the table run level through the whole room; drawn as clean lines they stay crisp when enlarged."""
    rows = np.zeros(layers['table'].shape[0])
    for v in layers.values():
        mean = v.mean(axis=1)
        rows = np.maximum(rows, np.abs(np.gradient(mean)) / (mean.max() + .05))
    near = np.convolve(np.minimum(rows / .012, 1), np.ones(7) / 4, 'same').clip(0, 1)[:, None]
    for k, v in layers.items():
        n = v.shape[1] // 14
        pad = np.cumsum(np.pad(v, ((0, 0), (n + 1, n)), 'edge'), axis=1)
        layers[k] = v + near * ((pad[:, 2 * n + 1:] - pad[:, :-2 * n - 1]) / (2 * n + 1) - v)


def clean_sides(layers, mask):
    """The sides of the carton run straight up; without the noise of the render they stay one clean line."""
    rows = np.flatnonzero(mask.max(axis=1) > .99)
    inside = np.flatnonzero(mask[rows[len(rows) // 2]] > .5)
    top, end = rows[0] + 6, rows[-1] - 6
    for x in (inside[0], inside[-1]):
        for v in (mask, *layers.values()):
            strip = v[top:end, x - 3:x + 4]
            pad = np.cumsum(np.pad(strip, ((21, 20), (0, 0)), 'edge'), axis=0)
            pad = np.vstack([np.zeros((1, pad.shape[1])), pad])
            v[top:end, x - 3:x + 4] = (pad[41:] - pad[:-41])[:len(strip)] / 41


def save(v, name, limit, quality=95):
    q = np.sqrt(np.clip(v / limit, 0, 1)) * 255
    q = np.where(q > .4, q + rng.uniform(-.7, .7, q.shape), q)
    out = f'{sys.argv[2]}/{name}.webp'
    Image.fromarray(np.clip(np.round(q), 0, 255).astype('uint8'), 'L').save(out, quality=quality, method=5)
    print(name, 'max', round(float(np.percentile(v, 99.95)), 2), os.path.getsize(out) // 1024, 'KB')


room = sys.argv[3]
empty = split(room, 'plate')
if room != 'sweep':
    straight(empty)
for item in sys.argv[4:]:
    if item == 'plate':
        for k in ROOM:
            save(empty[k], f'{room}-plate-{k}', LIMITS[k], 100)
        continue
    layers, mask = split(room, item), np.clip(load(f'{sys.argv[1]}/{room}-{item}-m.exr')[..., 0], 0, 1)
    if item == 'carton':
        clean_sides(layers, mask)
    for k, v in layers.items():
        save(v, f'{room}-{item}-{k}', LIMITS[k])
    save(mask, f'{room}-{item}-mask', 1)
    left = np.round(glow(room, item, layers, mask, empty) * 128)
    Image.fromarray(np.clip(left, 0, 255).astype('uint8'), 'L').save(f'{sys.argv[2]}/{room}-{item}-glow.webp', lossless=True)
