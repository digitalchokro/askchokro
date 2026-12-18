# AskChokro Release Process, Supply-Chain Safety, and Rollback Plan

**Owner:** Nur Mohammad (`imnurmohammad-me`), DigitalChokro
**Last updated:** 2026-12-19

This document defines how AskChokro packages are versioned, verified, published to npm with provenance, promoted from `next` to `latest`, and rolled back if a release fails verification.

---

## 1. Non-Negotiable Release Invariants

1. **GitHub CI is the only npm publish path.** Never publish packages manually from a laptop or from supplementary fleet machines (dcNAS, dclinux, Windows box).
2. **No `changesets/action` bot PRs.** Version commits and release tags are created locally by Nur, signed with Nur's SSH signing key (`SHA256:2v2DDFkmYR3eIbU+D+Ny/SsYiehJVFPpJYS9OtmVmg8`), and verified on GitHub.
3. **Never publish straight to `latest`.** Every release publishes first to the `next` dist-tag (`pnpm run release:next`), passes clean-room verification against the published `next` packages, and only then promotes to `latest` after explicit Nur approval.
4. **Contributor authorship is preserved.** External PRs are merged locally with `git merge --no-ff -S <branch>` so contributor commits keep their original author metadata while the merge commit into `main` is Nur-signed and Verified. Dependabot bumps are never merged as bot commits; accepted bumps are recreated as Nur-signed commits and the bot PR is closed with a link.
5. **SBOM scope is explicit.** The release workflow generates and attaches a CycloneDX 1.5 SBOM (`askchokro-tier1-sbom.cdx.json` plus `.sha256` checksum) covering the **11 Tier 1 Core Stable packages** (`core`, `askchokro`, `cli`, `db-postgres`, `db-sqlite`, `db-mysql`, `adapter-nextjs`, `adapter-express`, `provider-openai`, `provider-gemini`, `provider-anthropic`) and their resolved production runtime dependencies. **Tier 2 packages are excluded** from the Tier 1 SBOM and labelled Experimental / Community.

---

## 2. Step-by-Step Release Checklist

### Phase A: Prepare Version Commit Locally (Mac only, Nur personally)

1. Confirm `main` is clean, synced with `origin/main`, and all required GitHub Actions checks on `main` are green (lint, typecheck, Node 20 and 22 unit tests, E2E, MySQL integration, evil suite, Tier 1 runtime audit gate, license and SBOM check).
2. Review pending `.changeset/*.md` files for accuracy and SemVer impact.
3. Run locally:
   ```bash
   pnpm changeset version
   pnpm install
   pnpm build
   pnpm run check:licenses
   pnpm run audit:tier1 -- --mode pr
   pnpm test
   ```
   *(Because `.changeset/config.json` sets `"commit": false`, `pnpm changeset version` updates package versions and changelogs without auto-committing, letting Nur review the exact diff first.)*
4. Run a tarball smoke check before tagging (confirming every published package tarball contains `LICENSE` and built `dist/`):
   ```bash
   rm -rf /tmp/askchokro-tarballs && mkdir -p /tmp/askchokro-tarballs
   pnpm -r --filter "./packages/*" --filter "!@digitalchokro/microservice" --filter "!@digitalchokro/wordpress-plugin" exec pnpm pack --pack-destination /tmp/askchokro-tarballs
   ```
5. Commit and sign the version bump on `main`:
   ```bash
   git add -A
   git status --porcelain
   git commit -S -m "chore(release): version packages"
   git log --show-signature -2
   git log -1 --format='%H | %an <%ae> | %cn <%ce>'
   git push origin main
   ```
6. Verify the pushed commit is `verified: true` on GitHub:
   ```bash
   gh api repos/digitalchokro/askchokro/commits/$(git rev-parse HEAD) --jq '.commit.verification'
   ```

### Phase B: Trigger Signed-Tag Publish to `next`

