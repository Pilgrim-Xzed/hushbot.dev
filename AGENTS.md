# AGENTS.md

- This is a public repository: assume all tracked content and diffs are public. Never commit
  secrets, `.env` files, private URLs, or personal data; use fake placeholders in examples and
  tests. Review the staged diff before committing. If private data appears, stop and alert the
  maintainer.

## Privacy invariants (non-negotiable)

1. **No PII.** No email, name, phone, or IP columns anywhere; onboarding collects nothing.
2. **Hush credentials stored only as hashes.** The account number has 120 bits of entropy, so
   plain SHA-256 is sufficient (no slow hash, no pepper). The one exception: third-party
   tokens the owner connects (OAuth tokens, API keys, application passwords) may be stored as
   ciphertext in the `Secret` table, encrypted by an adapter (AES-256-GCM under
   `HUSH_VAULT_KEY`), never in core, never logged, revocable, with core passing only opaque
   `SecretRef`s.
3. **The account number is returned exactly once** (the onboard response) and never logged.
   Session tokens are never logged. Logs carry opaque ids only — never request bodies,
   credentials, or user content.
4. **No analytics, no telemetry, no third-party calls** in the core product.
5. **Self-host first.** No hosted vendor is required to run anything.

A change that weakens any of these is wrong even if it ships a feature. Review privacy-touching
diffs adversarially: look for the log line, the error message, the column, or the plaintext
token that leaks.

## Engineering rules

- `"type": "module"` everywhere; strict TypeScript with `verbatimModuleSyntax`. Use top-level
  `import type`, never inline type imports; reserve dynamic `import()` for genuinely deferred
  loading. Named exports only.
- Keep code simple: reuse existing primitives and one source of truth. The repository
  interfaces in `packages/core` protect the real memory/Prisma boundary; add no speculative
  abstraction beyond them.
- Future external services (models, memory, integrations) stay optional behind
  provider-neutral interfaces with deterministic offline conformance tests. Vendor SDKs and
  configuration belong only in adapters and composition roots.
- Tests are deterministic and offline by default. The first-run path
  (`pnpm install && pnpm dev`) must work with nothing else installed.
- The desktop app is the primary surface: Electron (`apps/desktop`) hosts the same web UI,
  platform-specific code stays minimal, and the Electron boundary (URL policy,
  webPreferences) is security-sensitive.
- Keep UI and copy minimal: every visible word is UI. Prefer removing words over explaining
  the interface; show advanced capability progressively.
- Colors come only from the semantic tokens in `apps/web/src/tokens.css`; never hardcode a
  product hex.
- Console output only in bootstrap paths ("listening on …"); never request bodies.
