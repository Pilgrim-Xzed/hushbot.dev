"""Tests for browser egress (egress.py): a SOCKS5 client standing in for
Chromium, the real loopback listener, and a fake egress proxy speaking TLS 1.3
with a throwaway certificate (generated here with openssl, never committed).
Stdlib only, offline:

    python3 -m unittest discover -s infra/computer -p 'test_*.py'
"""

import hashlib
import os
import queue
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest

from egress import ALPN, Egress, EgressError, parse_config, parse_route

USERNAME = "machine-1"
PASSWORD = hashlib.sha256(b"synthetic egress password").hexdigest()
OTHER_PASSWORD = hashlib.sha256(b"another synthetic password").hexdigest()
LINK = "link:00000000-0000-4000-8000-000000000001"
LINK_PASSWORD = hashlib.sha256(b"synthetic link password").hexdigest()
OTHER_LINK = "link:00000000-0000-4000-8000-000000000002"
OTHER_LINK_PASSWORD = hashlib.sha256(b"another synthetic link password").hexdigest()
SITE = b"site.hush-test.invalid"
TIMEOUT_SEC = 10


def _make_certificate(directory):
    key, cert = os.path.join(directory, "key.pem"), os.path.join(directory, "cert.pem")
    subprocess.run(
        [
            # LibreSSL otherwise writes explicit curve parameters, which TLS refuses.
            "openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
            "-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-days", "1", "-subj", "/CN=test", "-keyout", key, "-out", cert,
        ],
        check=True,
        capture_output=True,
    )
    with open(cert, encoding="ascii") as handle:
        der = ssl.PEM_cert_to_DER_cert(handle.read())
    return cert, key, hashlib.sha256(der).hexdigest()


CERT = KEY = FINGERPRINT = None


def setUpModule():
    global CERT, KEY, FINGERPRINT
    if shutil.which("openssl") is None:
        return
    directory = tempfile.mkdtemp(prefix="hush-egress-test-")
    unittest.addModuleCleanup(shutil.rmtree, directory, ignore_errors=True)
    CERT, KEY, FINGERPRINT = _make_certificate(directory)


def _read_exactly(conn, count, record=None):
    data = b""
    while len(data) < count:
        chunk = conn.recv(count - len(data))
        if not chunk:
            raise EOFError("closed")
        data += chunk
        if record is not None:
            record["received"] += chunk
    return data


class FakeProxy:
    """apps/egress as far as a machine can tell: TLS 1.3 with ALPN, SOCKS5
    with an RFC 1929 login, then the site behind it, which echoes (or greets,
    then closes its end). Each connection leaves a record once it ends."""

    def __init__(self, password=PASSWORD, reply=0, alpn=True, site="echo", logins=None):
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.minimum_version = ssl.TLSVersion.TLSv1_3
        self.context.load_cert_chain(CERT, KEY)
        if alpn:
            self.context.set_alpn_protocols([ALPN])
        # Username -> password it accepts: the machine's unless given.
        self.logins = logins or {USERNAME: password}
        self.reply = reply
        self.site = site
        self.sessions = queue.Queue()
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.port = self.listener.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()

    def close(self):
        self.listener.close()

    def session(self):
        return self.sessions.get(timeout=TIMEOUT_SEC)

    def _accept(self):
        while True:
            try:
                raw, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(raw,), daemon=True).start()

    def _serve(self, raw):
        record = {"received": b"", "methods": None, "login": None, "request": None, "echoed": 0}
        raw.settimeout(TIMEOUT_SEC)
        conn = raw
        try:
            conn = self.context.wrap_socket(raw, server_side=True)
            _, count = _read_exactly(conn, 2, record)
            record["methods"] = _read_exactly(conn, count, record)
            conn.sendall(b"\x05\x02")
            _, length = _read_exactly(conn, 2, record)
            username = _read_exactly(conn, length, record).decode()
            password = _read_exactly(conn, _read_exactly(conn, 1, record)[0], record).decode()
            record["login"] = (username, password)
            if self.logins.get(username) != password:
                conn.sendall(b"\x01\x01")
                return
            conn.sendall(b"\x01\x00")
            head = _read_exactly(conn, 4, record)
            if head[3] == 3:
                length = _read_exactly(conn, 1, record)
                address = length + _read_exactly(conn, length[0] + 2, record)
            else:
                address = _read_exactly(conn, {1: 6, 4: 18}[head[3]], record)
            record["request"] = head + address
            conn.sendall(bytes([5, self.reply, 0, 1, 0, 0, 0, 0, 0, 0]))
            if self.reply:
                return
            if self.site == "greet":
                conn.sendall(b"hello from the site")
                conn.unwrap()
                return
            while True:
                chunk = conn.recv(65_536)
                if not chunk:
                    return
                record["echoed"] += len(chunk)
                conn.sendall(chunk)
        except (OSError, EOFError, KeyError):
            pass
        finally:
            conn.close()
            self.sessions.put(record)


