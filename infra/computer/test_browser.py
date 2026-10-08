"""Tests for the cookie bridge (browser.py) and the extension's native messaging
host (cookie-host.py), against fake extensions that connect over the real
socket and keep a cookie jar the way chrome.cookies does. Stdlib only, offline:

    python3 -m unittest discover -s infra/computer -p 'test_*.py'
"""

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
from urllib.parse import urlsplit

from browser import MAX_BATCH_BYTES, BridgeServer, BrowserError, CookieBridge

HERE = os.path.dirname(os.path.abspath(__file__))
LATER = time.time() + 86_400


class FakeExtension:
    """One browser's hush extension behind its native host: a chrome.cookies
    jar answering the bridge's calls. set without a domain stores a host-only
    cookie for the URL's host; remove deletes by URL host and name."""

    def __init__(self, path, screen=None, hello=True):
        self.jar = {}
        self.ops = []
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
                result = self._answer(op, message.get("cookies") or [])
                reply = {"id": message["id"], "ok": True, "result": result}
                self.conn.sendall(json.dumps(reply).encode() + b"\n")
        except (OSError, ValueError):
            pass

    def _answer(self, op, items):
        with self.lock:
            if op == "getAll":
                return list(self.jar.values())
            if op == "set":
                return [self._set(details) for details in items]
            if op == "remove":
                return [self._remove(details) for details in items]
            if op == "seeded":
                return None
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
