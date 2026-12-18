// The mikro-vs-node twin runner for mikroconf.
//
// The pikodb pattern (tests/mikro/twin.mjs there is the working reference):
// build the src/index.ts bundle with esbuild (the same recipe the published
// artifact and the mikrojs census gates use), append the plain-JS driver,
// and execute it under BOTH node and mikro. Transcripts are byte-diffed per
// phase; any divergence — including a loud refusal from mikro — fails the
// gate with the differing lines printed.
//
// Deviation from the pikodb runner, stated here per the playbook: the
// seed phase is RUNNER-side, not an engine run. Pikodb's seed had to run
// under each engine (the package serializes its own on-disk format);
// mikroconf's fixture is plain JSON text, so the runner writes it — the
// same law that plants the corruption garbage applies to the fixture.
// The cold-load proof is unchanged: verify runs as a COLD process reading
// what landed on disk.
//
// The engines run with cwd = the per-engine scratch dir, so the relative
// "config.json" is per engine while mikroconf's own
// "Loaded configuration from config.json" stdout line stays byte-identical.
//
// Usage:  npm run test:mikro
// Env:    MIKRO_BIN — path to the mikro binary (default: ../mikro/build/mikro)
//
// Scratch files land in build/mikro-conformance/ (gitignored via build/).
// The "full" phase gets a fresh empty dir per engine; verify/corrupt share
// one per-engine dir so the cold rows see the seeded file, then the
// planted garbage.

const ENTRY = 'src/index.ts';
const PHASE_ENV = 'MIKROCONF_PHASE';
// npm run test:mikro -- --coverage  → also measures and floor-gates branch
// coverage of the driver rows against src/*.ts (see coverageFloor below).
const withCoverage = process.argv.includes('--coverage');

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const buildDir = join(repoRoot, 'build', 'mikro-conformance');
// CI checks mikro out at ../mikro; locally the checkout here is named mikrojs.
const mikroBin =
  process.env.MIKRO_BIN ||
  [
    resolve(repoRoot, '..', 'mikro', 'build', 'mikro'),
    resolve(repoRoot, '..', 'mikrojs', 'build', 'mikro')
  ].find(existsSync);
if (mikroBin === undefined) {
  console.error('twin: mikro binary not found at ../mikro/build/mikro or ../mikrojs/build/mikro.');
  console.error('twin: build it first (make -C ../mikro) or set MIKRO_BIN=/path/to/mikro');
  process.exit(1);
}

const esbuild = join(repoRoot, 'node_modules', '.bin', 'esbuild');
if (!existsSync(esbuild)) {
  console.error('twin: esbuild not found at node_modules/.bin/esbuild — run npm install first');
  process.exit(1);
}

rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });

// Bundle src/index.ts (+ sourcemap for the coverage layer), strip the export tail, append the driver.
const bundleOut = join(buildDir, 'bundle.mjs');
try {
  execFileSync(
    esbuild,
    [
      ENTRY,
      '--bundle',
      '--format=esm',
      '--platform=node',
      '--target=node24',
      '--sourcemap',
      `--outfile=${bundleOut}`
    ],
    { cwd: repoRoot, stdio: ['ignore', 'pipe', 'inherit'] }
  );
} catch {
  console.error('twin: esbuild failed');
  process.exit(1);
}

// Claim 1 — profile-clean: the parse-only refusal scan, before anything runs.
const profile = spawnSync(mikroBin, ['--check', bundleOut], { encoding: 'utf8' });
if (profile.status !== 0) {
  console.error('twin: mikro --check refused the bundle — the profile broke:');
  console.error(profile.stdout + profile.stderr);
  process.exit(1);
}

