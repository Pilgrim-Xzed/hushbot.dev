#!/usr/bin/env python3
"""Token-auth control server for a hush computer.

Stdlib plus Pillow for screen capture. Every request must carry the bearer
token, except GET /healthz: platform liveness probes (Docker healthchecks)
cannot carry it, and the route reveals only liveness. Bodies and the token are
never written to stdout/stderr. Prints exactly one startup line.

A machine has screens: X displays with the same desktop. The default screen
(display :1) starts with this server and serves every request that names no
screen. On a machine bots share, each bot drives a named screen ("screen" in
the body of /v1/shell, /v1/observe and /v1/act; ?screen= on /v1/stream),
started on first use. Input and capture are per screen; the home (files, the
shell's credentials) and browser sign-ins (browser.py) belong to the machine.

A screen's browser also reports when the page on it is a human-verification
check (browser.py): /v1/observe carries it as "challenge" and GET
/v1/challenge?screen= answers it alone, so the bot's harness stops and hands
the desktop to the owner. Nothing here attempts or waits out such a page.

The same browser is the bot's text channel (no DevTools: browser.py). POST
/v1/page answers what the tab on a screen shows as text, loading an address
first when the body names one, and the "open" action of /v1/act loads one.
Page text and addresses pass through to the caller only; neither reaches a
log, an error message or any store here.

Bots can operate every site on their computer, including the owner's signed-in
sessions. The legacy "unattended" flag on /v1/act and /v1/shell remains accepted,
but does not restrict sites or remove the shell's display. Human-verification
checks still wait for the owner, whose takeover is marked with holder:"owner".

With egress on (egress.py), every screen's browser reaches the internet only
through hush's egress proxy: from its static address, or, for a screen whose
owner allowed it, relayed from the owner's Mac.
"""

import base64
import hmac
import io
import json
import os
import queue
import secrets
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image, ImageChops, ImageGrab

from browser import (
    BRIDGE_SOCKET,
    OPEN_TIMEOUT_SEC,
    BridgeServer,
    BrowserError,
    BrowserTimeout,
    CookieBridge,
)
from egress import Egress, EgressError, parse_config, parse_route

TOKEN = os.environ.pop("HUSH_CONTROL_TOKEN", "")
if not TOKEN:
    print("HUSH_CONTROL_TOKEN is not set", file=sys.stderr)
    sys.exit(1)
TOKEN_BYTES = TOKEN.encode("utf-8")

# Popping the token above keeps it out of child environments (desktops,
# browsers, bot shells, xdotool, capture) as hygiene only: the token protects
# the host-side loopback port, and the environment this server started with
# (/proc/<pid>/environ) still exposes it to every uid-1000 process in the
# container, so nothing may depend on in-container secrecy. A stray
# HUSH_SCREEN goes too: a named screen's processes get theirs from their
# screen, and the default screen's carry none.
os.environ.pop("HUSH_SCREEN", None)
# HUSH_EGRESS=1 turns egress (egress.py) on from boot; no child needs it.
EGRESS_AT_BOOT = os.environ.pop("HUSH_EGRESS", None) == "1"


BASE_ENV = dict(os.environ)

HOME = "/home/hush"
DESKTOP = "/opt/hush/desktop"
DEFAULT_DISPLAY = 1
# Named screens take displays :2 to :21; start.sh clears their stale locks.
MAX_SCREENS = 20
# With every display taken, a new screen takes over the display of the least
# recently used screen no request has touched for this long. A request in
# flight (a shell, an input batch, an open stream) always keeps its screen;
# the window covers the gaps between requests: a live viewer polls frames
# every fraction of a second and reconnects within seconds, and a bot's next
# step follows its model's reply, usually seconds away. A minute clears both
# with margin, yet a bot that finds every display taken gets one about a
# minute after another bot goes quiet.
SCREEN_IDLE_SEC = 60
# 16:10 like the app's screen panel, at 1.5x (144 dpi): UI text stays crisp
# both when the frame is scaled down and when the full view blows it up.
SCREEN_GEOMETRY = "1920x1200x24"
SCREEN_DPI = "144"
DISPLAY_READY_TIMEOUT_SEC = 10
# picom must own the screen before tint2 starts, or the dock falls back to
# fake transparency.
COMPOSITOR_SETTLE_SEC = 0.4
DESKTOP_COMMAND_TIMEOUT_SEC = 10
MAX_BODY_BYTES = 4 * 1024 * 1024  # fs/write carries file content
MAX_SHELL_TIMEOUT_MS = 120_000
DEFAULT_SHELL_TIMEOUT_MS = 30_000
SHELL_CAPTURE_BYTES = 200 * 1024
MAX_READ_BYTES = 1024 * 1024
MAX_WRITE_BYTES = 1024 * 1024
MAX_ACTIONS = 50
MAX_TEXT_LEN = 4_000
MAX_KEYS_LEN = 64
MAX_PATH_LEN = 4_096
MAX_COORD = 4_096
MAX_OBSERVE_WIDTH = 8_192
ACTION_TIMEOUT_SEC = 10
# An address the bot opens: a browser's own limit is longer, a bot's need is not.
MAX_URL_LEN = 2_048
# One /v1/page answer carries at most this much of a page's text (page.js
# bounds it the same); the default leaves room for the model's reply.
MAX_PAGE_TEXT = 20_000
DEFAULT_PAGE_TEXT = 12_000
MAX_PAGE_LINKS = 120
# A page's title and a link's words are a line each (page.js cuts them the
# same); an address past MAX_URL_LEN is no address the bot could open.
MAX_PAGE_TITLE = 300
MAX_LINK_TEXT = 80
# A page read that had to start a screen's first browser waits this long for
# that browser's extension to connect before it asks.
BROWSER_START_TIMEOUT_SEC = 10
# That browser connects before its first page has committed or drawn: the
# read is asked again for this long, until the page shows text.
PAGE_LOAD_WAIT_SEC = 8
PAGE_LOAD_POLL_SEC = 0.25
# An active desktop gets a frame budget of ~42ms. Unchanged screens still
# send only keepalives; each viewer keeps at most one waiting encoded frame.
STREAM_FPS = 24
STREAM_KEEPALIVE_SEC = 2.0
STREAM_JPEG_QUALITY = 80
# Full chroma: a desktop is text and hairlines, the colour edges that the
# encoder's default 4:2:0 smears into fringes, for a tenth more bytes.
STREAM_JPEG_SUBSAMPLING = 0
# The bot's screenshot: a JPEG at this quality reads the same to a model as
# the PNG and is a third the bytes in a tenth the time; PNG stays for the
# owner (shared screenshots, /screen.png), at the fastest compression level,
# since the bytes hardly differ and the time does.
OBSERVE_JPEG_QUALITY = 90
OBSERVE_PNG_LEVEL = 1
# A screenshot right after input shows a half-drawn page and costs the model
# a whole turn: on request, the grab waits until two reads agree, this long
# at most, re-reading at this tick.
OBSERVE_SETTLE_MAX_MS = 1_000
# About one and a half of Chromium's 60 Hz paints: a page still drawing
# differs between two reads this far apart.
OBSERVE_SETTLE_TICK_SEC = 0.025
# Keep text entry responsive; human verification is handled by the owner.
INPUT_KEY_DELAY_MS = 1
INPUT_SCROLL_DELAY_MS = 1
# Live frames are scaled to this width: half the bytes of the full 1920 screen,
# so a busy screen does not fill a slow link and queue frames behind it. Each
# part names the screen's own size (X-Screen-Size), which pointer input maps
# to; observe stays full size for the bot.
STREAM_MAX_WIDTH = 1440
STREAM_BOUNDARY = b"hushframe"
# /v1/frame tiers; the last is the screen's own width, for a view wider than
# 1440 device pixels (the expanded pane on a retina display).
FRAME_WIDTHS = (640, 960, 1440, 1920)
FRAME_CACHE_REVISIONS = 3
# Three 1920x1200 revisions at four bytes a pixel. Revisions of the screen as
# it is now share one raw grab (6.9 MB at most per screen, outside this
# budget), which an unchanged screen matches before any resize.
FRAME_CACHE_BYTES = 36 * 1024 * 1024
FRAME_CACHE_TTL_SEC = 10
# A viewer may ask /v1/frame to hold until the screen changes, this long at
# most (Handler.timeout is 30 s). Input on the screen ends the hold at once;
# between inputs the screen is re-read at a tick that slows the longer it
# has been since input: a page loading after a click is caught quickly, a
# quiet desktop (a blinking caret included) costs a few grabs a second.
FRAME_WAIT_MAX_MS = 10_000
FRAME_WAIT_HEADER = "X-Hush-Frame-Wait"
FRAME_WAITED_HEADER = "X-Hush-Frame-Waited"
FRAME_WAIT_TICKS_SEC = ((1.0, 1 / 24), (10.0, 1 / 8), (None, 1 / 4))
# Held requests per screen: one per open view is the norm. Past this, a
# request answers at once without the waited header, and its viewer backs
# off as from an image without holds.
MAX_FRAME_HOLDS = 4
# Lossless encoding is useful for cursors and small text changes, but trying
# PNG on a large browser/video region can cost more than the frame budget.
FRAME_PNG_MAX_PIXELS = 16_384
FRAME_REVISION = re.compile(r"[A-Za-z0-9_-]{1,80}")
# While this exists, every Chromium started on a screen goes through egress,
# whatever started it (desktop/etc/chromium.d/90-hush repeats the path). Bots'
# shells share this uid and could remove it, so it sits where `rm -rf /tmp/*`
# does not reach, and a watchdog puts it back.
EGRESS_FLAG = "/tmp/.hush-egress/on"
EGRESS_FLAG_CHECK_SEC = 2.0
EGRESS_ROUTE_KEYS = frozenset({"screen", "username", "password"})
# Routes are keyed by screen, not display: one for each of the owner's bots
# and task sessions, (20 bots + the assistant) x (1 + 20 sessions) = 441 at
# most. The API never sends more (computer-control-client.ts).
MAX_EGRESS_ROUTES = 512
# On SIGTERM: browsers close first (writing their profiles), then desktops.
BROWSER_STOP_GRACE_SEC = 2.0
DESKTOP_STOP_GRACE_SEC = 1.0

