"""Build Fire TV 16:9 launcher banner + icon from public/newflix_logo_16_9.png."""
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
                # Smooth edge ramp + un-premultiply so dark anti-aliased edges don't fringe
                alpha = int(round((m - 12) / (64 - 12) * 255))
                scale = 255.0 / max(m, 1)
                nr = min(255, int(round(r * scale * (m / 64.0) + r * (1.0 - m / 64.0))))
                ng = min(255, int(round(g * scale * (m / 64.0) + g * (1.0 - m / 64.0))))
                nb = min(255, int(round(b * scale * (m / 64.0) + b * (1.0 - m / 64.0))))
                opx[x, y] = (nr, ng, nb, alpha)
            else:
                opx[x, y] = (r, g, b, 255)
    return out


def make_transparent_square_icon(src_img: Image.Image, size: int) -> Image.Image:
    keyed = remove_black_bg(src_img)
    bbox = keyed.getbbox()
    cropped = keyed.crop(bbox) if bbox else keyed
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    max_w = int(size * 0.94)
    max_h = int(size * 0.88)
    scale = min(max_w / cropped.width, max_h / cropped.height)
    nw = max(1, int(round(cropped.width * scale)))
    nh = max(1, int(round(cropped.height * scale)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas.alpha_composite(resized, ((size - nw) // 2, (size - nh) // 2))
    return canvas


if logo_16_9.exists():
    src = Image.open(logo_16_9).convert("RGBA")
    # 16:9 app_banner.png for standard Android TV / custom launchers
    for folder, banner_size, icon_size in [
        ("drawable-xhdpi", (320, 180), 192),
        ("drawable-xxhdpi", (640, 360), 288),
        ("drawable-nodpi", (1280, 720), 512),
    ]:
        d = res_dir / folder
        d.mkdir(parents=True, exist_ok=True)
        fit_16_9(src, banner_size).save(d / "app_banner.png", optimize=True)
        make_transparent_square_icon(src, icon_size).save(d / "app_icon.png", optimize=True)
    fit_16_9(src, (1280, 720)).save(out_dir / "newflix_logo.png", optimize=True)
    print(f"wrote 16:9 banner + transparent 1:1 icons from {logo_16_9.name}")
else:
    src = Image.open(logo_fallback).convert("RGBA")
    px = src.load()
    w, h = src.size

    def is_content(x, y):
        r, g, b, a = px[x, y]
        if a < 8:
            return False
        return not (r < 18 and g < 18 and b < 18)

    xs, ys = [], []
    for y in range(h):
        for x in range(w):
            if is_content(x, y):
                xs.append(x)
                ys.append(y)

    cropped = src.crop((min(xs), min(ys), max(xs) + 1, max(ys) + 1))

    def place_wordmark(size, width_fill=0.80, max_h_ratio=0.55):
        canvas = Image.new("RGBA", size, bg)
        lw, lh = cropped.size
        max_w = int(size[0] * width_fill)
        max_h = int(size[1] * max_h_ratio)
        scale = min(max_w / lw, max_h / lh)
        nw, nh = max(1, int(lw * scale)), max(1, int(lh * scale))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
        canvas.alpha_composite(resized, ((size[0] - nw) // 2, (size[1] - nh) // 2))
        return canvas.convert("RGB")

    tile = place_wordmark((1280, 720), width_fill=0.80, max_h_ratio=0.52)
    tile.save(out_dir / "app_icon.png", optimize=True)
    tile.save(out_dir / "app_banner.png", optimize=True)

    tight = Image.new("RGBA", cropped.size, bg)
    tight.alpha_composite(cropped)
    tight.convert("RGB").save(out_dir / "newflix_logo.png", optimize=True)
    print("wrote 16:9 assets from fallback logo")
