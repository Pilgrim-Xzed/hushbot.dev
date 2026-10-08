# Vision

Hush exists so that people can own persistent AI bots without surrendering who they are.
It serves people who want durable AI teammates from a product that cannot leak, sell, or subpoena what it never collected.
It owns exactly one thing: a durable, anonymous home in which each bot's identity, conversation, and working state persist over time.

## Identity is a number, not a person

An account is a random 120-bit number and nothing else.
Onboarding collects no email, no name, no phone, no IP — there is nowhere in the schema to put them.
The account number is shown exactly once, at creation, and is stored only as a hash from then on.
Whoever holds the number holds the account; losing it loses the account, and that trade is stated plainly instead of softened with recovery flows that would require identity.
Changes that attach a person to an account — recovery email, verification, contact details — work against the product.

## The best data protection is absence

Hush stores what bots need to persist and nothing about the humans who run them.
Credentials exist only as hashes; account numbers and session tokens never appear in logs, and logs carry opaque ids rather than request bodies or user content.
There is no analytics, no telemetry, and no third-party call in the core product.
A feature that needs more data about the user than a random number must justify itself against this file, and the default answer is no.

## Persistent bots, not disposable chats

A bot is a continuing identity with durable state, owned by the account that created it.
Bots belong to one account and are never visible across that boundary.
Within an account, bots share their computers, files and sign-ins included, and stay apart by personality and workspace rather than by machine; only a Confidential bot gets a computer of its own.
Changes that reduce bots to prompt presets or one-off tasks work against the product.

## Ownership includes the machine

The complete core product runs on infrastructure controlled by its operator under an open-source license.
The default first run needs no Docker, no database, and no external account: in-memory mode exists so evaluation requires zero trust.
No hosted vendor is required for models, memory, or any other core workflow; external services remain optional choices behind provider-neutral contracts.
New providers reuse shared contracts and deterministic offline conformance tests.
A managed Hush service may improve convenience, but it never becomes a hidden dependency of the self-hosted core — and it inherits every invariant above.

## Calm on the surface, rigorous underneath

The interface shows what the user needs to decide and nothing else; every visible word is UI.
The desktop app is the primary surface: Electron hosts the same web UI, and platform-specific code stays minimal.
Frontends express intent and render state while the backend owns orchestration, authorization, and validation.
Implementation complexity is acceptable only when it protects a real boundary — the memory/database seam, the wire contract, the anonymity of the account.

## Scope

Hush is not a model provider, a hosted-only service, or an identity platform.
This file is authoritative when product direction conflicts with an older plan.
A change aligns when it strengthens anonymity, data minimization, user ownership, or persistent useful work.
A change should be resisted when it collects anything about a person, adds mandatory lock-in, or trades an explicit privacy boundary for convenience.
