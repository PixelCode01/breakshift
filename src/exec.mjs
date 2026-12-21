import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const SAFE_BIN_DIRS = ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin'];

/**
 * Resolve an executable to an absolute path from fixed system directories
 * to avoid PATH hijacking (SonarCloud javascript:S4036).
 */
export function resolveExecutable(name, extraCandidates = []) {
  if (isAbsolute(name)) {
    return name;
  }
  const candidates = [
    ...SAFE_BIN_DIRS.map((dir) => `${dir}/${name}`),
    ...extraCandidates,
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return name;
}
