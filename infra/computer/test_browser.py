"""Tests for the cookie bridge (browser.py) and the extension's native messaging
host (cookie-host.py), against fake extensions that connect over the real
socket and keep a cookie jar the way chrome.cookies does. Stdlib only, offline:

    python3 -m unittest discover -s infra/computer -p 'test_*.py'
"""

import contextlib
import io
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import browser
from browser import (
    MAX_BATCH_BYTES,
    BridgeServer,
    BrowserError,
    CookieBridge,
    active_state,
    challenge_state,
)

HERE = os.path.dirname(os.path.abspath(__file__))
LATER = time.time() + 86_400
# What a fake extension does with "active" when told to stay silent.
NO_ANSWER = object()


class FakeExtension:
    """One browser's hush extension behind its native host: a chrome.cookies
    jar answering the bridge's calls. set without a domain stores a host-only
    cookie for the URL's host; remove deletes by URL host and name."""

    def __init__(self, path, screen=None, hello=True):
        self.jar = {}
        self.ops = []
        # The answer to "active": the tab on screen, NO_ANSWER for silence, or
        # an exception for a refused call (an extension from before the op).
        self.active = {"origin": None}
        # The page the extension describes for "page" (None for a tab without
        # a web page), with the same silence and refusal as "active".
        self.page = {
            "url": "https://example.test/thread/1",
            "title": "A thread",
            "total": 11,
            "text": "hello there",
            "links": [{"text": "Next", "href": "https://example.test/thread/2"}],
        }
        # Every "open" asked of this browser: (url, newTab).
        self.opened = []
        # The "args" of every call that carried one.
        self.args = []
        self.lock = threading.Lock()
        self.conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.conn.connect(path)
        if hello:
            self.conn.sendall(json.dumps({"hello": True, "screen": screen}).encode() + b"\n")
        threading.Thread(target=self._serve, daemon=True).start()

    def add(self, name, value, domain="example.test", host_only=False, **extra):
        cookie = {
            "name": name,
            "value": value,
            "domain": domain if host_only else "." + domain,
            "hostOnly": host_only,
            "path": "/",
            "secure": True,
            "httpOnly": True,
            "sameSite": "lax",
            "session": False,
            "expirationDate": LATER,
            "storeId": "0",
            **extra,
        }
        with self.lock:
            self.jar[(name, cookie["domain"], cookie["path"])] = cookie

    def values(self):
        with self.lock:
            return {cookie["name"]: cookie["value"] for cookie in self.jar.values()}

    def cookie(self, name):
        with self.lock:
            return next(cookie for cookie in self.jar.values() if cookie["name"] == name)

    def report(self, challenge):
        """What the extension's background sends when the active tab's page
        becomes, or stops being, a human check."""
        line = json.dumps({"event": "challenge", "challenge": challenge}).encode() + b"\n"
        self.conn.sendall(line)

    def close(self):
        # Shut down first: the reader thread's file keeps a plain close from
        # ending the connection, where a native host that exits ends it for good.
        try:
            self.conn.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.conn.close()

    def _serve(self):
        reader = self.conn.makefile("rb")
        try:
            for line in reader:
                message = json.loads(line)
                op = message["op"]
                self.ops.append((op, len(line)))
                if "args" in message:
                    self.args.append(message["args"])
                scripted = {"active": self.active, "page": self.page}.get(op)
                if scripted is NO_ANSWER:
                    continue
                if isinstance(scripted, Exception):
                    self.conn.sendall(json.dumps({"id": message["id"], "ok": False}).encode() + b"\n")
                    continue
                result = self._answer(op, message.get("cookies") or [], message.get("args") or {})
                reply = {"id": message["id"], "ok": True, "result": result}
                self.conn.sendall(json.dumps(reply).encode() + b"\n")
        except (OSError, ValueError):
            pass

    def _answer(self, op, items, args):
        with self.lock:
            if op == "getAll":
                return list(self.jar.values())
            if op == "set":
                return [self._set(details) for details in items]
            if op == "remove":
                return [self._remove(details) for details in items]
            if op == "seeded":
                return None
            if op == "active":
                return self.active
            if op == "page":
                return {"page": self.page}
            if op == "open":
                self.opened.append((args.get("url"), args.get("newTab")))
                return {"tabId": 1, "url": args.get("url"), "loaded": True}
        raise ValueError(op)

    def _set(self, details):
        host = urlsplit(details["url"]).hostname
        domain = details.get("domain")
        stored = domain if domain and domain.startswith(".") else ("." + domain if domain else host)
        session = "expirationDate" not in details
        cookie = {
            "name": details["name"],
            "value": details["value"],
            "domain": stored,
            "hostOnly": domain is None,
            "path": details.get("path", "/"),
            "secure": details.get("secure", False),
            "httpOnly": details.get("httpOnly", False),
            "sameSite": details.get("sameSite", "unspecified"),
            "session": session,
            "expirationDate": None if session else details["expirationDate"],
            "storeId": "0",
        }
        self.jar[(cookie["name"], stored, cookie["path"])] = cookie
        return True

    def _remove(self, details):
        host = urlsplit(details["url"]).hostname
        for key, cookie in list(self.jar.items()):
            if cookie["name"] == details["name"] and cookie["domain"].lstrip(".") == host:
                del self.jar[key]
                return True
        return False


