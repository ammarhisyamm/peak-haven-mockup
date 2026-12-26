"""Small repairs to finished photos, like in any studio: python3 retouch.py OUT_DIR ID...

fill: dark slits narrower than `size` inside the box take the light around them.
copy: a dark spot in the box takes the light from (dx, dy) further on.
Boxes are shares of the picture: left, top, right, bottom.
"""
import sys
import numpy as np
from PIL import Image, ImageFilter

SPOTS = {
    'AS02': [('fill', (.48, .389, .52, .525), 15)],
    'FP01': [('copy', (.17, .13, .22, .18), (14, 14))],
}

out, ids = sys.argv[1], sys.argv[2:]
for i in ids:
    path = f'{out}/{i}-print.webp'
    im = Image.open(path).convert('L')
    a = np.asarray(im).astype('float32')
    h, w = a.shape
    for how, (l, t, r, b), by in SPOTS[i]:
        at = (slice(int(t * h), int(b * h)), slice(int(l * w), int(r * w)))
        if how == 'fill':
            closed = im.filter(ImageFilter.MaxFilter(by)).filter(ImageFilter.MinFilter(by)).filter(ImageFilter.GaussianBlur(2))
            new = np.asarray(closed).astype('float32')
            pit = new - a > 6
        else:
            new = np.roll(a, (-by[1], -by[0]), (0, 1))
            other = sum(np.asarray(Image.open(f'{out}/{i}-{k}.webp').convert('L')).astype('float32') for k in ('table', 'wall'))
            pit = (a < 170) & (other < 40)
        soft = np.asarray(Image.fromarray((pit * 255).astype('uint8')).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1))) / 255
        if how == 'copy':
            soft = pit.astype('float32')
        a[at] = (a * (1 - soft) + new * soft)[at]
        print(i, how, int(pit[at].sum()), 'px')
    Image.fromarray(np.clip(np.round(a), 0, 255).astype('uint8'), 'L').save(path, quality=92, method=6)