7. Create and push a Nur-signed annotated release tag matching `release-v*` (for example `release-v2.3.0`):
   ```bash
   git tag -s release-v<VERSION> -m "Release v<VERSION> (next)"
   git verify-tag release-v<VERSION>
   git push origin release-v<VERSION>
   ```
8. GitHub Actions `.github/workflows/release.yml` runs in the `npm-release` environment (only `publish-next` has `id-token: write`):
   - Confirms `release-v*` is an annotated tag object pointing to an ancestor of `origin/main`.
   - Verifies via GitHub API that both the tag object and the tagged commit are `verified: true` and committed by `imnurmohammad-me`.
   - Runs `pnpm build`, `pnpm run check:licenses`, and `pnpm run audit:tier1 -- --mode pr`.
   - Generates `askchokro-tier1-sbom.cdx.json` and `askchokro-tier1-sbom.cdx.json.sha256`.
   - Runs `pnpm run release:next` (`changeset publish --tag next`) with `NPM_CONFIG_PROVENANCE=true`.
   - Creates a GitHub Prerelease for `release-v<VERSION>` with the SBOM and checksum attached.

### Phase C: Clean-Room Verification Against Published `next` Packages

9. Run the clean-room install harness (Phase 3) against the published `@digitalchokro/*@next` packages (not workspace links) on Linux (`ubuntu-latest` / dcNAS), Windows (`windows-latest`), and low-spec Linux (dclinux).
10. Verify provenance badges on npm (`npm view @digitalchokro/<pkg>@next dist.attestations`) and inspect the prerelease GitHub Release SBOM attachment.

### Phase D: Nur-Approved Promotion From `next` to `latest`

11. Only after Phase C passes and Nur explicitly approves promotion, promote each released package from `next` to `latest`:
    ```bash
    npm dist-tag add @digitalchokro/<pkg>@<version> latest
    ```
12. Update the GitHub Release for `release-v<VERSION>`: remove the prerelease flag and paste the changelog excerpt for the released packages.
13. Post-promotion check: verify npm pages (README, badges, absolute image URLs, provenance badge, `latest` dist-tag) and run one clean `npm install @digitalchokro/askchokro` verification.

---

## 3. Rollback Plan

### Case 1: Failure Caught on `next` (Before Promotion)

- **Do not promote to `latest`.** Default `npm install` users are unaffected.
- Deprecate the broken `next` version if helpful:
  ```bash
  npm deprecate @digitalchokro/<pkg>@<bad-version> "Broken next prerelease; do not install. Fixed in upcoming next release."
  ```
- Leave the GitHub Release marked as prerelease (or note the issue in its body), fix the bug on `main`, and publish a new `next` release through Section 2.

### Case 2: Bad Version Already Reached `latest`

1. **Immediately point `latest` back to the last known-good version** for every affected package:
   ```bash
   npm dist-tag add @digitalchokro/<pkg>@<last-good-version> latest
   npm dist-tag ls @digitalchokro/<pkg>
   ```
2. **Deprecate the bad version on npm** with a clear message naming the safe version:
   ```bash
   npm deprecate @digitalchokro/<pkg>@<bad-version> "Regression or security issue; rolled back latest to <last-good-version>. Upgrade when the fixed patch ships."
   ```
3. **Publish a fixed patch** through the full Section 2 flow (`next` -> clean-room verification -> Nur-approved promotion to `latest`). Never reuse a broken version number.
4. **Notify users:** update the GitHub Release notes for the bad tag with a warning and link to the fixed release, and publish a security advisory / security note in `docs/security/` if the rollback was security-related.

---

## 4. Proposal: npm Trusted Publishing (OIDC), 2FA, and Token Removal

*Status: Proposed for Nur approval. No npm or GitHub settings have been changed and `NPM_TOKEN` has NOT been removed.*

### Recommended Target State

