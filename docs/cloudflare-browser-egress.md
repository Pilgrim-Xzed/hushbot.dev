# Browser egress and Cloudflare challenges

Cloudflare uses browser and request signals, as well as site-specific rules,
to decide whether to issue a challenge. A different network path can change
some signals, but does not guarantee challenge-free access. Hush never solves
or clicks a challenge itself; when one appears it hands off to the owner.
See [Cloudflare's challenge documentation](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/).

## Settings

Set these in the environment of the computer (the process that launches
Chromium). Restart Chromium after changing them.

| Variable | Effect |
| --- | --- |
| `HUSH_BROWSER_PROXY` | Passed as Chromium `--proxy-server`. Form `scheme://host:port`, with a DNS name, IPv4 or bracketed IPv6 host and port 1–65535; scheme `http`, `https`, `socks4` or `socks5`. Values with credentials (`user:pass@`) are ignored, since flags are visible in `ps`; use an IP-allowlisted proxy or a local tunnel instead. |
| `HUSH_BROWSER_PROXY_BYPASS` | Optional Chromium `--proxy-bypass-list`, e.g. `*.internal,10.0.0.0/8`. Applies only to the optional proxy, outside managed egress. |
| `HUSH_BROWSER_LANG` | `--lang` and `--accept-lang`, e.g. `en-GB`. |
| `TZ` | Timezone Chromium reports, e.g. `Europe/Berlin`. Match it to the egress location. |

Malformed values are ignored and never spliced into the flags.

When Hush's managed browser egress is enabled, it takes precedence: the custom
proxy and bypass settings are ignored. Managed routing resets bypass rules,
including Chromium's implicit localhost and link-local exceptions, so those
destinations go through the proxy's destination checks. See [Chromium's proxy
bypass documentation](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md#overriding-the-implicit-bypass-rules).

## Example: egress through the owner's own machine

OpenSSH 7.6+ can open a SOCKS proxy on the far end of a reverse tunnel. From
the owner's machine:

```sh
ssh -N -R 127.0.0.1:1080 user@computer-host
```

Then, where the computer's Chromium runs (its loopback must be the tunnel's
loopback, e.g. host networking or a tunnel opened inside the container):

```sh
HUSH_BROWSER_PROXY=socks5://127.0.0.1:1080
```

## Other changes

- The cookie bridge filters Cloudflare cookies from its snapshots and never copies or deletes them
  (`cf_clearance`, `__cf_bm`, `__cflb`, `_cfuvid`, `__cfruid`,
  `__cfwaitingroom`, `cf_chl_*`, `__cf_chl_*`). The browser extension still reads
  these cookies through `getAll`; filtering happens before the merge. Clearance
  remains in the browser that earned it.
- `--force-dark-mode` is removed (an uncommon rendering signal).
- Typed keys retain the responsive 1ms delay. Action and batch budgets cover
  the configured injection delay without accepting batches that would outlive
  the control request.

## Limits

Setting these variables in the API service alone does not forward them to
provider-created computers. Configure the computer launcher or image separately.
An SSH proxy through the owner's machine also requires that machine and tunnel
to remain online; it does not provide independent mobile access.

Sites may still challenge traffic with any proxy, and hush still asks the owner.
These changes have not yet been verified end-to-end against a live
Cloudflare-challenged site. Validate the active browser proxy and resulting
network path separately from whether a particular site issues a challenge.
