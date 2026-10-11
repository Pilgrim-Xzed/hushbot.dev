"""Builds the desktop app icon set from the brand mark.

Source: design/assets/brand/app-icon-1024.png, the full-bleed rounded mark.
Output, in apps/desktop/assets:
  icon.png   1024 px on Apple's icon grid (the mark fills 824 px, so it sits level with
             other Dock icons); the macOS Dock loads it at runtime, Linux puts it on the window.
  icon.icns  the same artwork for the macOS bundle.
  icon.ico   full-bleed, as Windows expects, at 16 to 256 px.
Also exports the computer's browser-extension icons at 16, 32, 48 and 128 px.

Needs Pillow: python3 -m pip install pillow
"""

import io
import struct
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "design" / "assets" / "brand" / "app-icon-1024.png"
OUT = ROOT / "apps" / "desktop" / "assets"
EXTENSION_OUT = ROOT / "infra" / "computer" / "desktop" / "extension" / "icons"
CANVAS = 1024
MARK = 824
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
# Apple's ten-entry iconset (16 to 512 at 1x and 2x) as .icns type codes, PNG payloads.
ICNS_TYPES = (
    (b"icp4", 16),
    (b"ic11", 32),
    (b"icp5", 32),
    (b"ic12", 64),
    (b"ic07", 128),
    (b"ic13", 256),
    (b"ic08", 256),
    (b"ic14", 512),
    (b"ic09", 512),
    (b"ic10", 1024),
)


def png_bytes(image: Image.Image, size: int) -> bytes:
    scaled = image if image.width == size else image.resize((size, size), Image.LANCZOS)
    buffer = io.BytesIO()
    scaled.save(buffer, "png")
    return buffer.getvalue()


def write_icns(image: Image.Image, path: Path) -> None:
    """Pillow's own .icns writer skips the 1x 16 and 32 px entries, so this writes all ten."""
    payloads = {size: png_bytes(image, size) for _, size in ICNS_TYPES}
    entries = [(code, payloads[size]) for code, size in ICNS_TYPES]
    toc = b"".join(code + struct.pack(">I", 8 + len(data)) for code, data in entries)
    body = b"".join(code + struct.pack(">I", 8 + len(data)) + data for code, data in entries)
    toc_chunk = b"TOC " + struct.pack(">I", 8 + len(toc)) + toc
    path.write_bytes(b"icns" + struct.pack(">I", 8 + len(toc_chunk) + len(body)) + toc_chunk + body)


def main() -> None:
    mark = Image.open(SOURCE).convert("RGBA")
    if mark.size != (CANVAS, CANVAS):
        raise SystemExit(f"{SOURCE} is {mark.size}, expected {(CANVAS, CANVAS)}")
    OUT.mkdir(exist_ok=True)
    inset = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    scaled = mark.resize((MARK, MARK), Image.LANCZOS)
    offset = (CANVAS - MARK) // 2
    inset.paste(scaled, (offset, offset), scaled)
    inset.save(OUT / "icon.png")
    write_icns(inset, OUT / "icon.icns")
    mark.save(OUT / "icon.ico", sizes=[(size, size) for size in ICO_SIZES])
    EXTENSION_OUT.mkdir(exist_ok=True)
    for size in (16, 32, 48, 128):
        (EXTENSION_OUT / f"hush-{size}.png").write_bytes(png_bytes(mark, size))
    print(f"wrote icon.png, icon.icns, icon.ico to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
