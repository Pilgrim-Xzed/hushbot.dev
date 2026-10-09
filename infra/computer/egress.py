"""Browser egress for a hush computer: every screen's Chromium reaches the
internet through hush's egress proxy (apps/egress), from its static address,
and never directly.

Chromium speaks SOCKS5 to a loopback listener of its screen's display (port
30080 + the display number; desktop/etc/chromium.d/90-hush passes it while
egress is on). Each CONNECT here becomes one TLS 1.3 connection to the proxy, whose certificate is
pinned by the SHA-256 of its DER before anything is sent: the machine's login
(RFC 1929, username = machine id) and then Chromium's own request, forwarded
byte for byte so names stay names and resolve on the proxy. The proxy's reply
code goes back to Chromium, then bytes flow both ways. With no login yet, or
the proxy unreachable or not the pinned one, Chromium gets a SOCKS failure:
nothing here ever dials a site itself. Only the browser uses this; shells,
package mirrors and the control server keep the sandbox's network.

The login is pushed by the API (control.py's POST /v1/egress) and held in
memory only. One asyncio loop on one daemon thread serves every listener; the
login swaps from request threads, and a tunnel keeps the login it opened with.

Stdlib only. Nothing here logs: destinations and the login stay private.
"""

import asyncio
import hashlib
import hmac
import ipaddress
import logging
import re
import ssl
import threading
from dataclasses import dataclass

# Below Linux's ephemeral ports (32768 and up), so no connection's local port
# can hold a listener's.
BASE_PORT = 30080
ALPN = "hush-egress/1"
CONNECT_TIMEOUT_SEC = 10
# The proxy's own dial deadline is 10 s, after resolving the name.
REPLY_TIMEOUT_SEC = 20
LISTEN_TIMEOUT_SEC = 10
STOP_TIMEOUT_SEC = 5
PIPE_CHUNK_BYTES = 64 * 1024

SOCKS_VERSION = 5
NO_AUTH = 0
USERNAME_PASSWORD = 2
CONNECT = 1
ATYP_IPV4, ATYP_DOMAIN, ATYP_IPV6 = 1, 3, 4
REP_SUCCEEDED = 0
REP_GENERAL_FAILURE = 1
REP_NETWORK_UNREACHABLE = 3
REP_TTL_EXPIRED = 6
REP_COMMAND_NOT_SUPPORTED = 7
REP_ADDRESS_NOT_SUPPORTED = 8