1. **Enforce 2FA on the `@digitalchokro` npm org / maintainer account** (require 2FA for auth and writes; allow Trusted Publishing from GitHub Actions OIDC).
2. **Configure npm Trusted Publishing (OIDC)** on npmjs.com for each published `@digitalchokro/*` package:
   - Provider: GitHub Actions
   - Repository owner: `digitalchokro`
   - Repository name: `askchokro`
   - Workflow filename: `release.yml`
   - Environment name: `npm-release`
3. **Protect the `npm-release` GitHub Environment:** add `imnurmohammad-me` as required reviewer and restrict deployment tags to `release-v*`.
4. **Test on one low-risk package first** (for example `@digitalchokro/vector-memory` or `@digitalchokro/cli` on a `next` prerelease tag):
   - Configure Trusted Publishing on that single package on npmjs.com.
   - Verify CI publishes that package to `next` with `NPM_CONFIG_PROVENANCE=true` and `npm view <pkg>@next dist.attestations` returns a Sigstore provenance attestation.
   - Verify `npm install <pkg>@next` and `npm audit signatures` pass in a clean directory.
5. **Remove long-lived `NPM_TOKEN` only after OIDC is proven for all 20 published packages:**
   - Remove the `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` line from `.github/workflows/release.yml` (keeping `id-token: write` and `NPM_CONFIG_PROVENANCE: 'true'`).
   - Delete `NPM_TOKEN` from GitHub repository secrets and revoke the token on npmjs.com.

---

## 5. Active GitHub Branch Ruleset, Tag Ruleset, and Release Environment

*Activated and verified on 2026-12-19 with Nur approval.*

### Active Branch Ruleset (`main`, ID `29948576`)

| Setting | Value | Rationale |
|---|---|---|
| Target branch | Default branch (`~DEFAULT_BRANCH` -> `main`) | Protects primary release branch. |
| Restrict deletions | **Enabled** | Prevents deleting `main`. |
| Block force pushes | **Enabled** | Protects commit history and signatures. |
| Require a pull request before merging | **Enabled** (1 approving review, dismiss stale reviews, require code owner review via `.github/CODEOWNERS`) | Ensures external PRs and security-sensitive files go through review. |
| Require status checks to pass | **Enabled** (`Lint & Type Check`, `Unit Tests (20)`, `Unit Tests (22)`, `E2E Integration Tests`, `Security (Evil Suite)`, `Security (Tier 1 Runtime Audit Gate)`, `Supply Chain (License & SBOM Check)`, `MySQL Integration Tests`) | Hosted GitHub CI remains the authoritative merge gate. |
| **Require linear history** | **DISABLED (must remain OFF)** | Linear history rejects two-parent `git merge --no-ff -S` commits, breaking Rule 1's contributor-preserving signed-merge flow. |
| **Require signed commits** | **DISABLED (must remain OFF)** | Rejects unsigned external contributor commits and breaks the external contributor path. Signing is enforced by Rule 1 process (Nur-signed merges, Verified check before push). |
| **Bypass list** | **Repository Admin (`imnurmohammad-me` only)** | Required so Nur can push local Nur-signed merge commits (`git merge --no-ff -S`) of already-reviewed, CI-green PR branches directly to `main`. Bypass is **never** a shortcut around review or CI; every bypass push must merge an already-green PR branch or a verified release version commit. |

### Active Tag Ruleset (`release-v*`, ID `29948589`) and `npm-release` Environment (ID `31351058941`)

- Tag ruleset `29948589` targets `refs/tags/release-v*` with `creation`, `update`, and `deletion` restricted to Repository Admin (`imnurmohammad-me` only).
- GitHub Environment `npm-release` (`31351058941`) requires reviewer approval from `imnurmohammad-me` and restricts deployments to tags matching `release-v*`.

### Verification Evidence (2026-12-19)

