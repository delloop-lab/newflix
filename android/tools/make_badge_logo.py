from pathlib import Path

from PIL import Image

src = Path(r"C:\projects\newflix\public\picsee_logo.png")
out = Path(r"C:\projects\newflix\android\app\src\main\res\drawable-nodpi\newflix_logo_badge.png")

logo = Image.open(src).convert("RGBA")
# Compact badge for Leanback title bar (~3x height of typical title)
target_h = 72
scale = target_h / logo.height
target_w = max(1, int(logo.width * scale))
badge = logo.resize((target_w, target_h), Image.Resampling.LANCZOS)
out.parent.mkdir(parents=True, exist_ok=True)
badge.save(out, optimize=True)
print("wrote", out, badge.size)