class Browser:
    """Chromium's side of SOCKS5, on a blocking socket."""

    def __init__(self, port):
        self.conn = socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT_SEC)

    def connect(self, name=SITE, port=443, methods=b"\x00", command=1, atyp=3):
        """The listener's choice of method, then its reply code (None when it
        refused the greeting)."""
        self.conn.sendall(bytes([5, len(methods)]) + methods)
        choice = _read_exactly(self.conn, 2)
        if choice != b"\x05\x00":
            return choice, None
        address = bytes([len(name)]) + name if atyp == 3 else name
        self.conn.sendall(bytes([5, command, 0, atyp]) + address + port.to_bytes(2, "big"))
        reply = _read_exactly(self.conn, 10)
        self.assert_reply_shape(reply)
        return choice, reply[1]

    @staticmethod
    def assert_reply_shape(reply):
        if reply[0] != 5 or reply[2:] != b"\x00\x01" + bytes(6):
            raise AssertionError("malformed SOCKS reply")

    def closed(self):
        """Whether the listener ended the connection (EOF or reset)."""
        try:
            return self.conn.recv(1) == b""
        except ConnectionResetError:
            return True

    def close(self):
        self.conn.close()


def _free_base_port(displays=1):
    """A base port whose ports for displays 1 to `displays` are free just now."""
    while True:
        with socket.create_server(("127.0.0.1", 0)) as probe:
            base = probe.getsockname()[1] - 1
            try:
                for number in range(2, displays + 1):
                    socket.create_server(("127.0.0.1", base + number)).close()
            except (OSError, OverflowError):
                continue
            return base


def _config(proxy=None, fingerprint=None, password=PASSWORD, port=None):
    return parse_config({
        "host": "127.0.0.1",
        "port": port if port is not None else proxy.port,
        "fingerprint": fingerprint or FINGERPRINT,
        "username": USERNAME,
        "password": password,
    })


class EgressTunnelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if CERT is None:
            raise unittest.SkipTest("openssl is needed for a throwaway certificate")

    def setUp(self):
        self.egress = Egress((1,), base_port=_free_base_port())
        self.assertTrue(self.egress.start())
        self.addCleanup(self.egress.stop)
        self.port = self.egress.port(1)

    def proxy(self, **options):
        proxy = FakeProxy(**options)
        self.addCleanup(proxy.close)
        return proxy

    def browser(self):
        browser = Browser(self.port)
        self.addCleanup(browser.close)
        return browser

    def test_tunnel_logs_in_forwards_the_name_and_pumps_bytes_both_ways(self):
        proxy = self.proxy()
        self.egress.configure(_config(proxy))
        browser = self.browser()
        self.assertEqual(browser.connect(port=8443), (b"\x05\x00", 0))
        payload = os.urandom(512 * 1024)
        sender = threading.Thread(target=browser.conn.sendall, args=(payload,))
        sender.start()
        self.assertEqual(_read_exactly(browser.conn, len(payload)), payload)
        sender.join(TIMEOUT_SEC)
        browser.close()
        record = proxy.session()
        # Only the login method is offered; the name travels as a name.
        self.assertEqual(record["methods"], b"\x02")
        self.assertEqual(record["login"], (USERNAME, PASSWORD))
        self.assertEqual(
            record["request"], b"\x05\x01\x00\x03" + bytes([len(SITE)]) + SITE + (8443).to_bytes(2, "big")
        )
        self.assertEqual(record["echoed"], len(payload))

    def test_address_types_are_forwarded_byte_for_byte(self):
        proxy = self.proxy()
        self.egress.configure(_config(proxy))
        for atyp, address in ((1, bytes([192, 0, 2, 10])), (4, bytes(15) + b"\x01")):
            with self.subTest(atyp=atyp):
                browser = self.browser()
                self.assertEqual(browser.connect(name=address, atyp=atyp, port=80), (b"\x05\x00", 0))
                browser.close()
                self.assertEqual(
                    proxy.session()["request"], bytes([5, 1, 0, atyp]) + address + (80).to_bytes(2, "big")
                )

    def test_the_sites_end_reaches_the_browser_as_a_half_close(self):
        self.egress.configure(_config(self.proxy(site="greet")))
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 0))
        greeting = b"hello from the site"
        self.assertEqual(_read_exactly(browser.conn, len(greeting)), greeting)
        self.assertEqual(browser.conn.recv(1), b"")

    def test_without_a_login_every_connect_fails_closed(self):
        proxy = self.proxy()
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 3))
        self.assertTrue(browser.closed())
        # Nothing was dialed: not the proxy, and never the site directly.
        with self.assertRaises(queue.Empty):
            proxy.sessions.get(timeout=0.2)

    def test_pin_mismatch_refuses_before_any_byte_reaches_the_proxy(self):
        proxy = self.proxy()
        self.egress.configure(_config(proxy, fingerprint="0" * 64))
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 1))
        self.assertTrue(browser.closed())
        record = proxy.session()
        self.assertEqual(record["received"], b"")
        self.assertIsNone(record["login"])

    def test_a_proxy_without_the_protocol_is_refused_before_the_login(self):
        proxy = self.proxy(alpn=False)
        self.egress.configure(_config(proxy))
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 1))
        self.assertEqual(proxy.session()["received"], b"")

    def test_unreachable_proxy_fails_closed(self):
        with socket.create_server(("127.0.0.1", 0)) as probe:
            closed_port = probe.getsockname()[1]
        self.egress.configure(_config(port=closed_port))
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 3))
        self.assertTrue(browser.closed())

    def test_proxy_reply_codes_reach_the_browser(self):
        for code in (2, 4, 5, 6):
            with self.subTest(code=code):
                proxy = self.proxy(reply=code)
                self.egress.configure(_config(proxy))
                browser = self.browser()
                self.assertEqual(browser.connect(), (b"\x05\x00", code))
                self.assertTrue(browser.closed())

    def test_a_refused_login_is_a_general_failure(self):
        proxy = self.proxy(password=OTHER_PASSWORD)
        self.egress.configure(_config(proxy))
        browser = self.browser()
        self.assertEqual(browser.connect(), (b"\x05\x00", 1))
        self.assertIsNone(proxy.session()["request"])

    def test_browser_protocol_errors_are_answered_without_dialing(self):
        proxy = self.proxy()
        self.egress.configure(_config(proxy))
        cases = (
            ({"methods": b"\x02"}, (b"\x05\xff", None)),
            ({"command": 2}, (b"\x05\x00", 7)),
            ({"atyp": 9, "name": b"\x00"}, (b"\x05\x00", 8)),
        )
        for request, expected in cases:
            with self.subTest(request=request):
                browser = self.browser()
                self.assertEqual(browser.connect(**request), expected)
                self.assertTrue(browser.closed())
        with self.assertRaises(queue.Empty):
            proxy.sessions.get(timeout=0.2)

    def test_a_new_login_serves_new_tunnels_while_open_ones_keep_theirs(self):
        first, second = self.proxy(), self.proxy(password=OTHER_PASSWORD)
        self.egress.configure(_config(first))
        old = self.browser()
        self.assertEqual(old.connect(), (b"\x05\x00", 0))
        self.egress.configure(_config(second, password=OTHER_PASSWORD))
        new = self.browser()
        self.assertEqual(new.connect(), (b"\x05\x00", 0))
        for browser, message in ((old, b"still the first"), (new, b"now the second")):
            browser.conn.sendall(message)
            self.assertEqual(_read_exactly(browser.conn, len(message)), message)
        old.close()
        new.close()
        self.assertEqual(first.session()["login"], (USERNAME, PASSWORD))
        self.assertEqual(second.session()["login"], (USERNAME, OTHER_PASSWORD))


