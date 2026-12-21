import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const BINARY_MUTATIONS = new Map([
  ['>', ['>=', '<=']],
  ['>=', ['>', '<']],
  ['<', ['<=', '>=']],
  ['<=', ['<', '>']],
  ['===', ['!==']],
  ['!==', ['===']],
  ['==', ['!=']],
  ['!=', ['==']],
  ['+', ['-']],
  ['-', ['+']],
]);

const LOGICAL_MUTATIONS = new Map([
  ['&&', ['||']],
  ['||', ['&&']],
]);

const PRIORITY_BY_CATEGORY = {
  boundary: 1,
  equality: 2,
  logical: 3,
  boolean_literal: 4,
  arithmetic: 5,
};

/**
 * Compute a deterministic mutant ID from file path, byte span, and replacement.
 */
function buildMutantId(relFile, start, end, original, mutated) {
  const hash = createHash('sha256')
    .update(`${relFile}:${start}:${end}:${original}=>${mutated}`)
    .digest('hex')
    .slice(0, 10);
  return `mut-${hash}`;
}

function getLineSnippet(source, lineNumber) {
  const lines = source.split('\n');
  return (lines[lineNumber - 1] ?? '').trim();
}

function operatorSpan(source, leftEnd, rightStart, operator) {
  const slice = source.slice(leftEnd, rightStart);
  const offset = slice.indexOf(operator);
  if (offset === -1) {
    return null;
  }
  const start = leftEnd + offset;
  return { start, end: start + operator.length };
}

function makeMutant(relFile, source, start, end, original, mutated, category, line) {
  const beforeLine = getLineSnippet(source, line);
  const lineStartIdx = source.lastIndexOf('\n', start - 1) + 1;
  const lineEndIdx = source.indexOf('\n', end);
  const afterLineRaw =
    source.slice(lineStartIdx, start) +
    mutated +
    source.slice(end, lineEndIdx === -1 ? source.length : lineEndIdx);

  return {
    id: buildMutantId(relFile, start, end, original, mutated),
    file: relFile,
    category,
    priority: PRIORITY_BY_CATEGORY[category] ?? 9,
    line,
    start,
    end,
    original,
    mutated,
    beforeLine,
    afterLine: afterLineRaw.trim(),
    status: 'pending',
  };
}

function collectBinaryMutants(node, source, relFile, out) {
  const replacements = BINARY_MUTATIONS.get(node.operator);
  if (!replacements) {
    return;
  }
  const span = operatorSpan(source, node.left.end, node.right.start, node.operator);
  if (!span) {
    return;
  }
  const category = ['>', '>=', '<', '<='].includes(node.operator)
    ? 'boundary'
    : ['+', '-'].includes(node.operator)
      ? 'arithmetic'
      : 'equality';
  // Use the single highest-signal replacement per node to keep queues focused overnight.
  out.push(makeMutant(relFile, source, span.start, span.end, node.operator, replacements[0], category, node.loc.start.line));
}

function collectLogicalMutants(node, source, relFile, out) {
  const replacements = LOGICAL_MUTATIONS.get(node.operator);
  if (!replacements) {
    return;
  }
  const span = operatorSpan(source, node.left.end, node.right.start, node.operator);
  if (!span) {
    return;
  }
  out.push(makeMutant(relFile, source, span.start, span.end, node.operator, replacements[0], 'logical', node.loc.start.line));
}

function collectBooleanMutants(node, source, relFile, out) {
  if (typeof node.value !== 'boolean') {
    return;
  }
  const original = node.value ? 'true' : 'false';
  const mutated = node.value ? 'false' : 'true';
  out.push(makeMutant(relFile, source, node.start, node.end, original, mutated, 'boolean_literal', node.loc.start.line));
}

/**
 * Parse a JS/MJS/CJS source file with Acorn and return deterministic AST mutants.
 * Sorted by risk priority (boundary & equality first — highest real-bug yield).
 */
export function generateMutantsForSource(source, relFile, options = {}) {
  const maxPerFile = options.maxPerFile ?? 25;
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    locations: true,
    allowReturnOutsideFunction: false,
  });

  const mutants = [];
  walk.simple(ast, {
    BinaryExpression(node) {
      collectBinaryMutants(node, source, relFile, mutants);
    },
    LogicalExpression(node) {
      collectLogicalMutants(node, source, relFile, mutants);
    },
    Literal(node) {
      collectBooleanMutants(node, source, relFile, mutants);
    },
  });

  mutants.sort((a, b) => a.priority - b.priority || a.line - b.line || a.start - b.start);
  return mutants.slice(0, maxPerFile);
}

export function generateMutantsForFile(absPath, relFile, options = {}) {
  const source = readFileSync(absPath, 'utf8');
  return generateMutantsForSource(source, relFile, options);
}

/**
 * Apply a single mutant by exact character span (verified against original token).
 */
export function applyMutantToSource(source, mutant) {
  const actual = source.slice(mutant.start, mutant.end);
  if (actual !== mutant.original) {
    throw new Error(
      `Mutant ${mutant.id} mismatch at ${mutant.file}:${mutant.line} — expected "${mutant.original}", found "${actual}"`
    );
  }
  return source.slice(0, mutant.start) + mutant.mutated + source.slice(mutant.end);
}