# Bot ids are UUIDs; the rule also keeps an id safe as a profile directory name
# (desktop/etc/chromium.d/90-hush repeats it).
SCREEN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
# xdotool key chords: whitespace-separated, each chord keysym names joined by
# "+" (e.g. "Return", "ctrl+l", "alt+Tab", "ctrl+shift+t Page_Down").
KEY_CHORD = re.compile(r"^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$")
BUTTONS = {"left": "1", "middle": "2", "right": "3"}
SCROLL_BUTTONS = {"up": "4", "down": "5"}
# Off every PATH (Dockerfile), so a bot's shell never finds it by name; only
# this server drives the screens with it.
XDOTOOL = "/opt/hush/libexec/xdotool"

# The default screen's Chromium profile and, as `-screens/<id>`, every named
# screen's: the owner's sessions (cookie databases under
# --password-store=basic), which no file route reads, writes or lists. A guard
# against a bot's mistake, not a boundary: the shell shares the uid (README).
PROFILE_DIR = HOME + "/.config/chromium"
# What a sign-out removes, relative to the home: the default screen's profile,
# every named screen's (90-hush puts one under chromium-screens/<id>) and
# Chromium's cache. Whole profiles, not cookie databases: localStorage and
# IndexedDB keep many sites signed in, and the layout varies by version.
BROWSER_PROFILE_DIRS = (".config/chromium", ".config/chromium-screens", ".cache/chromium")
# A restart and a sign-out act on the whole machine; they never overlap.
MAINTENANCE = threading.Lock()


class RequestError(Exception):
    """Invalid client input; message is safe (never echoes request content)."""


class Challenge(Exception):
    """The screen's browser reports a human check: a bot's input waits for the
    owner; `performed` inputs of its batch ran first. Carries the report as
    the browser gave it (kind and origin), nothing else."""

    def __init__(self, challenge, performed):
        super().__init__("challenge")
        self.challenge = challenge
        self.performed = performed


class NoFreeScreen(Exception):
    """Every named screen is in use."""


class ScreenError(Exception):
    """A screen's desktop did not come up; message is fixed."""


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


KEYSYM_MODIFIERS = {"ctrl", "alt", "shift", "super", "meta"}
KEYSYM_NAMED = {
    "Return", "BackSpace", "Tab", "Escape", "Up", "Down", "Left", "Right",
    "Delete", "Home", "End", "Page_Up", "Page_Down", "Insert", "space",
    "minus", "equal", "plus", "slash", "backslash", "period", "comma",
    "semicolon", "apostrophe", "grave", "bracketleft", "bracketright",
    "Menu", "Print",
}
KEYSYM_NAMED.update(f"F{n}" for n in range(1, 13))


def _keysym_allowed(token):
    if token in KEYSYM_MODIFIERS or token in KEYSYM_NAMED:
        return True
    return len(token) == 1 and token.isalnum()


# Conservative batch bound: at least 12ms per character leaves room for a
# busy desktop, and must also cover the configured injection delay.
MAX_BATCH_SECONDS = 60


def _batch_seconds(actions):
    total = 0.0
    for action in actions:
        if not isinstance(action, dict):
            continue
        kind = action.get("type")
        if kind == "type":
            text = action.get("text")
            total += 0.2 + (len(text) if isinstance(text, str) else 0) * max(0.012, INPUT_KEY_DELAY_MS / 1000)
        elif kind == "wait":
            ms = action.get("ms")
            total += (ms if _is_int(ms) else 0) / 1000
        elif kind == "open":
            total += OPEN_TIMEOUT_SEC
        else:
            total += 0.2
    return total


def _coord(action, field):
    value = action.get(field)
    if not _is_int(value):
        raise RequestError(f"invalid {field}")
    return str(max(0, min(value, MAX_COORD)))


# Long-lived children (the desktops' programs) by pid until reaped. Each has a
# thread blocked in its wait, so none lingers as a zombie (tini reaps only
# orphans).
CHILDREN = {}


def track(pid, wait):
    CHILDREN[pid] = True

    def reap():
        try:
            wait()
        except Exception:
            pass
        CHILDREN.pop(pid, None)

    threading.Thread(target=reap, daemon=True).start()


def _signal_group(pid, sig):
    try:
        os.killpg(pid, sig)
    except OSError:
        pass


def _browser_pids():
    """Every Chromium process on the machine, however it was started."""
    pids = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/comm", encoding="utf-8") as handle:
                if handle.read().strip() == "chromium":
                    pids.append(int(entry))
        except OSError:
            pass
    return pids


def _screen_browser_pids(screen_id):
    """The Chromium processes of a named screen: they carry its HUSH_SCREEN,
    which picks their profile (90-hush)."""
    marker = b"HUSH_SCREEN=" + screen_id.encode("ascii")
    pids = []
    for pid in _browser_pids():
        try:
            with open(f"/proc/{pid}/environ", "rb") as handle:
                if marker in handle.read().split(b"\0"):
                    pids.append(pid)
        except OSError:
            pass
    return pids


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def _stop_browsers(pids):
    """Ask browsers to quit and wait (bounded) while they write their profiles."""
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    deadline = time.monotonic() + BROWSER_STOP_GRACE_SEC
    while time.monotonic() < deadline and any(_alive(pid) for pid in pids):
        time.sleep(0.05)


def _quit_browsers(pids):
    """Ask browsers to quit (profiles written), then kill whatever outlasts
    the grace, so none keeps running."""
    _stop_browsers(pids)
    for pid in pids:
        if _alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass


def _await_children(pids, grace):
    """Whether every one of these children is reaped within grace seconds."""
    deadline = time.monotonic() + grace
    while any(pid in CHILDREN for pid in pids):
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.05)
    return True


def _clear_display(number):
    """What an X server killed outright leaves on its display; start.sh
    clears the same at boot."""
    for path in (f"/tmp/.X{number}-lock", f"/tmp/.X11-unix/X{number}"):
        try:
            os.remove(path)
        except OSError:
            pass


def stop_children():
    """Browsers first, so they write their profiles (sign-ins included) while
    their display still exists; then the desktops. Bounded, so `docker stop`
    stays fast."""
    _stop_browsers(_browser_pids())
    desktops = list(CHILDREN)
    for pid in desktops:
        _signal_group(pid, signal.SIGTERM)
    deadline = time.monotonic() + DESKTOP_STOP_GRACE_SEC
    while time.monotonic() < deadline and any(pid in CHILDREN for pid in desktops):
        time.sleep(0.05)


