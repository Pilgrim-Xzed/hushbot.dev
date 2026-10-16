"""Browsers on a hush computer: the cookie bridge.

Each screen has a Chromium profile of its own (one profile cannot serve two X
displays), so a sign-in would stay on the screen that made it. Every Chromium
here loads the hush extension (desktop/extension, installed where Debian's
/etc/chromium.d/extensions loads extensions from), which reaches this server
through its native messaging host (cookie-host.py) and a unix socket in a
0700 directory (BridgeServer): each browser is then a Peer whose cookies the
server can read and write. CookieBridge brings all of them to one shared set
every couple of seconds, as cookies.py decides.

The same channel carries one report the other way: the extension says when
the page on screen is a human-verification check (a CAPTCHA, Turnstile or
managed challenge) and when it is gone, as a kind and a site origin only. A
Peer keeps the latest; control.py hands it to the bot's harness, which stops
and asks the owner. Nothing here reads or solves anything on the page.

The extension's active_origin query remains available for compatibility with
older control services. Current input handling does not gate actions by site.
An origin answer is returned once and dropped, never kept or logged.

The channel is also the bot's way to read a page as text and to load an
address without driving the browser from outside: page() asks the screen's
browser what its tab shows (page.js in the extension) and open() has it load
an address, in its tab or a new one. Both answers go to the caller only,
like an origin: never kept, never logged.

Nothing drives the browsers here: no DevTools connection, so sign-in pages
see an ordinary browser rather than an automated one (a DevTools pipe sets
navigator.webdriver, and Google refuses to sign such a browser in).

Stdlib only. Nothing here logs: cookies are credentials. Error messages are
fixed strings.
"""

import itertools
import json
import os
import re
import socket
import stat
import threading
import time

from cookies import from_extension, index_cookies, merge, remove_details, set_details, settle

# cookie-host.py carries its own copy of this path.
BRIDGE_SOCKET = "/tmp/hush-browser/bridge.sock"
CALL_TIMEOUT_SEC = 10
# An open waits in the browser for the page to load (8 s at most), then answers.
OPEN_TIMEOUT_SEC = 12
HELLO_TIMEOUT_SEC = 5
BRIDGE_INTERVAL_SEC = 2.0
# Chromium refuses a native message to an extension over 1 MiB.
MAX_BATCH_BYTES = 512 * 1024
# Chromium keeps a few thousand cookies of at most 4 KiB each.
MAX_LINE_BYTES = 64 * 1024 * 1024
MAX_HELLO_BYTES = 4 * 1024
CHALLENGE_KINDS = frozenset({"cloudflare", "hcaptcha", "recaptcha", "other"})
# A site origin: scheme, host and maybe a port, so never a path, query or title.
ORIGIN = re.compile(r"https?://[A-Za-z0-9.\-:\[\]]{1,260}")
# Compatibility queries for the active site stay bounded when a browser stalls.
ACTIVE_TIMEOUT_SEC = 0.5


class BrowserError(Exception):
    """A browser call that did not complete."""


class BrowserTimeout(BrowserError):
    """A browser took a call and did not answer in time: it may still be at it."""


def challenge_state(value):
    """A browser's challenge report in its one shape ({"kind", "origin"}), or
    None for no challenge and for anything that is not exactly that."""
    if not isinstance(value, dict):
        return None
    kind, origin = value.get("kind"), value.get("origin")
    if kind not in CHALLENGE_KINDS or not isinstance(origin, str) or not ORIGIN.fullmatch(origin):
        return None
    return {"kind": kind, "origin": origin}


def active_state(value):
    """A browser's answer to "active" in its one shape: (True, its origin, or
    None for a tab that shows no web page). Anything else is no answer:
    (False, None)."""
    if not isinstance(value, dict) or "origin" not in value:
        return False, None
    origin = value["origin"]
    if origin is None:
        return True, None
    if isinstance(origin, str) and ORIGIN.fullmatch(origin):
        return True, origin
    return False, None


class _Call:
    __slots__ = ("done", "result", "ok")

    def __init__(self):
        self.done = threading.Event()
        self.result = None
        self.ok = False


