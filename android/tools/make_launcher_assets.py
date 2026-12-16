"""Build Fire TV 16:9 banner + transparent 1:1 mipmap icons from public/picsee_logo.png."""
from pathlib import Path

from PIL import Image, ImageFilter

logo_src = Path(r"C:\projects\newflix\public\picsee_logo.png")
logo_fallback = Path(r"C:\projects\newflix\public\newflix_logo.png")
res_dir = Path(r"C:\projects\newflix\android\app\src\main\res")
public_dir = Path(r"C:\projects\newflix\public")
out_dir = res_dir / "drawable-nodpi"
out_dir.mkdir(parents=True, exist_ok=True)
bg = (0, 0, 0, 255)


def fit_16_9(src_img: Image.Image, size: tuple[int, int]) -> Image.Image:
    canvas = Image.new("RGBA", size, bg)
    # Leave a little margin so the wordmark breathes on the Fire TV apps rail.
    pad = 0.86
    scale = min((size[0] * pad) / src_img.width, (size[1] * pad) / src_img.height)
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
            if m <= 14:
                opx[x, y] = (0, 0, 0, 0)
            elif m < 68:
                alpha = int(round((m - 14) / (68 - 14) * 255))
                scale = 255.0 / max(m, 1)
                nr = min(255, int(round(r * scale * (m / 68.0) + r * (1.0 - m / 68.0))))
                ng = min(255, int(round(g * scale * (m / 68.0) + g * (1.0 - m / 68.0))))
                nb = min(255, int(round(b * scale * (m / 68.0) + b * (1.0 - m / 68.0))))
                opx[x, y] = (nr, ng, nb, alpha)
            else:
                opx[x, y] = (r, g, b, 255)
    return out


def make_transparent_square_icon(
    cropped: Image.Image,
    size: int,
    *,
    fill_ratio: float = 0.92,
) -> Image.Image:
    """1:1 transparent PNG with subtle dark drop-shadow so it blends on Fire TV tiles."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    max_w = int(size * fill_ratio)
    max_h = int(size * fill_ratio)
    scale = min(max_w / cropped.width, max_h / cropped.height)
    nw = max(1, int(round(cropped.width * scale)))
    nh = max(1, int(round(cropped.height * scale)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    x = (size - nw) // 2
    y = (size - nh) // 2

    alpha = resized.getchannel("A")
    shadow_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    shadow_alpha = alpha.point(lambda a: int(a * 0.55))
    shadow_box = Image.new("RGBA", (nw, nh), (0, 0, 0, 255))
    shadow_box.putalpha(shadow_alpha)
    offset = max(1, size // 64)
    shadow_layer.alpha_composite(shadow_box, (x, y + offset))
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=max(1.0, size / 48.0)))

    canvas.alpha_composite(shadow_layer)
    canvas.alpha_composite(resized, (x, y))
    return canvas


src_path = logo_src if logo_src.exists() else logo_fallback
if not src_path.exists():
    raise SystemExit(f"Missing logo source: {logo_src}")

src = Image.open(src_path).convert("RGBA")
keyed = remove_black_bg(src)
bbox = keyed.getbbox()
cropped = keyed.crop(bbox) if bbox else keyed

# Keep public 16:9 + splash-friendly logos in sync with PicSee branding.
banner_1280 = fit_16_9(src, (1280, 720))
banner_1280.save(public_dir / "newflix_logo_16_9.png", optimize=True)
banner_1280.save(out_dir / "newflix_logo.png", optimize=True)
# Keep Android and web startup wordmarks identical, with alpha intact.
cropped.save(public_dir / "picsee_logo_wordmark.png", optimize=True)
cropped.save(out_dir / "picsee_wordmark.png", optimize=True)

# 1. 16:9 Android TV / Leanback banners + transparent square app_icon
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
    make_transparent_square_icon(cropped, icon_size, fill_ratio=0.92).save(
        d / "app_icon.png", optimize=True
    )

# 2. Full mipmap-* densities: transparent 1:1 ic_launcher
for folder, legacy_px in [
    ("mipmap-mdpi", 96),
    ("mipmap-hdpi", 144),
    ("mipmap-xhdpi", 192),
    ("mipmap-xxhdpi", 288),
    ("mipmap-xxxhdpi", 512),
]:
    d = res_dir / folder
    d.mkdir(parents=True, exist_ok=True)
    make_transparent_square_icon(cropped, legacy_px, fill_ratio=0.92).save(
        d / "ic_launcher.png", optimize=True
    )
    fg = d / "ic_launcher_foreground.png"
    if fg.exists():
        fg.unlink()

print("PicSee Fire TV launcher assets written from", src_path)
