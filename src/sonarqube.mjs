import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FORBIDDEN_PATTERNS = [
  { id: 'no-eval', regex: /\beval\s*\(/, message: 'Uses unsafe eval()' },
  { id: 'no-new-function', regex: /\bnew\s+Function\s*\(/, message: 'Uses unsafe Function constructor' },
  { id: 'no-test-only', regex: /\b(?:test|it|describe)\.only\s*\(/, message: 'Leaves focused .only() test' },
  { id: 'no-test-skip', regex: /\b(?:test|it|describe)\.skip\s*\(/, message: 'Adds skipped .skip() test' },
];

function hasEmptyCatch(content) {
  let from = 0;
  while (from < content.length) {
    const catchIdx = content.indexOf('catch', from);
    if (catchIdx === -1) {
      return false;
    }
    let cursor = catchIdx + 5;
    while (cursor < content.length && (content[cursor] === ' ' || content[cursor] === '\t' || content[cursor] === '\n' || content[cursor] === '\r')) {
      cursor += 1;
    }
    if (content[cursor] === '(') {
      const closeParen = content.indexOf(')', cursor + 1);
      if (closeParen === -1) {
        return false;
      }
      cursor = closeParen + 1;
      while (cursor < content.length && (content[cursor] === ' ' || content[cursor] === '\t' || content[cursor] === '\n' || content[cursor] === '\r')) {
        cursor += 1;
      }
    }
    if (content[cursor] === '{') {
      let bodyCursor = cursor + 1;
      while (bodyCursor < content.length && (content[bodyCursor] === ' ' || content[bodyCursor] === '\t' || content[bodyCursor] === '\n' || content[bodyCursor] === '\r')) {
        bodyCursor += 1;
      }
      if (content[bodyCursor] === '}') {
        return true;
      }
    }
    from = catchIdx + 5;
  }
  return false;
}

const SECRET_KEYS = ['api_key', 'api-key', 'apikey', 'secret', 'token', 'password'];

function hasHardcodedSecret(content) {
  for (const line of content.split('\n')) {
    const lower = line.toLowerCase();
    for (const key of SECRET_KEYS) {
      const idx = lower.indexOf(key);
      if (idx === -1) {
        continue;
      }
      const rest = line.slice(idx + key.length).trimStart();
      if (!rest.startsWith(':') && !rest.startsWith('=')) {
        continue;
      }
      const valuePart = rest.slice(1).trimStart();
      const quote = valuePart[0];
      if (quote !== '"' && quote !== "'") {
        continue;
      }
      const endQuote = valuePart.indexOf(quote, 1);
      if (endQuote >= 17 && endQuote <= 129) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Lightweight pre-push static cleanliness audit for generated test files,
 * mirroring core SonarQube reliability/security rules locally before PR creation.
 */
export function auditGeneratedTestFiles(worktreePath, relFiles) {
  const findings = [];

  for (const relFile of relFiles) {
    const content = readFileSync(join(worktreePath, relFile), 'utf8');
    checkPatterns(relFile, content, findings);
    checkMaxNesting(relFile, content, findings);
  }

  return {
    passed: findings.length === 0,
    source: 'local-static-precheck',
    findings,
  };
}

function checkPatterns(relFile, content, findings) {
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.regex.test(content)) {
      findings.push({ ruleId: rule.id, file: relFile, message: rule.message });
    }
  }
  if (hasEmptyCatch(content)) {
    findings.push({ ruleId: 'no-empty-catch', file: relFile, message: 'Contains empty catch block' });
  }
  if (hasHardcodedSecret(content)) {
    findings.push({ ruleId: 'no-secret-literal', file: relFile, message: 'Possible hardcoded secret literal' });
  }
}

function checkMaxNesting(relFile, content, findings) {
  let depth = 0;
  let maxDepth = 0;
  for (const ch of content) {
    if (ch === '{') {
      depth += 1;
      if (depth > maxDepth) {
        maxDepth = depth;
      }
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
    }
  }
  if (maxDepth > 6) {
    findings.push({
      ruleId: 'max-nesting-depth',
      file: relFile,
      message: `Excessive nesting depth (${maxDepth} > 6) — likely high cognitive complexity`,
    });
  }
}

/**
 * Fetch the live SonarQube Cloud Quality Gate status for a project & branch.
 * Fails honestly (never fakes green) when SonarCloud is unreachable or rejects.
 */
export async function fetchSonarQualityGate({
  hostUrl = 'https://sonarcloud.io',
  projectKey,
  token,
  branch = 'main',
  fetchImpl = globalThis.fetch,
}) {
  if (!projectKey || projectKey.startsWith('REPLACE_WITH_') || projectKey === 'your-org_your-repo') {
    return {
      configured: false,
      passed: null,
      status: 'UNCONFIGURED',
      message: 'SONAR_PROJECT_KEY not configured — fell back to local static precheck.',
    };
  }

  const url = new URL('/api/qualitygates/project_status', hostUrl);
  url.searchParams.set('projectKey', projectKey);
  if (branch) {
    url.searchParams.set('branch', branch);
  }

  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        configured: true,
        passed: false,
        status: `HTTP_${response.status}`,
        message: `SonarQube API returned HTTP ${response.status}`,
      };
    }

    const body = await response.json();
    const status = body?.projectStatus?.status ?? 'UNKNOWN';
    const conditions = Array.isArray(body?.projectStatus?.conditions)
      ? body.projectStatus.conditions
      : [];

    return {
      configured: true,
      passed: status === 'OK',
      status,
      conditions: conditions.map((c) => ({
        metric: c.metricKey,
        status: c.status,
        actual: c.actualValue,
        threshold: c.errorThreshold,
      })),
      message: status === 'OK' ? 'SonarQube Quality Gate PASSED' : `SonarQube Quality Gate status: ${status}`,
    };
  } catch (error) {
    return {
      configured: true,
      passed: false,
      status: 'UNREACHABLE',
      message: `Could not reach SonarQube Cloud: ${error.message}`,
    };
  }
}