def eventually(check, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.01)
    return check()


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "bridge", "bridge.sock")
        self.joined = []
        self.server = BridgeServer(self.path, self._join)
        self.bridge = CookieBridge(self.server.peers)
        self.assertTrue(self.server.start())
        self.extensions = []

    def tearDown(self):
        for extension in self.extensions:
            extension.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def _join(self, peer):
        self.joined.append(self.bridge.join(peer))

    def connect(self, **kwargs):
        before = len(self.joined)
        extension = FakeExtension(self.path, **kwargs)
        self.extensions.append(extension)
        self.assertTrue(eventually(lambda: len(self.joined) > before), "never joined")
        return extension

    def test_a_sign_in_on_one_screen_reaches_the_others(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        a.add("sid", "signed-in")
        a.add("pref", "1", domain="app.example.test", host_only=True)
        self.bridge.tick()
        self.assertEqual(b.values(), {"sid": "signed-in", "pref": "1"})
        # Host-only stays host-only; a domain cookie stays a domain cookie.
        self.assertTrue(b.cookie("pref")["hostOnly"])
        self.assertEqual(b.cookie("sid")["domain"], ".example.test")
        self.assertFalse(b.cookie("sid")["hostOnly"])

    def test_a_new_browser_is_seeded_at_once_and_reloads_its_pages(self):
        a = self.connect(screen="a")
        a.add("sid", "signed-in")
        self.bridge.tick()
        b = self.connect(screen="b")
        self.assertEqual(b.values(), {"sid": "signed-in"})
        self.assertTrue(eventually(lambda: ("seeded", ) == tuple(op for op, _ in b.ops if op == "seeded")))

    def test_a_browser_given_nothing_new_does_not_reload(self):
        self.connect(screen="a")
        b = self.connect(screen="b")
        time.sleep(0.05)
        self.assertNotIn("seeded", [op for op, _ in b.ops])

    def test_a_sign_out_reaches_the_others(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        a.add("sid", "signed-in")
        self.bridge.tick()
        self.assertEqual(b.values(), {"sid": "signed-in"})
        with a.lock:
            a.jar.clear()
        self.bridge.tick()
        self.assertEqual(b.values(), {})

    def test_a_browser_that_disconnects_drops_out(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        b.close()
        self.assertTrue(eventually(lambda: len(self.server.peers()) == 1))
        a.add("sid", "1")
        self.bridge.tick()
        self.assertEqual(a.values(), {"sid": "1"})

    def test_a_connection_that_is_not_a_browser_is_refused(self):
        stray = FakeExtension(self.path, hello=False)
        self.extensions.append(stray)
        stray.conn.sendall(b'{"hello": false}\n')
        time.sleep(0.1)
        self.assertEqual(self.server.peers(), [])
        self.assertEqual(self.joined, [])

    def test_large_plans_are_batched_under_the_native_message_limit(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        for index in range(400):
            a.add(f"big{index}", "x" * 3_000)
        self.bridge.tick()
        self.assertEqual(len(b.values()), 400)
        sets = [size for op, size in b.ops if op == "set"]
        self.assertGreater(len(sets), 1)
        self.assertTrue(all(size < MAX_BATCH_BYTES + 4_096 for size in sets))

    def test_a_peer_that_never_answers_times_out(self):
        silent = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        silent.connect(self.path)
        silent.sendall(b'{"hello": true, "screen": null}\n')
        self.assertTrue(eventually(lambda: len(self.server.peers()) == 1))
        (peer,) = self.server.peers()
        with self.assertRaises(BrowserError):
            peer.call("getAll", timeout=0.1)
        silent.close()

    def test_a_browser_reports_a_human_check_for_its_own_screen(self):
        a = self.connect(screen="a")
        self.connect(screen="b")
        self.assertIsNone(self.server.challenge("a"))
        report = {"kind": "cloudflare", "origin": "https://example.test"}
        a.report(report)
        self.assertTrue(eventually(lambda: self.server.challenge("a") == report))
        self.assertIsNone(self.server.challenge("b"))
        self.assertIsNone(self.server.challenge(None))
        # The cookie calls still answer on the same connection.
        a.add("sid", "1")
        self.bridge.tick()
        self.assertEqual(self.extensions[1].values(), {"sid": "1"})
        a.report(None)
        self.assertTrue(eventually(lambda: self.server.challenge("a") is None))

    def test_a_report_is_taken_only_in_its_one_shape(self):
        for value in (
            None,
            "cloudflare",
            {"kind": "solved", "origin": "https://example.test"},
            {"kind": "cloudflare"},
            {"kind": "cloudflare", "origin": "https://example.test/login?next=1"},
            {"kind": "cloudflare", "origin": "Just a moment..."},
            {"kind": "cloudflare", "origin": "ftp://example.test"},
        ):
            with self.subTest(value=value):
                self.assertIsNone(challenge_state(value))
        self.assertEqual(
            challenge_state({"kind": "other", "origin": "https://example.test:8443", "title": "x"}),
            {"kind": "other", "origin": "https://example.test:8443"},
        )
        a = self.connect(screen="a")
        a.report({"kind": "cloudflare", "origin": "https://example.test"})
        self.assertTrue(eventually(lambda: self.server.challenge("a") is not None))
        a.report({"kind": "cloudflare", "origin": "https://example.test/private/path"})
        self.assertTrue(eventually(lambda: self.server.challenge("a") is None))

    def test_the_newest_browser_of_a_screen_speaks_for_it(self):
        old = self.connect(screen="a")
        old.report({"kind": "hcaptcha", "origin": "https://example.test"})
        self.assertTrue(eventually(lambda: self.server.challenge("a") is not None))
        self.connect(screen="a")
        self.assertIsNone(self.server.challenge("a"))

    def test_the_site_on_screen_is_asked_of_that_screens_newest_browser(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        a.active = {"origin": "https://x.com"}
        b.active = {"origin": "https://example.test:8443"}
        self.assertEqual(self.server.active_origin("a"), (True, "https://x.com"))
        self.assertEqual(self.server.active_origin("b"), (True, "https://example.test:8443"))
        # A tab without a web page (a new tab, a browser page): answered, no site.
        a.active = {"origin": None}
        self.assertEqual(self.server.active_origin("a"), (True, None))
        # A screen without a browser has nobody to answer.
        self.assertEqual(self.server.active_origin("c"), (False, None))
        self.assertEqual(self.server.active_origin(None), (False, None))
        # A replaced browser not yet reaped no longer speaks for its screen.
        newer = self.connect(screen="a")
        newer.active = {"origin": "https://example.test"}
        self.assertEqual(self.server.active_origin("a"), (True, "https://example.test"))
        self.assertEqual([op for op, _ in a.ops].count("active"), 2)
        # The default screen's browser, however new, speaks only for its own.
        default = self.connect()
        default.active = {"origin": "https://example.org"}
        self.assertEqual(self.server.active_origin(None), (True, "https://example.org"))
        self.assertEqual(self.server.active_origin("a"), (True, "https://example.test"))
        self.assertEqual(self.server.active_origin("c"), (False, None))

    def test_an_answer_is_taken_only_in_its_one_shape(self):
        for value in (
            None,
            "https://x.com",
            [],
            {},
            {"origin": "https://x.com/home"},
            {"origin": "https://x.com?draft=1"},
            {"origin": "chrome://newtab"},
            {"origin": "Just a moment..."},
            {"origin": 7},
        ):
            with self.subTest(value=value):
                self.assertEqual(active_state(value), (False, None))
        self.assertEqual(active_state({"origin": None}), (True, None))
        self.assertEqual(
            active_state({"origin": "https://www.reddit.com", "title": "x"}),
            (True, "https://www.reddit.com"),
        )
        a = self.connect(screen="a")
        a.active = {"origin": "https://x.com/compose/post"}
        self.assertEqual(self.server.active_origin("a"), (False, None))

    def test_a_browser_that_does_not_answer_has_answered_nothing(self):
        a = self.connect(screen="a")
        a.active = NO_ANSWER
        with patch.object(browser, "ACTIVE_TIMEOUT_SEC", 0.05):
            self.assertEqual(self.server.active_origin("a"), (False, None))
        # An extension from before the op refuses it.
        a.active = RuntimeError("unknown op")
        self.assertEqual(self.server.active_origin("a"), (False, None))
        # The connection still serves the next call, and the cookies.
        a.active = {"origin": "https://example.test"}
        self.assertEqual(self.server.active_origin("a"), (True, "https://example.test"))
        a.add("sid", "1")
        self.bridge.tick()
        self.assertEqual(a.values(), {"sid": "1"})

    def test_the_site_is_never_kept_or_written(self):
        a = self.connect(screen="a")
        a.active = {"origin": "https://mail.google.com"}
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(self.server.active_origin("a"), (True, "https://mail.google.com"))
        self.assertEqual((out.getvalue(), err.getvalue()), ("", ""))
        (peer,) = self.server.peers()
        kept = repr(vars(peer)) + repr(vars(self.server)) + repr(vars(self.bridge))
        self.assertNotIn("mail.google.com", kept)
        self.assertIsNone(self.server.challenge("a"))
        self.assertEqual(os.listdir(os.path.dirname(self.path)), ["bridge.sock"])

    def test_the_page_is_asked_of_that_screens_newest_browser(self):
        a = self.connect(screen="a")
        b = self.connect(screen="b")
        b.page = {"url": "https://example.org/", "title": "Other", "total": 0, "text": ""}
        self.assertEqual(self.server.page("a", {"offset": 0, "limit": 100, "links": False}), {"page": a.page})
        self.assertEqual(self.server.page("b", {"offset": 0, "limit": 100, "links": False}), {"page": b.page})
        # A tab without a web page (a new tab, a browser page): no page.
        a.page = None
        self.assertEqual(self.server.page("a", {"offset": 0, "limit": 100, "links": False}), {"page": None})
        # A replaced browser not yet reaped no longer speaks for its screen.
        newer = self.connect(screen="a")
        self.assertEqual(self.server.page("a", {"offset": 0, "limit": 100, "links": False}), {"page": newer.page})
        self.assertEqual([op for op, _ in a.ops].count("page"), 2)
        self.assertEqual([op for op, _ in newer.ops].count("page"), 1)

    def test_the_page_arguments_reach_the_extension_as_args(self):
        a = self.connect(screen="a")
        args = {"offset": 300, "limit": 2_000, "links": True}
        self.server.page("a", args)
        self.assertEqual(a.args, [args])
        # Cookie calls carry none: the wire stays what older extensions read.
        a.add("sid", "1")
        self.bridge.tick()
        self.assertEqual(a.args, [args])

    def test_a_screen_without_a_browser_or_an_answer_raises(self):
        with self.assertRaises(BrowserError):
            self.server.page("c", {"offset": 0, "limit": 100, "links": False})
        with self.assertRaises(BrowserError):
            self.server.open("c", "https://example.test/", False)
        a = self.connect(screen="a")
        a.page = NO_ANSWER
        with patch.object(browser, "CALL_TIMEOUT_SEC", 0.05):
            with self.assertRaises(BrowserError):
                self.server.page("a", {"offset": 0, "limit": 100, "links": False})
        # An extension from before the op refuses it.
        a.page = RuntimeError("unknown op")
        with self.assertRaises(BrowserError):
            self.server.page("a", {"offset": 0, "limit": 100, "links": False})
        # The connection still serves the next call, and the cookies.
        a.page = {"url": "https://example.test/", "title": "", "total": 0, "text": ""}
        self.assertEqual(self.server.page("a", {"offset": 0, "limit": 100, "links": False}), {"page": a.page})
        a.add("sid", "1")
        self.bridge.tick()
        self.assertEqual(a.values(), {"sid": "1"})

    def test_open_returns_the_extensions_answer(self):
        a = self.connect(screen="a")
        self.connect(screen="b")
        answer = self.server.open("a", "https://example.test/inbox", True)
        self.assertEqual(answer, {"tabId": 1, "url": "https://example.test/inbox", "loaded": True})
        self.server.open("a", "https://example.test/inbox?page=2", False)
        self.assertEqual(a.opened, [("https://example.test/inbox", True), ("https://example.test/inbox?page=2", False)])
        self.assertEqual(self.extensions[1].opened, [])

    def test_the_page_and_the_address_are_never_kept_or_written(self):
        a = self.connect(screen="a")
        a.page = {
            "url": "https://mail.example.test/inbox/thread-7", "title": "Private thread",
            "total": 25, "text": "secret-body-of-the-message", "links": [],
        }
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(self.server.page("a", {"offset": 0, "limit": 100, "links": True}), {"page": a.page})
            self.server.open("a", "https://mail.example.test/inbox/thread-8", False)
        self.assertEqual((out.getvalue(), err.getvalue()), ("", ""))
        (peer,) = self.server.peers()
        kept = repr(vars(peer)) + repr(vars(self.server)) + repr(vars(self.bridge))
        for secret in ("mail.example.test", "thread-7", "thread-8", "Private thread", "secret-body"):
            self.assertNotIn(secret, kept)
        self.assertEqual(os.listdir(os.path.dirname(self.path)), ["bridge.sock"])

    def test_the_bridge_directory_must_be_a_directory_of_ours(self):
        blocked = os.path.join(self.dir, "not-a-dir")
        with open(blocked, "w"):
            pass
        self.assertFalse(BridgeServer(os.path.join(blocked, "bridge.sock"), self._join).start())
        self.assertEqual(os.stat(os.path.dirname(self.path)).st_mode & 0o777, 0o700)


class HostTest(unittest.TestCase):
    """cookie-host.py between a pretend browser (its stdin/stdout) and a
    pretend bridge (a unix socket)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "bridge.sock")
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind(self.path)
        self.listener.listen(1)
        self.listener.settimeout(5)

    def tearDown(self):
        self.listener.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def start(self, **env):
        return subprocess.Popen(
            [sys.executable, os.path.join(HERE, "cookie-host.py")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env={**os.environ, "HUSH_COOKIE_SOCKET": self.path, **env},
        )

    @staticmethod
    def frame(body):
        return struct.pack("=I", len(body)) + body

    def test_it_relays_both_ways_and_names_its_screen(self):
        host = self.start(HUSH_SCREEN="screen-1")
        conn, _ = self.listener.accept()
        reader = conn.makefile("rb")
        self.assertEqual(json.loads(reader.readline()), {"hello": True, "screen": "screen-1"})
        # Bridge to browser: a line becomes a length-prefixed message.
        conn.sendall(b'{"id":1,"op":"getAll"}\n')
        (length,) = struct.unpack("=I", host.stdout.read(4))
        self.assertEqual(json.loads(host.stdout.read(length)), {"id": 1, "op": "getAll"})
        # Browser to bridge: a message becomes a line.
        host.stdin.write(self.frame(b'{"id":1,"ok":true,"result":[]}'))
        host.stdin.flush()
        self.assertEqual(json.loads(reader.readline()), {"id": 1, "ok": True, "result": []})
        # The browser's own report, with no id, travels the same way.
        host.stdin.write(self.frame(b'{"event":"challenge","challenge":null}'))
        host.stdin.flush()
        self.assertEqual(json.loads(reader.readline()), {"event": "challenge", "challenge": None})
        # The browser closing the pipe ends the host.
        host.stdin.close()
        self.assertEqual(host.wait(timeout=5), 0)
        host.stdout.close()
        reader.close()
        conn.close()

    def test_without_a_bridge_it_exits_quietly(self):
        host = self.start(HUSH_COOKIE_SOCKET=os.path.join(self.dir, "missing.sock"))
        out, _ = host.communicate(timeout=5)
        self.assertEqual((host.returncode, out), (0, b""))


if __name__ == "__main__":
    unittest.main()