Tested ruleset `29948576` on throwaway branch `ruleset-verify-target` before promoting it to `~DEFAULT_BRANCH`:
- Simulated unsigned external contributor commit `0db9764` (`Simulated Contributor <contributor@example.com>`, `verified: false`).
- Merged locally via `git merge --no-ff -S` producing 2-parent Nur-signed merge commit `4f4a0e2` (`verified: true`, `committer: imnurmohammad-me`).
- Pushed through Nur-only bypass: accepted by GitHub with contributor commit authorship preserved intact; throwaway branch deleted afterward.

---

## 6. OpenSSF Scorecard Baseline (2026-12-18 / 2026-12-19)

`.github/workflows/scorecard.yml` runs on pushes to `main`, branch protection rule changes, manual `workflow_dispatch`, and weekly every Monday at 01:30 UTC.

- **Baseline run (post-ruleset, `8c370f5`):** [Run 50404802344](https://github.com/digitalchokro/askchokro/actions/runs/50404802344) (`Scorecard v5.7.0`, `2026-12-18T22:48:50Z`)
- **Public API:** https://api.securityscorecards.dev/projects/github.com/digitalchokro/askchokro
- **Aggregate score:** **7.2 / 10**
- **Check breakdown:**
  - `10/10`: `Maintained`, `Dangerous-Workflow`, `Security-Policy`, `Token-Permissions`, `Binary-Artifacts`, `Dependency-Update-Tool`, `SAST`, `License`, `CI-Tests`
  - `7/10`: `Pinned-Dependencies` (all GitHub Actions SHA-pinned; remaining gap is unpinned base images / curl-installed Ollama in `eval.yml` and Dockerfiles)
  - `6/10`: `Vulnerabilities` (4 moderate dev-only findings in `packages/wordpress-plugin` `@wordpress/scripts@35.0.0`)
  - `4/10`: `Branch-Protection` (up from `0/10` after activating ruleset `29948576`; remaining gap is solo-maintainer admin bypass / non-maximal strictness kept intentionally for Rule 1)
  - `3/10`: `Contributors` (solo maintainer; Phase 10 target)
  - `0/10`: `Code-Review` (solo maintainer), `Fuzzing` (planned Phase 5), `CII-Best-Practices` (optional stretch)
  - `-1` (N/A yet): `Packaging`, `Signed-Releases` (will score after first signed-tag `release-v*` GitHub Release + npm provenance publish)

To recheck the latest public score at any time:
```bash
curl -s https://api.securityscorecards.dev/projects/github.com/digitalchokro/askchokro | jq '{date, score, checks: [.checks[] | {name, score}]}'
```

---

## 7. Licensing Separation: MIT npm Packages vs WordPress Plugin

- All **20 published `@digitalchokro/*` npm packages** are MIT-licensed, ship a `LICENSE` file in their package directory and npm tarball (`"files": ["dist", "LICENSE"]`), and are verified in CI (`pnpm run check:licenses`) to have zero GPL, AGPL, or LGPL production dependencies.
- **`packages/wordpress-plugin` (private in this monorepo) and `digitalchokro/askchokro-wp-plugin` (standalone repo)** are kept strictly separate from the MIT npm packages.
- **Open licensing conflict requiring Nur's explicit decision (not altered silently in Phase 2):**
  - `packages/wordpress-plugin/askchokro.php` declares `License: GPLv2 or later` (required for WordPress.org Plugin Directory distribution).
  - `packages/wordpress-plugin/LICENSE`, `packages/wordpress-plugin/package.json`, and the standalone `digitalchokro/askchokro-wp-plugin` repo currently declare `MIT`.
  - Recommended resolution for Phase 12 (with Nur approval): align the WordPress plugin (`packages/wordpress-plugin/LICENSE`, `package.json`, and `digitalchokro/askchokro-wp-plugin`) explicitly to `GPL-2.0-or-later` while keeping all 20 npm packages strictly `MIT`.
- **Contributor agreement (Open Decision 5):** DCO (`Signed-off-by` trailer) versus no contributor agreement remains open for Nur's decision before Phase 3/9. Note that DCO is a text trailer asserting right to contribute, not cryptographic commit signing, and does not replace Rule 1.
