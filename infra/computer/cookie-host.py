#!/usr/bin/python3 -I
"""Native messaging host for the hush extension (desktop/extension).

Chromium starts it when the extension connects and stops it when the
connection ends. It relays between the browser (stdin/stdout, each message a
4-byte native-endian length and UTF-8 JSON) and control.py's cookie bridge
(browser.py: a unix socket, one JSON object per line): the bridge's cookie
calls and their answers, and the extension's own report of a human check on
screen. The first line it sends names its screen (HUSH_SCREEN, which Chromium
passed down from its own environment; null on the default screen).

Stdlib only. It never logs or inspects what it relays: cookies are credentials.
"""

import json
import os
import socket
import struct
import sys
import threading

# Must match BRIDGE_SOCKET in browser.py; tests point it elsewhere.
BRIDGE_SOCKET = os.environ.get("HUSH_COOKIE_SOCKET", "/tmp/hush-browser/bridge.sock")
# Chromium refuses a message to the extension over 1 MiB; browser.py batches below it.
MAX_TO_BROWSER = 1024 * 1024
MAX_FROM_BROWSER = 64 * 1024 * 1024
MAX_LINE = 64 * 1024 * 1024


def read_message(stream):
    """One message from the browser, or None when it closed the pipe."""
    header = stream.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("=I", header)
    if length > MAX_FROM_BROWSER:
        return None
    body = stream.read(length)
    return body if len(body) == length else None


def write_message(stream, body):
    stream.write(struct.pack("=I", len(body)))
    stream.write(body)
    stream.flush()


def relay(stdin, stdout, conn):
    """Until either side closes: browser messages become lines on conn and
    lines from conn become browser messages."""
    done = threading.Event()

    def from_browser():
        try:
            while True:
                body = read_message(stdin)
                if body is None:
                    return
                conn.sendall(body.replace(b"\n", b"") + b"\n")
        except OSError:
            pass
        finally:
            done.set()

    def to_browser():
        try:
            reader = conn.makefile("rb")
            while True:
                line = reader.readline(MAX_LINE + 1)
                if not line or len(line) > MAX_LINE:
                    return
                body = line.rstrip(b"\n")
                if body and len(body) <= MAX_TO_BROWSER:
                    write_message(stdout, body)
        except OSError:
            pass
        finally:
            done.set()

    for target in (from_browser, to_browser):
        threading.Thread(target=target, daemon=True).start()
    done.wait()


def main():
    stdin, stdout = sys.stdin.buffer, sys.stdout.buffer
    try:
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.connect(BRIDGE_SOCKET)
        hello = {"hello": True, "screen": os.environ.get("HUSH_SCREEN") or None}
        conn.sendall(json.dumps(hello).encode("ascii") + b"\n")
    except OSError:
        # No bridge (an older control.py, or none yet): the browser just works alone.
        return
    with conn:
        relay(stdin, stdout, conn)


if __name__ == "__main__":
    main()
