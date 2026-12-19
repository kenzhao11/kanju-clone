#!/usr/bin/env python3
"""Generate TV-only launcher icons (legacy + adaptive foreground) and 320x180 TV banner.
Usage: python scripts/generate-tv-icons.py <source-logo.png> [tv-res-dir]
The source logo must be a square 1024x1024 image. Phone resources are never touched.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

src = Path(sys.argv[1])
tv_res = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('android/app/src/tv/res')
im = Image.open(src).convert('RGB')
if im.size[0] != im.size[1]:
    raise SystemExit(f'logo must be square, got {im.size}')
im = im.resize((1024, 1024), Image.Resampling.LANCZOS) if im.size != (1024, 1024) else im

DENSITIES = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
ADAPTIVE = {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}

def rounded_mask(size, radius):
    scale = 4
    big = Image.new('L', (size * scale, size * scale), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, size * scale - 1, size * scale - 1), radius=radius * scale, fill=255)
    return big.resize((size, size), Image.Resampling.LANCZOS)

def circle_mask(size):
    scale = 4
    big = Image.new('L', (size * scale, size * scale), 0)
    ImageDraw.Draw(big).ellipse((0, 0, size * scale - 1, size * scale - 1), fill=255)
    return big.resize((size, size), Image.Resampling.LANCZOS)

def circle_icon(size):
    icon = im.resize((size, size), Image.Resampling.LANCZOS).convert('RGBA')
    icon.putalpha(circle_mask(size))
    return icon

for density, size in DENSITIES.items():
    d = tv_res / f'mipmap-{density}'
    d.mkdir(parents=True, exist_ok=True)
    # Legacy square icon: entire image, no crop of source content.
    im.resize((size, size), Image.Resampling.LANCZOS).save(d / 'ic_launcher.png')

for density, size in ADAPTIVE.items():
    d = tv_res / f'mipmap-{density}'
    d.mkdir(parents=True, exist_ok=True)
    # Adaptive foreground: 108dp canvas, circular source of 66dp diameter centered,
    # keeping the image inside the 66dp adaptive safe-zone circle.
    canvas = size
    diameter = round(canvas * 66 / 108)
    fg = Image.new('RGBA', (canvas, canvas), (0, 0, 0, 0))
    icon = circle_icon(diameter)
    fg.alpha_composite(icon, ((canvas - diameter) // 2, (canvas - diameter) // 2))
    fg.save(d / 'ic_launcher_foreground.png')

for density, size in DENSITIES.items():
    d = tv_res / f'mipmap-{density}'
    circle_icon(size).save(d / 'ic_launcher_round.png')

# Sample dark edge/corner tones for adaptive background.
pts = [(8, 8), (1015, 8), (8, 1015), (1015, 1015), (512, 8), (8, 512), (1015, 512)]
samples = [im.getpixel(p) for p in pts]
bg = tuple(sum(c[i] for c in samples) // len(samples) for i in range(3))
bg_hex = '#%02X%02X%02X' % bg
values = tv_res / 'values'
values.mkdir(parents=True, exist_ok=True)
(values / 'ic_launcher_background.xml').write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">%s</color>\n</resources>\n' % bg_hex,
    encoding='utf-8')
anydpi = tv_res / 'mipmap-anydpi-v26'
anydpi.mkdir(parents=True, exist_ok=True)
adaptive_xml = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
'''
for name in ('ic_launcher.xml', 'ic_launcher_round.xml'):
    (anydpi / name).write_text(adaptive_xml, encoding='utf-8')

# 320x180 TV banner: icon on the left, 「阿噗影视 TV」 on the right.
banner = Image.new('RGB', (320, 180))
c1, c2 = (21, 16, 56), (39, 27, 92)
px = banner.load()
for x in range(320):
    for y in range(180):
        t = min(1.0, (x / 319) * 0.55 + (y / 179) * 0.45)
        px[x, y] = tuple(round(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
icon_size = 128
icon = im.resize((icon_size, icon_size), Image.Resampling.LANCZOS).convert('RGBA')
icon.putalpha(rounded_mask(icon_size, round(icon_size * 0.18)))
banner.paste(icon, (16, (180 - icon_size) // 2), icon)
draw = ImageDraw.Draw(banner)
font_path = None
for candidate in ('C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/arialbd.ttf'):
    if Path(candidate).exists():
        font_path = candidate
        break
if not font_path:
    raise SystemExit('no usable bold font found for banner text')
text = '阿噗影视 TV'
region_x, region_w = 156, 152
size = 36
while size >= 12:
    font = ImageFont.truetype(font_path, size)
    bbox = draw.textbbox((0, 0), text, font=font)
    if bbox[2] - bbox[0] <= region_w and bbox[3] - bbox[1] <= 72:
        break
    size -= 1
w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
x = region_x + (region_w - w) // 2 - bbox[0]
y = 90 - h // 2 - bbox[1]
draw.text((x + 2, y + 2), text, font=font, fill=(10, 6, 28))
draw.text((x, y), text, font=font, fill=(248, 246, 255))
banner_path = tv_res / 'drawable-nodpi' / 'tv_banner_art.png'
banner_path.parent.mkdir(parents=True, exist_ok=True)
banner.save(banner_path)
print('generated', len(DENSITIES), 'legacy icon sizes, adaptive foregrounds, banner', banner.size, 'bg', bg_hex, 'font', font_path, 'fontSize', size)
