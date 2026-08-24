#!/usr/bin/env python3
"""Rasterize the app icons from the same design as assets/favicon.svg.

The manifest needs PNGs — SVG icons are still unevenly supported, and iOS
ignores them for apple-touch-icon outright. Rather than commit four opaque
binaries, this regenerates them, so the icon has a source you can edit.

    python tools/make_icons.py

Three shapes come out of one design:

  any        rounded square, matching the favicon
  maskable   full bleed, glyph pulled in to survive Android's mask, which can
             crop to a circle inscribed in the middle 80%
  apple      full bleed and square-cornered, because iOS applies its own mask
             and rounding it here would round it twice

Requires Pillow (pip install -r tools/requirements.txt).
"""

import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit("Pillow is required: pip install -r tools/requirements.txt")

OUT = Path(__file__).resolve().parent.parent / "assets"

# Light-palette --accent and --ground from app.css. Icons do not follow the
# system theme, so they are pinned to the light pair, which reads on both.
BG = "#17594A"
FG = "#EDF0EE"
GLYPH = "\u00bd"

# Georgia first, to match the favicon. The fallbacks keep this runnable off
# Windows; any serif with a real \u00bd glyph is fine.
FONTS = [
    r"C:\Windows\Fonts\georgia.ttf",
    "/System/Library/Fonts/Supplemental/Georgia.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
]

SS = 4  # supersample factor; the rounded corners alias badly without it


def find_font():
    for path in FONTS:
        if Path(path).exists():
            return path
    sys.exit("No serif font found. Add one to FONTS in this file.")


def render(size, radius_frac, glyph_frac, font_path):
    """One icon. radius_frac and glyph_frac are fractions of the icon's side."""
    px = size * SS
    img = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    radius = int(px * radius_frac)
    if radius:
        draw.rounded_rectangle([0, 0, px - 1, px - 1], radius=radius, fill=BG)
    else:
        draw.rectangle([0, 0, px - 1, px - 1], fill=BG)

    # Center on the glyph's ink, not on its font metrics. A fraction sits high
    # in the em box, so metric centering leaves it visibly above middle.
    font = ImageFont.truetype(font_path, int(px * glyph_frac))
    left, top, right, bottom = draw.textbbox((0, 0), GLYPH, font=font)
    x = (px - (right - left)) / 2 - left
    y = (px - (bottom - top)) / 2 - top
    draw.text((x, y), GLYPH, font=font, fill=FG)

    return img.resize((size, size), Image.LANCZOS)


def flatten(img):
    """Drop alpha. iOS renders a transparent apple-touch-icon on black."""
    ground = Image.new("RGB", img.size, BG)
    ground.paste(img, mask=img.split()[3])
    return ground


def main():
    font_path = find_font()
    # name, size, corner radius, glyph size, flatten
    icons = [
        ("icon-192.png", 192, 0.1875, 0.59, False),
        ("icon-512.png", 512, 0.1875, 0.59, False),
        ("icon-maskable-512.png", 512, 0.0, 0.42, False),
        ("apple-touch-icon.png", 180, 0.0, 0.59, True),
    ]
    for name, size, radius, glyph, flat in icons:
        img = render(size, radius, glyph, font_path)
        if flat:
            img = flatten(img)
        path = OUT / name
        img.save(path, "PNG", optimize=True)
        print(f"{name:26} {size}x{size}  {path.stat().st_size:>6} bytes")

    print(f"\nfont: {font_path}")


if __name__ == "__main__":
    main()
