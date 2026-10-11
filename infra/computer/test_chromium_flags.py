"""Tests for desktop/etc/chromium.d/90-hush's opt-in flags. Stdlib only:

    python3 -m unittest discover -s infra/computer -p 'test_*.py'
"""

import os
import subprocess
import unittest

SCRIPT = os.path.join(os.path.dirname(__file__), "desktop", "etc", "chromium.d", "90-hush")


def flags(**env):
    base = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": "/home/hush"}
    out = subprocess.run(
        ["sh", "-c", '. "$0"; printf %s "$CHROMIUM_FLAGS"', SCRIPT],
        env={**base, **env}, capture_output=True, text=True, check=True,
    ).stdout
    return out.split()


class ChromiumFlagsTest(unittest.TestCase):
    def test_defaults_have_no_proxy_and_no_forced_dark_mode(self):
        got = flags()
        self.assertNotIn("--force-dark-mode", got)
        self.assertFalse([f for f in got if f.startswith(("--proxy", "--lang"))])

    def test_proxy_without_bypass(self):
        got = flags(HUSH_BROWSER_PROXY="socks5://127.0.0.1:1080")
        self.assertIn("--proxy-server=socks5://127.0.0.1:1080", got)
        self.assertFalse([f for f in got if f.startswith("--proxy-bypass")])

    def test_proxy_custom_bypass(self):
        got = flags(HUSH_BROWSER_PROXY="http://proxy.example:3128",
                    HUSH_BROWSER_PROXY_BYPASS="*.internal,10.0.0.0/8")
        self.assertIn("--proxy-bypass-list=*.internal,10.0.0.0/8", got)

    def test_rejected_proxies_add_nothing(self):
        for bad in ("http://user:secret@proxy.example:3128", "ftp://x:1",
                    "socks5://h:1 --remote-debugging-port=9", "http://h:1;id", "proxy:8080",
                    "http://", "http://host", "socks5://host:port", "http://host:80/x"):
            with self.subTest(bad=bad):
                got = flags(HUSH_BROWSER_PROXY=bad)
                self.assertFalse([f for f in got if f.startswith("--proxy")])
                self.assertNotIn("secret", " ".join(got))
                self.assertNotIn("--remote-debugging-port=9", got)

    def test_bad_bypass_is_dropped(self):
        got = flags(HUSH_BROWSER_PROXY="socks5://127.0.0.1:1080", HUSH_BROWSER_PROXY_BYPASS="a b")
        self.assertIn("--proxy-server=socks5://127.0.0.1:1080", got)
        self.assertFalse([f for f in got if f.startswith("--proxy-bypass")])

    def test_lang(self):
        self.assertIn("--lang=en-GB", flags(HUSH_BROWSER_LANG="en-GB"))
        self.assertFalse([f for f in flags(HUSH_BROWSER_LANG="en;rm") if f.startswith("--lang")])


if __name__ == "__main__":
    unittest.main()