class EgressRoutingTests(unittest.TestCase):
    """Per display: the route of the screen bound to it (its owner's link at
    the relay, which is the same proxy), or the machine's login."""

    ROUTE = parse_route(LINK, LINK_PASSWORD)
    OTHER_ROUTE = parse_route(OTHER_LINK, OTHER_LINK_PASSWORD)

    @classmethod
    def setUpClass(cls):
        if CERT is None:
            raise unittest.SkipTest("openssl is needed for a throwaway certificate")

    def setUp(self):
        self.egress = Egress((1, 2, 3), base_port=_free_base_port(3))
        self.assertTrue(self.egress.start())
        self.addCleanup(self.egress.stop)
        self.proxy = self.relay()
        self.egress.configure(_config(self.proxy))
        for number in (1, 2, 3):
            self.egress.bind(number, f"bot-{number}")

    def relay(self, **options):
        proxy = FakeProxy(
            logins={USERNAME: PASSWORD, LINK: LINK_PASSWORD, OTHER_LINK: OTHER_LINK_PASSWORD}, **options
        )
        self.addCleanup(proxy.close)
        return proxy

    def browser(self, number):
        browser = Browser(self.egress.port(number))
        self.addCleanup(browser.close)
        return browser

    def tunnel(self, number):
        browser = self.browser(number)
        self.assertEqual(browser.connect(), (b"\x05\x00", 0))
        return browser

    def assert_open(self, browser, message=b"still open"):
        browser.conn.sendall(message)
        self.assertEqual(_read_exactly(browser.conn, len(message)), message)

    def login_of(self, browser):
        """The login the browser's tunnel used, once it ends."""
        browser.close()
        return self.proxy.session()["login"]

    def test_a_routed_screen_logs_in_with_its_link_and_the_others_with_the_machines(self):
        self.egress.set_routes({"bot-1": self.ROUTE})
        routed, other = self.tunnel(1), self.tunnel(2)
        self.assert_open(routed)
        self.assertEqual(self.login_of(routed), (LINK, LINK_PASSWORD))
        self.assertEqual(self.login_of(other), (USERNAME, PASSWORD))
        # The screen is what the route follows, not the display.
        self.egress.bind(3, "bot-1")
        self.assertEqual(self.login_of(self.tunnel(3)), (LINK, LINK_PASSWORD))

    def test_replacing_the_table_ends_only_the_tunnels_whose_login_changed(self):
        self.egress.set_routes({"bot-1": self.ROUTE, "bot-2": self.OTHER_ROUTE})
        dropped, kept, machine = self.tunnel(1), self.tunnel(2), self.tunnel(3)
        # bot-1 is left out; bot-2's route is an equal one.
        self.egress.set_routes({"bot-2": parse_route(OTHER_LINK, OTHER_LINK_PASSWORD)})
        self.assertTrue(dropped.closed())
        self.assertEqual(self.proxy.session()["login"], (LINK, LINK_PASSWORD))
        self.assert_open(kept)
        self.assert_open(machine)
        # Back to the machine's login, without the browser doing anything.
        self.assertEqual(self.login_of(self.tunnel(1)), (USERNAME, PASSWORD))
        self.assertEqual(self.login_of(kept), (OTHER_LINK, OTHER_LINK_PASSWORD))
        self.assertEqual(self.login_of(machine), (USERNAME, PASSWORD))

    def test_a_new_route_ends_the_machine_logins_tunnels_on_that_screen(self):
        before = self.tunnel(1)
        self.egress.set_routes({"bot-1": self.ROUTE})
        self.assertTrue(before.closed())
        self.assertEqual(self.proxy.session()["login"], (USERNAME, PASSWORD))
        self.assertEqual(self.login_of(self.tunnel(1)), (LINK, LINK_PASSWORD))

    def test_a_retiring_display_refuses_without_dialing_until_the_next_screen_starts(self):
        self.egress.set_routes({"bot-1": self.ROUTE})
        retiring, other = self.tunnel(1), self.tunnel(2)
        self.egress.unbind(1)
        self.assertTrue(retiring.closed())
        self.assertEqual(self.proxy.session()["login"], (LINK, LINK_PASSWORD))
        refused = self.browser(1)
        self.assertEqual(refused.connect(), (b"\x05\x00", 3))
        self.assertTrue(refused.closed())
        with self.assertRaises(queue.Empty):
            self.proxy.sessions.get(timeout=0.2)
        self.assert_open(other)
        # The next screen there has no route: the machine's login.
        self.egress.bind(1, "bot-new")
        self.assertEqual(self.login_of(self.tunnel(1)), (USERNAME, PASSWORD))

    def test_the_relays_refusal_reaches_the_browser(self):
        # A Mac that is offline: the relay answers 0x03, and nothing falls back.
        relay = self.relay(reply=3)
        self.egress.configure(_config(relay))
        self.egress.set_routes({"bot-1": self.ROUTE})
        browser = self.browser(1)
        self.assertEqual(browser.connect(), (b"\x05\x00", 3))
        self.assertTrue(browser.closed())
        self.assertEqual(relay.session()["login"], (LINK, LINK_PASSWORD))
        with self.assertRaises(queue.Empty):
            self.proxy.sessions.get(timeout=0.2)

    def test_a_route_without_the_machines_login_fails_closed(self):
        self.egress.configure(None)
        self.egress.set_routes({"bot-1": self.ROUTE})
        browser = self.browser(1)
        self.assertEqual(browser.connect(), (b"\x05\x00", 3))
        with self.assertRaises(queue.Empty):
            self.proxy.sessions.get(timeout=0.2)


