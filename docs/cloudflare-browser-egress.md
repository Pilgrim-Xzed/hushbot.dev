# Browser egress and Cloudflare challenges

Cloudflare decides whether to show "Verify you are human" mostly from the
browser's egress IP. A hush computer hosted in a cloud leaves through a
datacenter egress IP, which Cloudflare commonly challenges on sight. Hush never
solves or clicks a challenge itself; when one appears it hands off to the
owner. To avoid the challenge, give the browser a normal network path and a
stable, consistent profile.

## Settings

Set these in the environment of the computer (the process that launches
Chromium). Restart Chromium after changing them.

| Variable | Effect |
| --- | --- |
| `HUSH_BROWSER_PROXY` | Passed as Chromium `--proxy-server`. Form `scheme://host:port`, scheme `http`, `https`, `socks4` or `socks5`. Values with credentials (`user:pass@`) are ignored, since flags are visible in `ps`; use an IP-allowlisted proxy or a local tunnel instead. |
| `HUSH_BROWSER_PROXY_BYPASS` | Optional Chromium `--proxy-bypass-list`, e.g. `*.internal,10.0.0.0/8`. Loopback is always bypassed. |
| `HUSH_BROWSER_LANG` | `--lang` and `--accept-lang`, e.g. `en-GB`. |
| `TZ` | Timezone Chromium reports, e.g. `Europe/Berlin`. Match it to the egress location. |

Malformed values are ignored and never spliced into the flags.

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

- The cookie bridge never reads, sets or deletes Cloudflare cookies
  (`cf_clearance`, `__cf_bm`, `__cflb`, `_cfuvid`, `__cfruid`,
  `__cfwaitingroom`, `cf_chl_*`, `__cf_chl_*`). Clearance is bound to the
  browser that earned it; copying it to other screens could invalidate it and
  cause challenge loops.
- `--force-dark-mode` is removed (an uncommon rendering signal).
- Typed keys are paced at 35ms instead of 1ms.

## Limits

Without a non-datacenter `HUSH_BROWSER_PROXY`, sites that challenge datacenter
traffic will still challenge, and hush still asks the owner. These changes have
not yet been verified end-to-end against a live Cloudflare-challenged site.
