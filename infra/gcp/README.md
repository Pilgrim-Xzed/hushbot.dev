# Hush on GCP: the pilot stack

Infrastructure for the pilot described in [docs/GCP_PILOT_PLAN.md](../../docs/GCP_PILOT_PLAN.md):
one API pod and a small landing-page pod on a GKE Autopilot cluster, Cloud SQL PostgreSQL, a
persistent disk for screenshots, an HTTPS load balancer, and Cloud NAT, all in `us-central1`,
sized to stay inside **$140 a month**; bots' browsers leave from one static address in `us-west1`
([Egress](#egress)). Local development and self-hosting do not use any of this.

| Directory | What |
| --- | --- |
| `terraform/` | Every GCP resource (network, cluster, database, registry, secrets, address, certificate, budget, egress proxy) |
| `k8s/` | Kubernetes manifests the cluster runs (`__TOKENS__` are filled from Terraform outputs) |
| `scripts/` | `preflight`, `bootstrap`, `build-push`, `secrets`, `deploy`: the release path, in order; `ci-config` hands CI its inputs; `egress-provision` writes the egress proxy's secrets |
| `../../.github/workflows/dev.yml` | Checks every change to `dev` and deploys each push to it |
| `../api/` | The API container image (provider-neutral) |
| `../site/` | The landing-page image: `apps/site` built and served by unprivileged nginx |

## What it costs, and what holds it there

List prices for `us-central1`, 31-day month, before tax. Verified against Google's pricing pages
on 2026-10-08; prices change, so re-check before provisioning.

| Line | Monthly | Fixed by |
| --- | ---: | --- |
| API pod: 0.5 vCPU, 2 GiB, 1 GiB ephemeral (Autopilot bills requests) | $24.0 | `k8s/10-api.yaml` requests; `k8s/01-quota.yaml` caps the namespace at 0.9 vCPU / 3 GiB / 4 pods |
| Landing page: 0.05 vCPU, 64 MiB, 64 MiB ephemeral | $1.9 | `k8s/11-site.yaml` requests |
| Cluster fee $74.40, covered by the GKE free-tier credit (one per billing account) | $0 | `scripts/preflight.sh` counts clusters on the billing account |
| Cloud SQL `db-g1-small`, 20 GiB SSD, ~20 GiB backups | $31.2 | `terraform/sql.tf`: no auto-resize, zonal, no PITR, 7 backups |
| Screenshot disk, 30 GiB pd-balanced | $3.1 | `k8s/03-storageclass.yaml`: no expansion; quota allows one claim of 30 GiB |
| Load balancer: 2 forwarding rules (one charge), ~100 GiB processed | $19.4 | one Gateway; `k8s/01-quota.yaml` forbids LoadBalancer services |
| NAT gateway (3 nodes), one address, ~100 GiB processed, ~100 GiB egress | $24.0 | `terraform/network.tf`: one manual address; egress follows usage |
| Registry, Secret Manager, certificate, DNS zone, logs within free tier | < $2 | registry cleanup keeps 3 of each image; secrets live in one region |
| Release store: ~0.5 GiB of desktop builds, plus $0.12 per GiB downloaded | < $5 | `terraform/releases.tf`: one bucket, versioned files only, no versioning or retention |
| Cloud Armor, once `cloudflare_only` is on: 1 policy, 3 rules, $0.75 per million requests | ~$8 | `terraform/edge.tf` |
| **Services** | **~$114** | the plan's $110 plus the edge lock |
| Reserve for tax and variation | $26 | budget alerts at $100, $140, $160 and $170 (`budget_amount_usd`) |

What no configuration can fix: the GKE credit is pooled per billing account. If another Autopilot or
zonal cluster already uses it, this stack costs $74 more and the plan is over budget; `preflight.sh`
tells you. Egress and NAT processing scale with live-screen viewing; the application-level byte
allowance in the plan is still application work.

Two things cost money by the hour while idle: a reserved global address that no load balancer uses
yet ($0.01/h, from `terraform apply` until `deploy.sh apply`), and a Cloud SQL instance that is
stopped (storage keeps billing). Finish the deployment in one sitting.

## What is built

```
browser ──HTTPS──▶ Cloudflare proxy ──HTTPS──▶ global external ALB ──app_hostname──▶ hush-api pod (StatefulSet, 1 replica) ──▶ Cloud SQL (private IP, TLS)
                   (edge TLS)                 (Gateway, certmap,  │                    │ /data: 30 GiB persistent disk
                                              Cloud Armor:        │                    │ secrets: Secret Manager, mounted as files
                                              Cloudflare only)    │                    └──egress via Cloud NAT (one address)──▶ E2B, model providers
                                                                  └──site_hostname──▶ hush-site pod (nginx, static landing page, no egress)
```

- **Network**: one VPC, one subnet with Private Google Access, private nodes, one Cloud NAT address.
  NAT and VPC flow logs are off. Pods reach only DNS, Cloud SQL and the internet on 443
  (`k8s/04-networkpolicy.yaml`); ingress is only from Google's front ends.
- **Cluster**: regional Autopilot, REGULAR channel, private nodes, Workload Identity, Secret Manager
  add-on, Gateway API, a least-privilege node service account, weekend maintenance window. The
  control plane's public IP endpoint is closed; `kubectl` uses the IAM-authenticated DNS endpoint.
- **Database**: Enterprise `db-g1-small`, PostgreSQL 16 (matches `infra/compose`), one zone, private
  address from a reserved range, `ENCRYPTED_ONLY`, backups in the region. The API verifies the
  server against the instance CA (`sslmode=verify-ca`); the migration job connects encrypted.
- **API**: one pod. A StatefulSet with a ReadWriteOnce disk means Kubernetes never runs two: the old
  pod is gone before the new one starts, and the disk attaches to one node. The database-backed
  ownership guard the plan calls for is application work (see the end).
- **Secrets**: Secret Manager only, replicated in `us-central1`, mounted into the pod as files and
  exported as environment variables by `infra/api/entrypoint.sh`. No Kubernetes Secrets, nothing in
  manifests. Terraform writes the database URL and server CA; you write provider keys with
  `scripts/secrets.sh`, which reads them from stdin so they never reach shell history or state.
- **HTTPS**: Cloudflare proxies both hostnames and terminates visitors' TLS with its own
  certificate; it reaches the load balancer over TLS again (SSL mode Full (strict)), which presents
  a Google-managed origin certificate authorized through DNS. With `cloudflare_only` on, a Cloud
  Armor policy refuses every request that does not come from Cloudflare's published ranges, so the
  load balancer's address cannot be used to go around it. **Cloudflare decrypts all traffic**,
  sessions and the one-time account number included; the owner chose this on 2026-10-08 for its
  edge protection. The API keys rate limits on Cloudflare's `CF-Connecting-IP`
  (`HUSH_TRUSTED_PROXY=cloudflare`), which only the lock makes trustworthy. The Gateway raises the
  backend timeout to one hour for the live-screen streams (Cloudflare allows 125 s of silence; the
  streams send every few seconds), drains connections on rollout, and turns load-balancer request
  logging off (those logs would carry client addresses and URLs).
- **Budget**: a billing budget with actual and forecast alerts at $80, $100 and $120, and actual at
  $140. Alerts only; the fixed sizes above are the real control.

Global resources (the load-balancer address, the certificate, the DNS zone) have no region by
nature; everything with a location is in `us-central1`, with the zonal pieces in one zone
(`var.zone`, default `us-central1-a`), so the pod, its disk and the database share a zone. The
egress proxy's address, subnet and VM are the exception: they live in `var.egress_region`
(`us-west1`), where its address was reserved.

## Prerequisites

- `gcloud` (authenticated as a project Owner), `terraform` ≥ 1.9, `kubectl`, `docker` with buildx,
  `python3`, `git`. Terraform reads Application Default Credentials, which are separate from
  `gcloud auth login`:

  ```bash
  gcloud auth application-default login
  ```

  The scripts pin gcloud to the pilot project (including its quota project) so a stale
  `billing/quota_project` in your gcloud config cannot interfere.
- A **dedicated project** for Hush with billing enabled. A shared project blurs the budget and the
  resource inventory; `preflight.sh` will list what else is charging.
- For the budget: Billing Account Costs Manager on the billing account (optional; skip by leaving
  `billing_account_id` empty).
- Two hostnames one label under a domain on Cloudflare, one for the landing page (`site_hostname`)
  and one for the app and API (`app_hostname`); Cloudflare's free certificate covers no deeper
  names. Four DNS records go there (step 4).

## Deploying

Run everything from the repository root.

1. **Preflight.** Billing, the GKE credit, and whatever already costs money in the project:

   ```bash
   infra/gcp/scripts/preflight.sh my-hush-pilot
   ```

2. **Bootstrap.** Enables the APIs Terraform needs first and creates the state bucket:

   ```bash
   infra/gcp/scripts/bootstrap.sh my-hush-pilot
   ```

3. **Provision.** Copy `terraform/terraform.tfvars.example` to `terraform/terraform.tfvars`, set
   `project_id`, `site_hostname` and `app_hostname` (one label under the site, e.g.
   `app.example.com`) and the optional DNS, budget and kubectl values, then:

   ```bash
   terraform -chdir=infra/gcp/terraform init -backend-config=backend.hcl
   ```

   ```bash
   terraform -chdir=infra/gcp/terraform apply
   ```

   The cluster and the database take 15–25 minutes. Review the plan: it should create nothing
   outside `us-central1` except the global address, certificate and (optional) DNS zone, and the
   egress pieces in `us-west1`. The egress address is adopted, not created; in a project that
   does not have it, reserve it first ([Egress](#egress)).

4. **DNS and Cloudflare.** Add the four records from `terraform output dns_records` at Cloudflare:
   the two A records **proxied** (orange cloud), and the two `_acme-challenge` CNAMEs **DNS only**
   (grey cloud) for good, since Google reads them to issue and renew the origin certificate. Set
   SSL/TLS to **Full (strict)**. Until the certificate is `ACTIVE`, Cloudflare answers 525. It
   becomes `ACTIVE` some minutes after the CNAMEs resolve. (With `dns_zone_domain` set, Terraform
   writes the same records, unproxied, to Cloud DNS instead; delegate the domain to the
   `name_servers` output and leave `cloudflare_only` off.)

   ```bash
   gcloud certificate-manager certificates list --location global --format='table(name,managed.state)'
   ```

   Once both hostnames answer through Cloudflare, lock the origin. New projects have no Cloud Armor
   quota: request `SECURITY_POLICIES` of 1 and `SECURITY_POLICY_RULES` of 3 or more (IAM & Admin →
   Quotas) first. Then set `cloudflare_only = true` in `terraform.tfvars`, `terraform apply`, rerun
   `scripts/ci-config.sh`, and deploy; `curl https://<ingress_ip>` should now answer 403. Cloudflare
   publishes its ranges at https://www.cloudflare.com/ips-v4/; refresh `cloudflare_ipv4_ranges`
   when they change.

5. **Secrets.** Each is prompted for, hidden:

   ```bash
   infra/gcp/scripts/secrets.sh set E2B_API_KEY
   ```

   Repeat for `E2B_CONTROL_SECRET` (`openssl rand -hex 32`), `AI_GATEWAY_API_KEY` and
   `HUSH_ACCESS_CODE`; `NEAR_AI_API_KEY` is no longer read, so `unset` it. Plans activate without
   payment (`HUSH_BILLING=local`), so keep sign-up behind the access code: anyone with the hostname
   could otherwise create an account and spend the E2B and model keys. Share the code with pilot
   users out of band. A new code takes effect on the next deploy or pod restart and locks out only
   people who have not signed up yet. A provider you do not use still needs a version:
   `secrets.sh unset NAME` stores an empty line, which the API treats as unset. `secrets.sh list`
   shows what is missing. The pod cannot start while any listed secret has no version. The three
   `HUSH_EGRESS_*` secrets come from `egress-provision.sh` ([Egress](#egress)); to deploy without
   egress, `unset` all three.

6. **Database baseline.** `packages/db/prisma/migrations/20261008000000_init` is the committed
   baseline, generated from the schema without a database:

   ```bash
   pnpm --filter @hush/db exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script
   ```

   The image carries `packages/db/prisma/migrations`; the migration job applies it with
   `prisma migrate deploy`. Later schema changes follow the same path: a reviewed migration in the
   repository (`prisma migrate dev --create-only` against a local database), then a release.

7. **Build and push.** Each produces a `linux/amd64` image tagged with the commit, pushes it, and
   prints its digest reference (`…/api@sha256:…`), so what runs is exactly what was built:

   ```bash
   infra/gcp/scripts/build-push.sh api
   ```

   ```bash
   infra/gcp/scripts/build-push.sh site
   ```

8. **Point kubectl at the cluster**, migrate, then roll the app and the landing page:

   ```bash
   infra/gcp/scripts/deploy.sh credentials
   ```

   ```bash
   infra/gcp/scripts/deploy.sh migrate us-central1-docker.pkg.dev/my-hush-pilot/hush-pilot/api@sha256:DIGEST
   ```

   ```bash
   infra/gcp/scripts/deploy.sh apply us-central1-docker.pkg.dev/my-hush-pilot/hush-pilot/api@sha256:DIGEST us-central1-docker.pkg.dev/my-hush-pilot/hush-pilot/site@sha256:DIGEST
   ```

   `deploy.sh` refuses to run unless the current kubectl context is this cluster. The first
   `apply` provisions the load balancer, which takes a few minutes to pass health checks.

9. **Verify.**

   ```bash
   infra/gcp/scripts/deploy.sh status
   ```

   Then `https://app.example.com/healthz` returns `{"ok":true}`, the app loads at `/`,
   `https://example.com` shows the landing page, and plain `http://` redirects on both. Open a bot's computer to confirm the screen stream survives the load
   balancer (a long response; `curl -N` shows chunks arriving). The plan's load test (ten concurrent
   E2B sessions with viewers, restart, and a backup restore) comes before inviting anyone.

## Continuous deployment

Every push to `dev` (merging a pull request is one) runs `.github/workflows/dev.yml`: `pnpm check`
and `pnpm test`, then `build-push.sh` (both images), `deploy.sh migrate` and `deploy.sh apply`, the same release
path as above. Pull requests into `dev` run only the checks. Deploys queue one at a time and are
never cancelled half-way.

The workflow holds no key. It signs in through Workload Identity Federation (`terraform/ci.tf`),
which admits only the repository named by `github_repository_id` (its numeric id, which survives
renames and cannot be reclaimed by someone else) on `github_deploy_ref` (`refs/heads/dev`), for
pushes and manual runs only; pull requests, other branches, other triggers and forks never match.
The deployer account can push images to the one repository and apply workloads to the cluster.
It never reads Terraform state, but a workload it applies can run as the API's identity and so
read the API's secrets: anyone who can push to `dev` can reach them. Keep `dev` writable by
maintainers only. Its inputs, identifiers only, come from the repository variable
`HUSH_DEPLOY_CONFIG`, a copy of the `deploy_config` output:

```bash
infra/gcp/scripts/ci-config.sh OWNER/REPO
```

Rerun it after any `terraform apply` that changes `deploy_config`. Secrets and the database baseline
stay operator steps (5 and 6 above); a deploy before they exist leaves the pod waiting for them.

## Egress

Bots' browsers reach the web from one address the project owns, `hush-egress-1` (34.19.49.85,
`us-west1`), instead of the sandbox provider's shared, rotating ones. Only Chromium is routed;
shell tools and the computer's control server stay on the sandbox's own network. Each browser
speaks SOCKS5 to a loopback relay in its computer (`infra/computer/egress.py`), which opens TLS 1.3
to the proxy (`apps/egress`), checks the proxy's certificate against a pinned SHA-256 before
sending anything, and logs in as its machine with a password the API derives from
`HUSH_EGRESS_SECRET`; the secret itself never enters a sandbox. With egress configured a browser
never falls back to a direct connection: no proxy, no web.

The proxy is one container on a small Container-Optimized OS VM (`terraform/egress.tf`):

- **Network**: its own `/28` subnet, with the static address as its only public one. Inbound TCP
  443 only; no SSH rule, OS Login on, project SSH keys blocked. The proxy refuses private,
  link-local and metadata destinations and every port but 80 and 443; a firewall rule also keeps
  the VM out of the VPC's private ranges in case it ever did not.
- **Identity**: `hush-pilot-egress`, which reads exactly three secrets (the HMAC secret, the TLS key and
  certificate) and pulls from the image repository. The API never reads the TLS key.
- **Runtime**: a systemd unit fetches the three secrets into a tmpfs (`/run/hush-egress`, `0700`,
  files `0600`) on every start, runs the image read-only with no capabilities, no log driver and
  at most 1.5 GiB of memory (a flood ends the container, not the VM), and restarts it five
  seconds after any failure. The proxy prints one line at startup and nothing per connection;
  the VM's logging agent is off.
- **Limits**: per machine, 512 open tunnels, 30 new connections a second and 8 names resolving at
  once; 4096 tunnels in all; 8192 connections not yet logged in, each cut after 5 s. Sandbox
  logins are never capped or banned per source address, because sandboxes share their
  provider's addresses. The price: someone opening well over a thousand connections a second
  can hold the login cap full and stop new tunnels while they keep it up. Browsers then fail
  closed; nothing goes direct.
- **Owners' Mac links** (the same port, ALPN `hush-relay/1`): 256 links in all and 64 from one
  address (an IPv4 address or an IPv6 /64), 64 streams per link with 64 KiB of credit each way.
  Owners behind one carrier-NAT address share those 64. The relay keeps no state beyond live
  links: logins are HMACs under `HUSH_EGRESS_SECRET` and expire with their credential.

Bringing it up, from the repository root:

1. **Only in a project without the address** (the pilot already has it): Terraform adopts it
   rather than reserving one, so reserve it first, described exactly as `egress.tf` describes it:

   ```bash
   gcloud compute addresses create hush-egress-1 --region us-west1 --network-tier PREMIUM --description "hush bot browsing egress; used only by the egress proxy"
   ```

2. **`terraform apply` with `egress_image` unset.** Adopts the address and creates the subnet,
   firewall rules, service account and secrets; no VM yet. It also adds the three
   `HUSH_EGRESS_*` secrets to the API's secret mount in `deploy_config`. **Each needs a version
   before the next API deploy**, or the pod's secret volume fails to mount and it never starts;
   the next step gives them one (or `secrets.sh unset` all three to deploy without egress).
3. **Secrets.** Prints the address and the certificate's fingerprint:

   ```bash
   infra/gcp/scripts/egress-provision.sh
   ```

4. **Image.** Prints a digest reference:

   ```bash
   infra/gcp/scripts/build-push.sh egress
   ```

5. **VM.** Set `egress_image` in `terraform.tfvars` to that reference and `terraform apply` again.
   A later image replaces the VM.
6. **CI.** `deploy_config` changed in step 2; rerun `infra/gcp/scripts/ci-config.sh OWNER/REPO`.
7. **Computers.** Publish the computer image (`infra/e2b`, `infra/daytona`) so sandboxes carry
   the relay.
8. **API.** Deploy it (push to `dev`, or `deploy.sh apply`). Every computer it starts or resumes
   from then on gets its egress settings. One still running an image without the relay keeps
   browsing directly; that rollout case is the only exception to failing closed.

The proxy should present the certificate whose fingerprint `egress-provision.sh` printed:

```bash
openssl s_client -connect 34.19.49.85:443 -alpn hush-egress/1 </dev/null 2>/dev/null | openssl x509 -outform DER | openssl dgst -sha256
```

A bot asked to open any what-is-my-IP page should then see 34.19.49.85.

**Rotating.** `egress-provision.sh --rotate` writes a new key, certificate, fingerprint and
secret. Restart the proxy so it reads them, then the API; browsing fails closed in between, and
the API sends each running computer its new password the first time it uses it:

```bash
gcloud compute instances reset hush-pilot-egress --zone us-west1-b
```

```bash
kubectl -n hush rollout restart statefulset/hush-api
```

Old versions stay enabled; disable them once the new ones work. The address never rotates; that
is the point.

**Turning it off.** A computer that has egress keeps it, failing closed: its relay stays up until
its E2B desktop restarts (a paused sandbox resumes with it) or its Daytona sandbox is created
again (its stored env turns egress on at every start, and with the API off no login follows, so
it has no web at all). Removing the proxy first would cut those bots off the web. Instead:

1. `secrets.sh unset` the three `HUSH_EGRESS_*` and redeploy the API; computers it boots from then
   on browse directly.
2. Keep the VM running while any computer still uses it. The proxy shares `HUSH_EGRESS_SECRET`
   and, finding it empty, keeps the copy its VM already read: a container restart is safe, a VM
   reset or replacement is not.
3. Once those computers are gone or created again (killing an E2B sandbox or deleting a Daytona
   one loses its home), unset `egress_image` and apply to remove the VM. The address stays
   reserved (`prevent_destroy`): releasing it would lose it for good.

**Cost** (list prices, not yet checked against Google's pages): the e2-small about $12.50 a month,
its 10 GiB disk $1, the address in use $0.005/h (about $3.70; reserved without a VM it is
$0.01/h), and Premium-tier internet egress at about $0.12/GiB for every byte the proxy sends,
which is roughly every byte the bots' browsers download. About $17 fixed plus traffic, on top of
the table above, out of the reserve. **Quota**: the project's in-use address quota in `us-west1`
is 4; the VM holds one.

## Moving to a new domain

The session cookie is host-only (`__Host-`), so a new app address would sign everyone out. A move
therefore keeps the old pair answering while people move over:

1. In `terraform.tfvars`, set `site_hostname` and `app_hostname` to the new pair and
   `previous_site_hostname` and `previous_app_hostname` to the old one. Apply only the DNS
   authorizations first, publish their `_acme-challenge` CNAMEs (`terraform output dns_records`,
   DNS only), then apply the rest once they resolve: the certificate checks them when it is created.
   The old pair keeps its certificate and map entries. (For the pilot's first domain, `removed`
   blocks in `lb.tf` make Terraform let go of them without deleting them.)
2. Rerun `scripts/ci-config.sh` and deploy. The old landing page address answers with a 301 to the
   new one (`k8s/21-moved-site.yaml`); the old app address keeps serving the app, and the API
   accepts both origins (`WEB_ORIGINS`). Then publish the new pair's A records.
3. The next desktop release opens the new address and, because it also carries the old one
   (`hushPreviousWebUrl`), moves its session cookie there on first launch
   (`apps/desktop/src/session-move.ts`). Installed apps keep updating through the old address's feed.
4. Retire the old pair only after the desktop apps have updated and browsers have moved: empty the
   `previous_*` variables, apply, rerun `ci-config.sh`, deploy (which removes the redirect route),
   and delete the old certificate's map entries, certificate and DNS authorizations with
   `gcloud certificate-manager`.

## Operating

- **Releases**: push to `dev`, or by hand: `build-push.sh api` and `build-push.sh site`, then `deploy.sh migrate` and `deploy.sh apply` with the new images.
- **Desktop release store**: `.github/workflows/desktop-mac.yml` copies every public release into the `releases` bucket (`scripts/release-store.sh VERSION`, by hand for an older release); the landing page's download link redirects there and the API's update feed reads from there. After the first `terraform apply` that creates it, rerun `scripts/ci-config.sh` so CI learns `releases_bucket`.
  Rolling the single pod means a short outage; the plan accepts it. To roll back, `apply` the
  previous image (the registry keeps three), after confirming the migration was additive.
- **Logs**: container stdout (the API prints only its bootstrap line and provider-free errors),
  Autopilot system logs, and nothing from the load balancer or NAT. `kubectl -n hush logs
  statefulset/hush-api`.
- **Backups**: seven daily, in the region. Restoring is a Cloud SQL operation on the same instance
  (`gcloud sql backups restore`); stop the API first (`kubectl -n hush scale statefulset/hush-api
  --replicas=0`) and bring it back after. Rehearse it once before the pilot, as the plan requires.
- **Disk full**: the API refuses writes rather than growing. Database storage alerts come from
  Cloud Monitoring; the 30 GiB disk is capped by its StorageClass. Growing either is a deliberate
  Terraform or manifest change with a fresh cost check.
- **Scaling**: do not. Replicas stay at one; the namespace quota and the one claim of 30 GiB
  enforce it. More capacity means a revised allocation within $140 first.
- **Spend**: budget emails arrive at the marks above. Above a projected $120, reduce variable
  usage (viewing, E2B sessions) for the rest of the month; the fixed lines cannot shrink
  mid-month.
- **Tearing down**: the cluster and the database carry deletion protection in Terraform and (for
  Cloud SQL) in the API, and the egress address `prevent_destroy`. Flip them off deliberately (or
  `terraform state rm google_compute_address.egress` to keep the address), `terraform destroy`,
  then delete the retained screenshot disk by hand (`reclaimPolicy: Retain`).

## Still application work

The platform does its half of the plan; these items from the plan live in `apps/api`:

- A database-backed ownership guard before scheduling and recovery (the StatefulSet gives
  at-most-one; the guard makes it explicit across restarts).
- A readiness endpoint that checks database, schema, disk and ownership; the probes point at
  `/healthz`, which is deliberately independent of the database.
- Graceful shutdown: stop scheduling, finish or cancel work, close streams, release connections.
- The application byte allowance and attachment quotas that pause live viewing at the limit.

What this change did add to the API, because no deployment works without it: binding to the
container interface (`API_HOST`), serving the built web app on its own origin (`HUSH_WEB_DIST`),
and keying rate limits on the forwarded client address behind the balancer (`HUSH_TRUSTED_PROXY`).
All three are off by default; local development is unchanged.