class EgressLifecycleTests(unittest.TestCase):
    def test_start_listens_once_on_every_display_and_only_on_loopback(self):
        base = _free_base_port()
        egress = Egress((1,), base_port=base)
        self.assertEqual(egress.port(1), base + 1)
        self.assertTrue(egress.start())
        self.addCleanup(egress.stop)
        self.assertFalse(egress.start())
        with socket.create_connection(("127.0.0.1", base + 1), timeout=TIMEOUT_SEC):
            pass
        self.assertEqual(egress._servers[0].sockets[0].getsockname()[0], "127.0.0.1")

    def test_a_taken_port_fails_the_start_with_nothing_listening(self):
        taken = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(taken.close)
        base = taken.getsockname()[1] - 2
        egress = Egress((1, 2), base_port=base)
        with self.assertRaisesRegex(EgressError, "^egress failed to start$"):
            egress.start()
        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", base + 1), timeout=1).close()

    def test_a_failed_start_is_retried_by_the_next(self):
        taken = socket.create_server(("127.0.0.1", 0))
        base = taken.getsockname()[1] - 1
        egress = Egress((1,), base_port=base)
        self.addCleanup(egress.stop)
        with self.assertRaises(EgressError):
            egress.start()
        taken.close()
        self.assertTrue(egress.start())
        with socket.create_connection(("127.0.0.1", base + 1), timeout=TIMEOUT_SEC):
            pass

    def test_the_machines_ports_stay_below_linuxs_ephemeral_ports(self):
        # From 32768 up, any connection's local port could hold a listener's.
        egress = Egress(range(1, 22))
        self.assertEqual((egress.port(1), egress.port(21)), (30081, 30101))
        self.assertLess(egress.port(21), 32768)


