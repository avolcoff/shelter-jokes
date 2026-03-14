#!/usr/bin/env python3
"""
Generate PWA icons for Shelter Jokes app.
Run once: python3 generate-icons.py

Requires Pillow:  pip install Pillow
(falls back to a minimal PNG if Pillow is unavailable)
"""
import os, struct, zlib

ICON_SIZES = [192, 512]
OUT_DIR    = os.path.join(os.path.dirname(__file__), 'icons')
os.makedirs(OUT_DIR, exist_ok=True)

# ── Primary colour: #1e40af (Israeli blue) ───────────
BG_COLOR   = (30,  64, 175)
CARD_COLOR = (255, 255, 255)
TEXT_COLOR = (30,  64, 175)


def try_pillow(size, path):
    """Rich icon with smiley face (requires Pillow)."""
    from PIL import Image, ImageDraw

    img  = Image.new('RGB', (size, size), BG_COLOR)
    draw = ImageDraw.Draw(img)

    # White rounded background circle
    margin = size // 8
    draw.ellipse([margin, margin, size - margin, size - margin], fill=CARD_COLOR)

    c = size // 2  # centre
    r = size // 3  # face radius

    # Eyes
    ey   = c - size // 12
    ex   = size // 7
    er   = max(2, size // 22)
    draw.ellipse([c - ex - er, ey - er, c - ex + er, ey + er], fill=BG_COLOR)
    draw.ellipse([c + ex - er, ey - er, c + ex + er, ey + er], fill=BG_COLOR)

    # Smile arc
    sw = max(1, size // 18)
    sr = size // 5
    draw.arc([c - sr, c - sr // 2, c + sr, c + sr], start=10, end=170,
             fill=BG_COLOR, width=sw)

    img.save(path, 'PNG', optimize=True)
    print(f'✅  Created {path}  ({size}×{size})')


def minimal_png(size, path, rgb):
    """Minimal solid-colour PNG with no dependencies."""
    def chunk(name, data):
        raw = name + data
        return struct.pack('>I', len(data)) + raw + struct.pack('>I', zlib.crc32(raw) & 0xFFFFFFFF)

    r, g, b = rgb
    raw_row  = b'\x00' + bytes([r, g, b]) * size
    raw_data = raw_row * size
    idat     = zlib.compress(raw_data)

    data  = b'\x89PNG\r\n\x1a\n'
    data += chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
    data += chunk(b'IDAT', idat)
    data += chunk(b'IEND', b'')

    with open(path, 'wb') as f:
        f.write(data)
    print(f'✅  Created {path}  ({size}×{size}, solid blue – install Pillow for a better icon)')


for size in ICON_SIZES:
    out = os.path.join(OUT_DIR, f'icon-{size}.png')
    try:
        try_pillow(size, out)
    except ImportError:
        minimal_png(size, out, BG_COLOR)

print('\nDone! Icons are in ./icons/')
