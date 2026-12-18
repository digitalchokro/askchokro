'use strict';

const assert = require('node:assert/strict');
const { checkLicenseMap } = require('./check-licenses.cjs');

function run() {
  // 1. Permissive licenses pass for published packages
  const ok = checkLicenseMap(
    { MIT: [{ name: 'zod' }], 'Apache-2.0': [{ name: 'node-sql-parser' }], ISC: [{ name: 'inherits' }] },
    { allowPrivateAppExtras: false },
  );
  assert.equal(ok.errors.length, 0);

  // 2. GPL or AGPL fails everywhere
  const gpl = checkLicenseMap(
    { 'GPL-3.0-only': [{ name: 'evil-gpl' }], 'AGPL-3.0-or-later': [{ name: 'evil-agpl' }] },
    { allowPrivateAppExtras: true },
  );
  assert.equal(gpl.errors.length, 2);
  assert.match(gpl.errors[0], /FORBIDDEN COPYLEFT/);

  // 3. LGPL fails in published MIT packages
  const lgplPub = checkLicenseMap(
    { 'LGPL-3.0-or-later': [{ name: '@img/sharp-libvips-darwin-arm64' }] },
    { allowPrivateAppExtras: false },
  );
  assert.equal(lgplPub.errors.length, 1);

  // 4. sharp-libvips LGPL and caniuse-lite CC-BY-4.0 pass in private workspace apps only
  const lgplWs = checkLicenseMap(
    {
      'LGPL-3.0-or-later': [{ name: '@img/sharp-libvips-darwin-arm64' }],
      'CC-BY-4.0': [{ name: 'caniuse-lite' }],
    },
    { allowPrivateAppExtras: true },
  );
  assert.equal(lgplWs.errors.length, 0);

  // 5. Non-allowlisted LGPL package fails even in private workspace
  const otherLgpl = checkLicenseMap(
    { 'LGPL-3.0-or-later': [{ name: 'unexpected-lgpl-pkg' }] },
    { allowPrivateAppExtras: true },
  );
  assert.equal(otherLgpl.errors.length, 1);

  console.log('License checker tests: all 5 scenarios passed.');
}

run();