CONFIG_KEYS = frozenset({"host", "port", "fingerprint", "username", "password"})
HEX64 = re.compile(r"[0-9a-f]{64}")
# The API's machine ids; the proxy's username rule.
USERNAME = re.compile(r"[A-Za-z0-9._:-]{1,128}")
HOST_LABEL = re.compile(r"[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


class EgressError(Exception):
    """The listeners did not start; message is fixed."""


class _Refused(Exception):
    """Ends a browser's request, with this SOCKS reply code when it has one."""

    def __init__(self, code=None):
        super().__init__("refused")
        self.code = code


def _host_allowed(host):
    if not isinstance(host, str) or not 0 < len(host) <= 253:
        return False
    labels = host.split(".")
    if labels[-1].isdigit():
        # No top-level domain is numeric: this must be an IPv4 literal.
        try:
            ipaddress.IPv4Address(host)
        except ValueError:
            return False
        return True
    return all(HOST_LABEL.fullmatch(label) for label in labels)


def _client_context():
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    # The pin below is the trust: a self-signed certificate names no host.
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.set_alpn_protocols([ALPN])
    return context


@dataclass(frozen=True, repr=False)
class EgressConfig:
    """Where the proxy is, the certificate it must present, and this machine's
    login. repr=False: a stray repr must not print the password."""

    host: str
    port: int
    fingerprint: str
    username: str
    password: str
    context: ssl.SSLContext


def parse_config(body):
    """POST /v1/egress's body, strictly; ValueError (no detail) otherwise."""
    if not isinstance(body, dict) or set(body) != CONFIG_KEYS:
        raise ValueError("invalid egress")
    host, port = body["host"], body["port"]
    fingerprint, username, password = body["fingerprint"], body["username"], body["password"]
    if (
        not _host_allowed(host)
        or not isinstance(port, int)
        or isinstance(port, bool)
        or not 0 < port <= 65_535
        or not isinstance(fingerprint, str)
        or not HEX64.fullmatch(fingerprint)
        or not isinstance(username, str)
        or not USERNAME.fullmatch(username)
        or not isinstance(password, str)
        or not HEX64.fullmatch(password)
    ):
        raise ValueError("invalid egress")
    return EgressConfig(host, port, fingerprint, username, password, _client_context())


def _reply(code):
    return bytes([SOCKS_VERSION, code, 0, ATYP_IPV4, 0, 0, 0, 0, 0, 0])


async def _read_request(reader, writer):
    """Chromium's greeting and CONNECT; the request's address bytes (ATYP,
    address, port) exactly as sent."""
    version, count = await reader.readexactly(2)
    if version != SOCKS_VERSION:
        raise _Refused()
    if NO_AUTH not in await reader.readexactly(count):
        writer.write(bytes([SOCKS_VERSION, 0xFF]))
        raise _Refused()
    writer.write(bytes([SOCKS_VERSION, NO_AUTH]))
    version, command, _reserved, atyp = await reader.readexactly(4)
    if version != SOCKS_VERSION:
        raise _Refused()
    if command != CONNECT:
        raise _Refused(REP_COMMAND_NOT_SUPPORTED)
    if atyp == ATYP_IPV4:
        address = await reader.readexactly(4)
    elif atyp == ATYP_IPV6:
        address = await reader.readexactly(16)
    elif atyp == ATYP_DOMAIN:
        length = await reader.readexactly(1)
        address = length + await reader.readexactly(length[0])
    else:
        raise _Refused(REP_ADDRESS_NOT_SUPPORTED)
    return bytes([atyp]) + address + await reader.readexactly(2)


def _pinned(writer, config):
    ssl_object = writer.get_extra_info("ssl_object")
    if ssl_object is None or ssl_object.selected_alpn_protocol() != ALPN:
        return False
    der = ssl_object.getpeercert(binary_form=True)
    if not der:
        return False
    return hmac.compare_digest(hashlib.sha256(der).hexdigest(), config.fingerprint)


async def _login(reader, writer, config):
    writer.write(bytes([SOCKS_VERSION, 1, USERNAME_PASSWORD]))
    if await reader.readexactly(2) != bytes([SOCKS_VERSION, USERNAME_PASSWORD]):
        raise _Refused(REP_GENERAL_FAILURE)
    username = config.username.encode("ascii")
    password = config.password.encode("ascii")
    writer.write(bytes([1, len(username)]) + username + bytes([len(password)]) + password)
    if await reader.readexactly(2) != b"\x01\x00":
        raise _Refused(REP_GENERAL_FAILURE)


async def _read_reply(reader):
    """The proxy's reply code to a CONNECT."""
    version, code, _reserved, atyp = await reader.readexactly(4)
    if version != SOCKS_VERSION:
        raise _Refused(REP_GENERAL_FAILURE)
    if atyp == ATYP_IPV4:
        await reader.readexactly(6)
    elif atyp == ATYP_IPV6:
        await reader.readexactly(18)
    elif atyp == ATYP_DOMAIN:
        await reader.readexactly((await reader.readexactly(1))[0] + 2)
    else:
        raise _Refused(REP_GENERAL_FAILURE)
    return code


async def _open_tunnel(config, address):
    """A TLS connection to the pinned proxy with the CONNECT accepted."""
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(
                config.host, config.port, ssl=config.context,
                ssl_handshake_timeout=CONNECT_TIMEOUT_SEC,
            ),
            CONNECT_TIMEOUT_SEC,
        )
    except (OSError, asyncio.TimeoutError):
        raise _Refused(REP_NETWORK_UNREACHABLE) from None
    try:
        # The pin first: the login goes to the pinned proxy or nowhere.
        if not _pinned(writer, config):
            raise _Refused(REP_GENERAL_FAILURE)
        try:
            await asyncio.wait_for(_login(reader, writer, config), CONNECT_TIMEOUT_SEC)
            writer.write(bytes([SOCKS_VERSION, CONNECT, 0]) + address)
            code = await asyncio.wait_for(_read_reply(reader), REPLY_TIMEOUT_SEC)
        except asyncio.TimeoutError:
            raise _Refused(REP_TTL_EXPIRED) from None
        except (OSError, EOFError):
            raise _Refused(REP_GENERAL_FAILURE) from None
        if code != REP_SUCCEEDED:
            raise _Refused(code if 0 < code <= REP_ADDRESS_NOT_SUPPORTED else REP_GENERAL_FAILURE)
        return reader, writer
    except BaseException:
        writer.transport.abort()
        raise


async def _pipe(reader, writer):
    while True:
        data = await reader.read(PIPE_CHUNK_BYTES)
        if not data:
            break
        writer.write(data)
        await writer.drain()
    if writer.can_write_eof():
        writer.write_eof()


