import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Dual-format logger writing readable lines to `runs/night-shift.log`
 * and structured records to `runs/events.jsonl`.
 */
export function createShiftLogger(runsDir, options = {}) {
  mkdirSync(runsDir, { recursive: true });
  const textLogPath = join(runsDir, 'night-shift.log');
  const jsonlPath = join(runsDir, 'events.jsonl');
  const echo = options.echo !== false;

  function log(agent, message, data = undefined) {
    const timestamp = new Date().toISOString();
    const shortTime = timestamp.slice(11, 19);
    const paddedAgent = agent.padEnd(10);
    const line = `${timestamp} [${paddedAgent}] ${message}\n`;

    appendFileSync(textLogPath, line, 'utf8');
    const event = data === undefined
      ? { timestamp, agent, message }
      : { timestamp, agent, message, data };
    appendFileSync(jsonlPath, `${JSON.stringify(event)}\n`, 'utf8');

    if (echo) {
      process.stdout.write(`${shortTime} ${paddedAgent} ${message}\n`);
    }
    return event;
  }

  return {
    log,
    textLogPath,
    jsonlPath,
  };
}