const bundle = readFileSync(bundleOut, 'utf8');
const exportAt = bundle.search(/^export \{/m);
if (exportAt === -1) {
  console.error(
    "twin: could not find the bundle's `export {` tail — mikroconf build output changed shape?"
  );
  process.exit(1);
}
const driver = readFileSync(join(repoRoot, 'tests', 'mikro', 'driver.mjs'), 'utf8');
const smokeOut = join(buildDir, 'smoke.mjs');
writeFileSync(
  smokeOut,
  // in coverage mode, annotate the smoke with the bundle's sourcemap so the
  // V8 hit list maps back to src/*.ts (the strip cuts esbuild's own comment)
  bundle.slice(0, exportAt) +
    driver +
    (withCoverage ? '\n//# sourceMappingURL=bundle.mjs.map\n' : '')
);

const engines = [
  { name: 'node', cmd: process.execPath },
  { name: 'mikro', cmd: mikroBin }
];

// Coverage is node-side only (mikro has no instrumentation surface). What the
// rows reach is engine-agnostic: both engines run the identical smoke.mjs,
// and the byte-diff already proves both took the same branches on every
// reached path. The coverage layer answers "which src lines did the rows
// touch at all" — the anti-complacency gate, not a mikro measurement.
const coverageDir = join(buildDir, 'cov-raw');
const coverageReportDir = join(buildDir, 'cov-report');
const runEngine = (engine, phase, dir, fresh) => {
  if (fresh) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true }); // no-op when the seeded chain dir exists
  const env = { ...process.env, [PHASE_ENV]: phase };
  if (withCoverage && engine.name === 'node') env.NODE_V8_COVERAGE = coverageDir;
  const result = spawnSync(engine.cmd, [smokeOut], {
    cwd: dir, // relative "config.json" resolves per engine; prints identically
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
};

// full gets its own dir per engine; verify/corrupt share one per engine.
const fullDir = (engine) => join(buildDir, `.tmp-${engine.name}`);
const persistentDir = (engine) => join(buildDir, `.tmp-${engine.name}-chain`);

let failures = 0;
const check = (phase, outputs) => {
  const [node, mikro] = outputs;
  const nodeFile = join(buildDir, `${phase}-node.txt`);
  const mikroFile = join(buildDir, `${phase}-mikro.txt`);
  writeFileSync(nodeFile, node.stdout);
  writeFileSync(mikroFile, mikro.stdout);

  if (node.stdout === mikro.stdout && node.status === 0 && mikro.status === 0) {
    console.log(`twin: phase ${phase} ok (node ≡ mikro)`);
    return;
  }

  failures++;
  console.error(
    `twin: phase ${phase} DIVERGED (node exit ${node.status}, mikro exit ${mikro.status})`
  );
  const nodeLines = node.stdout.split('\n');
  const mikroLines = mikro.stdout.split('\n');
  const max = Math.max(nodeLines.length, mikroLines.length);
  let shown = 0;
  for (let i = 0; i < max && shown < 10; i++) {
    if (nodeLines[i] !== mikroLines[i]) {
      console.error(`  line ${i + 1}:`);
      console.error(`    node : ${JSON.stringify(nodeLines[i])}`);
      console.error(`    mikro: ${JSON.stringify(mikroLines[i])}`);
      shown++;
    }
  }
  if (mikro.stderr.trim())
    console.error(`  mikro stderr: ${mikro.stderr.trim().split('\n').slice(0, 5).join('\n  ')}`);
  console.error(`  full transcripts: ${nodeFile} / ${mikroFile}`);
};

// --- full battery (empty dir per engine)
check(
  'full',
  engines.map((e) => runEngine(e, 'full', fullDir(e), true))
);

// --- verify: the runner seeds identical fixture bytes in each engine's dir; a COLD process reads them
for (const engine of engines) {
  rmSync(persistentDir(engine), { recursive: true, force: true });
  mkdirSync(persistentDir(engine), { recursive: true });
  writeFileSync(
    join(persistentDir(engine), 'config.json'),
    JSON.stringify({
      server: { port: 4000, host: '127.0.0.1' },
      feature: { cache: { ttl: 60 } },
      app: { environments: ['dev', 'prod'] }
    })
  );
}
check(
  'verify',
  engines.map((e) => runEngine(e, 'verify', persistentDir(e), false))
);

// --- corrupt: plant identical garbage bytes, identically in both engines' dirs
for (const engine of engines) {
  writeFileSync(
    join(persistentDir(engine), 'config.json'),
    Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01, 0x02, 0x03])
  );
}
check(
  'corrupt',
  engines.map((e) => runEngine(e, 'corrupt', persistentDir(e), false))
);

