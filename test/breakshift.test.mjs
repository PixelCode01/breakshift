import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { applyMutantToSource, generateMutantsForSource } from '../src/mutator.mjs';
import { acquireLock, createInitialState, loadOrCreateState, releaseLock, saveState } from '../src/state.mjs';
import { auditGeneratedTestFiles, fetchSonarQualityGate } from '../src/sonarqube.mjs';
import { createGatekeeper, verifyPromotionChain } from '../src/gatekeeper.mjs';
import { buildMorningReportHtml, buildMorningReportMarkdown, writeMorningReports } from '../src/report.mjs';
import { buildSurgeonPrompt, createTirionSurgeon, parseTirionResult } from '../src/tirion-runner.mjs';
import { assertGitRepo, ensureWorktree, recoverDirtyWorktree } from '../src/worktree.mjs';
import { runBreakShift } from '../src/crew.mjs';

function makeTempDir(prefix = 'breakshift-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initTempGitRepo(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(join(dir, rel), content, 'utf8');
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

test('mutator generates prioritized AST mutants and applies exact span replacement', () => {
  const source = [
    'export function allow(count, max, active) {',
    '  if (active === true && count >= max) {',
    '    return false;',
    '  }',
    '  return count + 1 > 0;',
    '}',
  ].join('\n');

  const mutants = generateMutantsForSource(source, 'src/allow.mjs');
  assert.ok(mutants.length >= 4, 'expected multiple AST mutants');
  assert.equal(mutants[0].category, 'boundary', 'boundary mutants should run first');

  const first = mutants[0];
  const mutated = applyMutantToSource(source, first);
  assert.notEqual(mutated, source);
  assert.throws(() => applyMutantToSource('// corrupted', first), /mismatch/);
});

test('atomic checkpoint state persists and lock rejects live PID', () => {
  const dir = makeTempDir();
  try {
    const statePath = join(dir, 'checkpoint.json');
    const lockPath = join(dir, 'breakshift.lock');
    const state = createInitialState('/repo');
    state.stats.totalMutants = 12;
    saveState(statePath, state);

    const reloaded = loadOrCreateState(statePath, '/repo');
    assert.equal(reloaded.stats.totalMutants, 12);
    assert.equal(reloaded.shiftId, state.shiftId);

    acquireLock(lockPath);
    assert.throws(() => acquireLock(lockPath), /holds lock/);
    releaseLock(lockPath);
    // Re-acquiring after release succeeds cleanly.
    acquireLock(lockPath);
    releaseLock(lockPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worktree isolation rolls back dirty crash artifacts without affecting main', () => {
  const dir = makeTempDir();
  try {
    const repoDir = join(dir, 'repo');
    const wtRoot = join(dir, 'wt');
    cpSync(resolve('sample-target'), repoDir, { recursive: true, filter: path => basename(path) !== '.git' });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const absRepo = assertGitRepo(repoDir);
    const wt = ensureWorktree(absRepo, wtRoot, 'breakshift/test-wt');
    const dirtyFile = join(wt.worktreePath, 'src', 'rateLimiter.mjs');
    const original = readFileSync(dirtyFile, 'utf8');
    writeFileSync(dirtyFile, `${original}\n// crashed mid-mutant\n`, 'utf8');

    const recovery = recoverDirtyWorktree(wt.worktreePath);
    assert.equal(recovery.wasDirty, true);
    assert.equal(readFileSync(dirtyFile, 'utf8'), original);
    assert.equal(readFileSync(join(repoDir, 'src', 'rateLimiter.mjs'), 'utf8'), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sonarqube static audit catches forbidden patterns and accepts clean test', () => {
  const dir = makeTempDir();
  try {
    writeFileSync(join(dir, 'good.test.mjs'), 'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\n', 'utf8');
    writeFileSync(join(dir, 'bad.test.mjs'), 'test.only("x", () => { try { eval("1"); } catch (e) {} });\n', 'utf8');

    const good = auditGeneratedTestFiles(dir, ['good.test.mjs']);
    assert.equal(good.passed, true);

    const bad = auditGeneratedTestFiles(dir, ['bad.test.mjs']);
    assert.equal(bad.passed, false);
    const ids = bad.findings.map((f) => f.ruleId);
    assert.ok(ids.includes('no-eval'));
    assert.ok(ids.includes('no-test-only'));
    assert.ok(ids.includes('no-empty-catch'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sonarqube cloud API client handles unconfigured, OK, and FAIL responses honestly', async () => {
  const unconf = await fetchSonarQualityGate({ projectKey: '' });
  assert.equal(unconf.configured, false);
  assert.equal(unconf.passed, null);

  const okGate = await fetchSonarQualityGate({
    projectKey: 'org_repo',
    token: 'test-token',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ projectStatus: { status: 'OK', conditions: [{ metricKey: 'coverage', status: 'OK', actualValue: '91.2', errorThreshold: '80' }] } }),
    }),
  });
  assert.equal(okGate.passed, true);
  assert.equal(okGate.status, 'OK');

  const failGate = await fetchSonarQualityGate({
    projectKey: 'org_repo',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ projectStatus: { status: 'ERROR', conditions: [] } }),
    }),
  });
  assert.equal(failGate.passed, false);
  assert.equal(failGate.status, 'ERROR');
});

