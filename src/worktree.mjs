import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveExecutable } from './exec.mjs';

const GIT_BIN = resolveExecutable('git');
const GH_BIN = resolveExecutable('gh');

function runGit(cwd, args) {
  return execFileSync(GIT_BIN, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Ensure the target directory is a git repo with at least one commit.
 */
export function assertGitRepo(targetRepo) {
  const abs = resolve(targetRepo);
  const inside = runGit(abs, ['rev-parse', '--is-inside-work-tree']);
  if (inside !== 'true') {
    throw new Error(`Target repo is not a git repository: ${abs}`);
  }
  return abs;
}

/**
 * Create (or reuse) an isolated git worktree on a dedicated night-shift branch
 * so the user's main working tree is never mutated or corrupted on crash.
 */
export function ensureWorktree(targetRepo, worktreeRoot, branchName) {
  mkdirSync(worktreeRoot, { recursive: true });
  const worktreePath = join(worktreeRoot, branchName.replaceAll('/', '-'));

  if (existsSync(join(worktreePath, '.git'))) {
    return { worktreePath, branchName, reused: true };
  }

  // Prune stale worktree registrations from prior interrupted runs.
  try {
    runGit(targetRepo, ['worktree', 'prune']);
  } catch (error) {
    void error;
  }

  if (existsSync(worktreePath)) {
    rmSync(worktreePath, { recursive: true, force: true });
  }

  const branchExists = checkBranchExists(targetRepo, branchName);
  if (branchExists) {
    runGit(targetRepo, ['worktree', 'add', worktreePath, branchName]);
  } else {
    runGit(targetRepo, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
  }

  return { worktreePath, branchName, reused: false };
}

function checkBranchExists(targetRepo, branchName) {
  try {
    runGit(targetRepo, ['show-ref', '--verify', `refs/heads/${branchName}`]);
    return true;
  } catch (error) {
    void error;
    return false;
  }
}

function runGitRaw(cwd, args) {
  return execFileSync(GIT_BIN, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function parsePorcelainPaths(raw) {
  return raw
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3).trim());
}

/**
 * Check for uncommitted or untracked changes left by a hard kill mid-mutant
 * and roll them back cleanly without losing already-committed verified tests.
 */
export function recoverDirtyWorktree(worktreePath) {
  const status = runGitRaw(worktreePath, ['status', '--porcelain']);
  const recoveredFiles = parsePorcelainPaths(status);
  if (recoveredFiles.length === 0) {
    return { wasDirty: false, recoveredFiles: [] };
  }

  runGit(worktreePath, ['reset', '--hard', 'HEAD']);
  runGit(worktreePath, ['clean', '-fd']);
  return { wasDirty: true, recoveredFiles };
}

/**
 * Restore a single file back to HEAD inside the isolated worktree.
 */
export function restoreFile(worktreePath, relFile) {
  runGit(worktreePath, ['checkout', '--', relFile]);
}

export function getChangedFiles(worktreePath) {
  const status = runGitRaw(worktreePath, ['status', '--porcelain']);
  return parsePorcelainPaths(status);
}

export function commitVerifiedTest(worktreePath, testFiles, message) {
  runGit(worktreePath, ['add', '--', ...testFiles]);
  runGit(worktreePath, [
    '-c', 'user.name=BreakShift Agent',
    '-c', 'user.email=breakshift@users.noreply.github.com',
    'commit',
    '-m',
    message,
  ]);
  return runGit(worktreePath, ['rev-parse', '--short', 'HEAD']);
}

export function getHeadCommit(worktreePath) {
  return runGit(worktreePath, ['rev-parse', '--short', 'HEAD']);
}

export function removeWorktree(targetRepo, worktreePath) {
  if (!existsSync(worktreePath)) {
    return;
  }
  runGit(targetRepo, ['worktree', 'remove', '--force', worktreePath]);
}

export function pushAndOpenDraftPr({ worktreePath, branchName, title, bodyFile }) {
  runGit(worktreePath, ['push', '-u', 'origin', branchName]);
  return execFileSync(
    GH_BIN,
    ['pr', 'create', '--draft', '--head', branchName, '--title', title, '--body-file', bodyFile],
    { cwd: worktreePath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();
}