// --- empty: truncate the file to zero bytes — a distinct fs read path
// (readFileSync answers "" and JSON.parse("") fails)
for (const engine of engines) {
  writeFileSync(join(persistentDir(engine), 'config.json'), Buffer.alloc(0));
}
check(
  'empty',
  engines.map((e) => runEngine(e, 'empty', persistentDir(e), false))
);

if (failures > 0) {
  console.error(`twin: FAIL (${failures} phase(s) diverged)`);
  process.exit(1);
}

// --- the coverage layer (--coverage): which src paths the rows reach, floor-gated.
// The floor lives in tests/mikro/coverage-floor.json, raising-only: a new row
// may raise it, nothing may hand-edit it down. Refresh it deliberately with
// node tests/mikro/twin.mjs --coverage --update-floor after adding rows —
// never to make a red green.
//
// The three branch points the floor will never reach 100 on, named here so
// nobody chases them: src/parsers.ts:15 and :36 (NaN guards after a regex
// that already guarantees the parse — unreachable through the public API)
// and src/MikroConf.ts:156 (the non-Error fallback in the fs catch —
// readFileSync/JSON.parse throw Error subclasses in both engines). The
// floor numbers ARE the reachable ceiling as of this pin.
if (withCoverage) {
  const summaryFile = join(coverageReportDir, 'coverage-summary.json');
  const c8 = spawnSync(
    process.execPath,
    [
      join(repoRoot, 'node_modules', 'c8', 'bin', 'c8.js'),
      'report',
      `--temp-directory=${coverageDir}`,
      `--report-dir=${coverageReportDir}`,
      '--reporter=text',
      '--reporter=json-summary',
      '--exclude-after-remap'
    ],
    { cwd: repoRoot, encoding: 'utf8' } // c8 drops remapped sources outside its cwd — run from the repo root
  );
  if (c8.status !== 0) {
    console.error('twin: coverage: c8 report failed:');
    console.error(c8.stdout + c8.stderr);
    process.exit(1);
  }

  const floorFile = join(repoRoot, 'tests', 'mikro', 'coverage-floor.json');
  const summary = JSON.parse(readFileSync(summaryFile, 'utf8'));
  const measured = {};
  for (const [file, totals] of Object.entries(summary)) {
    if (file === 'total' || !file.includes('/src/')) continue;
    measured[file.replace(/^.*\/src\//, 'src/')] = totals;
  }

  if (process.argv.includes('--update-floor')) {
    const next = {};
    for (const [file, totals] of Object.entries(measured)) {
      next[file] = {
        lines: totals.lines.pct,
        branches: totals.branches.pct,
        functions: totals.functions.pct
      };
    }
    writeFileSync(floorFile, `${JSON.stringify(next, null, 2)}\n`);
    console.log(
      `twin: coverage floor re-pinned from the measured run (${Object.keys(next).length} files) — review it, never pin a red.`
    );
    process.exit(failures > 0 ? 1 : 0);
  }

  console.log(c8.stdout);
  const floor = JSON.parse(readFileSync(floorFile, 'utf8'));
  let coverageFailures = 0;
  for (const [file, thresholds] of Object.entries(floor)) {
    const totals = measured[file];
    if (!totals) {
      console.error(
        `twin: coverage: ${file} is on the floor but missing from the measured report (renamed?) — update the floor`
      );
      coverageFailures++;
      continue;
    }
    for (const metric of ['lines', 'branches', 'functions']) {
      if (totals[metric].pct < thresholds[metric]) {
        console.error(
          `twin: coverage: ${file} ${metric} ${totals[metric].pct}% is below the floor ${thresholds[metric]}% — add rows, do not lower the floor`
        );
        coverageFailures++;
      }
    }
  }
  if (coverageFailures > 0) {
    console.error(`twin: coverage FAIL (${coverageFailures} floor breach(es))`);
    process.exit(1);
  }
  console.log(`twin: coverage ok (${Object.keys(floor).length} src files at or above the floor)`);
}

console.log('twin: ok (mikroconf ≡ node under mikro, all phases)');