class Screen:
    """One X display with the hush desktop (wallpaper, openbox, picom, tint2).
    Every process on it, the desktop's and the bot's shells alike, runs with
    its DISPLAY; a named screen's also carry HUSH_SCREEN, which picks its
    Chromium profile (90-hush), so a browser started there opens there."""

    def __init__(self, screen_id, number, replaces=None):
        self.id = screen_id
        self.number = number
        self.display = f":{number}"
        self.env = {**BASE_ENV, "DISPLAY": self.display}
        if screen_id is not None:
            self.env["HUSH_SCREEN"] = screen_id
        # Serialize input so concurrent /v1/act requests on this screen cannot
        # interleave; other screens' input runs in parallel.
        self.input_lock = threading.Lock()
        self.broadcast = ScreenBroadcast(self.display)
        self.frames = ScreenFrames(self.display)
        self._start_lock = threading.Lock()
        self._xvfb = None
        self._procs = []
        # The retired screen whose display this one takes over (Screens).
        self._replaces = replaces
        # Requests using this screen now, and when one last did; Screens keeps
        # both under its lock.
        self.leases = 0
        self.last_used = 0.0
        # Taken down by a restart: never starts again, so no request that got
        # it just before holds a display Screens has since handed out.
        self.retired = False

    def log_path(self, program):
        suffix = "" if self.id is None else f"-{self.number}"
        return f"/tmp/hush-{program}{suffix}.log"

    def ensure_started(self):
        """Bring the desktop up unless its display is running. Concurrent
        callers wait for one start; a display that died starts again."""
        with self._start_lock:
            if self.retired:
                raise ScreenError("screen retired")
            if self._xvfb is not None and self._xvfb.returncode is None:
                return
            if self._replaces is not None:
                # The display is free only once its previous screen is down.
                self._replaces.retire()
                self._replaces = None
            self._stop()
            try:
                self._start()
            except BaseException:
                self._stop()
                raise

    def retire(self):
        """Take this screen down for good, freeing its display for another:
        its browsers first, so they write their profiles (which stay on disk,
        so the screen comes back with its sign-ins), then its desktop."""
        with self._start_lock:
            # First: until the next screen starts here, nothing on this display
            # browses, so no browser of this one ever takes the next one's route.
            EGRESS.unbind(self.number)
            if self.id is not None:
                _stop_browsers(_screen_browser_pids(self.id))
            pids = [proc.pid for proc in self._procs if proc.returncode is None]
            self._stop()
            if not _await_children(pids, DESKTOP_STOP_GRACE_SEC):
                for pid in pids:
                    if pid in CHILDREN:
                        _signal_group(pid, signal.SIGKILL)
                if not _await_children(pids, DESKTOP_STOP_GRACE_SEC):
                    # Never unlink a live X server's lock; the next start on
                    # this display fails visibly instead.
                    return
            _clear_display(self.number)

    def _start(self):
        if self.id is not None:
            # A browser still on this screen's profile from its previous
            # desktop (retired, or its display died) would take every launch.
            _stop_browsers(_screen_browser_pids(self.id))
        # This display's browsers are this screen's now, and take its route.
        EGRESS.bind(self.number, self.id)
        self._xvfb = self._spawn(
            "xvfb",
            [
                "Xvfb", self.display, "-screen", "0", SCREEN_GEOMETRY,
                "-dpi", SCREEN_DPI, "-ac", "-noreset",
            ],
        )
        if not self._wait_ready():
            raise ScreenError("Xvfb failed to start")
        # Resources first: Xft.dpi must be on the root before any toolkit starts.
        self._run(["xrdb", "-merge", f"{DESKTOP}/Xresources"])
        self._run(["feh", "--no-fehbg", "--bg-fill", f"{DESKTOP}/wallpaper.png"])
        self._spawn("openbox", ["openbox", "--config-file", f"{DESKTOP}/openbox/rc.xml"])
        self._spawn("picom", ["picom", "--config", f"{DESKTOP}/picom.conf"])
        time.sleep(COMPOSITOR_SETTLE_SEC)
        self._spawn("tint2", ["tint2", "-c", f"{DESKTOP}/tint2rc"])

    def _wait_ready(self):
        deadline = time.monotonic() + DISPLAY_READY_TIMEOUT_SEC
        while time.monotonic() < deadline:
            if self._xvfb.returncode is not None:
                return False
            try:
                probe = subprocess.run(
                    [XDOTOOL, "getdisplaygeometry"], env=self.env, capture_output=True, timeout=5
                )
                if probe.returncode == 0:
                    return True
            except (OSError, subprocess.TimeoutExpired):
                pass
            time.sleep(0.1)
        return False

    def open_browser(self, url):
        """Starts a browser on this screen at an address, as the dock's
        Browser entry starts one (desktop/apps/browser.desktop): Debian's
        chromium wrapper on this display, with this screen's profile and the
        extension (90-hush), so the browser joins the bridge as this screen's.
        Chromium's process singleton hands the address to a browser already
        on this profile. Its output is dropped: no address reaches a log."""
        self._spawn("chromium", ["chromium", url], log=False)

    def _spawn(self, program, argv, log=True):
        with open(self.log_path(program) if log else os.devnull, "wb") as out:
            proc = subprocess.Popen(
                argv,
                cwd=HOME,
                env=self.env,
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=out,
                start_new_session=True,
            )
        track(proc.pid, proc.wait)
        self._procs.append(proc)
        return proc

    def _run(self, argv):
        try:
            subprocess.run(
                argv,
                cwd=HOME,
                env=self.env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=DESKTOP_COMMAND_TIMEOUT_SEC,
            )
        except (OSError, subprocess.TimeoutExpired):
            pass

    def _stop(self):
        self.frames.reset()
        for proc in reversed(self._procs):
            if proc.returncode is None:
                _signal_group(proc.pid, signal.SIGTERM)
        self._procs = []
        self._xvfb = None


class Screens:
    """The default screen and up to MAX_SCREENS named ones. A named screen is
    leased to each request that gets it until that request ends (Handler
    releases it), and only a screen with no lease, idle for SCREEN_IDLE_SEC,
    can give up its display to a new screen."""

    def __init__(self, clock=time.monotonic):
        self.default = Screen(None, DEFAULT_DISPLAY)
        self._named = {}
        self._lock = threading.Lock()
        self._clock = clock
        # The named screens the current request thread has leased.
        self._held = threading.local()
        # Display numbers whose screens are going down (restart).
        self._retiring = set()

    def get(self, screen_id):
        """The screen a request names, started on first use."""
        if screen_id is None:
            screen = self.default
        else:
            with self._lock:
                screen = self._named.get(screen_id) or self._add(screen_id)
                screen.leases += 1
                screen.last_used = self._clock()
            held = getattr(self._held, "screens", None)
            if held is None:
                held = self._held.screens = []
            held.append(screen)
        screen.ensure_started()
        return screen

    def release(self):
        """End the current request's leases; its screens were used just now."""
        held = getattr(self._held, "screens", None)
        if not held:
            return
        self._held.screens = []
        with self._lock:
            now = self._clock()
            for screen in held:
                screen.leases -= 1
                screen.last_used = now

    def _add(self, screen_id):
        """A new screen on a free display; with none free, on the display of
        the least recently used idle screen, which it retires before it
        starts. Called under the lock."""
        # Never a display whose X server is still being stopped.
        taken = {screen.number for screen in self._named.values()} | self._retiring
        numbers = range(DEFAULT_DISPLAY + 1, DEFAULT_DISPLAY + 1 + MAX_SCREENS)
        number = next((n for n in numbers if n not in taken), None)
        retired = None
        if number is None:
            now = self._clock()
            idle = [
                screen for screen in self._named.values()
                if screen.leases == 0 and now - screen.last_used >= SCREEN_IDLE_SEC
            ]
            if not idle:
                raise NoFreeScreen()
            retired = min(idle, key=lambda screen: screen.last_used)
            del self._named[retired.id]
            number = retired.number
        screen = Screen(screen_id, number, replaces=retired)
        self._named[screen_id] = screen
        return screen

    def find(self, screen_id):
        """An existing screen; never creates or starts one."""
        if screen_id is None:
            return self.default
        with self._lock:
            return self._named.get(screen_id)

    def all(self):
        with self._lock:
            return [self.default, *self._named.values()]

    def restart(self):
        """Every desktop down and the default one back: browsers quit first
        (profiles written), every named screen retires, in parallel, then the
        default screen restarts. Named screens come back on their next
        request, on a display that is free by then (_retiring). The lock is
        held only for the swaps, never through a retire, so requests on
        other screens and new screens never wait on one."""
        with self._lock:
            named, self._named = list(self._named.values()), {}
            self._retiring.update(screen.number for screen in named)
        _quit_browsers(_browser_pids())
        threads = [threading.Thread(target=self._retire_one, args=(screen,)) for screen in named]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.default.retire()
        self.default.ensure_started()

    def _retire_one(self, screen):
        screen.retired = True
        try:
            screen.retire()
        finally:
            with self._lock:
                self._retiring.discard(screen.number)


