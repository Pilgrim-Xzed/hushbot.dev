"""Unit tests for the cookie bridge's merge (cookies.py). Stdlib only:

    python3 -m unittest discover -s infra/computer -p 'test_*.py'
"""

import unittest

from cookies import (
    ABSENT,
    MAX_TOMBSTONES,
    Peer,
    Plan,
    cookie_key,
    fingerprint,
    from_extension,
    index_cookies,
    is_device_bound,
    merge,
    remove_details,
    set_details,
    settle,
)

NOW = 1_800_000_000.0
LATER = NOW + 86_400.0


def cookie(name, value, domain=".example.test", path="/", **extra):
    base = {
        "name": name,
        "value": value,
        "domain": domain,
        "path": path,
        "expires": LATER,
        "session": False,
        "secure": True,
        "httpOnly": True,
        "sameSite": "Lax",
        "sourceScheme": "Secure",
        "sourcePort": 443,
        "priority": "Medium",
    }
    return {**base, **extra}


def session_cookie(name, value, **extra):
    return cookie(name, value, expires=-1, session=True, **extra)


def jar(*cookies):
    return index_cookies(list(cookies))


def values(cookies):
    return {key[0]: cookie["value"] for key, cookie in cookies.items()}


def names(cookies):
    return [cookie["name"] for cookie in cookies]


def apply(cookies, plan):
    """What a browser that takes every change holds after a plan."""
    held = dict(cookies)
    for item in plan.set:
        held[cookie_key(item)] = item
    for item in plan.delete:
        held.pop(cookie_key(item), None)
    return held


class Machine:
    """Drives merge and settle like the bridge does, against in-memory jars."""

    def __init__(self):
        self.shared, self.tombstones, self.peers = {}, {}, {}
        self.jars = {}
        self.refuse = {}

    def tick(self, now=NOW):
        snapshots = [(browser_id, dict(self.jars[browser_id])) for browser_id in self.jars]
        self.shared, self.tombstones, plans = merge(
            self.shared, self.tombstones, self.peers, snapshots, now
        )
        for browser_id, snapshot in snapshots:
            plan = plans[browser_id]
            refusing = self.refuse.get(browser_id, set())
            accepted = Plan(
                [item for item in plan.set if item["name"] not in refusing],
                [item for item in plan.delete if item["name"] not in refusing],
            )
            self.jars[browser_id] = apply(self.jars[browser_id], accepted)
            peer = self.peers.get(browser_id)
            self.peers[browser_id] = settle(
                snapshot,
                plan,
                self.jars[browser_id],
                self.shared,
                peer.refused if peer is not None else {},
            )
        return plans


