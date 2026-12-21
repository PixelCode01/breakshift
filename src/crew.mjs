import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { FileMemoryStore, createMemoryRecord } from '@future-agi/omega-memory';
import { createShiftLogger } from './logger.mjs';
import { applyMutantToSource, generateMutantsForFile } from './mutator.mjs';
import {
  acquireLock,
  defaultStatePaths,
  loadOrCreateState,
  releaseLock,
  saveState,
} from './state.mjs';
import {
  assertGitRepo,
  commitVerifiedTest,
  ensureWorktree,
  getChangedFiles,
  pushAndOpenDraftPr,
  recoverDirtyWorktree,
  restoreFile,
} from './worktree.mjs';
import { createTirionSurgeon, isTirionAvailable } from './tirion-runner.mjs';
import { auditGeneratedTestFiles, fetchSonarQualityGate } from './sonarqube.mjs';
import { createGatekeeper } from './gatekeeper.mjs';
import { writeMorningReports } from './report.mjs';

const MUTABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'runs', '.breakshift']);

function discoverSourceFiles(worktreePath, sourceDirs) {
  const files = [];
  for (const dir of sourceDirs) {
    const absDir = join(worktreePath, dir);
    walkDirectory(worktreePath, absDir, files);
  }
  return files.sort((a, b) => a.localeCompare(b));
}

function walkDirectory(root, currentDir, out) {
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch (error) {
    void error;
    return;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const abs = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(root, abs, out);
    } else if (entry.isFile() && MUTABLE_EXTENSIONS.has(extname(entry.name)) && !entry.name.includes('.test.')) {
      out.push(relative(root, abs).replaceAll('\\', '/'));
    }
  }
}

function runTestSuite(worktreePath, testCmd, timeoutMs = 60_000) {
  const parts = testCmd.trim().split(/\s+/);
  const cmd = parts[0];
  const args = parts.slice(1);
  const startMs = Date.now();
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(cmd, args, {
    cwd: worktreePath,
    env: childEnv,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    passed: result.status === 0,
    exitCode: result.status,
    durationMs: Date.now() - startMs,
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.slice(-1000),
    timedOut: result.error?.code === 'ETIMEDOUT',
  };
}

function isProductionFile(relFile, sourceDirs) {
  return sourceDirs.some((dir) => relFile.startsWith(`${dir}/`) || relFile === dir);
}

function sleep(ms) {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function recordMemory(memoryStore, content, tags, importance = 0.6) {
  try {
    const rec = createMemoryRecord({
      content,
      scope: 'breakshift-night-shift',
      kind: 'episodic',
      importance,
      tags,
      source: 'breakshift-crew',
    });
    await memoryStore.put(rec);
  } catch (error) {
    // Non-fatal: memory enriches overnight context, never halts shift execution.
    void error;
  }
}

async function postDiscordSummary(webhookUrl, markdown) {
  if (!webhookUrl) {
    return false;
  }
  const content = markdown.length > 1900 ? `${markdown.slice(0, 1890)}\n...` : markdown;
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(10_000),
  });
  return response.ok;
}

/**
 * Run the 3-agent BreakShift overnight crew:
 *   Saboteur   -> injects deterministic AST mutant in isolated git worktree
 *   Surgeon    -> hands surviving mutant to Sonar Tirion via Omega SubagentSupervisor
 *   Gatekeeper -> verifies mutant killed + clean suite pass + SonarQube gate -> Omega hash-chained ledger
 */