def parse_screen_id(value):
    """A request's screen: None for the default screen, else a valid id."""
    if value is None:
        return None
    if not isinstance(value, str) or not SCREEN_ID.fullmatch(value):
        raise RequestError("invalid screen")
    return value


def screen_for(body):
    return SCREENS.get(parse_screen_id(body.get("screen")))


def stream_screen_id(query):
    """The screen of GET /v1/stream?screen=<id>; no screen parameter is the
    default screen."""
    try:
        params = urllib.parse.parse_qs(query, keep_blank_values=True, max_num_fields=8)
    except ValueError:
        raise RequestError("invalid query") from None
    values = params.get("screen")
    if values is None:
        return None
    if len(values) != 1:
        raise RequestError("invalid screen")
    return parse_screen_id(values[0])


def frame_request(query):
    """Strict, bounded query values; never interpret a revision as content or a path."""
    try:
        params = urllib.parse.parse_qs(query, keep_blank_values=True, max_num_fields=3)
    except ValueError:
        raise RequestError("invalid query") from None
    if set(params) - {"screen", "after", "maxWidth"} or any(len(value) != 1 for value in params.values()):
        raise RequestError("invalid query")
    screen = parse_screen_id(params["screen"][0]) if "screen" in params else None
    after = params["after"][0] if "after" in params else None
    if after is not None and not FRAME_REVISION.fullmatch(after):
        raise RequestError("invalid revision")
    width = STREAM_MAX_WIDTH
    if "maxWidth" in params:
        value = params["maxWidth"][0]
        if not re.fullmatch(r"[0-9]{1,8}", value):
            raise RequestError("invalid maxWidth")
        width = int(value)
    width = next((size for size in FRAME_WIDTHS if size >= width), FRAME_WIDTHS[-1])
    return screen, after, width


def frame_wait(value):
    """The hold a /v1/frame request asks for, in seconds: None without the
    header (a client from before holds), else a bounded number of ms."""
    if value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,6}", value):
        raise RequestError("invalid wait")
    wait_ms = int(value)
    if wait_ms > FRAME_WAIT_MAX_MS:
        raise RequestError("invalid wait")
    return wait_ms / 1000


def _xdotool(argv, env, timeout=ACTION_TIMEOUT_SEC):
    result = subprocess.run([XDOTOOL, *argv], env=env, capture_output=True, timeout=timeout)
    if result.returncode:
        raise RuntimeError("xdotool failed")


def parse_url(value):
    """An address the bot may open: http(s), bounded, with no whitespace or
    control character anywhere. The message never echoes it."""
    if (
        not isinstance(value, str)
        or len(value) > MAX_URL_LEN
        or not value.startswith(("http://", "https://"))
        or not value.partition("://")[2]
        or any(ch.isspace() or not ch.isprintable() for ch in value)
    ):
        raise RequestError("invalid url")
    return value


def open_page(screen, url, new_tab):
    """Loads an address on a screen: through its browser's extension, which
    picks the tab (browser.py open), or, when no browser on the screen
    answers (none yet, or one from before the op), by starting one at the
    address as the dock does. True when the extension did it; False when a
    browser was started, which the caller may wait for. An extension that
    took the call but did not answer in time is still loading the address:
    a second browser would load it twice."""
    try:
        BRIDGE_SERVER.open(screen.id, url, new_tab)
    except BrowserTimeout:
        return True
    except BrowserError:
        screen.open_browser(url)
        return False
    return True


def await_browser(screen_id, timeout=None):
    """Whether a browser speaks for the screen within timeout seconds
    (BROWSER_START_TIMEOUT_SEC by default), polling the bridge for the one a
    fallback open just started."""
    deadline = time.monotonic() + (BROWSER_START_TIMEOUT_SEC if timeout is None else timeout)
    while True:
        if any(peer.screen == screen_id for peer in BRIDGE_SERVER.peers()):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)


def run_action(action, env, screen=None):
    """Validate one hush ComputerAction strictly, then inject it via xdotool;
    "open" goes to the screen's browser instead (open_page), so it needs the
    screen itself."""
    if not isinstance(action, dict):
        raise RequestError("invalid action")
    kind = action.get("type")
    if kind == "click":
        x, y = _coord(action, "x"), _coord(action, "y")
        button = action.get("button", "left")
        double = action.get("double", False)
        if button not in BUTTONS or not isinstance(double, bool):
            raise RequestError("invalid click")
        # xdotool sleeps its --delay after every click, the last included
        # (100 ms by default): a single click needs none, a double click a
        # gap well inside any toolkit's 400 ms recognition window.
        repeat = ["--repeat", "2", "--delay", "60"] if double else ["--delay", "0"]
        # Both commands use validated coordinates/buttons, in one X connection.
        _xdotool(["mousemove", "--", x, y, "click", *repeat, BUTTONS[button]], env)
    elif kind == "move":
        _xdotool(["mousemove", "--", _coord(action, "x"), _coord(action, "y")], env)
    elif kind == "type":
        text = action.get("text")
        if not isinstance(text, str) or len(text) > MAX_TEXT_LEN or "\0" in text:
            raise RequestError("invalid text")
        if text:
            # Budget the actual per-character delay plus application headroom.
            budget = ACTION_TIMEOUT_SEC + len(text) * max(0.024, INPUT_KEY_DELAY_MS / 1000)
            _xdotool(
                ["type", "--clearmodifiers", "--delay", str(INPUT_KEY_DELAY_MS), "--", text],
                env,
                timeout=budget,
            )
    elif kind == "key":
        keys = action.get("keys")
        if not isinstance(keys, str) or not 0 < len(keys) <= MAX_KEYS_LEN:
            raise RequestError("invalid keys")
        chords = keys.split()
        if not chords or any(not KEY_CHORD.fullmatch(chord) for chord in chords):
            raise RequestError("invalid keys")
        # xdotool chains commands by name ("key a exec ..."), so every token
        # must be a known keysym or modifier, never a free-form word.
        for chord in chords:
            for token in chord.split("+"):
                if not _keysym_allowed(token):
                    raise RequestError("invalid keys")
        _xdotool(["key", "--clearmodifiers", "--delay", str(INPUT_KEY_DELAY_MS), *chords], env)
    elif kind == "scroll":
        x, y = _coord(action, "x"), _coord(action, "y")
        direction = action.get("direction")
        amount = action.get("amount", 3)
        if direction not in SCROLL_BUTTONS or not _is_int(amount):
            raise RequestError("invalid scroll")
        repeat = str(max(1, min(amount, 10)))
        # xdotool otherwise pauses 100ms between wheel clicks. A large trackpad
        # event must not hold up the next key or click behind that artificial wait.
        _xdotool(
            ["mousemove", "--", x, y, "click", "--repeat", repeat,
             "--delay", str(INPUT_SCROLL_DELAY_MS), SCROLL_BUTTONS[direction]],
            env,
        )
    elif kind == "wait":
        ms = action.get("ms")
        if not _is_int(ms):
            raise RequestError("invalid wait")
        time.sleep(max(0, min(ms, 5_000)) / 1000)
    elif kind == "open":
        url = parse_url(action.get("url"))
        new_tab = action.get("newTab", False)
        if not isinstance(new_tab, bool):
            raise RequestError("invalid open")
        if screen is None:
            raise RuntimeError("open needs a screen")
        open_page(screen, url, new_tab)
    else:
        raise RequestError("unknown action type")


def resolve_home_path(value, allow_root=False):
    """Resolve a home-relative path, rejecting absolute input and any escape
    (including through symlinks)."""
    if not isinstance(value, str) or len(value) > MAX_PATH_LEN or "\0" in value:
        raise RequestError("invalid path")
    if value.startswith("/") or value.startswith("~"):
        raise RequestError("path must be relative to home")
    normalized = value.strip()
    if not allow_root and normalized in ("", "."):
        raise RequestError("invalid path")
    resolved = os.path.realpath(os.path.join(HOME, normalized))
    if resolved != HOME and not resolved.startswith(HOME + os.sep):
        raise RequestError("path escapes home")
    # The prefix covers chromium and chromium-screens (and any chromium*
    # sibling, deliberately): read, write and list, attended and unattended.
    if resolved == PROFILE_DIR or resolved.startswith(PROFILE_DIR):
        raise RequestError("path is a browser profile")
    return resolved


