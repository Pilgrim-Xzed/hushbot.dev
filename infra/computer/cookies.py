"""Cookie merge for the hush computer's cookie bridge (browser.py).

Every screen of a machine runs its own Chromium profile, so a sign-in would
stay on the screen that made it. The bridge reads each live browser's cookies
every couple of seconds and brings all of them to one shared set; this module
decides what that set is and what each browser must change. It is pure and
stdlib-only, without I/O, so it is unit-tested anywhere (test_cookies.py).

Cookies are kept in one shape (the fields of a DevTools Network.Cookie: a
domain cookie's domain has a leading dot, a session cookie has expires -1),
keyed like Chromium's own store by (name, domain, path, partitionKey).
from_extension() brings the hush extension's chrome.cookies objects to it;
set_details() and remove_details() turn it back into chrome.cookies calls.
One tick:

- a browser synced before contributes its changes since then (adds, updates,
  deletions); when two browsers change one cookie in the same tick, the later
  one wins;
- a browser seen for the first time contributes only cookies the shared set
  lacks and has not deleted: its profile may be stale and must not overwrite
  a fresher session or revive a signed-out one;
- then every browser is brought to the shared set.

A browser may refuse a cookie. Its baseline (what it held after the sync) then
records what it really holds, so a refusal never reads as a deletion next
tick, and the refusal is not retried until the shared value changes.
"""

import json
import math
from collections import namedtuple

# Deleted keys remembered so a stale profile cannot revive them, oldest dropped first.
MAX_TOMBSTONES = 10_000
# chrome.cookies sameSite values and the stored ones; "unspecified" stores none.
EXTENSION_SAME_SITE = {"no_restriction": "None", "lax": "Lax", "strict": "Strict"}
SAME_SITE_EXTENSION = {stored: given for given, stored in EXTENSION_SAME_SITE.items()}
# Characters that would break the URL a cookie is re-set through.
_UNSAFE_DOMAIN = set(" \t\r\n/\\?#@")
# Cloudflare ties its clearance and bot-management cookies to the visitor's
# device and network. Carried to another screen they are useless at best and a
# challenge loop at worst, so each browser keeps its own.
UNBRIDGED_NAMES = frozenset({"cf_clearance", "__cf_bm", "_cf_bm"})
UNBRIDGED_PREFIXES = ("cf_chl_",)

# Cloudflare's bot-management cookies. cf_clearance is bound to the browser
# (and IP) that solved the challenge, so a copy on another screen is at best
# unreliable. The bridge filters them out of browser snapshots and never
# copies or deletes them. The extension still reads all cookies on each tick.
CLOUDFLARE_COOKIE_NAMES = frozenset({"cf_clearance", "__cf_bm", "__cflb", "_cfuvid", "__cfruid", "__cfwaitingroom"})
CLOUDFLARE_COOKIE_PREFIXES = ("cf_chl_", "__cf_chl_")


def is_device_bound(name):
    """A cookie that belongs to one browser alone and must not be bridged."""
    return isinstance(name, str) and (
        name in CLOUDFLARE_COOKIE_NAMES or name.startswith(CLOUDFLARE_COOKIE_PREFIXES)
    )


# The fingerprint of a cookie a browser should not hold.
ABSENT = ("absent",)

# What a browser held after its last sync (key -> cookie), and the shared
# state it would not take (key -> fingerprint, ABSENT for a refused deletion).
Peer = namedtuple("Peer", "baseline refused")
# Cookies one browser must set, and its own cookies it must delete.
Plan = namedtuple("Plan", "set delete")


def cookie_key(cookie):
    partition = cookie.get("partitionKey")
    return (
        cookie["name"],
        cookie["domain"],
        cookie["path"],
        "" if partition is None else json.dumps(partition, sort_keys=True, separators=(",", ":")),
    )


def is_session(cookie):
    expires = cookie.get("expires")
    return (
        cookie.get("session") is True
        or not isinstance(expires, (int, float))
        or isinstance(expires, bool)
        or expires < 0
    )


def fingerprint(cookie):
    """What makes two copies of one cookie the same. Expiry compares to the
    second: it round-trips through Chromium's microsecond clock."""
    return (
        cookie["value"],
        None if is_session(cookie) else round(cookie["expires"]),
        bool(cookie.get("secure")),
        bool(cookie.get("httpOnly")),
        cookie.get("sameSite"),
        cookie.get("sourceScheme"),
    )


def bridged(name):
    """Whether a cookie of this name travels between screens at all."""
    return name not in UNBRIDGED_NAMES and not name.startswith(UNBRIDGED_PREFIXES)


def _carriable(cookie):
    if not isinstance(cookie, dict) or cookie.get("partitionKeyOpaque"):
        return False
    name, value = cookie.get("name"), cookie.get("value")
    domain, path = cookie.get("domain"), cookie.get("path")
    if not (isinstance(name, str) and isinstance(value, str)) or not bridged(name):
        return False
    if is_device_bound(name):
        return False
    if not isinstance(domain, str) or domain.lstrip(".") == "" or _UNSAFE_DOMAIN & set(domain):
        return False
    if not isinstance(path, str) or not path.startswith("/"):
        return False
    expires = cookie.get("expires")
    if isinstance(expires, float) and not math.isfinite(expires):
        return False
    return True


def index_cookies(cookies):
    """A getCookies list keyed by cookie_key, without the cookies the bridge
    cannot carry (malformed, or partitioned under an opaque key) or must not
    (Cloudflare's device-bound ones)."""
    return {cookie_key(cookie): cookie for cookie in cookies if _carriable(cookie)}