test('Omega gatekeeper promotes valid kills, rejects Sonar failures, and chains tamper-evident ledger', async () => {
  const dir = makeTempDir();
  try {
    const ledgerPath = join(dir, 'ledger.jsonl');
    const receiptsPath = join(dir, 'receipts.json');
    const gk = createGatekeeper({ ledgerPath, receiptsPath });
    const mutant = { id: 'mut-1', file: 'src/a.mjs', line: 4, category: 'boundary' };

    const passRes = await gk.evaluateAndRecord({
      mutant,
      mutantKilled: true,
      cleanSuitePassed: true,
      sonarAudit: { passed: true, findings: [] },
    });
    assert.equal(passRes.promoted, true);
    assert.equal(passRes.decision, 'promote');

    const failSonar = await gk.evaluateAndRecord({
      mutant: { ...mutant, id: 'mut-2' },
      mutantKilled: true,
      cleanSuitePassed: true,
      sonarAudit: { passed: false, findings: [{ ruleId: 'no-eval' }] },
    });
    assert.equal(failSonar.promoted, false);
    assert.equal(failSonar.sonarPassed, false);

    const failKill = await gk.evaluateAndRecord({
      mutant: { ...mutant, id: 'mut-3' },
      mutantKilled: false,
      cleanSuitePassed: true,
      sonarAudit: { passed: true, findings: [] },
    });
    assert.equal(failKill.promoted, false);

    assert.equal(gk.verifyChain().valid, true);
    assert.equal(await gk.getProofCount(), 3);

    // Tamper test: alter the first ledger entry and confirm verification catches it.
    const lines = readFileSync(ledgerPath, 'utf8').trim().split('\n');
    const tampered = lines.map((line, idx) => {
      const obj = JSON.parse(line);
      if (idx === 0) {
        obj.decision.reason = 'tampered';
      }
      return obj;
    });
    assert.equal(verifyPromotionChain(tampered).valid, false);
    gk.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Tirion runner supervises CLI through Omega LocalSandbox without leaking parent secrets', async () => {
  const dir = makeTempDir();
  let surgeon;
  const originalEnv = process.env;
  process.env = { ...originalEnv, BREAKSHIFT_GEMINI: '0', TIRION_GOOGLE_KEY: 'fixture' };
  try {
    const stubBin = join(dir, 'fake-tirion.mjs');
    writeFileSync(
      stubBin,
      [
        '#!/usr/bin/env node',
        'const leaked = Boolean(process.env.SUPER_SECRET_SHOULD_NOT_LEAK);',
        'console.log(JSON.stringify({ final_text: "leaked=" + leaked + ",gemini=" + (process.env.TIRION_GOOGLE_KEY === "fixture"), outcome: "completed", session_id: "sess-1", usage: { input_tokens: 120, output_tokens: 45 } }));',
      ].join('\n'),
      'utf8'
    );
    chmodSync(stubBin, 0o755);

    process.env.SUPER_SECRET_SHOULD_NOT_LEAK = 'top-secret-value';
    surgeon = createTirionSurgeon({
      sessionsPath: join(dir, 'sessions.json'),
      tirionBin: stubBin,
      timeoutSec: 15,
    });

    const mutant = {
      id: 'mut-abc',
      file: 'src/rateLimiter.mjs',
      line: 6,
      category: 'boundary',
      original: '>=',
      mutated: '>',
      beforeLine: 'return recent.length >= maxRequests;',
      afterLine: 'return recent.length > maxRequests;',
    };
    const prompt = buildSurgeonPrompt(mutant);
    assert.ok(prompt.includes('Do NOT modify any production source file'));

    const res = await surgeon.writeKillingTest({ worktreePath: dir, mutant });
    assert.equal(res.status, 'succeeded');
    assert.equal(res.finalText, 'leaked=false,gemini=false');
    process.env.BREAKSHIFT_GEMINI = '1';
    const optedIn = await surgeon.writeKillingTest({ worktreePath: dir, mutant });
    assert.equal(optedIn.finalText, 'leaked=false,gemini=true');
    assert.equal(res.usage.input_tokens, 120);

    const parsedFallback = parseTirionResult('plain text reply');
    assert.equal(parsedFallback.outcome, 'text');
  } finally {
    surgeon?.dispose();
    process.env = originalEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('morning report renders honest failures, recoveries, and escapes HTML', () => {
  const dir = makeTempDir();
  try {
    const state = createInitialState('/repo');
    state.targetBranch = 'breakshift/night-2026-12-22';
    state.crashCount = 1;
    state.recoveries.push({
      recoveredAt: '2026-12-22T03:14:00.000Z',
      message: 'Rolled back dirty mutant <script>alert(1)</script>',
    });
    state.stats.totalMutants = 10;
    state.stats.killedByExisting = 6;
    state.stats.survived = 4;
    state.stats.killedByTirion = 2;
    state.stats.rejectedSonar = 1;
    state.completed.push({
      id: 'mut-x',
      file: 'src/auth.mjs',
      line: 10,
      original: '>',
      mutated: '>=',
      outcome: 'rejected_sonar',
      reason: 'no-eval',
    });

    const md = buildMorningReportMarkdown(state, { chainVerification: { valid: true, checkedEntries: 3 } });
    assert.ok(md.includes('60% → 80%'));
    assert.ok(md.includes('rejected_sonar'));

    const html = buildMorningReportHtml(state, { chainVerification: { valid: true, checkedEntries: 3 } });
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    const written = writeMorningReports(dir, state, { chainVerification: { valid: true, checkedEntries: 3 } });
    assert.ok(readFileSync(written.htmlPath, 'utf8').includes('BreakShift morning report'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('end-to-end crew runs Saboteur + Tirion stub + Gatekeeper and commits verified killing test', async () => {
  const dir = makeTempDir();
  try {
    const repoDir = join(dir, 'target');
    const runsDir = join(dir, 'runs');
    const wtRoot = join(dir, 'wt');
    const stubBin = join(dir, 'tirion-stub.mjs');

    execFileSync('mkdir', ['-p', join(repoDir, 'src'), join(repoDir, 'test')]);
    initTempGitRepo(repoDir, {
      'package.json': JSON.stringify({ name: 'mini', type: 'module', scripts: { test: 'node --test' } }),
      'src/limit.mjs': 'export function isOverLimit(n, max) {\n  return n >= max;\n}\n',
      'test/limit.test.mjs': 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { isOverLimit } from "../src/limit.mjs";\ntest("clearly over limit", () => { assert.equal(isOverLimit(10, 5), true); assert.equal(isOverLimit(1, 5), false); });\n',
    });

    // Stub Tirion writes a clean surgical test for the exact boundary bug `n === max`.
    writeFileSync(
      stubBin,
      [
        '#!/usr/bin/env node',
        'import { readFileSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'if (process.argv.includes("--version")) { console.log("tirion-stub 1.0.0"); process.exit(0); }',
        'const cdIdx = process.argv.indexOf("--cd");',
        'const wt = process.argv[cdIdx + 1];',
        'const testFile = join(wt, "test", "limit.test.mjs");',
        'const src = readFileSync(testFile, "utf8");',
        'if (!src.includes("exact boundary")) {',
        '  writeFileSync(testFile, src + "\\ntest(\\"exact boundary\\", () => { assert.equal(isOverLimit(5, 5), true); });\\n", "utf8");',
        '}',
        'console.log(JSON.stringify({ final_text: "Added exact boundary assertion", outcome: "completed", session_id: "e2e-1", usage: { input_tokens: 90, output_tokens: 30 } }));',
      ].join('\n'),
      'utf8'
    );
    chmodSync(stubBin, 0o755);

    const res = await runBreakShift({
      targetRepo: repoDir,
      sourceDirs: ['src'],
      testCmd: 'node --test',
      surgeonMode: 'tirion',
      tirionBin: stubBin,
      runsDir,
      worktreeRoot: wtRoot,
      maxMutants: 1,
      cycleDelayMs: 0,
      maxShiftHours: 0,
      echo: false,
    });

    assert.equal(res.state.stats.survived, 1);
    assert.equal(res.state.stats.killedByTirion, 1);
    assert.equal(res.chainVerification.valid, true);
    assert.equal(res.state.completed[0].outcome, 'killed_by_tirion');
    assert.ok(res.state.completed[0].commit, 'expected verified test commit SHA');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
