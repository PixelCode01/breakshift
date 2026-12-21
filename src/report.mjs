import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function computeScores(stats) {
  const scoredTotal = stats.killedByExisting + stats.survived;
  const beforePct = scoredTotal > 0 ? Math.round((stats.killedByExisting / scoredTotal) * 100) : 0;
  const afterKilled = stats.killedByExisting + stats.killedByTirion;
  const afterPct = scoredTotal > 0 ? Math.round((afterKilled / scoredTotal) * 100) : 0;
  return { scoredTotal, beforePct, afterPct, deltaPct: afterPct - beforePct };
}

function formatDuration(startedAt, endedAt) {
  const ms = Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime());
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

function buildHonestFailures(state) {
  const failures = [];
  for (const item of state.completed) {
    if (['rejected_sonar', 'rejected_verification', 'skipped_no_surgeon', 'error'].includes(item.outcome)) {
      failures.push({
        id: item.id,
        file: `${item.file}:${item.line}`,
        outcome: item.outcome,
        reason: item.reason ?? 'no detail recorded',
      });
    }
  }
  return failures;
}

export function buildMorningReportMarkdown(state, meta = {}) {
  const { beforePct, afterPct, deltaPct } = computeScores(state.stats);
  const duration = formatDuration(state.startedAt, state.updatedAt);
  const chainValid = meta.chainVerification?.valid ?? false;
  const failures = buildHonestFailures(state);
  const topSurvivors = state.completed
    .filter((m) => m.outcome === 'killed_by_tirion' || m.outcome === 'skipped_no_surgeon' || m.outcome === 'rejected_sonar')
    .slice(0, 8);

  const lines = [
    '# BreakShift morning report',
    '',
    `Shift \`${state.shiftId}\` · ${duration} · branch \`${state.targetBranch ?? 'n/a'}\``,
    '',
    `- Mutants tested: **${state.stats.totalMutants}**`,
    `- Caught by existing tests: **${state.stats.killedByExisting}**`,
    `- Survived (missed by tests): **${state.stats.survived}**`,
    `- Fixed by Tirion: **${state.stats.killedByTirion}**`,
    `- Mutation score: **${beforePct}% → ${afterPct}%** (${deltaPct >= 0 ? '+' : ''}${deltaPct} pts)`,
    `- Crash recoveries: **${state.crashCount}**`,
    `- Ledger check: **${chainValid ? `valid (${meta.chainVerification?.checkedEntries ?? 0} entries)` : 'check failed'}**`,
    `- SonarQube gate: **${meta.sonarCloud?.status ?? 'unconfigured'}**`,
    '',
  ];

  if (state.recoveries.length > 0) {
    lines.push('## Recoveries');
    for (const rec of state.recoveries) {
      lines.push(`- \`${rec.recoveredAt}\` — ${rec.message}`);
    }
    lines.push('');
  }

  lines.push('## Rejected or skipped');
  if (failures.length === 0) {
    lines.push('- None.');
  } else {
    for (const f of failures.slice(0, 12)) {
      lines.push(`- \`${f.id}\` (${f.file}) — **${f.outcome}**: ${f.reason}`);
    }
  }
  lines.push('');

  if (topSurvivors.length > 0) {
    lines.push('## Surviving mutants');
    for (const s of topSurvivors) {
      lines.push(`- \`${s.file}:${s.line}\` (\`${s.original}\` → \`${s.mutated}\`) — ${s.outcome}`);
    }
    lines.push('');
  }

  if (state.stats.tirionCalls > 0) {
    lines.push('## Tirion usage');
    lines.push(`- Calls: ${state.stats.tirionCalls} · in: ${state.stats.tirionTokensInput} · out: ${state.stats.tirionTokensOutput}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Plain, scannable HTML morning report styled like an engineering status sheet.
 */
export function buildMorningReportHtml(state, meta = {}) {
  const { beforePct, afterPct, deltaPct } = computeScores(state.stats);
  const duration = formatDuration(state.startedAt, state.updatedAt);
  const chainValid = meta.chainVerification?.valid ?? false;
  const failures = buildHonestFailures(state);
  const highlights = state.completed.slice(-20).reverse();

  const recoveryRows = state.recoveries.length
    ? state.recoveries
      .map((r) => `<li><code>${escapeHtml(r.recoveredAt.slice(11, 19))}Z</code> ${escapeHtml(r.message)}</li>`)
      .join('')
    : '<li class="muted">No crashes during this run.</li>';

  const failureRows = failures.length
    ? failures
      .slice(0, 12)
      .map((f) => `<tr><td><code>${escapeHtml(f.file)}</code></td><td>${escapeHtml(f.outcome)}</td><td>${escapeHtml(f.reason)}</td></tr>`)
      .join('')
    : '<tr><td colspan="3" class="muted">Nothing was rejected or skipped.</td></tr>';

  const mutantRows = highlights
    .map((m) => {
      const cls = m.outcome === 'killed_by_tirion'
        ? 'tag-ok'
        : m.outcome === 'killed_by_existing'
          ? 'tag-dim'
          : 'tag-warn';
      return `<tr>
        <td><code>${escapeHtml(m.id)}</code></td>
        <td><code>${escapeHtml(m.file)}:${escapeHtml(m.line)}</code></td>
        <td><code>${escapeHtml(m.original)} &rarr; ${escapeHtml(m.mutated)}</code></td>
        <td><span class="tag ${cls}">${escapeHtml(m.outcome)}</span></td>
      </tr>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BreakShift morning report</title>
  <style>
    :root {
      --bg: #ffffff; --surface: #f7f7f5; --line: #e4e4e0;
      --ink: #1a1a19; --muted: #666660;
      --ok: #1a7f37; --ok-bg: #dafbe1;
      --warn: #9a6700; --warn-bg: #fff8c5;
      --base: #2b5c8f;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111110; --surface: #1a1a18; --line: #2e2e2a;
        --ink: #efefec; --muted: #999990;
        --ok: #4ac26b; --ok-bg: #132c1b;
        --warn: #d4a72c; --warn-bg: #2f260c;
        --base: #5b9bd5;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; background: var(--bg); color: var(--ink);
      font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    }
    .wrap { max-width: 860px; margin: 0 auto; padding: 36px 20px 64px; }
    header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 12px; padding-bottom: 18px; border-bottom: 1px solid var(--line); }
    h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.015em; }
    .meta { color: var(--muted); font-size: 13px; margin-top: 4px; }
    .badges { display: flex; gap: 8px; flex-wrap: wrap; }
    .tag { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 12px; font-weight: 500; border: 1px solid var(--line); background: var(--surface); }
    .tag-ok { color: var(--ok); background: var(--ok-bg); border-color: transparent; }
    .tag-warn { color: var(--warn); background: var(--warn-bg); border-color: transparent; }
    .tag-dim { color: var(--muted); }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin: 24px 0; }
    .stat { padding: 14px 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
    .stat-k { font-size: 12px; color: var(--muted); }
    .stat-v { font-size: 22px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .bar-wrap { padding: 14px 16px; border: 1px solid var(--line); border-radius: 6px; margin-bottom: 28px; }
    .bar { height: 8px; background: var(--surface); border-radius: 4px; overflow: hidden; display: flex; margin-top: 8px; }
    .bar-base { background: var(--base); height: 100%; }
    .bar-gain { background: var(--ok); height: 100%; }
    section { margin-top: 28px; }
    h2 { font-size: 15px; font-weight: 600; margin: 0 0 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { font-size: 12px; font-weight: 500; color: var(--muted); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    ul { margin: 0; padding-left: 18px; }
    li { margin: 4px 0; }
    .muted { color: var(--muted); }
    footer { margin-top: 40px; padding-top: 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>BreakShift morning report</h1>
        <div class="meta"><code>${escapeHtml(state.shiftId)}</code> &middot; ${escapeHtml(duration)} &middot; branch <code>${escapeHtml(state.targetBranch ?? 'n/a')}</code></div>
      </div>
      <div class="badges">
        <span class="tag ${chainValid ? 'tag-ok' : 'tag-warn'}">ledger: ${chainValid ? `valid (${escapeHtml(meta.chainVerification?.checkedEntries ?? 0)})` : 'check'}</span>
        <span class="tag ${meta.sonarCloud?.passed ? 'tag-ok' : 'tag-dim'}">sonar: ${escapeHtml(meta.sonarCloud?.status ?? 'local')}</span>
      </div>
    </header>

    <div class="stats">
      <div class="stat"><div class="stat-k">Mutants tested</div><div class="stat-v">${escapeHtml(state.stats.totalMutants)}</div></div>
      <div class="stat"><div class="stat-k">Survived</div><div class="stat-v">${escapeHtml(state.stats.survived)}</div></div>
      <div class="stat"><div class="stat-k">Fixed by Tirion</div><div class="stat-v">${escapeHtml(state.stats.killedByTirion)}</div></div>
      <div class="stat"><div class="stat-k">Score</div><div class="stat-v">${escapeHtml(beforePct)}% &rarr; ${escapeHtml(afterPct)}%</div></div>
      <div class="stat"><div class="stat-k">Recoveries</div><div class="stat-v">${escapeHtml(state.crashCount)}</div></div>
    </div>

    <div class="bar-wrap">
      <div class="meta">Mutation score change: <strong>+${escapeHtml(deltaPct)} pts</strong> (blue = caught before, green = killed by Tirion)</div>
      <div class="bar">
        <div class="bar-base" style="width:${escapeHtml(beforePct)}%"></div>
        <div class="bar-gain" style="width:${escapeHtml(Math.max(0, afterPct - beforePct))}%"></div>
      </div>
    </div>

    <section>
      <h2>Rejected or skipped</h2>
      <table>
        <thead><tr><th>Location</th><th>Outcome</th><th>Reason</th></tr></thead>
        <tbody>${failureRows}</tbody>
      </table>
    </section>

    <section>
      <h2>Crash recoveries</h2>
      <ul>${recoveryRows}</ul>
    </section>

    <section>
      <h2>Recent mutants (last 20)</h2>
      <table>
        <thead><tr><th>ID</th><th>File</th><th>Change</th><th>Result</th></tr></thead>
        <tbody>${mutantRows || '<tr><td colspan="4" class="muted">No mutants completed yet.</td></tr>'}</tbody>
      </table>
    </section>

    <footer>BreakShift &middot; Future AGI Omega &middot; Sonar Tirion &middot; SonarQube</footer>
  </div>
</body>
</html>
`;
}

export function writeMorningReports(runsDir, state, meta = {}) {
  mkdirSync(runsDir, { recursive: true });
  const mdPath = join(runsDir, 'morning-report.md');
  const htmlPath = join(runsDir, 'morning-report.html');
  mkdirSync(dirname(mdPath), { recursive: true });

  const markdown = buildMorningReportMarkdown(state, meta);
  const html = buildMorningReportHtml(state, meta);
  writeFileSync(mdPath, `${markdown}\n`, 'utf8');
  writeFileSync(htmlPath, html, 'utf8');
  return { mdPath, htmlPath, markdown };
}