def parse_unattended(body):
    """Whether a run nobody watches sent the request; absent is attended."""
    value = body.get("unattended", False)
    if not isinstance(value, bool):
        raise RequestError("invalid unattended")
    return value


def parse_holder(body):
    """Whether the owner's takeover sent the request; absent is a bot's."""
    value = body.get("holder")
    if value is None:
        return False
    if value == "owner":
        return True
    raise RequestError("invalid holder")


def handle_shell(body):
    command = body.get("command")
    if not isinstance(command, str) or not command:
        raise RequestError("invalid command")
    timeout_ms = body.get("timeoutMs", DEFAULT_SHELL_TIMEOUT_MS)
    if not _is_int(timeout_ms) or not 0 < timeout_ms <= MAX_SHELL_TIMEOUT_MS:
        raise RequestError("invalid timeoutMs")
    parse_unattended(body)  # Retained for compatibility with existing clients.
    # The shared home on this screen's display: GUI programs open there.
    screen = screen_for(body)
    proc = subprocess.Popen(
        ["bash", "-lc", command],
        cwd=HOME,
        env=screen.env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )

    # Drain each pipe on its own thread, retaining only the capped prefix so a
    # chatty command cannot grow the server's memory, and keep draining so the
    # child never blocks on a full pipe.
    def drain(pipe, sink):
        try:
            while True:
                chunk = pipe.read(65_536)
                if not chunk:
                    return
                if len(sink["data"]) < SHELL_CAPTURE_BYTES:
                    sink["data"] += chunk[: SHELL_CAPTURE_BYTES - len(sink["data"])]
        except OSError:
            pass
        finally:
            pipe.close()

    sinks = [{"data": b""}, {"data": b""}]
    readers = [
        threading.Thread(target=drain, args=(proc.stdout, sinks[0]), daemon=True),
        threading.Thread(target=drain, args=(proc.stderr, sinks[1]), daemon=True),
    ]
    for reader in readers:
        reader.start()
    timed_out = False
    try:
        proc.wait(timeout=timeout_ms / 1000)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    # Bounded: never hang the handler on pipes a grandchild may hold open.
    for reader in readers:
        reader.join(timeout=5)
    stdout = sinks[0]["data"].decode("utf-8", "replace")
    stderr = sinks[1]["data"].decode("utf-8", "replace")
    if timed_out:
        stderr = (stderr + "\ncommand timed out").strip()
    return {"exitCode": 124 if timed_out else proc.returncode, "stdout": stdout, "stderr": stderr}


def grab_screen(display):
    try:
        return ImageGrab.grab(xdisplay=display)
    except Exception as error:
        raise RuntimeError("screen capture failed") from error


def grab_settled(display, settle_sec):
    """The screen once two consecutive reads agree, or the latest read at
    the deadline: a page that keeps moving is shown as it is."""
    image = grab_screen(display)
    if settle_sec <= 0:
        return image
    deadline = time.monotonic() + settle_sec
    last = image.tobytes()
    while time.monotonic() < deadline:
        time.sleep(OBSERVE_SETTLE_TICK_SEC)
        image = grab_screen(display)
        pixels = image.tobytes()
        if pixels == last:
            return image
        last = pixels
    return image


def handle_observe(body):
    max_width = body.get("maxWidth")
    if max_width is not None and (
        not _is_int(max_width) or not 0 < max_width <= MAX_OBSERVE_WIDTH
    ):
        raise RequestError("invalid maxWidth")
    image_format = body.get("format", "png")
    if image_format not in ("png", "jpeg"):
        raise RequestError("invalid format")
    settle_ms = body.get("settleMs", 0)
    if not _is_int(settle_ms) or not 0 <= settle_ms <= OBSERVE_SETTLE_MAX_MS:
        raise RequestError("invalid settleMs")
    screen = screen_for(body)
    image = grab_settled(screen.display, settle_ms / 1000)
    screen_width, screen_height = image.size
    if max_width is not None and max_width < screen_width:
        height = max(1, round(screen_height * max_width / screen_width))
        image = image.resize((max_width, height), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    if image_format == "jpeg":
        image.convert("RGB").save(
            buffer, format="JPEG", quality=OBSERVE_JPEG_QUALITY, subsampling=STREAM_JPEG_SUBSAMPLING
        )
        field, media_type = "jpegBase64", "image/jpeg"
    else:
        image.save(buffer, format="PNG", compress_level=OBSERVE_PNG_LEVEL)
        field, media_type = "pngBase64", "image/png"
    return {
        field: base64.b64encode(buffer.getvalue()).decode("ascii"),
        "mediaType": media_type,
        "width": image.width,
        "height": image.height,
        "screen": {"width": screen_width, "height": screen_height},
        # What the browser says the pixels show: a human check, or nothing.
        "challenge": BRIDGE_SERVER.challenge(screen.id),
    }


def handle_challenge(query):
    """GET /v1/challenge?screen=<id>: the screen's human check, or null. Cheap:
    no capture, and a screen nobody started simply has none."""
    return {"challenge": BRIDGE_SERVER.challenge(stream_screen_id(query))}


def _offer(slot, frame):
    """Hand a frame to one subscriber, replacing an undrained one: a slow
    reader sees the newest frame and never holds up capture."""
    try:
        slot.put_nowait(frame)
    except queue.Full:
        try:
            slot.get_nowait()
        except queue.Empty:
            pass
        try:
            slot.put_nowait(frame)
        except queue.Full:
            pass


class ScreenBroadcast:
    """One capture loop per screen, shared by every /v1/stream subscriber of
    that screen. It runs only while someone is subscribed and encodes a frame
    once for all of them."""

    def __init__(self, display):
        self._display = display
        self._lock = threading.Lock()
        self._slots = set()
        self._thread = None
        # The newest encoded frame and when it was captured (monotonic).
        self._last = None
        # Set by input on this screen: capture at once rather than at the next tick.
        self._wake = threading.Event()

    def wake(self):
        self._wake.set()

    def subscribe(self):
        slot = queue.Queue(maxsize=1)
        with self._lock:
            self._slots.add(slot)
            # A viewer joining a warm loop starts from its newest frame instead
            # of waiting for the next change or keepalive; never a stale one.
            if self._last is not None:
                frame, captured_at = self._last
                if time.monotonic() - captured_at <= STREAM_KEEPALIVE_SEC:
                    _offer(slot, frame)
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, daemon=True)
                self._thread.start()
        return slot

    def unsubscribe(self, slot):
        with self._lock:
            self._slots.discard(slot)

    def _run(self):
        interval = 1 / STREAM_FPS
        last_pixels = None
        last_sent = 0.0
        while True:
            with self._lock:
                if not self._slots:
                    self._thread = None
                    return
            started = time.monotonic()
            frame = None
            try:
                image = ImageGrab.grab(xdisplay=self._display)
                pixels = image.tobytes()
                if pixels != last_pixels or started - last_sent >= STREAM_KEEPALIVE_SEC:
                    frame = encode_stream_frame(image)
            except Exception:
                # Capture or encoding can fail transiently. Keep this worker
                # alive so current and reconnecting viewers can recover.
                time.sleep(0.5)
                continue
            if frame is not None:
                last_pixels, last_sent = pixels, started
                # Publish and snapshot together: a viewer subscribing meanwhile
                # gets this frame either from the cache or from the offer below.
                with self._lock:
                    self._last = (frame, started)
                    slots = list(self._slots)
                for slot in slots:
                    _offer(slot, frame)
            self._wake.wait(max(0.0, interval - (time.monotonic() - started)))
            self._wake.clear()


def encode_stream_frame(image):
    """One live frame: a JPEG part, scaled down to STREAM_MAX_WIDTH, that names
    the screen's own size so input maps to it."""
    width, height = image.size
    if width > STREAM_MAX_WIDTH:
        scaled = (STREAM_MAX_WIDTH, max(1, round(height * STREAM_MAX_WIDTH / width)))
        image = image.resize(scaled, Image.Resampling.BILINEAR)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=STREAM_JPEG_QUALITY, subsampling=STREAM_JPEG_SUBSAMPLING)
    jpeg = buffer.getvalue()
    head = (
        b"--%s\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\nX-Screen-Size: %dx%d\r\n\r\n"
        % (STREAM_BOUNDARY, len(jpeg), width, height)
    )
    return head + jpeg + b"\r\n"


def encode_frame_image(image, format):
    buffer = io.BytesIO()
    options = {"quality": STREAM_JPEG_QUALITY, "subsampling": STREAM_JPEG_SUBSAMPLING} if format == "JPEG" else {}
    image.save(buffer, format=format, **options)
    return buffer.getvalue()


