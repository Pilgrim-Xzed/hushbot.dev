# Hush GCP pilot deployment plan

Prepared: October 8, 2026

Status: Proposed; infrastructure and application changes have not been deployed. The
infrastructure code for this plan lives in [`infra/gcp`](../infra/gcp/README.md).

## Budget and scope

Target **$110/month in GCP service costs**, leaving **$30 of reserve within a $140 monthly budget**.

- Pilot: 50 users, with up to 10 E2B computers active concurrently.
- Region: `us-central1`.
- Currency: USD. Allocations allow for a 31-day month and are rounded upward.
- Included: Hush API, web assets, PostgreSQL, persistent screenshots, HTTPS, networking and supporting GCP services.
- Excluded: E2B usage, AI inference, AgentMail, Agentcard, other integrations, domain registration and any existing unpaid balance.
- Service estimates are before tax. Applicable tax must fit inside the reserve; reduce the operating allocation if necessary.

**$140 is the budget constraint, not a guaranteed provider-enforced invoice cap.** GCP budget alerts do not stop this stack. Google's spend-cap feature does not cover GKE or Cloud SQL, and ongoing persistent compute and storage continue accruing charges. Keeping within budget requires fixed resources, enforced usage limits and headroom. See [Google's spend-cap limitations](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps).

## Monthly allocation

| Component | Configuration | Allocation |
| --- | --- | ---: |
| Hush API and web UI | One general-purpose Autopilot pod; 0.5 vCPU, 2 GiB RAM, 1 GiB ephemeral storage total | $24 |
| PostgreSQL | Cloud SQL Enterprise `db-g1-small`, single zone, 20 GiB SSD, approximately 20 GiB billable backup storage | $32 |
| Screenshots and attachments | 30 GiB zonal balanced persistent disk | $3 |
| HTTPS | One global external application load balancer | $19 |
| Networking | NAT, traffic processing and approximately 100 GiB internet outbound traffic | $28 |
| Supporting services | Artifact Registry, Secret Manager, DNS and a small miscellaneous allowance | $4 |
| **Planned service cost** | | **$110** |
| **Reserve** | Tax, longer-than-expected usage and limited adjustments | **$30** |
| **Total budget** | | **$140** |

Pricing basis:

