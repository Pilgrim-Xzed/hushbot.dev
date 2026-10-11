"""Package the public design system from an explicit list of source assets.

Run from any directory with Python 3; no dependencies are required. ZIP member
order, timestamps, permissions, and compression settings are fixed so identical
inputs produce identical archives. Every nested download is rebuilt from source.
"""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
BRAND_FILES = (
    "app-icon.svg",
    "monochrome-mark.svg",
    "logo-light.svg",
    "logo-dark.svg",
    *(f"app-icon-{size}.png" for size in (16, 32, 64, 192, 512, 1024)),
)
NATIVE_FILES = ("icon.png", "icon.icns", "icon.ico")
BOT_FILES = (
    "generation-prompts.json",
    *(
        f"{character}-{mode}.png"
        for character in ("hush", "lens", "scout", "patch")
        for mode in ("open", "confidential")
    ),
)
SYSTEM_FILES = (
    "index.html",
    "README.txt",
    "tokens.css",
    "system.css",
    "app.js",
    "patterns.js",
    "brand.js",
    "activity.js",
    "bots.js",
    "package-assets.py",
    "hush-brand-kit.zip",
    "hush-bot-family.zip",
    "assets/hush.png",
    "assets/hush.gif",
    "assets/hush-working.png",
    "assets/hush-working.gif",
    "brand-exploration/README.txt",
    *(f"assets/bots/{name}" for name in BOT_FILES),
    *(f"assets/brand/{name}" for name in BRAND_FILES),
)


def public_file(relative: str, directory: Path = ROOT) -> Path:
    """Only explicitly named regular source files may enter the archives."""
    path = directory / relative
    if not path.is_file() or path.is_symlink() or path.resolve() != path:
        raise ValueError(f"Expected a regular source file: {relative}")
    return path


def native_exports() -> dict[str, Path]:
    # In the repository, use the actual desktop exports. The full downloadable
    # kit includes these under desktop/ so its packager works after extraction.
    directory = ROOT.parent / "apps" / "desktop" / "assets"
    if not directory.is_dir():
        directory = ROOT / "desktop"
    return {f"desktop/{name}": public_file(name, directory) for name in NATIVE_FILES}


def archive(destination: str, entries: dict[str, Path]) -> None:
    with ZipFile(ROOT / destination, "w", compression=ZIP_DEFLATED) as output:
        for name, source in sorted(entries.items()):
            member = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = 0o100644 << 16
            output.writestr(
                member, source.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9
            )


def main() -> None:
    # Validate all inputs before replacing any archive. The only nested ZIPs
    # are the two named downloads used by the design system; never the full kit.
    brand = {name: public_file(f"assets/brand/{name}") for name in BRAND_FILES}
    brand["README.txt"] = public_file("brand-exploration/README.txt")
    bots = {name: public_file(f"assets/bots/{name}") for name in BOT_FILES}
    native = native_exports()
    brand.update(native)
    system = {
        name: public_file(name)
        for name in SYSTEM_FILES
        if name not in ("hush-brand-kit.zip", "hush-bot-family.zip")
    }
    system.update(native)
    archive("hush-brand-kit.zip", brand)
    archive("hush-bot-family.zip", bots)
    system["hush-brand-kit.zip"] = public_file("hush-brand-kit.zip")
    system["hush-bot-family.zip"] = public_file("hush-bot-family.zip")
    archive("hush-design-system.zip", system)
    print("Packaged brand kit, bot family, and complete HTML kit.")


if __name__ == "__main__":
    main()