def encode_frame_patch(image):
    jpeg = encode_frame_image(image, "JPEG")
    if image.width * image.height <= FRAME_PNG_MAX_PIXELS:
        png = encode_frame_image(image, "PNG")
        if len(png) <= len(jpeg):
            return png, "image/png"
    return jpeg, "image/jpeg"


class ScreenFrames:
    """A bounded cache of complete captures, so a delta never depends on a patch chain.

    Each request captures current pixels. Revisions name only this cache instance;
    unknown, resized, expired or restarted bases get an independent full frame.
    A request may hold until the screen changes: input on the screen wakes it
    at once, and between inputs it re-reads the screen at a slowing tick.
    """

    def __init__(self, display):
        self._display = display
        self._lock = threading.Lock()
        self._cleanup_timer = None
        self._cleanup_generation = 0
        # Held requests wait here, outside _lock, for input or a changed read.
        self._changed = threading.Condition()
        self._wakes = 0
        # When input last landed on the screen; it sets the re-read tick.
        self._last_change = 0.0
        self._holds = 0
        self.reset()

    def reset(self):
        with self._lock:
            self._cleanup_generation += 1
            if self._cleanup_timer is not None:
                self._cleanup_timer.cancel()
                self._cleanup_timer = None
            self._namespace = secrets.token_hex(12)
            self._counter = 0
            self._entries = OrderedDict()
            self._bytes = 0
        # A held request's base is gone: it re-reads and gets a full frame.
        self.wake()

    def wake(self):
        """Input landed on the screen: every held request re-reads it now."""
        with self._changed:
            self._wakes += 1
            self._last_change = time.monotonic()
            self._changed.notify_all()

    def _tick(self, now):
        quiet = now - self._last_change
        for limit, tick in FRAME_WAIT_TICKS_SEC:
            if limit is None or quiet < limit:
                return tick
        return FRAME_WAIT_TICKS_SEC[-1][1]

    def capture(self, after, max_width, wait_sec=0.0):
        """capture_held's answer, for a caller that need not know whether it held."""
        return self.capture_held(after, max_width, wait_sec)[0]

    def capture_held(self, after, max_width, wait_sec=0.0, alive=None):
        """The screen now, or, with a wait, the screen once it differs from
        `after`, else 204 at the deadline; and whether the request held.
        Waiting never holds the lock, so other viewers and the bot's own
        capture go on meanwhile. Past MAX_FRAME_HOLDS a request answers at
        once, and a hold whose client has gone (`alive` false) ends early."""
        held = False
        if wait_sec > 0:
            with self._changed:
                if self._holds < MAX_FRAME_HOLDS:
                    self._holds += 1
                    held = True
        if not held:
            return self._capture_once(after, max_width), False
        try:
            deadline = time.monotonic() + wait_sec
            with self._changed:
                seen = self._wakes
            while True:
                result = self._capture_once(after, max_width)
                if result[0] != 204:
                    return result, True
                now = time.monotonic()
                remaining = deadline - now
                if remaining <= 0 or (alive is not None and not alive()):
                    return result, True
                with self._changed:
                    # A wake that landed during the read is not waited on again.
                    if self._wakes == seen:
                        self._changed.wait(min(remaining, self._tick(now)))
                    seen = self._wakes
        finally:
            with self._changed:
                self._holds -= 1

    def _prune(self, now):
        for revision, entry in list(self._entries.items()):
            if now - entry["time"] >= FRAME_CACHE_TTL_SEC:
                self._bytes -= entry["bytes"]
                del self._entries[revision]

    def _schedule_cleanup(self):
        # One timer per cache, not per frame. A refreshed base can outlive this
        # deadline; the callback schedules its remaining lifetime when needed.
        if self._cleanup_timer is not None or not self._entries:
            return
        deadline = min(entry["time"] for entry in self._entries.values()) + FRAME_CACHE_TTL_SEC
        generation = self._cleanup_generation

        def expire():
            with self._lock:
                # Cancellation may race a callback already waiting on this lock.
                if generation != self._cleanup_generation or self._cleanup_timer is not timer:
                    return
                self._cleanup_timer = None
                self._prune(time.monotonic())
                self._schedule_cleanup()

        timer = threading.Timer(max(0, deadline - time.monotonic()), expire)
        timer.daemon = True
        self._cleanup_timer = timer
        timer.start()

    def _capture_once(self, after, max_width):
        # Only requests for this screen serialize. No caller can queue old frames.
        with self._lock:
            now = time.monotonic()
            self._prune(now)
            image = grab_screen(self._display).convert("RGB")
            physical = {"width": image.width, "height": image.height}
            width = min(max_width, image.width)
            pixels = image.tobytes()
            base = self._entries.get(after)
            # A revision of the screen as it is now keeps the raw grab: an
            # unchanged screen is told from one byte compare, before any
            # resize or diff, whichever viewer and tier asks.
            if base and base.get("raw") is not None and base["screen"] == physical and base["image"].width == width:
                if pixels == base["raw"]:
                    base["time"] = now
                    self._entries.move_to_end(after)
                    return 204, None, {"revision": after, "width": base["image"].width, "height": base["image"].height, "screen": physical}, b""
            if width < image.width:
                image = image.resize((width, max(1, round(image.height * width / image.width))), Image.Resampling.LANCZOS)
            metadata = {"width": image.width, "height": image.height, "screen": physical}
            if base and (base["image"].size != image.size or base["screen"] != physical):
                base = None
            bbox = ImageChops.difference(base["image"], image).getbbox() if base else None
            if base and bbox is None:
                base["time"] = now
                self._entries.move_to_end(after)
                return 204, None, {"revision": after, **metadata}, b""

            if bbox:
                # One encoded pixel of context avoids interpolation seams when
                # the viewer scales this patch onto the physical-size canvas.
                bbox = (max(0, bbox[0] - 1), max(0, bbox[1] - 1),
                        min(image.width, bbox[2] + 1), min(image.height, bbox[3] + 1))
            self._counter += 1
            revision = f"{self._namespace}_{self._counter}"
            metadata["revision"] = revision
            patch_area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) if bbox else 0
            if base and bbox and patch_area < image.width * image.height / 2:
                patch = image.crop(bbox)
                payload, content_type = encode_frame_patch(patch)
                metadata["patch"] = {"base": after, "x": bbox[0], "y": bbox[1], "width": patch.width, "height": patch.height}
            else:
                payload, content_type = encode_frame_image(image, "JPEG"), "image/jpeg"

            # Failed encodes never become a base. Oversized captures remain usable
            # as full responses but are not retained beyond this request.
            # Pillow RGB pixels can occupy four bytes internally; count that
            # storage conservatively rather than only their three wire channels.
            size = image.width * image.height * 4
            if size <= FRAME_CACHE_BYTES:
                # Revisions of these same pixels (another viewer's, another
                # tier's) share this grab; the rest show an older screen and
                # drop theirs, so a screen holds one raw grab at most.
                for entry in self._entries.values():
                    if entry.get("raw") is not None:
                        if entry["raw"] == pixels:
                            entry["raw"] = pixels
                        else:
                            del entry["raw"]
                self._entries[revision] = {"image": image, "screen": physical, "time": now, "bytes": size, "raw": pixels}
                self._bytes += size
                while len(self._entries) > FRAME_CACHE_REVISIONS or self._bytes > FRAME_CACHE_BYTES:
                    _, expired = self._entries.popitem(last=False)
                    self._bytes -= expired["bytes"]
                self._schedule_cleanup()
            return 200, content_type, metadata, payload


def handle_act(body):
    actions = body.get("actions")
    if not isinstance(actions, list) or len(actions) > MAX_ACTIONS:
        raise RequestError("invalid actions")
    unattended = parse_unattended(body)
    owner = parse_holder(body)
    if owner and unattended:
        raise RequestError("invalid holder")
    # Refuse batches the caller would time out on rather than keep injecting
    # input after it has reported failure.
    if _batch_seconds(actions) > MAX_BATCH_SECONDS:
        raise RequestError("batch too long")
    screen = screen_for(body)
    try:
        with screen.input_lock:
            for index, action in enumerate(actions):
                # While the screen's browser reports a human check, none of a
                # bot's inputs run, moves and leave keys included (computer.ts
                # `act`); the owner's, from their takeover, do. The report is
                # read, not asked for: the extension pushes it (browser.py).
                if not owner:
                    report = BRIDGE_SERVER.challenge(screen.id)
                    if report is not None:
                        raise Challenge(report, index)
                try:
                    run_action(action, screen.env, screen)
                except RequestError:
                    raise
                except Exception as error:
                    raise RuntimeError(f"action {index} failed") from error
    finally:
        # Whoever watches sees the result of the input at once.
        screen.broadcast.wake()
        screen.frames.wake()
    return {"ok": True}


