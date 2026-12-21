import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
  fsyncSync,
  closeSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const CHECKPOINT_SCHEMA_VERSION = 1;

/**
 * Atomically persist JSON to disk using write -> fsync -> rename
 * so a hard crash (SIGKILL) never leaves a truncated state file.
 */
export function writeJsonAtomic(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
  const fd = openSync(tmpPath, 'w');
  try {
    writeSync(fd, payload);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
}

/**
 * Load a checkpoint JSON file, falling back safely if missing.
 */
export function loadOrCreateState(statePath, targetRepo) {
  if (existsSync(statePath)) {
    const raw = readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) {
      throw new Error(`Unsupported checkpoint schema version: ${String(parsed.schemaVersion)}`);
    }
    return parsed;
  }
  return createInitialState(targetRepo);
}

export function createInitialState(targetRepo) {
  const now = new Date().toISOString();
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    shiftId: `shift-${now.replaceAll(/[:.]/g, '-')}`,
    startedAt: now,
    updatedAt: now,
    targetRepo,
    targetBranch: null,
    worktreePath: null,
    status: 'initializing',
    crashCount: 0,
    recoveries: [],
    inFlight: null,
    queue: [],
    completed: [],
    stats: {
      totalMutants: 0,
      killedByExisting: 0,
      survived: 0,
      killedByTirion: 0,
      rejectedSonar: 0,
      rejectedVerification: 0,
      skippedNoSurgeon: 0,
      equivalentOrErrored: 0,
      tirionTokensInput: 0,
      tirionTokensOutput: 0,
      tirionCalls: 0,
    },
  };
}

export function saveState(statePath, state) {
  state.updatedAt = new Date().toISOString();
  writeJsonAtomic(statePath, state);
}

export function acquireLock(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true });
  if (existsSync(lockPath)) {
    const stalePid = readLockPid(lockPath);
    if (stalePid && isProcessAlive(stalePid)) {
      throw new Error(`Another BreakShift process (PID ${stalePid}) holds lock ${lockPath}`);
    }
    unlinkSync(lockPath);
  }
  writeJsonAtomic(lockPath, { pid: process.pid, acquiredAt: new Date().toISOString() });
}

export function releaseLock(lockPath) {
  if (existsSync(lockPath)) {
    try {
      const data = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (data.pid === process.pid) {
        unlinkSync(lockPath);
      }
    } catch (error) {
      // Lock file disappeared or was corrupted during shutdown; ignore safely.
      void error;
    }
  }
}

function readLockPid(lockPath) {
  try {
    const data = JSON.parse(readFileSync(lockPath, 'utf8'));
    return Number.isInteger(data.pid) ? data.pid : null;
  } catch (error) {
    void error;
    return null;
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function defaultStatePaths(runsDir) {
  return {
    statePath: join(runsDir, 'checkpoint.json'),
    lockPath: join(runsDir, 'breakshift.lock'),
    ledgerPath: join(runsDir, 'promotion-ledger.jsonl'),
    receiptsPath: join(runsDir, 'proof-receipts.json'),
    sessionsPath: join(runsDir, 'tirion-sessions.json'),
    memoryDir: join(runsDir, 'omega-memory'),
  };
}