export async function runBreakShift(config) {
  const targetRepo = assertGitRepo(config.targetRepo);
  const runsDir = resolve(config.runsDir);
  const paths = defaultStatePaths(runsDir);
  const logger = createShiftLogger(runsDir, { echo: config.echo !== false });

  acquireLock(paths.lockPath);

  const memoryStore = new FileMemoryStore(paths.memoryDir.endsWith('.json') ? paths.memoryDir : `${paths.memoryDir}.json`);
  const gatekeeper = createGatekeeper({
    ledgerPath: paths.ledgerPath,
    receiptsPath: paths.receiptsPath,
  });
  const surgeonMode = config.surgeonMode ?? 'tirion';
  const tirionAvailable = isTirionAvailable(config.tirionBin ?? 'tirion');
  const tirionSurgeon = createTirionSurgeon({
    sessionsPath: paths.sessionsPath,
    tirionBin: config.tirionBin ?? 'tirion',
    timeoutSec: config.tirionTimeoutSec ?? 180,
  });

  let state;
  try {
    state = loadOrCreateState(paths.statePath, targetRepo);
    const branchName = state.targetBranch ?? `breakshift/night-${new Date().toISOString().slice(0, 10)}`;
    state.targetBranch = branchName;

    const worktreeRoot = resolve(config.worktreeRoot ?? join(runsDir, '..', '.breakshift', 'worktrees'));
    const wt = ensureWorktree(targetRepo, worktreeRoot, branchName);
    state.worktreePath = wt.worktreePath;

    const sweptCount = await tirionSurgeon.recoverStaleSessions();
    if (sweptCount > 0) {
      logger.log('omega', `Swept ${sweptCount} stale Tirion session(s) from prior crash.`);
    }

    const recovery = recoverDirtyWorktree(wt.worktreePath);
    if (state.inFlight || recovery.wasDirty) {
      state.crashCount += 1;
      const inFlightId = state.inFlight?.id ?? 'unknown';
      const msg = recovery.wasDirty
        ? `Recovered from crash mid-mutant ${inFlightId}: rolled back dirty files (${recovery.recoveredFiles.join(', ')}) and resumed safely.`
        : `Recovered from crash mid-mutant ${inFlightId}: worktree was clean, resuming without repeating finished work.`;
      state.recoveries.push({
        recoveredAt: new Date().toISOString(),
        mutantId: inFlightId,
        recoveredFiles: recovery.recoveredFiles,
        message: msg,
      });
      logger.log('recovery', msg, { inFlightId, recoveredFiles: recovery.recoveredFiles });
      await recordMemory(memoryStore, msg, ['crash-recovery', inFlightId], 0.9);
      state.inFlight = null;
      saveState(paths.statePath, state);
    }

    if (state.queue.length === 0 && state.completed.length === 0) {
      const files = discoverSourceFiles(wt.worktreePath, config.sourceDirs);
      for (const relFile of files) {
        const mutants = generateMutantsForFile(join(wt.worktreePath, relFile), relFile, {
          maxPerFile: config.maxMutantsPerFile ?? 25,
        });
        state.queue.push(...mutants);
      }
      state.stats.totalMutants = state.queue.length;
      state.status = 'running';
      saveState(paths.statePath, state);
      logger.log('saboteur', `Queued ${state.queue.length} deterministic AST mutants across ${files.length} file(s) on branch ${branchName}.`);
    } else {
      state.status = 'running';
      saveState(paths.statePath, state);
      logger.log('omega', `Resuming shift ${state.shiftId}: ${state.completed.length} completed, ${state.queue.length} remaining.`);
    }

    if (surgeonMode === 'tirion' && !tirionAvailable) {
      logger.log('surgeon', 'WARNING: tirion CLI not found on PATH — surviving mutants will be honestly recorded as skipped_no_surgeon.');
    }

    // Verify clean baseline before sabotaging anything.
    const baseline = runTestSuite(wt.worktreePath, config.testCmd, config.testTimeoutMs ?? 60_000);
    if (!baseline.passed) {
      logger.log('gatekeeper', `Baseline test suite FAILED (exit ${baseline.exitCode}) — aborting honestly so no false survivors are recorded.`);
      state.status = 'baseline_failed';
      saveState(paths.statePath, state);
      throw new Error(`Baseline tests failed with exit code ${baseline.exitCode}`);
    }
    logger.log('gatekeeper', `Baseline test suite PASSED in ${baseline.durationMs}ms.`);

    const shiftDeadlineMs = config.maxShiftHours > 0
      ? Date.now() + config.maxShiftHours * 3600_000
      : Number.POSITIVE_INFINITY;
    let processedThisRun = 0;

    while (state.queue.length > 0) {
      if (config.maxMutants > 0 && processedThisRun >= config.maxMutants) {
        logger.log('omega', `Reached maxMutants limit (${config.maxMutants}) for this invocation.`);
        break;
      }
      if (Date.now() >= shiftDeadlineMs) {
        logger.log('omega', `Reached shift time cap (${config.maxShiftHours}h).`);
        break;
      }

      const mutant = state.queue[0];
      state.inFlight = { id: mutant.id, file: mutant.file, line: mutant.line, stage: 'saboteur', startedAt: new Date().toISOString() };
      saveState(paths.statePath, state);

      const outcome = await processSingleMutant({
        mutant,
        state,
        paths,
        config,
        logger,
        wt,
        memoryStore,
        gatekeeper,
        tirionSurgeon,
        tirionAvailable,
        surgeonMode,
      });

      // Always move mutant from queue -> completed atomically.
      state.queue.shift();
      state.completed.push({
        id: mutant.id,
        file: mutant.file,
        line: mutant.line,
        category: mutant.category,
        original: mutant.original,
        mutated: mutant.mutated,
        outcome: outcome.outcome,
        reason: outcome.reason,
        commit: outcome.commit ?? null,
        proofReceiptId: outcome.proofReceiptId ?? null,
        completedAt: new Date().toISOString(),
      });
      state.inFlight = null;
      saveState(paths.statePath, state);
      processedThisRun += 1;

      if (config.cycleDelayMs > 0 && state.queue.length > 0) {
        await sleep(config.cycleDelayMs);
      }
    }

    state.status = state.queue.length === 0 ? 'completed' : 'paused';
    saveState(paths.statePath, state);

    const sonarCloud = await fetchSonarQualityGate({
      hostUrl: config.sonarHostUrl,
      projectKey: config.sonarProjectKey,
      token: config.sonarToken,
      branch: config.sonarBranch,
    });
    const chainVerification = gatekeeper.verifyChain();
    const reports = writeMorningReports(runsDir, state, { chainVerification, sonarCloud });
    logger.log('report', `Morning report written to ${reports.htmlPath} and ${reports.mdPath}.`);
    logger.log('omega', `Ledger chain verification: valid=${chainVerification.valid} (${chainVerification.checkedEntries} entries).`);

    if (config.discordWebhookUrl) {
      const sent = await postDiscordSummary(config.discordWebhookUrl, reports.markdown);
      logger.log('report', sent ? 'Morning report posted to Discord webhook.' : 'Discord webhook returned non-OK status.');
    }

    if (config.openPr && state.stats.killedByTirion > 0) {
      try {
        const prUrl = pushAndOpenDraftPr({
          worktreePath: wt.worktreePath,
          branchName: state.targetBranch,
          title: `test(breakshift): kill ${state.stats.killedByTirion} surviving mutant(s)`,
          bodyFile: reports.mdPath,
        });
        logger.log('report', `Opened draft PR: ${prUrl}`);
      } catch (error) {
        logger.log('report', `Could not open draft PR: ${error.message}`);
      }
    }

    return { state, reports, chainVerification, sonarCloud };
  } finally {
    tirionSurgeon.dispose();
    gatekeeper.close();
    releaseLock(paths.lockPath);
  }
}

