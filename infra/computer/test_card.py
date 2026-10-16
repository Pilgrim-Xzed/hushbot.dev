"""Tests for desktop/bin/hush-card, the text card renderer. Needs Pillow:

    python3 -m unittest discover -s infra/computer -p 'test_card.py'

The script runs as a subprocess under an isolated interpreter with a
temporary home, the way a bot's shell runs it. Where fonts-inter is absent
(a Mac) the fallback font is what gets exercised; the image has Inter.
"""

import importlib.machinery
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageChops

SCRIPT = os.path.join(os.path.dirname(__file__), "desktop", "bin", "hush-card")
MARGIN = 96
LONG = " ".join(["Bots on their own computers post while you sleep."] * 4)  # 203 characters
SECRET = "ZEBRAQUARTZ"  # a token no error output may carry


def load_module():
    loader = importlib.machinery.SourceFileLoader("hush_card", SCRIPT)
    spec = importlib.util.spec_from_loader("hush_card", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


card = load_module()


def ink(image, box=None):
    """Bounding box of the pixels that differ from the background (the
    top-left pixel), within `box` when given; None when the region is flat."""
    region = image.crop(box) if box else image
    flat = Image.new("RGB", region.size, image.getpixel((0, 0)))
    return ImageChops.difference(region, flat).getbbox()


class CardTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.home = Path(home.name).resolve()

    def run_card(self, *args, cwd=None):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.home)}
        return subprocess.run([sys.executable, "-I", SCRIPT, *args], env=env,
                              cwd=cwd or str(self.home), capture_output=True, text=True)

    def render(self, *args):
        out = self.home / "cards" / "one.png"  # the parent does not exist yet
        result = self.run_card("--out", str(out), *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((result.stdout, result.stderr), (f"{out}\n", ""))
        image = Image.open(out)
        image.load()
        return image

    def assert_inside_margins(self, image):
        width, height = image.size
        for name, strip in (("left", (0, 0, MARGIN, height)), ("right", (width - MARGIN, 0, width, height)),
                            ("top", (0, 0, width, MARGIN)), ("bottom", (0, height - MARGIN, width, height))):
            self.assertIsNone(ink(image, strip), f"ink in the {name} margin")

    def test_portrait_rgb_png_with_text_on_it(self):
        image = self.render("--text", "Hello")
        self.assertEqual((image.format, image.mode, image.size), ("PNG", "RGB", (1080, 1350)))
        self.assertIsNone(image.getcolors(1), "a single colour: nothing was drawn")
        self.assertIsNotNone(ink(image))

    def test_square_size(self):
        self.assertEqual(self.render("--text", "Hello", "--size", "1080x1080").size, (1080, 1080))

    def test_wrapped_text_stays_inside_the_margins(self):
        for text in (LONG, "x" * 240, "Hello"):
            with self.subTest(text=text[:12]):
                self.assert_inside_margins(self.render("--text", text))

    def test_longer_text_sets_smaller_type(self):
        box = (1080 - 2 * MARGIN, 1350 - 2 * MARGIN)
        font = card.find_font_file()  # Inter on the image; Pillow's own scalable font on a Mac
        short = card.layout("Hello", box, font)
        long = card.layout(LONG, box, font)
        self.assertEqual(short[0], card.SIZES[0])
        self.assertLess(long[0], short[0])
        self.assertGreater(len(long[2]), 1)

    def test_palettes_set_the_background(self):
        for name, (background, _) in card.PALETTES.items():
            with self.subTest(palette=name):
                image = self.render("--text", "Hello", "--palette", name)
                self.assertEqual(image.getpixel((0, 0)), card.hex_rgb(background))
                self.assertIsNotNone(ink(image))

    def test_brand_line_sits_at_the_bottom_left(self):
        width, height = 1080, 1350
        strip = (MARGIN, height - MARGIN - 48, width - MARGIN, height - MARGIN)
        self.assertIsNone(ink(self.render("--text", "Hello"), strip))
        branded = self.render("--text", "Hello", "--brand", "hush")
        self.assertLess(ink(branded, strip)[0], 8)
        self.assert_inside_margins(branded)

    def test_line_breaks_and_emoji_do_not_fail(self):
        self.assertIsNotNone(ink(self.render("--text", "Hello \U0001F642\nsecond line")))

    def test_relative_out_prints_the_absolute_path(self):
        result = self.run_card("--text", "Hello", "--out", "cards/rel.png", cwd=str(self.home))
        self.assertEqual((result.returncode, result.stdout), (0, f"{self.home / 'cards' / 'rel.png'}\n"))

    def test_usage_errors_exit_2_without_the_text(self):
        other = tempfile.TemporaryDirectory()
        self.addCleanup(other.cleanup)
        os.symlink(other.name, self.home / "link")
        out = str(self.home / "card.png")
        text = ["--text", SECRET + " hello"]
        cases = {
            "no text": ["--out", out],
            "blank text": ["--text", "  \n ", "--out", out],
            "long text": ["--text", " ".join([SECRET] * 25), "--out", out],
            "long brand": text + ["--brand", SECRET * 4, "--out", out],
            "not png": text + ["--out", out[:-4] + ".jpg"],
            "outside home": text + ["--out", os.path.join(other.name, "card.png")],
            "symlink out of home": text + ["--out", str(self.home / "link" / "card.png")],
            "home itself": text + ["--out", str(self.home.parent / (self.home.name + ".png"))],
            "bad size": text + ["--out", out, "--size", "1000x1000"],
            "bad palette": text + ["--out", out, "--palette", "5"],
        }
        for name, args in cases.items():
            with self.subTest(case=name):
                result = self.run_card(*args)
                self.assertEqual((result.returncode, result.stdout), (2, ""))
                self.assertNotIn(SECRET, result.stderr)
        self.assertEqual(list(self.home.rglob("*.png")), [])

    def test_unwritable_parent_exits_1_with_a_fixed_message(self):
        locked = self.home / "locked"
        locked.mkdir(mode=0o500)
        self.addCleanup(locked.chmod, 0o700)
        (self.home / "file").write_text("not a directory")
        cases = {"file as parent": self.home / "file" / "card.png"}
        if os.geteuid() != 0:
            cases["read-only parent"] = locked / "deep" / "card.png"
        for name, out in cases.items():
            with self.subTest(case=name):
                result = self.run_card("--text", SECRET, "--out", str(out))
                self.assertEqual((result.returncode, result.stdout), (1, ""))
                self.assertEqual(result.stderr, "hush-card: could not write the card\n")


if __name__ == "__main__":
    unittest.main()