class Peer:
    """One browser's hush extension, through its native messaging host: calls
    go out as JSON lines with an id, answers come back with it."""

    _ids = itertools.count(1)

    def __init__(self, conn, screen):
        self.id = next(Peer._ids)  # connection order
        self.screen = screen
        # The human check this browser last reported on screen, or None.
        self.challenge = None
        self._conn = conn
        self._lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._calls = {}
        self._call_ids = itertools.count(1)
        self._alive = True

    @property
    def usable(self):
        return self._alive

    def start(self, reader):
        threading.Thread(target=self._read, args=(reader,), daemon=True).start()

    def call(self, op, cookies=None, args=None, timeout=CALL_TIMEOUT_SEC):
        """One extension operation; its result. `args`, a dict, travels as
        the message's "args" (page and open read it). Raises BrowserError when
        the browser refused it, went away, or did not answer in time."""
        call_id = next(self._call_ids)
        pending = _Call()
        with self._lock:
            if not self._alive:
                raise BrowserError("browser unavailable")
            self._calls[call_id] = pending
        try:
            message = {"id": call_id, "op": op}
            if cookies is not None:
                message["cookies"] = cookies
            if isinstance(args, dict):
                message["args"] = args
            line = json.dumps(message, separators=(",", ":")).encode("ascii") + b"\n"
            try:
                with self._write_lock:
                    self._conn.sendall(line)
            except OSError:
                self.close()
                raise BrowserError("browser is gone") from None
            if not pending.done.wait(timeout):
                raise BrowserTimeout("browser call timed out")
        finally:
            with self._lock:
                self._calls.pop(call_id, None)
        if not pending.ok:
            raise BrowserError("browser refused a call")
        return pending.result

    def close(self):
        with self._lock:
            self._alive = False
            calls = list(self._calls.values())
        for pending in calls:
            pending.done.set()
        try:
            self._conn.close()
        except OSError:
            pass

    def _read(self, reader):
        try:
            while True:
                line = reader.readline(MAX_LINE_BYTES + 1)
                if not line or len(line) > MAX_LINE_BYTES:
                    return
                self._deliver(line)
        except (OSError, ValueError):
            pass
        finally:
            self.close()

    def _deliver(self, line):
        try:
            message = json.loads(line)
        except ValueError:
            return
        if not isinstance(message, dict):
            return
        # The browser's own report, not an answer: the latest one stands.
        if message.get("event") == "challenge":
            self.challenge = challenge_state(message.get("challenge"))
            return
        if not isinstance(message.get("id"), int):
            return
        with self._lock:
            pending = self._calls.get(message["id"])
        if pending is None:
            return
        pending.ok = message.get("ok") is True
        pending.result = message.get("result")
        pending.done.set()


def read_cookies(peer, timeout=CALL_TIMEOUT_SEC):
    """A browser's cookies keyed for cookies.py, or None when it did not answer."""
    try:
        cookies = peer.call("getAll", timeout=timeout)
    except BrowserError:
        return None
    if not isinstance(cookies, list):
        return None
    return index_cookies(shaped for shaped in map(from_extension, cookies) if shaped is not None)


def batches(items):
    """Items in runs whose JSON stays well under a native message's limit."""
    batch, size = [], 0
    for item in items:
        length = len(json.dumps(item, separators=(",", ":")))
        if batch and size + length > MAX_BATCH_BYTES:
            yield batch
            batch, size = [], 0
        batch.append(item)
        size += length + 1
    if batch:
        yield batch


def apply_plan(peer, plan):
    """Brings one browser to the shared set. A cookie the browser will not take
    fails alone; settle() records what it really holds."""
    for op, items in (
        ("set", [set_details(cookie) for cookie in plan.set]),
        ("remove", [remove_details(cookie) for cookie in plan.delete]),
    ):
        for batch in batches(items):
            peer.call(op, batch)


class CookieBridge:
    """Keeps the machine's browsers on one set of cookies (cookies.py), so a
    sign-in on any screen reaches every screen. A browser that stops answering
    simply drops out until it answers again."""

    def __init__(self, peers, interval=BRIDGE_INTERVAL_SEC, clock=time.time):
        self._peers_of = peers  # () -> the machine's connected Peers
        self._interval = interval
        self._clock = clock
        self._lock = threading.Lock()
        self._shared = {}
        self._tombstones = {}
        self._peers = {}

    def start(self):
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while True:
            started = time.monotonic()
            try:
                self.tick()
            except Exception:
                # One bad tick must not end the bridge; nothing is logged.
                pass
            time.sleep(max(0.5, self._interval - (time.monotonic() - started)))

    def tick(self):
        with self._lock:
            peers = sorted((peer for peer in self._peers_of() if peer.usable), key=lambda p: p.id)
            live = {peer.id for peer in peers}
            self._peers = {key: state for key, state in self._peers.items() if key in live}
            self._sync(peers)

    def clear(self):
        """Forgets the shared set, its tombstones and what each browser was
        last seen holding: the machine's sign-out. A browser that answers
        next joins as a new one; dead peers are pruned by tick."""
        with self._lock:
            self._shared, self._tombstones, self._peers = {}, {}, {}

    def join(self, peer):
        """Brings a browser that just connected to the shared set at once, and
        has it reload the pages it opened before it had the machine's
        sign-ins. False when it never answered."""
        with self._lock:
            seeded = self._sync([peer]).get(peer.id)
        if seeded is None:
            return False
        if seeded:
            try:
                peer.call("seeded")
            except BrowserError:
                pass
        return True

    def _sync(self, peers):
        """One merge over the browsers that answer; for each, whether it was
        given cookies it lacked."""
        snapshots, by_id = [], {}
        for peer in peers:
            cookies = read_cookies(peer)
            if cookies is not None:
                snapshots.append((peer.id, cookies))
                by_id[peer.id] = peer
        if not snapshots:
            return {}
        shared, tombstones, plans = merge(
            self._shared, self._tombstones, self._peers, snapshots, self._clock()
        )
        self._shared, self._tombstones = shared, tombstones
        given = {}
        for peer_id, snapshot in snapshots:
            plan = plans[peer_id]
            state = self._peers.get(peer_id)
            after = snapshot
            given[peer_id] = bool(plan.set)
            if plan.set or plan.delete:
                peer = by_id[peer_id]
                try:
                    apply_plan(peer, plan)
                except BrowserError:
                    pass
                after = read_cookies(peer)
                if after is None:
                    # Outcome unknown: forget it. Next time it joins as new and
                    # contributes only what the shared set lacks.
                    self._peers.pop(peer_id, None)
                    continue
            self._peers[peer_id] = settle(
                snapshot, plan, after, shared, state.refused if state is not None else {}
            )
        return given


