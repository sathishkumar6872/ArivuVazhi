"""Launcher icons + in-app emblem from the owner's app icon (assets/brand/app-icon-source.png).

Usage (needs Pillow and numpy):
  python tool/make_brand_icons.py assets/brand/app-icon-source.png <out dir>
then copy icon.png and android-icon-*.png to assets/, logo-emblem.png to assets/brand/,
and run `dart run flutter_launcher_icons`.
"""
import sys

import numpy as np
from PIL import Image, ImageChops, ImageFilter

src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert("RGB")
crop = im.crop((62, 62, 503, 486))  # inside the rounded corners: no white, no shadow
N = 1024


def bright_mask(img, floor=165, gain=4):
    """Artwork and name (bright pixels) as an alpha mask, slightly grown and softened."""
    r, g, b = img.split()
    top = ImageChops.lighter(ImageChops.lighter(r, g), b)
    m = top.point(lambda v: 0 if v < floor else min(255, (v - floor) * gain))
    return m.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.5))


def navy_field(img, size):
    """The tile's own navy, without the artwork, extended to a full square (edge replication) and smoothed."""
    a = np.asarray(img).astype(np.float32)
    m = np.asarray(bright_mask(img, 120, 6)).astype(np.float32)[..., None] / 255.0
    dark = Image.fromarray(np.uint8(a * (1 - m)))
    weight = Image.fromarray(np.uint8(255 * (1 - m[..., 0])))
    blur_r = 25
    num = np.asarray(dark.filter(ImageFilter.GaussianBlur(blur_r))).astype(np.float32)
    den = np.asarray(weight.filter(ImageFilter.GaussianBlur(blur_r))).astype(np.float32)[..., None] / 255.0 + 1e-3
    field = np.clip(num / den, 0, 255)
    pad_x = (size[0] - img.width) // 2
    pad_y = (size[1] - img.height) // 2
    field = np.pad(field, ((pad_y, size[1] - img.height - pad_y), (pad_x, size[0] - img.width - pad_x), (0, 0)), mode="edge")
    return Image.fromarray(np.uint8(field)).filter(ImageFilter.GaussianBlur(6))


def compose(scale, transparent=False):
    """Content at `scale` of the square: full icon (on navy) or adaptive foreground (transparent)."""
    w = int(N * scale)
    h = int(w * crop.height / crop.width)
    c = crop.resize((w, h), Image.LANCZOS)
    side = int(round(crop.width / scale))
    field = navy_field(crop, (side, side)).resize((N, N), Image.LANCZOS)
    pos = ((N - w) // 2, (N - h) // 2)
    if not transparent:
        full = field.copy()
        full.paste(c, pos)
        return full, field
    fg = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    layer = c.convert("RGBA")
    layer.putalpha(bright_mask(c))
    fg.paste(layer, pos, layer)
    return fg, field


full, _ = compose(0.84)
full.save(f"{out}/icon.png")

fg, field = compose(0.68, transparent=True)
fg.save(f"{out}/android-icon-foreground.png")
field.save(f"{out}/android-icon-background.png")

mono = Image.new("RGBA", (N, N), (0, 0, 0, 0))
w = int(N * 0.68)
h = int(w * crop.height / crop.width)
c = crop.resize((w, h), Image.LANCZOS)
white = Image.new("RGBA", c.size, (255, 255, 255, 255))
white.putalpha(bright_mask(c, 185, 4))
mono.paste(white, ((N - w) // 2, (N - h) // 2), white)
mono.save(f"{out}/android-icon-monochrome.png")

emblem = im.crop((62, 40, 503, 330))
side = int(max(emblem.size) / 0.9)
tile = navy_field(emblem, (side, side))
# Same as the adaptive icon: only the artwork is laid on the navy field, so no crop edge shows.
art = emblem.convert("RGBA")
art_mask = bright_mask(emblem, 70, 3)
edge_clear = Image.new("L", emblem.size, 0)
edge_clear.paste(255, (24, 8, emblem.width - 24, emblem.height - 4))
art.putalpha(ImageChops.multiply(art_mask, edge_clear.filter(ImageFilter.GaussianBlur(4))))
tile.paste(art, ((side - emblem.width) // 2, (side - emblem.height) // 2 + int(side * 0.02)), art)
tile.resize((512, 512), Image.LANCZOS).save(f"{out}/logo-emblem.png")
print("ok")
