# Security policy

## Reporting a vulnerability

Do not open a public issue containing credentials, private device information or an unpatched exploit. Use the
repository's GitHub Security Advisory reporting flow when available. Otherwise open a minimal issue requesting a
private contact channel and include no sensitive reproduction data.

## Trust boundaries

- Remote files, repository documents and tool output are untrusted data, not instructions.
- Cross-device data access is read-only and project/folder scoped by default.
- Write-capable Agents require an explicit permission profile and use a project checkout or isolated Git worktree.
- Tokens and databases are runtime state and must never be committed.
- High-risk operations remain subject to parameter-bound approval.

Before publishing a change, run the SDK, backend and playground checks and scan the staged diff for secrets and
machine-specific paths.

## Lockfile integrity verification (Open Issue #1)

Open Issue #1 flagged the identical `integrity` string `sha512-YZo3K82SD7Riyi0E1EQPojLz7kpepnSQI9IyPbHHg1XXXevb5dJI7tpyN2ADxGcQbHG7vcyRHk0cbwqcQriUtg==` in `apps/dpi-backend/package-lock.json`, `apps/dpi-playground/package-lock.json`, and `apps/proactive-dpi-demo/package-lock.json` as suspected lockfile corruption.

Verification outcome (no lockfile mutation required):

- All three entries belong to `node_modules/safer-buffer` (`2.1.2`, `https://registry.npmjs.org/safer-buffer/-/safer-buffer-2.1.2.tgz`), which is transitively shared across those apps.
- Direct verification against `npm view safer-buffer@2.1.2 dist --json` and the downloaded tarball's SHA-512 confirms this exact digest is authentic; `scripts/generate-sbom.mjs` and `apps/dpi-sdk/tests/supply-chain.test.ts` also enforce identical digests for identical package tarballs across lockfiles.
- Clean-cache `npm ci` cannot reproduce any integrity error and passes (exit `0`) in `apps/dpi-backend`, `apps/dpi-playground`, `apps/proactive-dpi-demo`, `apps/dpi-sdk`, and `apps/dpi-tui`, along with all `.github/workflows/ci.yml` check, build, lint, and test steps. Open Issue #1 is therefore recorded as verified/non-issue without modifying lockfiles.
