"""Build Fire TV 16:9 launcher banner + full mipmap & Adaptive Icon set from public/newflix_logo_16_9.png."""
from pathlib import Path

from PIL import Image

logo_16_9 = Path(r"C:\projects\newflix\public\newflix_logo_16_9.png")
logo_fallback = Path(r"C:\projects\newflix\public\newflix_logo.png")
res_dir = Path(r"C:\projects\newflix\android\app\src\main\res")
out_dir = res_dir / "drawable-nodpi"
out_dir.mkdir(parents=True, exist_ok=True)
bg = (0, 0, 0, 255)


def fit_16_9(src_img: Image.Image, size: tuple[int, int]) -> Image.Image:
    canvas = Image.new("RGBA", size, bg)
    scale = min(size[0] / src_img.width, size[1] / src_img.height)
    nw = max(1, int(round(src_img.width * scale)))
    nh = max(1, int(round(src_img.height * scale)))
    resized = src_img.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas.alpha_composite(resized, ((size[0] - nw) // 2, (size[1] - nh) // 2))
    return canvas.convert("RGB")


def remove_black_bg(src_img: Image.Image) -> Image.Image:
    """Smoothly key out pure-black background with anti-aliased alpha (no dark halo)."""
    rgba = src_img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    opx = out.load()

    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            m = max(r, g, b)
            if m <= 12:
                opx[x, y] = (0, 0, 0, 0)
            elif m < 64:
                alpha = int(round((m - 12) / (64 - 12) * 255))
                scale = 255.0 / max(m, 1)
                nr = min(255, int(round(r * scale * (m / 64.0) + r * (1.0 - m / 64.0))))
                ng = min(255, int(round(g * scale * (m / 64.0) + g * (1.0 - m / 64.0))))
                nb = min(255, int(round(b * scale * (m / 64.0) + b * (1.0 - m / 64.0))))
                opx[x, y] = (nr, ng, nb, alpha)
            else:
                opx[x, y] = (r, g, b, 255)
    return out


def make_square_icon(
    cropped: Image.Image,
    size: int,
    *,
    fill_ratio: float = 0.88,
    opaque_bg: bool = True,
) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), bg if opaque_bg else (0, 0, 0, 0))
    max_w = int(size * fill_ratio)
    max_h = int(size * fill_ratio)
    scale = min(max_w / cropped.width, max_h / cropped.height)
    nw = max(1, int(round(cropped.width * scale)))
    nh = max(1, int(round(cropped.height * scale)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas.alpha_composite(resized, ((size - nw) // 2, (size - nh) // 2))
    return canvas.convert("RGB") if opaque_bg else canvas


src_path = logo_16_9 if logo_16_9.exists() else logo_fallback
src = Image.open(src_path).convert("RGBA")
keyed = remove_black_bg(src)
bbox = keyed.getbbox()
cropped = keyed.crop(bbox) if bbox else keyed

# 1. 16:9 Android TV / Fire TV banners + drawable app_icon fallbacks
for folder, banner_size, icon_size in [
    ("drawable-mdpi", (160, 90), 96),
    ("drawable-hdpi", (240, 135), 144),
    ("drawable-xhdpi", (320, 180), 192),
    ("drawable-xxhdpi", (640, 360), 288),
    ("drawable-nodpi", (1280, 720), 512),
]:
    d = res_dir / folder
    d.mkdir(parents=True, exist_ok=True)
    fit_16_9(src, banner_size).save(d / "app_banner.png", optimize=True)
    make_square_icon(cropped, icon_size, fill_ratio=0.88, opaque_bg=True).save(
        d / "app_icon.png", optimize=True
    )

# 2. Full mipmap-* densities (legacy square ic_launcher + adaptive ic_launcher_foreground)
for folder, legacy_px, fg_px in [
    ("mipmap-mdpi", 48, 108),
    ("mipmap-hdpi", 72, 162),
    ("mipmap-xhdpi", 96, 216),
    ("mipmap-xxhdpi", 144, 324),
    ("mipmap-xxxhdpi", 192, 432),
]:
    d = res_dir / folder
    d.mkdir(parents=True, exist_ok=True)
    make_square_icon(cropped, legacy_px, fill_ratio=0.88, opaque_bg=True).save(
        d / "ic_launcher.png", optimize=True
    )
    # Adaptive icon foreground keeps artwork inside the 66% inner safe zone
    make_square_icon(cropped, fg_px, fill_ratio=0.62, opaque_bg=False).save(
        d / "ic_launcher_foreground.png", optimize=True
    )

# 3. Android 8+/9 (Fire OS 7) Adaptive Icon XML
anydpi = res_dir / "mipmap-anydpi-v26"
anydpi.mkdir(parents=True, exist_ok=True)
(anydpi / "ic_launcher.xml").write_text(
    """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
""",
    encoding="utf-8",
)

values_dir = res_dir / "values"
values_dir.mkdir(parents=True, exist_ok=True)
(values_dir / "ic_launcher_background.xml").write_text(
    """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#000000</color>
</resources>
""",
    encoding="utf-8",
)

fit_16_9(src, (1280, 720)).save(out_dir / "newflix_logo.png", optimize=True)
print(f"Built banners, mipmap-* icons, and Adaptive Icon from {src_path.name}")
