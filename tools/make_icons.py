#!/usr/bin/env python3
"""Build the PWA icon set from assets/icon-source.png.

The manifest needs PNGs — SVG icons are still unevenly supported, and iOS
ignores them for apple-touch-icon outright. Rather than commit four opaque
binaries, this regenerates them, so the icon has a source you can edit.

    python tools/make_icons.py

Three PWA shapes and the iOS touch icon come out of one generated source:

  any        rounded square, matching the favicon
  maskable   full bleed, glyph pulled in to survive Android's mask, which can
             crop to a circle inscribed in the middle 80%
  apple      full bleed and square-cornered, because iOS applies its own mask
             and rounding it here would round it twice

Requires Pillow (pip install -r tools/requirements.txt).
"""

from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageOps
except ImportError:
    import sys
    sys.exit("Pillow is required: pip install -r tools/requirements.txt")

OUT = Path(__file__).resolve().parent.parent / "assets"
SOURCE = OUT / "icon-source.png"


def render(size, radius_frac=0.0):
    """Resize the master artwork and optionally apply transparent corners."""
    source = Image.open(SOURCE).convert("RGB")
    img = ImageOps.fit(source, (size, size), method=Image.Resampling.LANCZOS)
    if not radius_frac:
        return img

    alpha = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(alpha)
    draw.rounded_rectangle(
        [0, 0, size - 1, size - 1],
        radius=int(size * radius_frac),
        fill=255,
    )
    img = img.convert("RGBA")
    img.putalpha(alpha)
    return img


def main():
    if not SOURCE.exists():
        raise SystemExit(f"Missing icon source: {SOURCE}")

    # name, size, corner radius
    icons = [
        ("icon-192.png", 192, 0.1875),
        ("icon-512.png", 512, 0.1875),
        ("icon-maskable-512.png", 512, 0.0),
        ("apple-touch-icon.png", 180, 0.0),
    ]
    for name, size, radius in icons:
        img = render(size, radius)
        path = OUT / name
        img.save(path, "PNG", optimize=True)
        print(f"{name:26} {size}x{size}  {path.stat().st_size:>6} bytes")

    print(f"\nsource: {SOURCE}")


if __name__ == "__main__":
    main()