class EgressConfigTests(unittest.TestCase):
    VALID = {
        "host": "34.19.49.85",
        "port": 443,
        "fingerprint": "ab" * 32,
        "username": "machine-1",
        "password": PASSWORD,
    }

    def test_valid_login_and_hostnames(self):
        config = parse_config(self.VALID)
        self.assertEqual((config.host, config.port, config.username), ("34.19.49.85", 443, "machine-1"))
        self.assertEqual(config.context.minimum_version, ssl.TLSVersion.TLSv1_3)
        self.assertNotIn(PASSWORD, repr(config))
        for host in ("egress.hush.example", "localhost", "a" * 63 + ".example"):
            self.assertEqual(parse_config({**self.VALID, "host": host}).host, host)
        self.assertEqual(parse_config({**self.VALID, "username": "M.1_a:b-c"}).username, "M.1_a:b-c")

    def test_anything_else_is_refused(self):
        invalid = [
            {k: v for k, v in self.VALID.items() if k != "password"},
            {**self.VALID, "screen": "bot-one"},
            {**self.VALID, "host": ""},
            {**self.VALID, "host": "a" * 254},
            {**self.VALID, "host": "999.1.1.1"},
            {**self.VALID, "host": "1.2.3"},
            {**self.VALID, "host": "-bad.example"},
            {**self.VALID, "host": "bad host"},
            {**self.VALID, "host": "example.com."},
            {**self.VALID, "host": "::1"},
            {**self.VALID, "host": 3},
            {**self.VALID, "port": 0},
            {**self.VALID, "port": 65_536},
            {**self.VALID, "port": "443"},
            {**self.VALID, "port": True},
            {**self.VALID, "fingerprint": "AB" * 32},
            {**self.VALID, "fingerprint": "ab:" * 31 + "ab"},
            {**self.VALID, "fingerprint": "ab" * 31},
            {**self.VALID, "username": ""},
            {**self.VALID, "username": "m" * 129},
            {**self.VALID, "username": "machine/1"},
            {**self.VALID, "username": "machine-1\n"},
            {**self.VALID, "password": PASSWORD.upper()},
            {**self.VALID, "password": PASSWORD + "\n"},
            {**self.VALID, "password": None},
            [],
        ]
        for body in invalid:
            with self.subTest(body=body if not isinstance(body, dict) else sorted(body.items())):
                with self.assertRaisesRegex(ValueError, "^invalid egress$"):
                    parse_config(body)

    def test_a_route_is_a_link_login_and_nothing_else(self):
        route = parse_route(LINK, LINK_PASSWORD)
        self.assertEqual((route.username, route.password), (LINK, LINK_PASSWORD))
        self.assertNotIn(LINK_PASSWORD, repr(route))
        self.assertEqual(route, parse_route(LINK, LINK_PASSWORD))
        invalid = [
            # A machine's login is never a route.
            ("machine-1", LINK_PASSWORD),
            ("link:", LINK_PASSWORD),
            ("link:not-a-link-id", LINK_PASSWORD),
            (LINK.upper(), LINK_PASSWORD),
            ("link:0000000A-0000-4000-8000-000000000001", LINK_PASSWORD),
            (LINK + "\n", LINK_PASSWORD),
            (LINK[:-1], LINK_PASSWORD),
            (" " + LINK, LINK_PASSWORD),
            (None, LINK_PASSWORD),
            (LINK, LINK_PASSWORD.upper()),
            (LINK, LINK_PASSWORD[:-1]),
            (LINK, LINK_PASSWORD + "\n"),
            (LINK, 7),
        ]
        for username, password in invalid:
            with self.subTest(username=username):
                with self.assertRaisesRegex(ValueError, "^invalid egress$"):
                    parse_route(username, password)


if __name__ == "__main__":
    unittest.main()
