"""Repacks the label editor's fonts for the browser.

    python3 make_fonts.py <folder with unpacked @fontsource packages> <public/fonts>

The packages hold WOFF2; the editor reads outlines with opentype.js, which needs WOFF.
"""
import shutil
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

# id: weights offered in the editor
FONTS = {
    "inter": (400, 500, 600, 700, 900),
    "dm-sans": (400, 500, 600, 700, 900),
    "space-grotesk": (400, 500, 600, 700),
    "montserrat": (400, 500, 600, 700, 900),
    "poppins": (400, 500, 600, 700, 900),
    "archivo": (400, 500, 600, 700, 900),
    "roboto-condensed": (400, 500, 600, 700, 900),
    "oswald": (400, 500, 600, 700),
    "bebas-neue": (400,),
    "playfair-display": (400, 500, 600, 700, 900),
    "lora": (400, 500, 600, 700),
    "jetbrains-mono": (400, 500, 600, 700),
}

source, target = Path(sys.argv[1]), Path(sys.argv[2])
target.mkdir(parents=True, exist_ok=True)
for font, weights in FONTS.items():
    shutil.copy(source / font / "LICENSE", target / f"{font}-LICENSE.txt")
    for subset in ("latin", "latin-ext", "greek") if font == "inter" else ("latin", "latin-ext"):
        for weight in weights:
            path = source / font / "files" / f"{font}-{subset}-{weight}-normal.woff2"
            face = TTFont(path)
            face.flavor = "woff"
            face.save(target / f"{font}-{subset}-{weight}.woff")
