"""Builds the colour tables the site uses to turn screen colours into press ink.

    python3 tools/print/make_luts.py <folder with the .icc files> public/print

Needs Pillow with LittleCMS. The profiles come from colord (data/profiles, CC0-1.0):
FOGRA39L_coated.icc, FOGRA47L_uncoated.icc and sRGB.icc.

Each table is, in order:
    33 x 33 x 33 x 4  sRGB to CMYK, one byte per ink (red changes slowest)
    33 x 33 x 33 x 3  how that ink looks on paper, as sRGB
    256               a neutral grey to black ink only
    256 x 3           how that black ink looks on paper, as sRGB
Grid points are 0, 8, 16 ... 248, 255. Colours use the relative colorimetric intent with black
point compensation, so white stays bare paper and dark tones keep their detail.
"""
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageCms

PROFILES = {'coated': 'FOGRA39L_coated.icc', 'uncoated': 'FOGRA47L_uncoated.icc'}
GRID = np.array([min(i * 8, 255) for i in range(33)], np.uint8)
RELATIVE = ImageCms.Intent.RELATIVE_COLORIMETRIC
FLAGS = ImageCms.Flags.BLACKPOINTCOMPENSATION | ImageCms.Flags.HIGHRESPRECALC


def lightness(rgb):
    v = rgb.astype(float) / 255
    v = np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)
    y = v @ [0.2126, 0.7152, 0.0722]
    return np.where(y > 0.008856, 116 * np.cbrt(y) - 16, 903.3 * y)


def main(src, out):
    out.mkdir(parents=True, exist_ok=True)
    srgb = str(src / 'sRGB.icc')
    r, g, b = np.meshgrid(GRID, GRID, GRID, indexing='ij')
    cube = np.stack([r, g, b], -1).reshape(1, -1, 3)
    for name, file in PROFILES.items():
        press = str(src / file)
        to_ink = ImageCms.buildTransform(srgb, press, 'RGB', 'CMYK', RELATIVE, FLAGS)
        to_screen = ImageCms.buildTransform(press, srgb, 'CMYK', 'RGB', RELATIVE, FLAGS)
        ink = np.array(ImageCms.applyTransform(Image.fromarray(cube), to_ink))
        ink[0, -1] = 0
        paper = np.array(ImageCms.applyTransform(Image.fromarray(ink, 'CMYK'), to_screen))

        # Neutral greys printed with black alone: find the ink that gives the same lightness, with
        # full ink for pure black (black alone is a little lighter than four inks together).
        ramp = np.zeros((1, 256, 4), np.uint8)
        ramp[0, :, 3] = np.arange(256)
        shown = np.array(ImageCms.applyTransform(Image.fromarray(ramp, 'CMYK'), to_screen))[0]
        light = np.minimum.accumulate(lightness(shown))
        darkest = light[-1]
        grey = lightness(np.repeat(np.arange(256)[:, None], 3, 1))
        want = darkest + grey / 100 * (light[0] - darkest)
        black = np.round(np.interp(-want, -light, np.arange(256))).astype(np.uint8)
        black[0], black[255] = 255, 0

        data = ink.tobytes() + paper.tobytes() + black.tobytes() + shown[black].tobytes()
        (out / f'{name}.bin').write_bytes(data)
        shutil.copy(src / file, out / f'{name}.icc')
        print(name, len(data), 'most ink', round(int(ink.astype(int).sum(-1).max()) / 2.55), '%',
              'black', list(ink[0, 0]), 'black grey half', black[128])


main(Path(sys.argv[1]), Path(sys.argv[2]))