- [GKE pricing](https://cloud.google.com/kubernetes-engine/pricing): $0.0445/vCPU-hour, $0.0049225/GiB-hour and $0.0001389/GiB-hour for ephemeral storage. The proposed pod costs approximately $23.98 over 744 hours. Account for every sidecar and any resource adjustments made by Autopilot.
- [Cloud SQL pricing](https://cloud.google.com/sql/pricing): `db-g1-small` is $0.035/hour. With 20 GiB SSD and approximately 20 GiB of billable backups, the estimate is about $31.04 for a 31-day month. Backup size is usage-dependent, not fixed by the database disk size.
- [Persistent disk pricing](https://cloud.google.com/compute/disks-image-pricing): zonal balanced disk is approximately $0.10/GiB-month.
- [Load-balancer pricing](https://cloud.google.com/load-balancing/pricing): $0.025/hour for the first five global forwarding rules in the project, or $18.60 over 744 hours. Data processing is included in the networking allowance.
- [Cloud NAT pricing](https://cloud.google.com/nat/pricing) and [network pricing](https://cloud.google.com/vpc/network-pricing): the $28 allowance assumes one NAT address, at most three underlying nodes using NAT, approximately 100 GiB of NAT-processed traffic and 100 GiB of outbound traffic priced at $0.15/GiB. Autopilot node count, destination and actual traffic can change this amount.

Autopilot manages its underlying nodes; the three-node networking estimate is an assumption, not an enforced ceiling. NAT charges cover both traffic directions, including incoming E2B screenshots and other provider traffic. Measure NAT traffic separately from bytes delivered to viewers.

### Required GKE credit

The estimate assumes the billing account's **$74.40 monthly GKE management credit** is available. This is a recurring free-tier credit shared across the billing account, not a credit per project. It covers one Autopilot cluster's management fee, not its workloads.

**Deployment gate:** verify credit availability and existing billable resources after billing is restored. Without the credit, cluster management adds up to $74.40 in a 31-day month, taking this plan over budget. Rework the hosting choice before provisioning if the credit is unavailable.

## Deployment layout

```mermaid
flowchart LR
    Desktop[Hush desktop / browser] --> HTTPS[HTTPS load balancer]
    HTTPS --> API[One Hush API pod\nWeb assets + API + scheduler]
    API --> DB[(Cloud SQL PostgreSQL)]
    API --> Disk[(30 GiB persistent disk)]
    API --> Secrets[Secret Manager]
    API <-->|Outbound connection via NAT| E2B[E2B computers\nSeparate usage bill]
```

- Serve the web UI and API on one origin. Include landing-page assets where practical to avoid another hosting service.
- Run computers on E2B; no desktop VMs, local Docker sandboxes or GPU nodes on GCP.
- Use private database connectivity and restricted workload permissions.
- Keep the API to one execution owner. Use a one-replica StatefulSet with a database-backed ownership guard before scheduling or recovering runs.
- Mount a real filesystem for screenshots. The current image adapter requires POSIX behavior, including hard links; a bucket mounted through FUSE is not a replacement.
- Keep cloud-provider configuration in adapters and deployment configuration. Local development and self-hosting must continue working without GCP or E2B.

This footprint accepts brief deployment, restart and maintenance downtime. The shared-core database does not have a Cloud SQL availability SLA. Capacity for the pilot must be demonstrated by load testing.

## Spending controls

| Area | Planned control |
| --- | --- |
| Compute | One API replica with explicit resource requests; no horizontal autoscaling or automatic tier upgrades. |
| Database | Fixed 20 GiB disk initially; storage alerts and manual review before expansion. Stop new writes safely before exhaustion. |
| Attachments | Fixed 30 GiB volume; enforce upload limits and storage quotas. Delete only disposable files or content covered by an explicit retention policy. |
| Backups | Seven daily backups; monitor actual billable size. Do not silently enable additional retention or recovery features outside the allocation. |
| Registry | Retain the current and previous release images; remove obsolete images. |
| Computer viewing | Stream only while the panel is visible. Reduce updates on unchanged screens and stop background viewing. |
| Traffic | Enforce an application byte allowance below the 100 GiB networking envelope, reserving room for chat, assets and protocol overhead. Warn before the allowance is reached and pause live viewing at its limit. |
| Provisioning | The application identity cannot provision extra GCP resources. Infrastructure changes require a fresh cost check. |
| Billing | Actual and forecast alerts at $80, $100 and $120; review the projected month-end cost before consuming the reserve. |

Use aggregate byte counters for cost enforcement, with no user content, raw IP addresses or personal identifiers. Billing reporting can lag, so it must not be the sole mechanism enforcing traffic limits.

Ten active E2B computers do not imply unlimited live viewing. For illustration, 100 GiB corresponds to about 239 aggregate viewer-hours at a steady 1 Mbps, before other traffic and overhead. Actual screen traffic must be measured during the pilot test.

## Work required before launch

### 1. Billing and infrastructure inventory

- Confirm billing is active and inspect existing resources for ongoing charges.
- Verify that the GKE management credit is available.
- Confirm tax treatment and keep the final projected invoice within $140.
- Use one dedicated pilot environment; keep development local.

### 2. Production packaging and persistence

- Create a production API image with its runtime dependencies, generated Prisma client and built web assets.
- Listen on the container network interface and configured port rather than loopback only.
- Enable persistent Prisma repositories; do not deploy the in-memory repository mode.
- Establish a reviewed database migration baseline and apply migrations through a controlled release step.
- Mount the screenshot volume and verify permissions, writes and restart persistence.

### 3. Safe execution and routing

- Enforce a single execution owner before startup reconciliation, scheduling and computer actions.
- On shutdown, reject new work, stop scheduling, drain or cancel active work safely, close streams and release database connections.
- Report interrupted tasks accurately; do not automatically repeat external actions after a restart.
- Add startup and readiness checks for database access, schema compatibility, disk writability and ownership. Keep liveness independent of transient database failures.
- Configure HTTPS, secure cookies, explicit allowed origins, trusted-proxy handling and streaming without proxy buffering.
- Keep secrets outside source control. Disable request logging that exposes IPs, credentials, URLs containing private data, request bodies or user content. Preserve only permitted sanitized operational diagnostics.

### 4. Usage limits and verification

- Implement resource, attachment and traffic limits before inviting users.
- Test concurrent chats and subtasks with up to ten E2B computer sessions, including live viewers.
- Measure CPU, memory, database connections, response time and bytes transferred.
- Test reconnects, process restarts, interrupted work and a database backup restoration.
- If the starting footprint fails the load test, revise the allocation within $140 before expanding access. Do not enable automatic growth as a workaround.

### 5. Pilot rollout

- Begin with ten users.
- Check actual resource consumption and projected month-end spend after representative usage.
- Expand to fifty users only after the capacity, recovery and budget checks pass.
- At a projected total above $120, investigate and reduce variable usage while preserving required fixed costs for the rest of the month. Do not wait until $140 has already been spent.

## Launch acceptance checklist

- [ ] Billing active; existing charges inventoried; GKE credit verified.
- [ ] Projected GCP cost, tax and reserve total no more than $140/month.
- [ ] One execution owner, fixed resources and persistent data configured.
- [ ] HTTPS, authentication, streaming and privacy checks pass.
- [ ] Traffic and storage limits enforced independently of billing alerts.
- [ ] Representative ten-session load test passes.
- [ ] Restart recovery and database restoration demonstrated.
- [ ] Initial ten-user rollout approved for expansion after observing real usage.

This document is a deployment plan. It does not confirm that billing has been restored, infrastructure provisioned or the proposed controls implemented.
