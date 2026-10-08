# Security

## Reporting vulnerabilities

Use GitHub's private vulnerability reporting on this repository (Security → Report a
vulnerability). Do not open public issues for unfixed vulnerabilities.

Please include steps to reproduce, the impact, and whether the issue is already public.

## Credential handling

- An account is identified by a random 120-bit account number (Crockford base32). The server
  stores only its SHA-256 hash; the plaintext is returned once, at onboarding, and never again.
- Session tokens are 32 random bytes, stored only as SHA-256 hashes, delivered in an
  httpOnly cookie, and expire within 30 days of last use (renewed at most once a day).
- Neither account numbers nor session tokens are ever written to logs. Logs carry opaque ids
  only — never request bodies, credentials, or user content.
- There is no password reset or account recovery: the product holds no identity to verify
  against. A lost account number is a lost account.

## Scope

This policy covers the self-hosted product in this repository. Operator misconfiguration
(exposed databases, published ports, weak Postgres passwords) is out of scope.

Security fixes land on `main`.