def _expired(cookie, now):
    return not is_session(cookie) and cookie["expires"] <= now


def target(shared, key):
    return fingerprint(shared[key]) if key in shared else ABSENT


def merge(shared, tombstones, peers, snapshots, now):
    """One bridge tick, without I/O.

    shared      key -> cookie: the shared set after the last tick.
    tombstones  key -> None: keys deleted from the shared set, oldest first.
    peers       browser id -> Peer, for browsers synced before.
    snapshots   [(browser id, key -> cookie)] read this tick, in launch order.
    now         Unix seconds; expired cookies leave the shared set.

    Returns (shared, tombstones, plans) with plans: browser id -> Plan. The
    inputs are not modified.
    """
    shared = {key: cookie for key, cookie in shared.items() if not _expired(cookie, now)}
    tombstones = dict(tombstones)
    for browser_id, cookies in snapshots:
        peer = peers.get(browser_id)
        if peer is None:
            continue
        for key, cookie in cookies.items():
            before = peer.baseline.get(key)
            if before is None or fingerprint(before) != fingerprint(cookie):
                shared[key] = cookie
                tombstones.pop(key, None)
        for key in peer.baseline:
            if key not in cookies:
                shared.pop(key, None)
                tombstones.pop(key, None)
                tombstones[key] = None
    for browser_id, cookies in snapshots:
        if browser_id in peers:
            continue
        for key, cookie in cookies.items():
            if key not in shared and key not in tombstones:
                shared[key] = cookie
    while len(tombstones) > MAX_TOMBSTONES:
        del tombstones[next(iter(tombstones))]

    plans = {}
    for browser_id, cookies in snapshots:
        peer = peers.get(browser_id)
        refused = peer.refused if peer is not None else {}
        plan = Plan([], [])
        for key in [*shared, *(key for key in cookies if key not in shared)]:
            want = target(shared, key)
            have = fingerprint(cookies[key]) if key in cookies else ABSENT
            if want == have or refused.get(key) == want:
                continue
            if key in shared:
                plan.set.append(shared[key])
            else:
                plan.delete.append(cookies[key])
        plans[browser_id] = plan
    return shared, tombstones, plans


def settle(snapshot, plan, after, shared, refused):
    """A browser's Peer once its plan has been applied.

    snapshot is what it held when the tick began and after what it holds now.
    Keys the plan touched take their state from after, so a cookie the browser
    refused is neither mistaken for its own deletion next tick nor retried while
    the shared value stands. Every other key keeps the snapshot's state, so a
    change made while the plan applied still counts as the browser's own.
    """
    baseline = dict(snapshot)
    kept = {key: want for key, want in refused.items() if want == target(shared, key)}
    for cookie in [*plan.set, *plan.delete]:
        key = cookie_key(cookie)
        held = after.get(key)
        if held is None:
            baseline.pop(key, None)
        else:
            baseline[key] = held
        want = target(shared, key)
        if (ABSENT if held is None else fingerprint(held)) == want:
            kept.pop(key, None)
        else:
            kept[key] = want
    return Peer(baseline, kept)


def from_extension(cookie):
    """A chrome.cookies Cookie in the bridge's shape, or None for one it does
    not carry: malformed, or partitioned (third-party embeds, not sign-ins).
    hostOnly decides the leading dot, whatever the domain string says."""
    if not isinstance(cookie, dict) or cookie.get("partitionKey") is not None:
        return None
    if is_device_bound(cookie.get("name")):
        return None
    domain = cookie.get("domain")
    if not isinstance(domain, str):
        return None
    bare = domain.lstrip(".")
    expires = cookie.get("expirationDate")
    session = (
        cookie.get("session") is True
        or not isinstance(expires, (int, float))
        or isinstance(expires, bool)
    )
    shaped = {
        "name": cookie.get("name"),
        "value": cookie.get("value"),
        "domain": bare if cookie.get("hostOnly") is True else "." + bare,
        "path": cookie.get("path"),
        "secure": cookie.get("secure") is True,
        "httpOnly": cookie.get("httpOnly") is True,
        "session": session,
        "expires": -1 if session else expires,
    }
    same_site = EXTENSION_SAME_SITE.get(cookie.get("sameSite"))
    if same_site is not None:
        shaped["sameSite"] = same_site
    return shaped


def cookie_url(cookie):
    """The URL a cookie is set or removed through: https for a secure one."""
    scheme = "https" if cookie.get("secure") else "http"
    return f"{scheme}://{cookie['domain'].lstrip('.')}{cookie['path']}"


def set_details(cookie):
    """The chrome.cookies.set details that recreate a cookie in another browser.

    A host-only cookie (a domain without a leading dot) goes by its URL alone:
    passing its domain would widen it to a domain cookie. A session cookie
    stays one (no expirationDate).
    """
    details = {
        "url": cookie_url(cookie),
        "name": cookie["name"],
        "value": cookie["value"],
        "path": cookie["path"],
        "secure": bool(cookie.get("secure")),
        "httpOnly": bool(cookie.get("httpOnly")),
        "sameSite": SAME_SITE_EXTENSION.get(cookie.get("sameSite"), "unspecified"),
    }
    if cookie["domain"].startswith("."):
        details["domain"] = cookie["domain"]
    if not is_session(cookie):
        details["expirationDate"] = cookie["expires"]
    return details


def remove_details(cookie):
    """The chrome.cookies.remove details that delete a cookie a browser holds."""
    return {"url": cookie_url(cookie), "name": cookie["name"]}