def page_answer(value):
    """The extension's "page" answer in its one shape, or None for no page:
    a web page's address, title, the length of its whole text, the slice
    asked for and, when asked, its links. Bounded again here; anything else
    reads as no page."""
    page = value.get("page") if isinstance(value, dict) else None
    if not isinstance(page, dict):
        return None
    url, title, total, text = page.get("url"), page.get("title"), page.get("total"), page.get("text")
    if not (
        isinstance(url, str) and isinstance(title, str)
        and _is_int(total) and total >= 0 and isinstance(text, str)
    ):
        return None
    shaped = {
        "url": url[:MAX_URL_LEN],
        "title": title[:MAX_PAGE_TITLE],
        "total": total,
        "text": text[:MAX_PAGE_TEXT],
    }
    links = page.get("links")
    if isinstance(links, list):
        shaped["links"] = [
            {"text": link["text"][:MAX_LINK_TEXT], "href": link["href"]}
            for link in links[:MAX_PAGE_LINKS]
            if isinstance(link, dict)
            and isinstance(link.get("text"), str) and isinstance(link.get("href"), str)
            and len(link["href"]) <= MAX_URL_LEN
        ]
    return shaped


def page_shown(value):
    """Whether an extension answer is a page with some text yet."""
    page = page_answer(value)
    return page is not None and page["total"] > 0


def handle_page(body):
    """POST /v1/page: what the tab on a screen shows as text, from its
    browser's extension, after loading an address when the body names one.
    Loading is input: like any bot action it waits while the screen's
    browser reports a human check (409), and it runs under the screen's
    input lock. Reading is not: the page comes back with the report, so the
    harness still sees the check. Text and address go to the caller only."""
    offset = body.get("offset", 0)
    if not _is_int(offset) or offset < 0:
        raise RequestError("invalid offset")
    limit = body.get("limit", DEFAULT_PAGE_TEXT)
    if not _is_int(limit) or not 1 <= limit <= MAX_PAGE_TEXT:
        raise RequestError("invalid limit")
    links = body.get("links", False)
    if not isinstance(links, bool):
        raise RequestError("invalid links")
    new_tab = body.get("newTab", False)
    if not isinstance(new_tab, bool):
        raise RequestError("invalid newTab")
    url = parse_url(body["url"]) if body.get("url") is not None else None
    screen = screen_for(body)
    started = False
    if url is not None:
        try:
            with screen.input_lock:
                report = BRIDGE_SERVER.challenge(screen.id)
                if report is not None:
                    raise Challenge(report, 0)
                opened = open_page(screen, url, new_tab)
        finally:
            screen.broadcast.wake()
            screen.frames.wake()
        started = not opened and await_browser(screen.id)
    args = {"offset": offset, "limit": limit, "links": links}
    answer = BRIDGE_SERVER.page(screen.id, args)
    if started:
        # The browser just started answers before its first page shows.
        deadline = time.monotonic() + PAGE_LOAD_WAIT_SEC
        while not page_shown(answer) and time.monotonic() < deadline:
            time.sleep(PAGE_LOAD_POLL_SEC)
            answer = BRIDGE_SERVER.page(screen.id, args)
    return {"page": page_answer(answer), "challenge": BRIDGE_SERVER.challenge(screen.id)}


def handle_fs_read(body):
    path = resolve_home_path(body.get("path"))
    try:
        size = os.path.getsize(path)
        if size > MAX_READ_BYTES:
            raise RequestError("file too large")
        with open(path, "rb") as handle:
            data = handle.read(MAX_READ_BYTES)
    except OSError as error:
        raise RequestError("cannot read file") from error
    return {"content": data.decode("utf-8", "replace")}


def handle_fs_write(body):
    path = resolve_home_path(body.get("path"))
    content = body.get("content")
    if not isinstance(content, str):
        raise RequestError("invalid content")
    data = content.encode("utf-8")
    if len(data) > MAX_WRITE_BYTES:
        raise RequestError("content too large")
    parent = os.path.dirname(path)
    try:
        os.makedirs(parent, exist_ok=True)
        if os.path.realpath(parent) != parent:
            raise RequestError("path escapes home")
        with open(path, "wb") as handle:
            handle.write(data)
    except OSError as error:
        raise RequestError("cannot write file") from error
    return {"ok": True}


def handle_fs_list(body):
    path = resolve_home_path(body.get("path", "."), allow_root=True)
    entries = []
    try:
        with os.scandir(path) as it:
            for entry in it:
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                    size = 0 if is_dir else entry.stat(follow_symlinks=False).st_size
                except OSError:
                    is_dir, size = False, 0
                entries.append(
                    {"name": entry.name, "kind": "dir" if is_dir else "file", "size": size}
                )
    except OSError as error:
        raise RequestError("cannot list directory") from error
    entries.sort(key=lambda entry: entry["name"])
    return {"entries": entries}


def _raise_egress_flag():
    os.makedirs(os.path.dirname(EGRESS_FLAG), exist_ok=True)
    # Never follows a planted link, and an existing flag is left as it is.
    os.close(os.open(EGRESS_FLAG, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o644))


def keep_egress_flag():
    """Puts the flag back if something removed it while egress is on; a
    browser launched in between would otherwise go around the proxy."""
    if EGRESS_ON.is_set() and not os.path.isfile(EGRESS_FLAG):
        try:
            _raise_egress_flag()
        except OSError:
            pass


def _watch_egress_flag():
    while True:
        time.sleep(EGRESS_FLAG_CHECK_SEC)
        keep_egress_flag()


def turn_egress_on():
    """Listeners first, then the flag, so every browser launched from now on,
    from a dock, a terminal or a bot's shell alike, goes through egress
    (90-hush); then every browser already open closes (profiles written; one
    that outlasts the grace is killed), so none keeps browsing around it.
    Egress counts as on only once all of it has succeeded: a step that fails
    raises, and the next call (the API's next login) runs it all again. Once
    on, every call still puts the flag back."""
    with EGRESS_SWITCH:
        if EGRESS_ON.is_set():
            _raise_egress_flag()
            return
        EGRESS.start()
        _raise_egress_flag()
        _quit_browsers(_browser_pids())
        EGRESS_ON.set()
        threading.Thread(target=_watch_egress_flag, daemon=True).start()


def boot_egress():
    """Before any desktop starts: on from boot with HUSH_EGRESS=1; otherwise
    off until the first login, whatever an earlier boot left in /tmp. Off
    never fails a boot: a flag that cannot be removed is at worst a browser
    that cannot connect (90-hush honours only a regular file)."""
    if EGRESS_AT_BOOT:
        turn_egress_on()
        return
    try:
        os.remove(EGRESS_FLAG)
    except OSError:
        pass


def handle_egress(body):
    """The machine's egress login, from the API after every boot. On a
    machine that booted without HUSH_EGRESS, it turns egress on."""
    try:
        config = parse_config(body)
    except ValueError:
        raise RequestError("invalid egress") from None
    EGRESS.configure(config)
    turn_egress_on()
    return {"ok": True}


def parse_egress_routes(body):
    """POST /v1/egress/routes's body, strictly: screen id -> route. Screens
    are only named, never created or started."""
    routes = body.get("routes") if set(body) == {"routes"} else None
    if not isinstance(routes, list) or len(routes) > MAX_EGRESS_ROUTES:
        raise RequestError("invalid egress")
    table = {}
    for entry in routes:
        if not isinstance(entry, dict) or set(entry) != EGRESS_ROUTE_KEYS:
            raise RequestError("invalid egress")
        try:
            screen_id = parse_screen_id(entry["screen"])
            route = parse_route(entry["username"], entry["password"])
        except (RequestError, ValueError):
            raise RequestError("invalid egress") from None
        if screen_id in table:
            raise RequestError("invalid egress")
        table[screen_id] = route
    return table


def handle_egress_routes(body):
    """Every screen the owner lets browse through their Mac, from the API
    after every boot and on every change: the whole table, replacing the
    last. A screen left out goes back to the machine's login."""
    routes = parse_egress_routes(body)
    EGRESS.set_routes(routes)
    if routes:
        turn_egress_on()
    return {"ok": True}


def handle_restart(_body):
    """Every screen's desktop down and the default's back up, as the owner's
    Restart desktop: the home's files and the browser profiles (sign-ins)
    stay."""
    with MAINTENANCE:
        SCREENS.restart()
    return {"ok": True}