async def _relay(browser, upstream):
    """Bytes both ways until the browser closes. The proxy's end of a stream
    reaches the browser as a half-close; the browser's ends the tunnel, since
    asyncio's TLS cannot half-close (and Chromium never half-closes)."""
    outbound = asyncio.ensure_future(_pipe(browser[0], upstream[1]))
    inbound = asyncio.ensure_future(_pipe(upstream[0], browser[1]))
    try:
        await asyncio.wait({outbound, inbound}, return_when=asyncio.FIRST_COMPLETED)
        if not outbound.done():
            inbound.result()
            await outbound
        outbound.result()
    finally:
        outbound.cancel()
        inbound.cancel()


class Egress:
    """The loopback SOCKS5 listeners of a machine's displays, and the login
    their tunnels use. Constructing one starts nothing; start() does, once."""

    def __init__(self, displays, base_port=BASE_PORT, host="127.0.0.1"):
        self._displays = tuple(displays)
        self._base_port = base_port
        self._host = host
        self._lock = threading.Lock()
        self._config = None
        self._loop = None
        self._thread = None
        self._servers = []

    def port(self, display_number):
        return self._base_port + display_number

    def configure(self, config):
        """Swap in a new login; tunnels already open keep the one they opened with."""
        with self._lock:
            self._config = config

    def start(self):
        """Listen on every display's port. True only for the call that
        started the listeners; raises EgressError, with nothing listening,
        when they cannot all start, and a later call tries again."""
        with self._lock:
            if self._loop is not None:
                return False
            loop = asyncio.new_event_loop()
            # Silence: no task error, transport error or asyncio warning is printed.
            loop.set_exception_handler(lambda _loop, _context: None)
            logging.getLogger("asyncio").disabled = True
            thread = threading.Thread(target=loop.run_forever, daemon=True)
            thread.start()
            try:
                listening = asyncio.run_coroutine_threadsafe(self._listen(), loop)
                self._servers = listening.result(LISTEN_TIMEOUT_SEC)
            except Exception:
                loop.call_soon_threadsafe(loop.stop)
                thread.join(STOP_TIMEOUT_SEC)
                if not thread.is_alive():
                    loop.close()
                raise EgressError("egress failed to start") from None
            self._loop, self._thread = loop, thread
            return True

    def stop(self):
        """Close the listeners and every tunnel (tests; a machine never turns
        egress off, it stops with the process)."""
        with self._lock:
            loop, thread = self._loop, self._thread
            self._loop = self._thread = None
        if loop is None:
            return
        try:
            asyncio.run_coroutine_threadsafe(self._shutdown(), loop).result(STOP_TIMEOUT_SEC)
        except Exception:
            pass
        loop.call_soon_threadsafe(loop.stop)
        thread.join(STOP_TIMEOUT_SEC)
        if not thread.is_alive():
            loop.close()

    async def _listen(self):
        servers = []
        try:
            for number in self._displays:
                servers.append(
                    await asyncio.start_server(
                        self._serve, self._host, self.port(number), reuse_address=True
                    )
                )
        except BaseException:
            for server in servers:
                server.close()
            raise
        return servers

    async def _shutdown(self):
        for server in self._servers:
            server.close()
        self._servers = []
        # A turn for connections already accepted to become tasks, and one
        # after the cancellations for their aborted sockets to close.
        await asyncio.sleep(0)
        current = asyncio.current_task()
        tasks = [task for task in asyncio.all_tasks() if task is not current]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.sleep(0)

    async def _serve(self, reader, writer):
        upstream = None
        failed = True
        try:
            try:
                address = await asyncio.wait_for(_read_request(reader, writer), CONNECT_TIMEOUT_SEC)
                # One login for the tunnel's whole life, however it swaps meanwhile.
                config = self._config
                if config is None:
                    raise _Refused(REP_NETWORK_UNREACHABLE)
                upstream = await _open_tunnel(config, address)
            except _Refused as refused:
                if refused.code is not None:
                    writer.write(_reply(refused.code))
                failed = False
                return
            writer.write(_reply(REP_SUCCEEDED))
            await _relay((reader, writer), upstream)
            failed = False
        except Exception:
            pass
        finally:
            # A clean end flushes what is buffered (a refusal's reply); an
            # error or cancellation resets both sides.
            for stream in (writer, upstream[1] if upstream else None):
                if stream is None:
                    continue
                if failed:
                    stream.transport.abort()
                else:
                    stream.close()
