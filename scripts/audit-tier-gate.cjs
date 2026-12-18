#!/usr/bin/env node
'use strict';

/**
 * Tier-scoped security audit gate for AskChokro.
 *
 * - Hard-fails on any critical or high finding in Tier 1 runtime dependencies
 *   (intersecting `pnpm audit --prod --json` paths with the locked Tier 1 list).
 * - Tier 2 runtime critical/high findings warn in PR mode and fail in weekly
 *   mode if undocumented or past their recorded `fixBy` date.
 * - Dev/tooling-only findings warn in PR mode and are tracked by the weekly
 *   security-audit workflow.
 */

const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const TIER1_DIRS = Object.freeze([
  'packages/core',
  'packages/askchokro',
  'packages/cli',
  'packages/db-postgres',
  'packages/db-sqlite',
  'packages/db-mysql',
  'packages/adapter-nextjs',
  'packages/adapter-express',
  'packages/provider-openai',
  'packages/provider-gemini',
  'packages/provider-anthropic',
]);

const TIER1_SET = new Set(TIER1_DIRS);
const HIGH_SEVERITIES = new Set(['critical', 'high']);

/**
 * Documented Tier 2 runtime critical/high exceptions, if any remain unfixed.
 * Each entry requires:
 *   { advisoryId: string, packageDir: string, moduleName: string, mitigation: string, fixBy: 'YYYY-MM-DD' }
 * Keep empty when all Tier 2 runtime critical/high findings are fixed or overridden.
 */
const TIER2_RUNTIME_EXCEPTIONS = Object.freeze([]);

function runPnpmAudit(args) {
  const res = spawnSync('pnpm', ['audit', ...args, '--json'], {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`Failed to execute pnpm audit ${args.join(' ')}: ${res.error.message}`);
  }
  const raw = (res.stdout || '').trim();
  if (!raw) {
    throw new Error(`pnpm audit ${args.join(' ')} returned empty stdout (stderr: ${(res.stderr || '').trim()})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse pnpm audit ${args.join(' ')} JSON: ${err.message}`);
  }
  return parsed;
}

function validateReport(report, label) {
  const counts = report && report.metadata && report.metadata.vulnerabilities;
  if (!report || report.error || !counts || !Number.isInteger(counts.critical) || !Number.isInteger(counts.high)) {
    throw new Error(`${label} audit report is invalid or returned an error`);
  }
}

function extractRootDir(depPath) {
  return String(depPath).split('>')[0].trim();
}

function normalizeAdvisory(advisory) {
  const paths = (advisory.findings || []).flatMap((f) => f.paths || []);
  const roots = [...new Set(paths.map(extractRootDir))].sort();
  return {
    id: advisory.github_advisory_id || String(advisory.id),
    severity: String(advisory.severity || 'unknown').toLowerCase(),
    moduleName: advisory.module_name || 'unknown',
    title: advisory.title || '',
    vulnerableVersions: advisory.vulnerable_versions || '',
    patchedVersions: advisory.patched_versions || '',
    roots,
    paths,
  };
}

function evaluateAudit({
  prodReport,
  fullReport,
  mode = 'pr',
  now = new Date(),
  tier1Dirs = TIER1_DIRS,
  tier2Exceptions = TIER2_RUNTIME_EXCEPTIONS,
}) {
  validateReport(prodReport, 'Production');
  if (fullReport) {
    validateReport(fullReport, 'Full');
  }

  const tier1Set = new Set(tier1Dirs);
  const todayIso = now.toISOString().slice(0, 10);

  const tier1Runtime = [];
  const tier2Runtime = [];
  const devOnly = [];

  const prodAdvisoryRoots = new Map();

  for (const rawAdv of Object.values(prodReport.advisories || {})) {
    const adv = normalizeAdvisory(rawAdv);
    const t1Roots = adv.roots.filter((r) => tier1Set.has(r));
    const t2Roots = adv.roots.filter((r) => !tier1Set.has(r));

    if (!prodAdvisoryRoots.has(adv.id)) {
      prodAdvisoryRoots.set(adv.id, new Set());
    }
    for (const r of adv.roots) prodAdvisoryRoots.get(adv.id).add(r);

    if (t1Roots.length > 0) {
      tier1Runtime.push({ ...adv, roots: t1Roots });
    }
    if (t2Roots.length > 0) {
      const matchedExceptions = tier2Exceptions.filter(
        (ex) => ex.advisoryId === adv.id && t2Roots.includes(ex.packageDir),
      );
      const uncoveredRoots = t2Roots.filter(
        (r) => !matchedExceptions.some((ex) => ex.packageDir === r),
      );
      const expiredExceptions = matchedExceptions.filter((ex) => todayIso > ex.fixBy);
      tier2Runtime.push({
        ...adv,
        roots: t2Roots,
        documented: uncoveredRoots.length === 0 && matchedExceptions.length > 0,
        uncoveredRoots,
        expiredExceptions,
        exceptions: matchedExceptions,
      });
    }
  }

  if (fullReport) {
    for (const rawAdv of Object.values(fullReport.advisories || {})) {
      const adv = normalizeAdvisory(rawAdv);
      const prodRoots = prodAdvisoryRoots.get(adv.id) || new Set();
      const devRoots = adv.roots.filter((r) => !prodRoots.has(r));
      if (devRoots.length > 0) {
        devOnly.push({ ...adv, roots: devRoots });
      }
    }
  }

  const tier1Blocking = tier1Runtime.filter((f) => HIGH_SEVERITIES.has(f.severity));
  const tier2High = tier2Runtime.filter((f) => HIGH_SEVERITIES.has(f.severity));
  const tier2Blocking =
    mode === 'weekly'
      ? tier2High.filter((f) => !f.documented || f.expiredExceptions.length > 0)
      : [];
  const devHigh = devOnly.filter((f) => HIGH_SEVERITIES.has(f.severity));

  const passed = tier1Blocking.length === 0 && tier2Blocking.length === 0;

  return {
    passed,
    mode,
    date: todayIso,
    prodMetadata: prodReport.metadata.vulnerabilities,
    fullMetadata: fullReport ? fullReport.metadata.vulnerabilities : null,
    tier1Runtime,
    tier1Blocking,
    tier2Runtime,
    tier2High,
    tier2Blocking,
    devOnly,
    devHigh,
  };
}