def handle_signout(_body):
    """Every browser quits, every browser profile goes and the bridge forgets
    the shared sign-ins, as the owner's Sign out of all sites: the home's
    files stay, and so do the screens. The next browser starts on a clean
    profile and joins an empty bridge."""
    with MAINTENANCE:
        _quit_browsers(_browser_pids())
        BRIDGE.clear()
        for name in BROWSER_PROFILE_DIRS:
            # rmtree refuses a symlinked top (a planted link is left alone
            # under ignore_errors) and walks the inside by descriptor.
            shutil.rmtree(os.path.join(HOME, name), ignore_errors=True)
    return {"ok": True}


# /v1/shell, /v1/observe, /v1/act and /v1/page act on the body's "screen";
# the file routes on the machine's shared home; /v1/egress on every screen's
# browser, and /v1/egress/routes on the screens it names. /v1/restart and
# /v1/signout act on the whole machine; neither touches the home's files.
POST_ROUTES = {
    "/v1/shell": handle_shell,
    "/v1/observe": handle_observe,
    "/v1/act": handle_act,
    "/v1/page": handle_page,
    "/v1/fs/read": handle_fs_read,
    "/v1/fs/write": handle_fs_write,
    "/v1/fs/list": handle_fs_list,
    "/v1/egress": handle_egress,
    "/v1/egress/routes": handle_egress_routes,
    "/v1/restart": handle_restart,
    "/v1/signout": handle_signout,
}


# A listener for each display a screen can take: the default's and the named
# ones' (90-hush maps the same displays to the same ports).
EGRESS = Egress(range(DEFAULT_DISPLAY, DEFAULT_DISPLAY + 1 + MAX_SCREENS))
EGRESS_SWITCH = threading.Lock()
EGRESS_ON = threading.Event()
SCREENS = Screens()
BRIDGE_SERVER = BridgeServer(BRIDGE_SOCKET, lambda peer: BRIDGE.join(peer))
BRIDGE = CookieBridge(BRIDGE_SERVER.peers)


class Handler(BaseHTTPRequestHandler):
    # Drop idle or trickling connections instead of holding a thread forever.
    timeout = 30

    def log_message(self, *_args):
        pass

    def handle_one_request(self):
        # A screen leased by this request (a stream for as long as it is
        # watched) stays leased until the request ends, however it ends.
        try:
            super().handle_one_request()
        finally:
            SCREENS.release()

    def _authorized(self):
        presented = self.headers.get("Authorization", "").removeprefix("Bearer ")
        return hmac.compare_digest(presented.encode("utf-8", "replace"), TOKEN_BYTES)

    def _reply(self, status, payload):
        encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)
        except OSError:
            # The client went away; stay silent and let the thread end.
            self.close_connection = True

    def do_GET(self):
        # /healthz is deliberately unauthenticated (see module docstring).
        if self.path == "/healthz":
            self._health()
            return
        if not self._authorized():
            self._reply(401, {"error": "unauthorized"})
            return
        path, _, query = self.path.partition("?")
        if path not in {"/v1/stream", "/v1/frame", "/v1/challenge"}:
            self._reply(404, {"error": "not found"})
            return
        try:
            if path == "/v1/challenge":
                self._reply(200, handle_challenge(query))
                return
            if path == "/v1/frame":
                screen_id, after, width = frame_request(query)
                wait = frame_wait(self.headers.get(FRAME_WAIT_HEADER))
                screen = SCREENS.get(screen_id)
                result, held = screen.frames.capture_held(after, width, wait or 0.0, alive=self._client_present)
                self._frame_reply(*result, waited=held)
                return
            screen = SCREENS.get(stream_screen_id(query))
        except RequestError as error:
            self._reply(400, {"error": str(error)})
            return
        except NoFreeScreen:
            self._reply(503, {"error": "no free screen"})
            return
        except Exception:
            self._reply(500, {"error": "internal error"})
            return
        self._stream(screen)

    def _client_present(self):
        """Whether the client still waits for this answer. It sends nothing
        after its request, so a socket with something to read has closed."""
        connection = getattr(self, "connection", None)
        if connection is None:
            return True
        try:
            readable, _, _ = select.select([connection], [], [], 0)
            return not readable or connection.recv(1, socket.MSG_PEEK) != b""
        except (OSError, ValueError):
            return False

    def _frame_reply(self, status, content_type, metadata, payload, waited=False):
        try:
            self.send_response(status)
            if content_type:
                self.send_header("Content-Type", content_type)
            self.send_header("X-Hush-Frame", json.dumps(metadata, separators=(",", ":")))
            if waited:
                # The hold was honoured: an unchanged answer is one to ask
                # again at once, not to back off from as from an older image.
                self.send_header(FRAME_WAITED_HEADER, "1")
            self.send_header("Cache-Control", "no-store")
            if status != 204:
                self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if payload:
                self.wfile.write(payload)
        except OSError:
            self.close_connection = True

    def _health(self):
        # The default screen's display; named screens start on demand.
        try:
            result = subprocess.run(
                [XDOTOOL, "getdisplaygeometry"],
                env=SCREENS.default.env,
                capture_output=True,
                timeout=5,
            )
            ready = result.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            ready = False
        self._reply(200 if ready else 503, {"ok": ready})

    def _stream(self, screen):
        slot = screen.broadcast.subscribe()
        try:
            self.send_response(200)
            self.send_header(
                "Content-Type", "multipart/x-mixed-replace; boundary=" + STREAM_BOUNDARY.decode()
            )
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            while True:
                try:
                    frame = slot.get(timeout=STREAM_KEEPALIVE_SEC * 3)
                except queue.Empty:
                    # Capture stalled (display gone): end so the client reconnects.
                    break
                # A whole part (boundary, headers, JPEG) in one write.
                self.wfile.write(frame)
        except OSError:
            # The client went away (or stopped reading past the socket timeout).
            pass
        finally:
            screen.broadcast.unsubscribe(slot)
            self.close_connection = True

    def do_POST(self):
        if not self._authorized():
            self._reply(401, {"error": "unauthorized"})
            return
        route = POST_ROUTES.get(self.path)
        if route is None:
            self._reply(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > MAX_BODY_BYTES:
                raise RequestError("request body too large")
            body = json.loads(self.rfile.read(length)) if length else {}
            if not isinstance(body, dict):
                raise RequestError("invalid request body")
        except (ValueError, RequestError):
            self._reply(400, {"error": "invalid request body"})
            return
        try:
            self._reply(200, route(body))
        except RequestError as error:
            self._reply(400, {"error": str(error)})
        except Challenge as refusal:
            # The report as the browser gave it (browser.py bounds it to a
            # kind and a site origin), what observe already carries.
            self._reply(409, {
                "error": "challenge",
                "challenge": refusal.challenge,
                "performed": refusal.performed,
            })
        except NoFreeScreen:
            self._reply(503, {"error": "no free screen"})
        except BrowserError:
            # The screen has no browser the extension answers from (yet).
            self._reply(503, {"error": "no browser"})
        except Exception:
            # Never echo request details; the message stays generic.
            self._reply(500, {"error": "internal error"})


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # Default prints a traceback; nothing from a request may reach stderr.
        pass


def _shutdown(*_args):
    stop_children()
    sys.exit(0)


def _print_log_tail(path, limit=16 * 1024):
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - limit))
            sys.stderr.write(handle.read().decode("utf-8", "replace"))
    except OSError:
        pass


def main():
    # After start.sh execs this server it may be PID 1, where SIGTERM's default
    # disposition is ignored; take the desktops and browsers down and exit
    # promptly so `docker stop` stays fast.
    signal.signal(signal.SIGTERM, _shutdown)
    # A thread's uncaught exception must not reach stderr either.
    threading.excepthook = lambda _args: None
    try:
        boot_egress()
    except (EgressError, OSError):
        print("egress failed to start", file=sys.stderr)
        sys.exit(1)
    try:
        SCREENS.default.ensure_started()
    except ScreenError as error:
        print(str(error), file=sys.stderr)
        _print_log_tail(SCREENS.default.log_path("xvfb"))
        stop_children()
        sys.exit(1)
    except Exception:
        print("desktop failed to start", file=sys.stderr)
        stop_children()
        sys.exit(1)
    # Without the socket each browser keeps its own sign-ins; nothing else is lost.
    BRIDGE_SERVER.start()
    BRIDGE.start()
    server = QuietServer(("0.0.0.0", 7070), Handler)
    print("hush computer control listening on 0.0.0.0:7070", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