async function processSingleMutant({
  mutant,
  state,
  paths,
  config,
  logger,
  wt,
  memoryStore,
  gatekeeper,
  tirionSurgeon,
  tirionAvailable,
  surgeonMode,
}) {
  const absFile = join(wt.worktreePath, mutant.file);
  const cleanSource = readFileSync(absFile, 'utf8');

  let mutatedSource;
  try {
    mutatedSource = applyMutantToSource(cleanSource, mutant);
  } catch (error) {
    state.stats.equivalentOrErrored += 1;
    logger.log('saboteur', `Skipped ${mutant.id} (${mutant.file}:${mutant.line}): ${error.message}`);
    return { outcome: 'error', reason: error.message };
  }

  // Step 1: Saboteur injects the bug and runs tests.
  writeFileSync(absFile, mutatedSource, 'utf8');
  let testRun;
  try {
    testRun = runTestSuite(wt.worktreePath, config.testCmd, config.testTimeoutMs ?? 60_000);
  } finally {
    restoreFile(wt.worktreePath, mutant.file);
  }

  // Optional hook used only by pull-the-plug test verification.
  if (config.onAfterMutantTest) {
    await config.onAfterMutantTest(mutant, state);
  }

  if (testRun.timedOut) {
    state.stats.equivalentOrErrored += 1;
    logger.log('saboteur', `Mutant ${mutant.id} (${mutant.file}:${mutant.line}) caused test timeout — counted as killed/timeout safely.`);
    return { outcome: 'error', reason: 'Mutant caused test suite timeout' };
  }

  if (!testRun.passed) {
    state.stats.killedByExisting += 1;
    logger.log('saboteur', `KILLED ${mutant.id} (${mutant.file}:${mutant.line} \`${mutant.original}\` -> \`${mutant.mutated}\`) in ${testRun.durationMs}ms.`);
    return { outcome: 'killed_by_existing', reason: 'Caught by existing test suite' };
  }

  // Mutant survived!
  state.stats.survived += 1;
  logger.log('saboteur', `SURVIVED ${mutant.id} (${mutant.file}:${mutant.line} \`${mutant.original}\` -> \`${mutant.mutated}\`) — handing off to Surgeon.`);
  await recordMemory(
    memoryStore,
    `Surviving mutant ${mutant.id} in ${mutant.file}:${mutant.line} (${mutant.beforeLine} -> ${mutant.afterLine})`,
    ['mutant', 'survived', mutant.category],
    0.8
  );

  // Step 2: Surgeon invokes Sonar Tirion (unless unavailable or dry-run).
  if (surgeonMode !== 'tirion' || !tirionAvailable) {
    state.stats.skippedNoSurgeon += 1;
    const reason = surgeonMode !== 'tirion'
      ? `Running in ${surgeonMode} mode (Tirion not invoked)`
      : 'Tirion CLI not installed on PATH';
    logger.log('surgeon', `Skipped ${mutant.id}: ${reason}`);
    return { outcome: 'skipped_no_surgeon', reason };
  }

  state.inFlight = { ...state.inFlight, stage: 'surgeon' };
  saveState(paths.statePath, state);

  const tirionRes = await tirionSurgeon.writeKillingTest({ worktreePath: wt.worktreePath, mutant });
  state.stats.tirionCalls += 1;
  if (tirionRes.usage) {
    state.stats.tirionTokensInput += Number(tirionRes.usage.input_tokens ?? tirionRes.usage.prompt_tokens ?? 0);
    state.stats.tirionTokensOutput += Number(tirionRes.usage.output_tokens ?? tirionRes.usage.completion_tokens ?? 0);
  }

  if (tirionRes.status !== 'succeeded') {
    recoverDirtyWorktree(wt.worktreePath);
    state.stats.rejectedVerification += 1;
    const reason = `Tirion exited ${tirionRes.exitCode ?? tirionRes.status}: ${tirionRes.stderr || tirionRes.outcome}`;
    logger.log('surgeon', `Failed ${mutant.id}: ${reason}`);
    return { outcome: 'error', reason };
  }

  // Enforce strict invariant: production source files must NEVER be altered by Surgeon.
  const changedFiles = getChangedFiles(wt.worktreePath);
  const touchedProd = changedFiles.filter((f) => isProductionFile(f, config.sourceDirs));
  if (changedFiles.length === 0 || touchedProd.length > 0) {
    recoverDirtyWorktree(wt.worktreePath);
    state.stats.rejectedVerification += 1;
    const reason = changedFiles.length === 0
      ? 'Tirion produced no file changes'
      : `Tirion modified production file(s): ${touchedProd.join(', ')}`;
    logger.log('gatekeeper', `REJECTED ${mutant.id}: ${reason}`);
    return { outcome: 'rejected_verification', reason };
  }

  // Step 3: Gatekeeper independently verifies clean pass + mutant kill + SonarQube gate.
  state.inFlight = { ...state.inFlight, stage: 'gatekeeper' };
  saveState(paths.statePath, state);

  const cleanCheck = runTestSuite(wt.worktreePath, config.testCmd, config.testTimeoutMs ?? 60_000);
  writeFileSync(absFile, mutatedSource, 'utf8');
  let mutantCheck;
  try {
    mutantCheck = runTestSuite(wt.worktreePath, config.testCmd, config.testTimeoutMs ?? 60_000);
  } finally {
    restoreFile(wt.worktreePath, mutant.file);
  }

  const sonarAudit = auditGeneratedTestFiles(wt.worktreePath, changedFiles);
  const gateResult = await gatekeeper.evaluateAndRecord({
    mutant,
    mutantKilled: !mutantCheck.passed && !mutantCheck.timedOut,
    cleanSuitePassed: cleanCheck.passed,
    sonarAudit,
    sonarCloud: null,
  });

  if (!gateResult.promoted) {
    recoverDirtyWorktree(wt.worktreePath);
    if (!gateResult.sonarPassed) {
      state.stats.rejectedSonar += 1;
      logger.log('gatekeeper', `REJECTED (SonarQube) ${mutant.id}: ${gateResult.reason}`);
      return { outcome: 'rejected_sonar', reason: gateResult.reason, proofReceiptId: gateResult.proofReceiptId };
    }
    state.stats.rejectedVerification += 1;
    logger.log('gatekeeper', `REJECTED (Verification) ${mutant.id}: ${gateResult.reason}`);
    return { outcome: 'rejected_verification', reason: gateResult.reason, proofReceiptId: gateResult.proofReceiptId };
  }

  const commit = commitVerifiedTest(
    wt.worktreePath,
    changedFiles,
    `test(breakshift): kill ${mutant.id} in ${mutant.file}:${mutant.line}`
  );
  state.stats.killedByTirion += 1;
  logger.log('gatekeeper', `PROMOTED ${mutant.id} -> commit ${commit} (proof ${gateResult.proofReceiptId}, ledger #${gateResult.ledgerSize}).`);
  await recordMemory(
    memoryStore,
    `Promoted regression test ${commit} killing ${mutant.id} (${mutant.file}:${mutant.line})`,
    ['mutant', 'promoted', mutant.category],
    0.85
  );
  return {
    outcome: 'killed_by_tirion',
    reason: 'Verified mutant kill + clean suite pass + SonarQube audit passed',
    commit,
    proofReceiptId: gateResult.proofReceiptId,
  };
}