class KeyTest(unittest.TestCase):
    def test_key_is_name_domain_path_and_partition(self):
        plain = cookie("sid", "1")
        top = "https://a.test"
        key = {"topLevelSite": top, "hasCrossSiteAncestor": False}
        partitioned = cookie("sid", "1", partitionKey=key)
        reordered = cookie("sid", "1", partitionKey=dict(reversed(list(key.items()))))
        self.assertNotEqual(cookie_key(plain), cookie_key(partitioned))
        self.assertEqual(cookie_key(partitioned), cookie_key(reordered))
        self.assertNotEqual(cookie_key(plain), cookie_key(cookie("sid", "1", path="/app")))
        host_only = cookie("sid", "1", domain="example.test")
        self.assertNotEqual(cookie_key(plain), cookie_key(host_only))

    def test_index_skips_what_cannot_be_carried(self):
        indexed = index_cookies(
            [
                cookie("ok", "1"),
                cookie("opaque", "1", partitionKeyOpaque=True),
                cookie("nodomain", "1", domain=""),
                cookie("dot", "1", domain="."),
                cookie("slash", "1", domain="a.test/evil"),
                cookie("nopath", "1", path="app"),
                cookie("inf", "1", expires=float("inf")),
                {"name": "novalue", "domain": "a.test", "path": "/"},
                "not a cookie",
            ]
        )
        self.assertEqual(values(indexed), {"ok": "1"})

    def test_cloudflare_device_cookies_never_enter_the_bridge(self):
        indexed = index_cookies(
            [
                cookie("cf_clearance", "1"),
                cookie("__cf_bm", "1"),
                cookie("_cf_bm", "1"),
                cookie("cf_chl_rc_m", "1"),
                cookie("cf_chl_3", "1"),
                cookie("sid", "1"),
                # Names that merely begin with cf are an ordinary site's own.
                cookie("cfz_session", "1"),
            ]
        )
        self.assertEqual(values(indexed), {"sid": "1", "cfz_session": "1"})
        # Dropped on the way in from a browser too, so no snapshot ever holds one.
        self.assertEqual(index_cookies([from_extension(extension_cookie("cf_clearance", "x"))]), {})

    def test_a_clearance_stays_on_the_screen_that_earned_it(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"), cookie("cf_clearance", "device-a"))
        machine.jars["b"] = jar(cookie("__cf_bm", "device-b"))
        plans = machine.tick()
        self.assertEqual(values(machine.shared), {"sid": "1"})
        self.assertEqual(names(plans["b"].set), ["sid"])
        # Neither browser is asked to give one up or take one on.
        self.assertEqual(plans["a"], Plan([], []))
        self.assertEqual(plans["b"].delete, [])

    def test_expiry_compares_to_the_second(self):
        drifted = cookie("sid", "1", expires=LATER + 0.000001)
        self.assertEqual(fingerprint(cookie("sid", "1")), fingerprint(drifted))
        extended = cookie("sid", "1", expires=LATER + 60)
        self.assertNotEqual(fingerprint(cookie("sid", "1")), fingerprint(extended))
        self.assertEqual(fingerprint(session_cookie("sid", "1"))[1], None)


class MergeTest(unittest.TestCase):
    def test_first_browser_seeds_the_shared_set(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"), session_cookie("csrf", "x"))
        plans = machine.tick()
        self.assertEqual(values(machine.shared), {"sid": "1", "csrf": "x"})
        self.assertEqual(plans["a"], Plan([], []))

    def test_new_browsers_union_and_the_earlier_one_keeps_a_conflict(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "a"), cookie("only-a", "1"))
        machine.jars["b"] = jar(cookie("sid", "b"), cookie("only-b", "1"))
        plans = machine.tick()
        self.assertEqual(values(machine.shared), {"sid": "a", "only-a": "1", "only-b": "1"})
        self.assertEqual(names(plans["a"].set), ["only-b"])
        self.assertEqual(names(plans["b"].set), ["sid", "only-a"])
        self.assertEqual(values(machine.jars["a"]), values(machine.jars["b"]))

    def test_a_sign_in_reaches_every_browser(self):
        machine = Machine()
        machine.jars["a"] = jar()
        machine.jars["b"] = jar()
        machine.tick()
        machine.jars["a"] = jar(cookie("sid", "signed-in"))
        machine.tick()
        self.assertEqual(values(machine.jars["b"]), {"sid": "signed-in"})
        # Settled: nothing left to change.
        plans = machine.tick()
        self.assertEqual(plans, {"a": Plan([], []), "b": Plan([], [])})

    def test_updates_and_deletions_propagate(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"), cookie("theme", "dark"))
        machine.jars["b"] = jar()
        machine.tick()
        machine.jars["b"] = jar(cookie("sid", "2"), cookie("theme", "dark"))
        machine.tick()
        self.assertEqual(values(machine.jars["a"]), {"sid": "2", "theme": "dark"})
        machine.jars["a"] = jar(cookie("theme", "dark"))
        plans = machine.tick()
        self.assertEqual(names(plans["b"].delete), ["sid"])
        self.assertEqual(values(machine.jars["b"]), {"theme": "dark"})

    def test_the_later_browser_wins_a_same_tick_conflict(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "0"), cookie("pref", "0"))
        machine.jars["b"] = jar()
        machine.tick()
        machine.jars["a"] = jar(cookie("sid", "from-a"), cookie("pref", "from-a"))
        machine.jars["b"] = jar(cookie("sid", "from-b"))  # and b deleted pref
        machine.tick()
        self.assertEqual(values(machine.shared), {"sid": "from-b"})
        self.assertEqual(values(machine.jars["a"]), {"sid": "from-b"})

    def test_a_stale_new_browser_cannot_overwrite_a_fresher_session(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "fresh"))
        machine.tick()
        machine.jars["b"] = jar(cookie("sid", "stale"), cookie("extra", "1"))
        plans = machine.tick()
        self.assertEqual(values(machine.shared), {"sid": "fresh", "extra": "1"})
        self.assertEqual(names(plans["b"].set), ["sid"])
        self.assertEqual(values(machine.jars["b"]), {"sid": "fresh", "extra": "1"})

    def test_a_stale_new_browser_cannot_revive_a_sign_out(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.tick()
        machine.jars["a"] = jar()  # signed out
        machine.tick()
        self.assertIn(cookie_key(cookie("sid", "1")), machine.tombstones)
        machine.jars["b"] = jar(cookie("sid", "1"))  # a profile from before the sign-out
        plans = machine.tick()
        self.assertEqual(machine.shared, {})
        self.assertEqual(names(plans["b"].delete), ["sid"])
        self.assertEqual(machine.jars["b"], {})

    def test_a_same_tick_sign_out_wins_over_a_new_browser(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.tick()
        machine.jars["a"] = jar()
        machine.jars["b"] = jar(cookie("sid", "1"))
        machine.tick()
        self.assertEqual(machine.jars["b"], {})

    def test_signing_in_again_clears_the_tombstone(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.tick()
        machine.jars["a"] = jar()
        machine.tick()
        machine.jars["a"] = jar(cookie("sid", "2"))
        machine.tick()
        self.assertEqual(machine.tombstones, {})
        machine.jars["b"] = jar()
        machine.tick()
        self.assertEqual(values(machine.jars["b"]), {"sid": "2"})

    def test_session_cookies_are_carried_as_sessions(self):
        machine = Machine()
        machine.jars["a"] = jar(session_cookie("csrf", "x"))
        machine.jars["b"] = jar()
        plans = machine.tick()
        (carried,) = plans["b"].set
        self.assertNotIn("expirationDate", set_details(carried))

    def test_expired_cookies_leave_the_shared_set(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("short", "1", expires=NOW + 10))
        machine.tick()
        del machine.jars["a"]
        machine.tick(now=NOW + 20)
        self.assertEqual(machine.shared, {})

    def test_tombstones_are_bounded(self):
        stale = {("old", ".example.test", "/", ""): None}
        recent = {(str(n), ".example.test", "/", ""): None for n in range(MAX_TOMBSTONES)}
        tombstones = {**stale, **recent}
        peers = {"a": Peer(jar(cookie("sid", "1")), {})}
        _, kept, _ = merge({}, tombstones, peers, [("a", {})], NOW)
        self.assertEqual(len(kept), MAX_TOMBSTONES)
        self.assertNotIn(("old", ".example.test", "/", ""), kept)
        self.assertIn(cookie_key(cookie("sid", "1")), kept)

    def test_merge_leaves_its_inputs_alone(self):
        shared = jar(cookie("sid", "1"))
        tombstones = {}
        peers = {"a": Peer(jar(cookie("sid", "1")), {})}
        snapshots = [("a", jar(cookie("sid", "2")))]
        merge(shared, tombstones, peers, snapshots, NOW)
        self.assertEqual(values(shared), {"sid": "1"})
        self.assertEqual(values(peers["a"].baseline), {"sid": "1"})


class RefusalTest(unittest.TestCase):
    def test_a_refused_cookie_is_not_a_deletion_and_not_retried(self):
        machine = Machine()
        machine.refuse["b"] = {"sid"}
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.jars["b"] = jar()
        plans = machine.tick()
        self.assertEqual(names(plans["b"].set), ["sid"])
        self.assertEqual(machine.jars["b"], {})
        sid = cookie("sid", "1")
        self.assertEqual(machine.peers["b"].refused, {cookie_key(sid): fingerprint(sid)})
        plans = machine.tick()
        # Not retried, and a still holds it: b's refusal did not read as a sign-out.
        self.assertEqual(plans["b"], Plan([], []))
        self.assertEqual(values(machine.jars["a"]), {"sid": "1"})

    def test_a_refusal_is_retried_once_the_shared_value_changes(self):
        machine = Machine()
        machine.refuse["b"] = {"sid"}
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.jars["b"] = jar()
        machine.tick()
        machine.refuse["b"] = set()
        machine.jars["a"] = jar(cookie("sid", "2"))
        machine.tick()
        self.assertEqual(values(machine.jars["b"]), {"sid": "2"})
        self.assertEqual(machine.peers["b"].refused, {})

    def test_a_refused_deletion_is_not_retried(self):
        machine = Machine()
        machine.jars["a"] = jar(cookie("sid", "1"))
        machine.jars["b"] = jar()
        machine.tick()
        machine.refuse["b"] = {"sid"}
        machine.jars["a"] = jar()
        plans = machine.tick()
        self.assertEqual(names(plans["b"].delete), ["sid"])
        self.assertEqual(machine.peers["b"].refused, {cookie_key(cookie("sid", "1")): ABSENT})
        self.assertEqual(machine.tick()["b"], Plan([], []))

    def test_a_change_made_while_a_plan_applies_still_counts(self):
        snapshot = jar(cookie("theme", "light"))
        plan = Plan([cookie("sid", "1")], [])
        # The user switched the theme between the snapshot and the re-read.
        after = jar(cookie("sid", "1"), cookie("theme", "dark"))
        shared = jar(cookie("sid", "1"), cookie("theme", "light"))
        peer = settle(snapshot, plan, after, shared, {})
        self.assertEqual(values(peer.baseline), {"sid": "1", "theme": "light"})
        merged, _, plans = merge(shared, {}, {"b": peer}, [("b", after)], NOW)
        self.assertEqual(values(merged), {"sid": "1", "theme": "dark"})
        self.assertEqual(plans["b"], Plan([], []))


def extension_cookie(name, value, domain="example.test", host_only=False, **extra):
    """A chrome.cookies Cookie as the hush extension reads it."""
    base = {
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
    }
    return {**base, **extra}


class ExtensionShapeTest(unittest.TestCase):
    def test_extension_cookies_take_the_bridge_shape(self):
        shaped = from_extension(extension_cookie("sid", "1"))
        self.assertEqual(
            shaped,
            {
                "name": "sid",
                "value": "1",
                "domain": ".example.test",
                "path": "/",
                "secure": True,
                "httpOnly": True,
                "session": False,
                "expires": LATER,
                "sameSite": "Lax",
            },
        )

    def test_host_only_decides_the_leading_dot(self):
        host = from_extension(extension_cookie("sid", "1", domain="app.example.test", host_only=True))
        self.assertEqual(host["domain"], "app.example.test")
        # Whatever the domain string says, a cookie that is not host-only is a domain cookie.
        loose = from_extension({**extension_cookie("sid", "1"), "domain": "example.test"})
        self.assertEqual(loose["domain"], ".example.test")

    def test_sessions_and_unspecified_same_site(self):
        shaped = from_extension(
            extension_cookie("csrf", "x", session=True, expirationDate=None, sameSite="unspecified")
        )
        self.assertEqual((shaped["session"], shaped["expires"]), (True, -1))
        self.assertNotIn("sameSite", shaped)
        self.assertEqual(from_extension(extension_cookie("x", "1", sameSite="no_restriction"))["sameSite"], "None")

    def test_partitioned_and_malformed_cookies_are_not_carried(self):
        partitioned = extension_cookie("embed", "1", partitionKey={"topLevelSite": "https://top.test"})
        self.assertIsNone(from_extension(partitioned))
        self.assertIsNone(from_extension({"name": "x"}))
        self.assertIsNone(from_extension("not a cookie"))
        # A shaped cookie with no name is dropped by index_cookies, like any malformed one.
        self.assertEqual(index_cookies([from_extension(extension_cookie(None, "1"))]), {})

    def test_a_cookie_survives_the_round_trip_to_another_browser(self):
        for original in (
            extension_cookie("sid", "1"),
            extension_cookie("sid", "1", domain="app.example.test", host_only=True, path="/inbox"),
            extension_cookie("csrf", "x", session=True, expirationDate=None, secure=False, sameSite="strict"),
        ):
            shaped = from_extension(original)
            details = set_details(shaped)
            # What chrome.cookies.set would store, read back the way the extension reads it.
            stored = {
                "name": details["name"],
                "value": details["value"],
                "domain": details.get("domain", details["url"].split("/")[2]),
                "hostOnly": "domain" not in details,
                "path": details["path"],
                "secure": details["secure"],
                "httpOnly": details["httpOnly"],
                "sameSite": details["sameSite"],
                "session": "expirationDate" not in details,
                "expirationDate": details.get("expirationDate"),
            }
            self.assertEqual(fingerprint(from_extension(stored)), fingerprint(shaped))
            self.assertEqual(cookie_key(from_extension(stored)), cookie_key(shaped))


class DetailsTest(unittest.TestCase):
    def test_host_only_cookies_go_by_url(self):
        details = set_details(cookie("sid", "1", domain="app.example.test", path="/inbox"))
        self.assertNotIn("domain", details)
        self.assertEqual(details["url"], "https://app.example.test/inbox")
        self.assertEqual(details["path"], "/inbox")

    def test_domain_cookies_keep_their_domain(self):
        details = set_details(cookie("sid", "1"))
        self.assertEqual(details["domain"], ".example.test")
        self.assertEqual(details["url"], "https://example.test/")

    def test_only_a_secure_cookie_goes_over_https(self):
        insecure = cookie("pref", "1", domain="127.0.0.1", secure=False)
        self.assertEqual(set_details(insecure)["url"], "http://127.0.0.1/")
        self.assertEqual(remove_details(insecure), {"url": "http://127.0.0.1/", "name": "pref"})

    def test_attributes_are_carried(self):
        details = set_details(cookie("sid", "1", sameSite="None"))
        self.assertEqual(details["expirationDate"], LATER)
        self.assertEqual(details["sameSite"], "no_restriction")
        self.assertTrue(details["secure"])
        self.assertTrue(details["httpOnly"])
        self.assertEqual(set_details(cookie("sid", "1", sameSite=None))["sameSite"], "unspecified")
        self.assertEqual(set_details(cookie("sid", "1", sameSite="Strict"))["sameSite"], "strict")

    def test_remove_names_the_cookie_by_url_and_name(self):
        details = remove_details(cookie("sid", "1", domain="app.example.test", path="/inbox"))
        self.assertEqual(details, {"url": "https://app.example.test/inbox", "name": "sid"})


class CloudflareCookieTest(unittest.TestCase):
    NAMES = ["cf_clearance", "__cf_bm", "__cflb", "_cfuvid", "__cfruid", "cf_chl_rc_ni", "__cf_chl_tk"]

    def test_device_bound_names(self):
        for name in self.NAMES:
            self.assertTrue(is_device_bound(name), name)
        for name in ("sid", "cf", "my_cf_clearance", "session", None):
            self.assertFalse(is_device_bound(name), name)

    def test_index_skips_cloudflare(self):
        cookies = [cookie(name, "v", domain=".shop.example.test") for name in self.NAMES]
        cookies.append(cookie("sid", "v", domain=".shop.example.test"))
        self.assertEqual([key[0] for key in index_cookies(cookies)], ["sid"])

    def test_from_extension_skips_cloudflare(self):
        raw = {"name": "cf_clearance", "value": "x", "domain": ".shop.example.test", "path": "/",
               "hostOnly": False, "session": True}
        self.assertIsNone(from_extension(raw))
        self.assertIsNotNone(from_extension({**raw, "name": "sid"}))

    def test_merge_never_copies_or_deletes_clearance(self):
        a = index_cookies([cookie("cf_clearance", "A", domain=".shop.example.test"),
                           cookie("sid", "s", domain=".shop.example.test")])
        b = index_cookies([cookie("cf_clearance", "B", domain=".shop.example.test")])
        shared, _, plans = merge({}, {}, {}, [("a", a), ("b", b)], NOW)
        self.assertEqual([key[0] for key in shared], ["sid"])
        for plan in plans.values():
            self.assertFalse([c for c in plan.set + plan.delete if c["name"] == "cf_clearance"])


if __name__ == "__main__":
    unittest.main()
