#!/usr/bin/env node
/**
 * Real SIGKILL Pull-the-Plug verification script.
 *
 * 1. Copies sample-target into a temporary git repository.
 * 2. Launches BreakShift (`cli.mjs run --mode dry-run --delay-ms 350`).
 * 3. Waits until at least 3 mutants complete, then sends SIGKILL mid-flight.
 * 4. Injects a simulated dirty source edit into the isolated worktree (as if killed mid-write).
 * 5. Restarts BreakShift with the exact same runsDir.
 * 6. Verifies: zero repeated mutants, dirty file rolled back, crash recovery recorded, shift finishes cleanly.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { resolveExecutable } from '../src/exec.mjs';

const GIT_BIN = resolveExecutable('git');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function readCheckpoint(runsDir) {
  const path = join(runsDir, 'checkpoint.json');
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    void error;
    return null;
  }
}

async function main() {
  const tempRoot = mkdtempSync(join(tmpdir(), 'breakshift-plug-'));
  const targetDir = join(tempRoot, 'sample-target');
  const runsDir = join(tempRoot, 'runs');
  const cliPath = resolve('src/cli.mjs');

  try {
    cpSync(resolve('sample-target'), targetDir, { recursive: true, filter: path => basename(path) !== '.git' });
    execFileSync(GIT_BIN, ['init', '-b', 'main'], { cwd: targetDir, stdio: 'ignore' });
    execFileSync(GIT_BIN, ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'add', '.'], { cwd: targetDir, stdio: 'ignore' });
    execFileSync(GIT_BIN, ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', 'commit', '-m', 'baseline'], { cwd: targetDir, stdio: 'ignore' });

    process.stdout.write('--- PHASE 1: Starting BreakShift ---\n');
    const child = spawn(
      process.execPath,
      [cliPath, 'run', '--target', targetDir, '--runs-dir', runsDir, '--mode', 'dry-run', '--delay-ms', '350', '--max-mutants', '10'],
      { stdio: 'inherit' }
    );

    let checkpointBeforeKill = null;
    for (let i = 0; i < 60; i += 1) {
      await sleep(200);
      const cp = readCheckpoint(runsDir);
      if (cp && cp.completed.length >= 3 && cp.inFlight) {
        checkpointBeforeKill = cp;
        break;
      }
    }

    assert.ok(checkpointBeforeKill, 'Expected BreakShift to complete >= 3 mutants with an in-flight mutant before kill');
    process.stdout.write(`\n--- PHASE 2: PULLING THE PLUG (SIGKILL PID ${child.pid}) mid-mutant ${checkpointBeforeKill.inFlight.id} ---\n`);
    process.kill(child.pid, 'SIGKILL');
    await new Promise((r) => child.once('exit', r));

    const completedBefore = checkpointBeforeKill.completed.map((m) => m.id);
    const dirtyPath = join(checkpointBeforeKill.worktreePath, 'src', 'rateLimiter.mjs');
    const cleanContent = readFileSync(dirtyPath, 'utf8');
    writeFileSync(dirtyPath, `${cleanContent}\n// SIMULATED_CRASH_MID_MUTATION\n`, 'utf8');

    process.stdout.write(`Saved ${completedBefore.length} completed mutant(s) and injected dirty worktree edit.\n`);
    process.stdout.write('\n--- PHASE 3: Restarting BreakShift from checkpoint ---\n');

    const resumeExit = await new Promise((resolveExit) => {
      const resumed = spawn(
        process.execPath,
        [cliPath, 'run', '--target', targetDir, '--runs-dir', runsDir, '--mode', 'dry-run', '--delay-ms', '50', '--max-mutants', '10'],
        { stdio: 'inherit' }
      );
      resumed.once('exit', resolveExit);
    });
    assert.equal(resumeExit, 0, 'Resumed BreakShift run should exit 0');

    const finalCp = readCheckpoint(runsDir);
    const allIds = finalCp.completed.map((m) => m.id);
    const uniqueIds = new Set(allIds);

    assert.equal(allIds.length, uniqueIds.size, 'No completed mutant may ever be repeated after restart');
    assert.equal(finalCp.crashCount >= 1, true, 'Crash recovery counter must increment');
    assert.equal(readFileSync(dirtyPath, 'utf8'), cleanContent, 'Dirty worktree edit must be rolled back cleanly');

    process.stdout.write('\n=== PULL-THE-PLUG TEST PASSED ===\n');
    process.stdout.write(`Completed before SIGKILL: ${completedBefore.length}\n`);
    process.stdout.write(`Completed total after resume: ${allIds.length} (duplicates: ${allIds.length - uniqueIds.size})\n`);
    process.stdout.write(`Dirty worktree rolled back: YES\n`);
    process.stdout.write(`Crash recoveries logged: ${finalCp.crashCount}\n`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`Pull-the-plug test FAILED: ${error.message}\n`);
  process.exitCode = 1;
});