def _private_dir(path):
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise PermissionError("bridge directory is not ours")
    os.chmod(path, 0o700)


class BridgeServer:
    """The bridge socket: each connection is one browser's native messaging
    host, which first sends {"hello": true, "screen": id or null}. It sits in a
    0700 directory under /tmp, so only this uid reaches it."""

    def __init__(self, path, on_join):
        self._path = path
        self._on_join = on_join  # (Peer) -> None, called on its own thread
        self._lock = threading.Lock()
        self._peers = []

    def peers(self):
        with self._lock:
            self._peers = [peer for peer in self._peers if peer.usable]
            return list(self._peers)

    def _speaker(self, screen):
        """The newest browser of a screen, which speaks for it, so one that was
        replaced but not yet reaped cannot keep a stale answer alive."""
        for peer in reversed(self.peers()):
            if peer.screen == screen:
                return peer
        return None

    def challenge(self, screen):
        """The human check the browser on a screen reports, or None."""
        peer = self._speaker(screen)
        if peer is None or peer.challenge is None:
            return None
        return dict(peer.challenge)

    def active_origin(self, screen):
        """The site of the tab on a screen, asked of its browser now:
        (answered, origin or None). A screen without a browser, a browser that
        does not answer in time, and a malformed answer are all (False, None).
        The origin is returned only: never stored and never logged."""
        peer = self._speaker(screen)
        if peer is None:
            return False, None
        try:
            value = peer.call("active", timeout=ACTIVE_TIMEOUT_SEC)
        except BrowserError:
            return False, None
        return active_state(value)

    def page(self, screen, args):
        """What the tab on a screen shows as text, asked of its browser now:
        the extension's answer, {"page": ...} (control.py shapes it). Raises
        BrowserError for a screen without a browser and for one that refuses
        or does not answer in time. The answer is returned only: never
        stored and never logged."""
        peer = self._speaker(screen)
        if peer is None:
            raise BrowserError("no browser")
        return peer.call("page", args=args, timeout=CALL_TIMEOUT_SEC)

    def open(self, screen, url, new_tab):
        """Has the browser on a screen load an address, in its tab or a new
        one (the extension decides: a new tab when asked, when the tab on
        screen is a human check, or when no web page is on screen); its
        answer, {"tabId", "url", "loaded"}. Raises BrowserError as page()
        does. control.py validates the address; here it is passed on only,
        never stored and never logged."""
        peer = self._speaker(screen)
        if peer is None:
            raise BrowserError("no browser")
        return peer.call("open", args={"url": url, "newTab": bool(new_tab)}, timeout=OPEN_TIMEOUT_SEC)

    def start(self):
        """False, with nothing listening, when the directory is not safely ours;
        browsers then work alone, each with its own sign-ins."""
        try:
            _private_dir(os.path.dirname(self._path))
            try:
                os.unlink(self._path)
            except FileNotFoundError:
                pass
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                server.bind(self._path)
                server.listen(16)
            except OSError:
                server.close()
                raise
        except OSError:
            return False
        threading.Thread(target=self._accept, args=(server,), daemon=True).start()
        return True

    def _accept(self, server):
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                time.sleep(0.1)
                continue
            threading.Thread(target=self._admit, args=(conn,), daemon=True).start()

    def _admit(self, conn):
        try:
            conn.settimeout(HELLO_TIMEOUT_SEC)
            reader = conn.makefile("rb")
            hello = json.loads(reader.readline(MAX_HELLO_BYTES))
            if not isinstance(hello, dict) or hello.get("hello") is not True:
                raise ValueError("not a browser")
            screen = hello.get("screen")
            conn.settimeout(None)
        except (OSError, ValueError):
            conn.close()
            return
        peer = Peer(conn, screen if isinstance(screen, str) else None)
        peer.start(reader)
        with self._lock:
            self._peers.append(peer)
        try:
            self._on_join(peer)
        except Exception:
            pass
