#!/usr/bin/env node
/**
 * One-command local setup so you can run BreakShift immediately:
 * 1. Copies .env.example -> .env if .env does not exist.
 * 2. Initializes sample-target/ as a local git repo if it isn't one yet.
 * 3. Prints whether Tirion and gh CLI are ready.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveExecutable } from '../src/exec.mjs';

const GIT_BIN = resolveExecutable('git');

function hasBinary(cmd, args = ['--version']) {
  const resolved = resolveExecutable(cmd);
  try {
    execFileSync(resolved, args, { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (error) {
    void error;
    return false;
  }
}

function main() {
  const root = process.cwd();
  const envExample = join(root, '.env.example');
  const envFile = join(root, '.env');
  const sampleDir = resolve(root, 'sample-target');

  if (!existsSync(envFile) && existsSync(envExample)) {
    copyFileSync(envExample, envFile);
    process.stdout.write('Created .env from .env.example\n');
  } else {
    process.stdout.write('.env already exists\n');
  }

  if (existsSync(sampleDir) && !existsSync(join(sampleDir, '.git'))) {
    execFileSync(GIT_BIN, ['init', '-b', 'main'], { cwd: sampleDir, stdio: 'ignore' });
    execFileSync(GIT_BIN, ['add', '.'], { cwd: sampleDir, stdio: 'ignore' });
    execFileSync(
      GIT_BIN,
      ['-c', 'user.name=BreakShift', '-c', 'user.email=breakshift@users.noreply.github.com', 'commit', '-m', 'baseline'],
      { cwd: sampleDir, stdio: 'ignore' }
    );
    process.stdout.write('Initialized sample-target as a local git repo\n');
  } else {
    process.stdout.write('sample-target git repo ready\n');
  }

  process.stdout.write(`tirion CLI: ${hasBinary('tirion') ? 'found' : 'not found (install from https://www.tirioncode.com/)'}\n`);
  process.stdout.write(`gh CLI:     ${hasBinary('gh') ? 'found' : 'not found (optional, for auto draft PRs)'}\n`);
  process.stdout.write('\nNext:\n  npm start\n');
}

main();
