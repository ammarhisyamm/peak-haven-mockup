"""Packs the renders of shot.py for the app: python3 pack.py RENDER_DIR OUT_DIR SHOT...

Six grey webp pictures per photo (see src/lib/photo.ts): light / limit, square root. A little noise keeps soft gradients
free of steps.
"""
import os
import sys
import bpy
import numpy as np
from PIL import Image

ALBEDO, ABSORB = .8, .5
LIMITS = dict(shine=2.5, table=1.6, wall=1.6, print=1.6, cap=4.5, depth=6)


def load(path):
    i = bpy.data.images.load(path)
    w, h = i.size
    a = np.empty(w * h * 4, np.float32)
    i.pixels.foreach_get(a)
    return a.reshape(h, w, 4)[::-1, :, :3]


rng = np.random.default_rng(1)
for shot in sys.argv[3:]:
    a, b = (load(f'{sys.argv[1]}/{shot}-{n}.exr') for n in 'ab')
    shine = b[..., 0]
    layers = dict(shine=shine, table=a[..., 0], wall=a[..., 1], print=a[..., 2], cap=b[..., 1])
    for k in layers:
        if k != 'shine':
            layers[k] = np.maximum(layers[k] - shine, 0) / ALBEDO
    whole = shine + ALBEDO * sum(v for k, v in layers.items() if k != 'shine')
    depth = -np.log(np.clip((b[..., 2] + .004) / (whole + .004), 1e-3, 1)) / ABSORB
    layers['depth'] = np.maximum(depth - .06, 0)
    if shot in ('solo', 'duo', 'trio'):
        # Seen this flat, the table mirrors so much wall that it loses its own color; a polarising filter would do this.
        t = np.clip((layers['table'] - .1) / .2, 0, 1)
        layers['wall'] = layers['wall'] * (1 - .72 * t * t * (3 - 2 * t))
    for k, v in layers.items():
        q = np.sqrt(np.clip(v / LIMITS[k], 0, 1)) * 255
        q = np.where(q > .4, q + rng.uniform(-.7, .7, q.shape), q)
        out = f'{sys.argv[2]}/{shot}-{k}.webp'
        Image.fromarray(np.clip(np.round(q), 0, 255).astype('uint8'), 'L').save(out, quality=96, method=6)
        print(shot, k, 'max', round(float(np.percentile(v, 99.95)), 2), os.path.getsize(out) // 1024, 'KB')
