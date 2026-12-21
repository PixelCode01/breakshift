import { execFileSync } from 'node:child_process';
import { LocalSandbox } from '@future-agi/omega-core';
import {
  CommandSubagentRunner,
  FileSubagentSessionStore,
  SubagentSupervisor,
} from '@future-agi/omega-core/subagents';
import { resolveExecutable } from './exec.mjs';

/**
 * Probe whether the `tirion` CLI binary is available on this machine.
 */
export function isTirionAvailable(tirionBin = 'tirion') {
  const resolved = resolveExecutable(tirionBin);
  try {
    execFileSync(resolved, ['--version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
    return true;
  } catch (error) {
    void error;
    return false;
  }
}

/**
 * Build the concise, surgical prompt sent to `tirion --prompt` for a surviving mutant.
 * Production code must NOT be touched — only unit tests.
 */
export function buildSurgeonPrompt(mutant, context = {}) {
  const retryNote = context.previousFailure
    ? `\nPrevious attempt was rejected because: ${context.previousFailure}\nFix that specific issue in this attempt.\n`
    : '';

  return [
    'You are BreakShift Surgeon running inside an isolated git worktree.',
    'A mutation-testing run injected a tiny realistic bug into the codebase, and the existing test suite FAILED to catch it (the mutant survived).',
    '',
    `Surviving mutant ID: ${mutant.id}`,
    `File: ${mutant.file}:${mutant.line}`,
    `Category: ${mutant.category}`,
    `Original line: ${mutant.beforeLine}`,
    `Mutated line:  ${mutant.afterLine}`,
    `Token change:  "${mutant.original}" -> "${mutant.mutated}"`,
    retryNote,
    'Your task:',
    '1. Do NOT modify any production source file.',
    '2. Add the smallest, cleanest unit test possible in the existing test file (or a focused new test file matching the repo convention) that asserts the correct behavior of the original line so that the mutated version FAILS.',
    '3. Follow strict SonarQube cleanliness: no unused imports, no test.skip/test.only, low nesting/complexity, clear assertion message.',
    '4. Run the test suite to verify the new test passes against the clean code.',
    '5. Summarize in 2 lines what test you added and why it catches the mutant.',
  ].join('\n');
}

/**
 * Parse Tirion `--format result-json` stdout safely without assuming strict formatting.
 */
export function parseTirionResult(stdout) {
  const trimmed = (stdout ?? '').trim();
  if (!trimmed) {
    return { finalText: '', outcome: 'empty', sessionId: null, usage: null };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return {
      finalText: typeof parsed.final_text === 'string' ? parsed.final_text : trimmed,
      outcome: typeof parsed.outcome === 'string' ? parsed.outcome : 'unknown',
      sessionId: typeof parsed.session_id === 'string' ? parsed.session_id : null,
      usage: parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : null,
    };
  } catch (error) {
    void error;
    return { finalText: trimmed.slice(0, 600), outcome: 'text', sessionId: null, usage: null };
  }
}

/**
 * Supervise `tirion --prompt` through Omega's `SubagentSupervisor`,
 * `CommandSubagentRunner`, and `FileSubagentSessionStore`.
 *
 * - Keeps parent secrets stripped from the child via `LocalSandbox` (inheritEnv: false)
 * - Records every invocation in `runs/tirion-sessions.json`
 * - Sweeps orphaned sessions on restart after SIGKILL
 */
export function createTirionSurgeon({
  sessionsPath,
  tirionBin = 'tirion',
  timeoutSec = 180,
  supervisorId = 'breakshift-surgeon-supervisor',
}) {
  const store = new FileSubagentSessionStore(sessionsPath);
  const runner = new CommandSubagentRunner({
    defaultTimeoutMs: timeoutSec * 1000,
    previewChars: 2000,
  });
  const supervisor = new SubagentSupervisor({
    runner,
    store,
    supervisorId,
    maxConcurrent: 1,
    maxDepth: 2,
  });

  async function recoverStaleSessions() {
    const swept = await supervisor.sweepStaleSessions(
      'BreakShift restarted after unexpected interruption'
    );
    return swept.length;
  }

  async function writeKillingTest({ worktreePath, mutant, context = {} }) {
    const prompt = buildSurgeonPrompt(mutant, context);
    const sandbox = new LocalSandbox({
      root: worktreePath,
      inheritEnv: false,
      secretEnv: process.env.BREAKSHIFT_GEMINI === '1'
        ? ['TIRION_GOOGLE_KEY', 'HTTPS_PROXY', 'SSL_CERT_FILE']
        : [],
      timeoutMs: timeoutSec * 1000,
    });

    const profile = {
      id: 'tirion-surgeon',
      name: 'Tirion Surgeon CLI',
      runtime: 'code-agent',
      command: tirionBin,
      args: [
        '--prompt',
        prompt,
        '--cd',
        worktreePath,
        '--format',
        'result-json',
        '--timeout',
        String(timeoutSec),
      ],
      cwd: worktreePath,
      timeoutMs: timeoutSec * 1000,
      description: 'Calls Sonar Tirion headlessly to write a surgical regression test for a surviving mutant.',
      metadata: { mutantId: mutant.id, file: mutant.file, line: mutant.line },
    };

    const session = await supervisor.start({
      task: `Write a minimal regression test that kills mutant ${mutant.id} (${mutant.file}:${mutant.line})`,
      profile,
      sandbox,
      stdin: '',
      cwd: worktreePath,
      timeoutMs: timeoutSec * 1000,
      metadata: { mutantId: mutant.id, attempt: context.attempt ?? 1 },
    });

    const finished = await supervisor.wait(session.id);
    const parsed = parseTirionResult(finished.result?.stdout ?? '');

    return {
      sessionId: finished.id,
      status: finished.status,
      exitCode: finished.result?.exitCode ?? null,
      durationMs: finished.result?.durationMs ?? 0,
      stderr: (finished.result?.stderr ?? '').slice(0, 600),
      retryable: finished.result?.exitCode === 75,
      ...parsed,
    };
  }

  function dispose() {
    supervisor.dispose();
  }

  return {
    recoverStaleSessions,
    writeKillingTest,
    dispose,
  };
}
