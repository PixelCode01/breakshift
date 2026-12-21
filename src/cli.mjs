#!/usr/bin/env node
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runBreakShift } from './crew.mjs';
import { createGatekeeper } from './gatekeeper.mjs';
import { writeMorningReports } from './report.mjs';
import { fetchSonarQualityGate } from './sonarqube.mjs';
import { defaultStatePaths, loadOrCreateState } from './state.mjs';

function loadDotEnv(envPath) {
  if (!existsSync(envPath)) {
    return;
  }
  const lines = readFileSync(envPath, 'utf8').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function parseArgs(argv) {
  const args = { command: argv[0] ?? 'run', flags: {} };
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args.flags[key] = next;
        i += 1;
      } else {
        args.flags[key] = 'true';
      }
    }
  }
  return args;
}

function buildConfig(flags) {
  const runsDir = resolve(flags['runs-dir'] ?? process.env.BREAKSHIFT_RUNS_DIR ?? 'runs');
  const sourceDirsRaw = flags['source-dirs'] ?? process.env.BREAKSHIFT_SOURCE_DIRS ?? 'src';
  return {
    targetRepo: resolve(flags.target ?? process.env.BREAKSHIFT_TARGET_REPO ?? './sample-target'),
    sourceDirs: sourceDirsRaw.split(',').map((s) => s.trim()).filter(Boolean),
    testCmd: flags['test-cmd'] ?? process.env.BREAKSHIFT_TEST_CMD ?? 'node --test',
    surgeonMode: flags.mode ?? process.env.BREAKSHIFT_SURGEON_MODE ?? 'tirion',
    tirionBin: process.env.TIRION_BIN ?? 'tirion',
    tirionTimeoutSec: Number(process.env.TIRION_TIMEOUT_SEC ?? 180),
    maxMutants: Number(flags['max-mutants'] ?? process.env.BREAKSHIFT_MAX_MUTANTS ?? 0),
    maxMutantsPerFile: Number(flags['max-per-file'] ?? 25),
    cycleDelayMs: Number(flags['delay-ms'] ?? process.env.BREAKSHIFT_CYCLE_DELAY_MS ?? 0),
    maxShiftHours: Number(flags.hours ?? process.env.BREAKSHIFT_SHIFT_HOURS ?? 0),
    sonarHostUrl: process.env.SONAR_HOST_URL ?? 'https://sonarcloud.io',
    sonarProjectKey: process.env.SONAR_PROJECT_KEY ?? '',
    sonarToken: process.env.SONAR_TOKEN ?? '',
    sonarBranch: process.env.SONAR_BRANCH ?? 'main',
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL ?? '',
    openPr: (flags['open-pr'] ?? process.env.BREAKSHIFT_OPEN_PR ?? 'false') === 'true',
    runsDir,
  };
}

function printUsage() {
  process.stdout.write([
    'BreakShift — Crash-resilient overnight mutation-testing crew',
    '',
    'Commands:',
    '  run            Start or resume the overnight shift (reads checkpoint.json)',
    '  status         Print current checkpoint summary',
    '  report         Regenerate runs/morning-report.{md,html}',
    '  verify-ledger  Cryptographically verify Omega SHA-256 promotion ledger',
    '  reset          Remove runs/ checkpoint state (does not touch target repo)',
    '',
    'Flags:',
    '  --target <path>        Target git repo (default: ./sample-target)',
    '  --mode tirion|dry-run  Surgeon mode (default: tirion)',
    '  --max-mutants <n>      Stop after n mutants (0 = full queue)',
    '  --delay-ms <ms>        Delay between mutants (for overnight pacing)',
    '  --hours <h>            Time cap in hours (0 = no cap)',
    '  --runs-dir <path>      Output directory (default: ./runs)',
    '',
  ].join('\n'));
}

async function main() {
  loadDotEnv(join(process.cwd(), '.env'));
  const { command, flags } = parseArgs(process.argv.slice(2));
  const config = buildConfig(flags);
  const paths = defaultStatePaths(config.runsDir);

  if (command === 'help' || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  if (command === 'run') {
    await runBreakShift(config);
    return;
  }

  if (command === 'status') {
    if (!existsSync(paths.statePath)) {
      process.stdout.write('No BreakShift checkpoint found yet. Run `npm start` first.\n');
      return;
    }
    const state = loadOrCreateState(paths.statePath, config.targetRepo);
    process.stdout.write(`${JSON.stringify({
      shiftId: state.shiftId,
      status: state.status,
      completed: state.completed.length,
      remaining: state.queue.length,
      crashCount: state.crashCount,
      stats: state.stats,
    }, null, 2)}\n`);
    return;
  }

  if (command === 'verify-ledger') {
    const gk = createGatekeeper({ ledgerPath: paths.ledgerPath, receiptsPath: paths.receiptsPath });
    try {
      const verification = gk.verifyChain();
      process.stdout.write(`${JSON.stringify(verification, null, 2)}\n`);
      if (!verification.valid) {
        process.exitCode = 1;
      }
    } finally {
      gk.close();
    }
    return;
  }

  if (command === 'report') {
    const state = loadOrCreateState(paths.statePath, config.targetRepo);
    const gk = createGatekeeper({ ledgerPath: paths.ledgerPath, receiptsPath: paths.receiptsPath });
    let chainVerification;
    try {
      chainVerification = gk.verifyChain();
    } finally {
      gk.close();
    }
    const sonarCloud = await fetchSonarQualityGate({
      hostUrl: config.sonarHostUrl,
      projectKey: config.sonarProjectKey,
      token: config.sonarToken,
      branch: config.sonarBranch,
    });
    const out = writeMorningReports(config.runsDir, state, { chainVerification, sonarCloud });
    process.stdout.write(`Morning report written:\n  ${out.htmlPath}\n  ${out.mdPath}\n`);
    return;
  }

  if (command === 'reset') {
    if (existsSync(config.runsDir)) {
      rmSync(config.runsDir, { recursive: true, force: true });
    }
    process.stdout.write(`Cleared ${config.runsDir}\n`);
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  printUsage();
  process.exitCode = 2;
}

main().catch((error) => {
  process.stderr.write(`BreakShift fatal error: ${error.message}\n`);
  process.exitCode = 1;
});