function formatSummary(result) {
  const lines = [];
  lines.push(`AskChokro Tier-Scoped Security Audit Gate (mode=${result.mode}, date=${result.date})`);
  lines.push(`  Unfiltered prod audit: ${JSON.stringify(result.prodMetadata)}`);
  if (result.fullMetadata) {
    lines.push(`  Unfiltered full audit: ${JSON.stringify(result.fullMetadata)}`);
  }
  lines.push(`  Tier 1 runtime findings: ${result.tier1Runtime.length} total (${result.tier1Blocking.length} critical/high blocking)`);
  for (const f of result.tier1Runtime) {
    lines.push(`    - [${f.severity.toUpperCase()}] ${f.moduleName} (${f.id}) in ${f.roots.join(', ')}`);
  }
  lines.push(`  Tier 2 runtime findings: ${result.tier2Runtime.length} total (${result.tier2High.length} critical/high, ${result.tier2Blocking.length} blocking)`);
  for (const f of result.tier2Runtime) {
    const status = HIGH_SEVERITIES.has(f.severity)
      ? f.documented
        ? f.expiredExceptions.length > 0
          ? 'EXPIRED EXCEPTION'
          : 'documented exception'
        : 'UNDOCUMENTED'
      : 'non-blocking severity';
    lines.push(`    - [${f.severity.toUpperCase()}] ${f.moduleName} (${f.id}) in ${f.roots.join(', ')} [${status}]`);
  }
  lines.push(`  Dev/tooling-only findings: ${result.devOnly.length} total (${result.devHigh.length} critical/high warnings)`);
  for (const f of result.devOnly) {
    lines.push(`    - [${f.severity.toUpperCase()}] ${f.moduleName} (${f.id}) in ${f.roots.join(', ')}`);
  }
  lines.push(result.passed ? 'RESULT: PASS' : 'RESULT: FAIL');
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = { mode: 'pr', prodJson: null, fullJson: null, skipFull: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === '--prod-json' && argv[i + 1]) {
      opts.prodJson = argv[++i];
    } else if (arg === '--full-json' && argv[i + 1]) {
      opts.fullJson = argv[++i];
    } else if (arg === '--prod-only') {
      opts.skipFull = true;
    }
  }
  if (opts.mode !== 'pr' && opts.mode !== 'weekly') {
    throw new Error(`Invalid --mode "${opts.mode}". Expected "pr" or "weekly".`);
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  const prodReport = opts.prodJson
    ? JSON.parse(fs.readFileSync(opts.prodJson, 'utf8'))
    : runPnpmAudit(['--prod']);
  const fullReport = opts.skipFull
    ? null
    : opts.fullJson
      ? JSON.parse(fs.readFileSync(opts.fullJson, 'utf8'))
      : runPnpmAudit([]);

  const result = evaluateAudit({ prodReport, fullReport, mode: opts.mode });
  console.log(formatSummary(result));
  if (!result.passed) {
    process.exitCode = 1;
  }
}

module.exports = {
  TIER1_DIRS,
  TIER1_SET,
  TIER2_RUNTIME_EXCEPTIONS,
  evaluateAudit,
  formatSummary,
  parseCliArgs,
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`[audit-tier-gate] Error: ${error.message}`);
    process.exitCode = 1;
  }
}
