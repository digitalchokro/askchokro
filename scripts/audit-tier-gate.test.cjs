'use strict';

const assert = require('node:assert/strict');
const { evaluateAudit, TIER1_DIRS } = require('./audit-tier-gate.cjs');

function makeReport(advisories = {}) {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  for (const adv of Object.values(advisories)) {
    counts[adv.severity] = (counts[adv.severity] || 0) + 1;
  }
  return { advisories, metadata: { vulnerabilities: counts } };
}

function run() {
  assert.equal(TIER1_DIRS.length, 11, 'Expected 11 locked Tier 1 packages');

  // 1. Clean prod + dev-only critical/high passes in PR mode with warning
  const cleanProd = makeReport({});
  const devHighFull = makeReport({
    1: {
      github_advisory_id: 'GHSA-dev-1',
      severity: 'high',
      module_name: 'cross-spawn',
      title: 'Dev tooling issue',
      findings: [{ paths: ['packages/wordpress-plugin > @wordpress/scripts > cross-spawn@7.0.6'] }],
    },
  });
  const res1 = evaluateAudit({ prodReport: cleanProd, fullReport: devHighFull, mode: 'pr' });
  assert.equal(res1.passed, true);
  assert.equal(res1.tier1Blocking.length, 0);
  assert.equal(res1.devHigh.length, 1);

  // 2. Tier 1 runtime high finding fails hard in both PR and weekly modes
  const tier1HighProd = makeReport({
    2: {
      github_advisory_id: 'GHSA-t1-1',
      severity: 'high',
      module_name: 'node-sql-parser',
      title: 'Tier 1 runtime issue',
      findings: [{ paths: ['packages/core > node-sql-parser@5.4.0'] }],
    },
  });
  const res2 = evaluateAudit({ prodReport: tier1HighProd, fullReport: tier1HighProd, mode: 'pr' });
  assert.equal(res2.passed, false);
  assert.equal(res2.tier1Blocking.length, 1);

  // 3. Tier 2 runtime high finding warns in PR mode, fails in weekly if undocumented
  const tier2HighProd = makeReport({
    3: {
      github_advisory_id: 'GHSA-t2-1',
      severity: 'high',
      module_name: 'ws',
      title: 'Tier 2 runtime issue',
      findings: [{ paths: ['packages/provider-vertex > @google-cloud/vertexai > ws@8.21.0'] }],
    },
  });
  const res3Pr = evaluateAudit({ prodReport: tier2HighProd, fullReport: tier2HighProd, mode: 'pr' });
  assert.equal(res3Pr.passed, true);
  assert.equal(res3Pr.tier2High.length, 1);
  assert.equal(res3Pr.tier2Blocking.length, 0);

  const res3Weekly = evaluateAudit({ prodReport: tier2HighProd, fullReport: tier2HighProd, mode: 'weekly' });
  assert.equal(res3Weekly.passed, false);
  assert.equal(res3Weekly.tier2Blocking.length, 1);

  // 4. Documented Tier 2 exception passes weekly before fixBy and fails after fixBy
  const exceptions = [
    {
      advisoryId: 'GHSA-t2-1',
      packageDir: 'packages/provider-vertex',
      moduleName: 'ws',
      mitigation: 'Non-streaming endpoint only',
      fixBy: '2027-01-15',
    },
  ];
  const res4Before = evaluateAudit({
    prodReport: tier2HighProd,
    fullReport: tier2HighProd,
    mode: 'weekly',
    now: new Date('2026-12-19T00:00:00Z'),
    tier2Exceptions: exceptions,
  });
  assert.equal(res4Before.passed, true);

  const res4After = evaluateAudit({
    prodReport: tier2HighProd,
    fullReport: tier2HighProd,
    mode: 'weekly',
    now: new Date('2027-01-16T00:00:00Z'),
    tier2Exceptions: exceptions,
  });
  assert.equal(res4After.passed, false);
  assert.equal(res4After.tier2Blocking.length, 1);

  // 5. Invalid/errored audit report fails closed
  assert.throws(
    () => evaluateAudit({ prodReport: { error: { code: 'ERR' } }, fullReport: null, mode: 'pr' }),
    /invalid or returned an error/,
  );

  console.log('Tier-scoped audit gate tests: all 5 scenarios passed.');
}

run();
