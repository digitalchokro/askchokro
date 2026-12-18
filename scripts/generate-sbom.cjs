#!/usr/bin/env node
'use strict';

/**
 * Generates a CycloneDX 1.5 JSON SBOM for the 11 locked Tier 1 AskChokro
 * packages and their resolved production runtime dependencies.
 *
 * Scope: Tier 1 packages only. Tier 2 packages (Experimental / Community)
 * and private workspace apps/plugins are intentionally excluded and noted in
 * metadata.properties.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const TIER1_PACKAGES = Object.freeze([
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

function toPurl(name, version) {
  if (name.startsWith('@')) {
    const [scope, pkg] = name.split('/');
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${encodeURIComponent(version)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

function getTier1ProdTree(repoRoot) {
  const filters = TIER1_PACKAGES.flatMap((dir) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, dir, 'package.json'), 'utf8'));
    return ['--filter', pkg.name];
  });
  const args = [...filters, 'list', '--prod', '--depth=Infinity', '--json'];
  const res = spawnSync('pnpm', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`Failed to execute pnpm ${args.join(' ')}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`pnpm list exited ${res.status}: ${(res.stderr || '').trim()}`);
  }
  return JSON.parse(res.stdout);
}

function getLicenseForPath(depPath) {
  if (!depPath) return null;
  const pkgPath = path.join(depPath, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return typeof pkg.license === 'string' ? pkg.license : null;
  } catch {
    return null;
  }
}

function buildCycloneDxSbom({ projects, gitSha = 'unknown', timestamp = new Date().toISOString() }) {
  const componentsByRef = new Map();
  const dependencyGraph = new Map();

  function addComponent(name, version, license, scope = 'required', description = null) {
    const purl = toPurl(name, version);
    if (!componentsByRef.has(purl)) {
      const comp = {
        type: 'library',
        'bom-ref': purl,
        name,
        version,
        purl,
        scope,
      };
      if (description) comp.description = description;
      if (license) comp.licenses = [{ license: { id: license } }];
      componentsByRef.set(purl, comp);
    }
    return purl;
  }

  function walkDeps(depsObj, parentRef) {
    if (!depsObj || typeof depsObj !== 'object') return;
    if (!dependencyGraph.has(parentRef)) {
      dependencyGraph.set(parentRef, new Set());
    }
    for (const [depName, info] of Object.entries(depsObj)) {
      if (!info || !info.version) continue;
      // Normalize link/workspace versions by reading target package.json when needed
      let version = String(info.version);
      if (version.startsWith('link:') && info.path) {
        const targetPkgPath = path.join(info.path, 'package.json');
        if (fs.existsSync(targetPkgPath)) {
          version = JSON.parse(fs.readFileSync(targetPkgPath, 'utf8')).version || version;
        }
      }
      const lic = getLicenseForPath(info.path);
      const depRef = addComponent(depName, version, lic);
      dependencyGraph.get(parentRef).add(depRef);
      if (info.dependencies) {
        walkDeps(info.dependencies, depRef);
      }
    }
  }

  const rootRefs = [];
  for (const proj of projects) {
    const lic = getLicenseForPath(proj.path) || 'MIT';
    const ref = addComponent(proj.name, proj.version, lic, 'required');
    rootRefs.push(ref);
    walkDeps(proj.dependencies, ref);
  }

  const rootBomRef = 'pkg:npm/%40digitalchokro/askchokro-tier1-bundle@1.0.0';
  const dependencies = [
    { ref: rootBomRef, dependsOn: [...new Set(rootRefs)].sort() },
    ...[...dependencyGraph.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ref, deps]) => ({ ref, dependsOn: [...deps].sort() })),
  ];

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: [
          {
            type: 'application',
            name: 'askchokro-sbom-generator',
            version: '1.0.0',
          },
        ],
      },
      component: {
        type: 'application',
        'bom-ref': rootBomRef,
        name: 'askchokro-tier1',
        version: gitSha.slice(0, 12),
        description: 'Tier 1 Core Stable AskChokro packages (11 packages). Tier 2 Experimental/Community packages are excluded.',
      },
      properties: [
        { name: 'askchokro:sbom:scope', value: 'tier1-only' },
        { name: 'askchokro:sbom:tier1-count', value: String(TIER1_PACKAGES.length) },
        { name: 'askchokro:sbom:tier2-included', value: 'false' },
        { name: 'askchokro:git:sha', value: gitSha },
      ],
    },
    components: [...componentsByRef.values()].sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref'])),
    dependencies,
  };
}

function parseArgs(argv) {
  let out = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) {
      out = argv[++i];
    }
  }
  return { out };
}

function main(argv = process.argv.slice(2)) {
  const repoRoot = process.cwd();
  const { out } = parseArgs(argv);
  const shaRes = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
  const gitSha = shaRes.status === 0 ? shaRes.stdout.trim() : 'unknown';

  const projects = getTier1ProdTree(repoRoot);
  const sbom = buildCycloneDxSbom({ projects, gitSha });
  const json = JSON.stringify(sbom, null, 2) + '\n';

  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, json, 'utf8');
    console.log(
      `Generated CycloneDX 1.5 Tier 1 SBOM at ${out} (${sbom.components.length} components covering ${TIER1_PACKAGES.length} Tier 1 packages; Tier 2 excluded).`,
    );
  } else {
    process.stdout.write(json);
  }
}

module.exports = {
  TIER1_PACKAGES,
  toPurl,
  buildCycloneDxSbom,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[generate-sbom] Error: ${err.message}`);
    process.exitCode = 1;
  }
}
