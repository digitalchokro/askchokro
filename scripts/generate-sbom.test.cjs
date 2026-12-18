'use strict';

const assert = require('node:assert/strict');
const { TIER1_PACKAGES, toPurl, buildCycloneDxSbom } = require('./generate-sbom.cjs');

function run() {
  assert.equal(TIER1_PACKAGES.length, 11, 'Expected 11 locked Tier 1 packages');
  assert.equal(toPurl('@digitalchokro/core', '1.3.0'), 'pkg:npm/%40digitalchokro/core@1.3.0');
  assert.equal(toPurl('node-sql-parser', '5.4.0'), 'pkg:npm/node-sql-parser@5.4.0');

  const sbom = buildCycloneDxSbom({
    gitSha: 'abcdef1234567890',
    timestamp: '2026-12-19T00:00:00.000Z',
    projects: [
      {
        name: '@digitalchokro/core',
        version: '1.3.0',
        dependencies: {
          'node-sql-parser': {
            version: '5.4.0',
            dependencies: {
              'big-integer': { version: '1.6.52' },
            },
          },
        },
      },
    ],
  });

  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.equal(sbom.components.length, 3);
  const tier2Prop = sbom.metadata.properties.find((p) => p.name === 'askchokro:sbom:tier2-included');
  assert.equal(tier2Prop && tier2Prop.value, 'false');
  const coreDeps = sbom.dependencies.find((d) => d.ref === 'pkg:npm/%40digitalchokro/core@1.3.0');
  assert.deepEqual(coreDeps.dependsOn, ['pkg:npm/node-sql-parser@5.4.0']);

  console.log('Tier 1 SBOM generator tests: passed.');
}

run();
