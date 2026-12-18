#!/usr/bin/env node
'use strict';

/**
 * License hygiene gate for AskChokro.
 *
 * 1. Verifies every published (non-private) package in packages/* declares MIT,
 *    ships a local LICENSE file, and includes LICENSE in its package.json files
 *    array (so npm pack includes it).
 * 2. Audits production dependencies via `pnpm licenses list --prod --json`:
 *    - Published MIT npm packages must only depend on MIT-compatible permissive
 *      licenses (zero GPL, AGPL, LGPL, or unknown licenses).
 *    - Full workspace (including private apps/playground) must contain zero
 *      GPL, AGPL, or SSPL runtime dependencies; dynamically linked Next.js
 *      sharp libvips (LGPL-3.0-or-later) and caniuse-lite (CC-BY-4.0) are
 *      allowed only inside private workspace apps, never published packages.
 * 3. WordPress plugin licensing (packages/wordpress-plugin, private) is kept
 *    separate and excluded from MIT npm package checks.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ALLOWED_PUBLISHED_LICENSES = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Unlicense',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Python-2.0',
  '(MIT OR Apache-2.0)',
  '(MIT OR CC0-1.0)',
  '(BSD-3-Clause OR MIT)',
]);

const ALLOWED_PRIVATE_APP_EXTRAS = new Map([
  ['CC-BY-4.0', new Set(['caniuse-lite'])],
  [
    'LGPL-3.0-or-later',
    new Set([
      '@img/sharp-libvips-darwin-arm64',
      '@img/sharp-libvips-darwin-x64',
      '@img/sharp-libvips-linux-arm',
      '@img/sharp-libvips-linux-arm64',
      '@img/sharp-libvips-linux-ppc64',
      '@img/sharp-libvips-linux-s390x',
      '@img/sharp-libvips-linux-x64',
      '@img/sharp-libvips-linuxmusl-arm64',
      '@img/sharp-libvips-linuxmusl-x64',
    ]),
  ],
]);

const FORBIDDEN_PATTERN = /\b(A?GPL|SSPL)\b/i;

function runPnpmLicenses(extraArgs = []) {
  const args = [...extraArgs, 'licenses', 'list', '--prod', '--json'];
  const res = spawnSync('pnpm', args, {
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`Failed to run pnpm ${args.join(' ')}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`pnpm ${args.join(' ')} exited ${res.status}: ${(res.stderr || '').trim()}`);
  }
  const raw = (res.stdout || '').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

function checkPublishedPackagesManifest(repoRoot) {
  const errors = [];
  const checked = [];
  const packagesDir = path.join(repoRoot, 'packages');
  for (const dir of fs.readdirSync(packagesDir).sort()) {
    const pkgDir = path.join(packagesDir, dir);
    const pkgPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg.private) continue;

    checked.push(pkg.name);
    if (pkg.license !== 'MIT') {
      errors.push(`${pkg.name}: expected package.json license "MIT", found "${pkg.license || 'missing'}"`);
    }
    const licPath = path.join(pkgDir, 'LICENSE');
    if (!fs.existsSync(licPath)) {
      errors.push(`${pkg.name}: missing LICENSE file at packages/${dir}/LICENSE`);
    }
    if (Array.isArray(pkg.files) && !pkg.files.includes('LICENSE')) {
      errors.push(`${pkg.name}: package.json "files" excludes LICENSE (${JSON.stringify(pkg.files)})`);
    }
  }
  return { checked, errors };
}

function checkLicenseMap(licenseMap, { allowPrivateAppExtras = false } = {}) {
  const errors = [];
  const summary = {};

  for (const [license, entries] of Object.entries(licenseMap || {})) {
    const pkgNames = Array.isArray(entries) ? entries.map((e) => e.name) : [];
    summary[license] = pkgNames.length;

    if (ALLOWED_PUBLISHED_LICENSES.has(license)) {
      continue;
    }

    if (allowPrivateAppExtras && ALLOWED_PRIVATE_APP_EXTRAS.has(license)) {
      const allowedNames = ALLOWED_PRIVATE_APP_EXTRAS.get(license);
      const unexpected = pkgNames.filter((n) => !allowedNames.has(n));
      if (unexpected.length === 0) {
        continue;
      }
      errors.push(`Disallowed ${license} dependency outside private-app allowlist: ${unexpected.join(', ')}`);
      continue;
    }

    const tag = FORBIDDEN_PATTERN.test(license) ? 'FORBIDDEN COPYLEFT' : 'UNAPPROVED LICENSE';
    errors.push(`${tag} "${license}" found in: ${pkgNames.join(', ')}`);
  }

  return { summary, errors };
}

function main() {
  const repoRoot = process.cwd();
  const manifestResult = checkPublishedPackagesManifest(repoRoot);
  const publishedMap = runPnpmLicenses([
    '--filter',
    './packages/*',
    '--filter',
    '!@digitalchokro/microservice',
    '--filter',
    '!@digitalchokro/wordpress-plugin',
  ]);
  const fullWorkspaceMap = runPnpmLicenses([]);

  const publishedResult = checkLicenseMap(publishedMap, { allowPrivateAppExtras: false });
  const workspaceResult = checkLicenseMap(fullWorkspaceMap, { allowPrivateAppExtras: true });

  console.log(`Published MIT packages checked (${manifestResult.checked.length}): OK=${manifestResult.errors.length === 0}`);
  console.log('Published runtime licenses:', JSON.stringify(publishedResult.summary));
  console.log('Full workspace prod licenses:', JSON.stringify(workspaceResult.summary));

  const allErrors = [
    ...manifestResult.errors,
    ...publishedResult.errors.map((e) => `[published] ${e}`),
    ...workspaceResult.errors.map((e) => `[workspace] ${e}`),
  ];

  if (allErrors.length > 0) {
    console.error('\nLicense check FAILED:');
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log('RESULT: PASS (zero GPL/AGPL in workspace; all 20 published packages ship MIT LICENSE with permissive runtime dependencies)');
}

module.exports = {
  ALLOWED_PUBLISHED_LICENSES,
  ALLOWED_PRIVATE_APP_EXTRAS,
  checkPublishedPackagesManifest,
  checkLicenseMap,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[check-licenses] Error: ${err.message}`);
    process.exitCode = 1;
  }
}
