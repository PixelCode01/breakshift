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
        reason: item.reason ?? 'No detail recorded',
      });
    }
  }
  return failures;
}

/**
 * Generate a brutally honest, crisp Markdown morning report.
 */
export function buildMorningReportMarkdown(state, meta = {}) {
  const { beforePct, afterPct, deltaPct } = computeScores(state.stats);
  const duration = formatDuration(state.startedAt, state.updatedAt);
  const chainValid = meta.chainVerification?.valid ?? false;
  const failures = buildHonestFailures(state);
  const topSurvivors = state.completed
    .filter((m) => m.outcome === 'killed_by_tirion' || m.outcome === 'skipped_no_surgeon' || m.outcome === 'rejected_sonar')
    .slice(0, 8);

  const lines = [
    '# BreakShift Morning Report',
    '',
    `> **Shift ID:** \`${state.shiftId}\` · **Duration:** ${duration} · **Branch:** \`${state.targetBranch ?? 'n/a'}\``,
    '',
    '## While you slept',
    `- **Bugs injected (mutants tested):** ${state.stats.totalMutants}`,
    `- **Already caught by your tests:** ${state.stats.killedByExisting}`,
    `- **Slipped past your tests (survived!):** ${state.stats.survived}`,
    `- **Fixed by Tirion & promoted:** ${state.stats.killedByTirion}`,
    `- **Mutation score:** **${beforePct}% → ${afterPct}%** (${deltaPct >= 0 ? '+' : ''}${deltaPct} pts)`,
    `- **Crash recoveries survived:** ${state.crashCount}`,
    `- **Omega hash-chained ledger:** ${chainValid ? `VALID (${meta.chainVerification?.checkedEntries ?? 0} entries)` : 'WARNING — check ledger!'}`,
    `- **SonarQube Cloud gate:** ${meta.sonarCloud?.status ?? 'UNCONFIGURED'}`,
    '',
  ];

  if (state.recoveries.length > 0) {
    lines.push('## Pull-the-plug / Crash recoveries');
    for (const rec of state.recoveries) {
      lines.push(`- **${rec.recoveredAt}** — ${rec.message}`);
    }
    lines.push('');
  }

  lines.push('## Honest failures & what I refused to merge');
  if (failures.length === 0) {
    lines.push('- None in this run — every attempted fix cleared verification and SonarQube.');
  } else {
    for (const f of failures.slice(0, 12)) {
      lines.push(`- \`${f.id}\` (${f.file}) — **${f.outcome}**: ${f.reason}`);
    }
  }
  lines.push('');

  if (topSurvivors.length > 0) {
    lines.push('## Sneakiest bugs your tests missed');
    for (const s of topSurvivors) {
      lines.push(`- \`${s.file}:${s.line}\` (\`${s.original}\` → \`${s.mutated}\`) — **${s.outcome}**`);
    }
    lines.push('');
  }

  if (state.stats.tirionCalls > 0) {
    lines.push('## Tirion usage');
    lines.push(`- Calls: ${state.stats.tirionCalls} · Tokens in: ${state.stats.tirionTokensInput} · Tokens out: ${state.stats.tirionTokensOutput}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Generate a self-contained, dark-mode editorial HTML morning report
 * designed for demo videos and the Best Morning Report bonus prize.
 */
export function buildMorningReportHtml(state, meta = {}) {
  const { beforePct, afterPct, deltaPct } = computeScores(state.stats);
  const duration = formatDuration(state.startedAt, state.updatedAt);
  const chainValid = meta.chainVerification?.valid ?? false;
  const failures = buildHonestFailures(state);
  const highlights = state.completed.slice(-20).reverse();

  const recoveryRows = state.recoveries.length
    ? state.recoveries
      .map((r) => `<li><span class="mono">${escapeHtml(r.recoveredAt.slice(11, 19))}Z</span> ${escapeHtml(r.message)}</li>`)
      .join('')
    : '<li class="muted">Zero crashes during this shift. Clean overnight run.</li>';

  const failureRows = failures.length
    ? failures
      .slice(0, 12)
      .map((f) => `<tr><td class="mono">${escapeHtml(f.file)}</td><td><span class="pill warn">${escapeHtml(f.outcome)}</span></td><td>${escapeHtml(f.reason)}</td></tr>`)
      .join('')
    : '<tr><td colspan="3" class="muted">Nothing was refused or skipped during this run.</td></tr>';

  const mutantRows = highlights
    .map((m) => {
      const badgeClass = m.outcome === 'killed_by_tirion'
        ? 'good'
        : m.outcome === 'killed_by_existing'
          ? 'neutral'
          : 'warn';
      return `<tr>
        <td class="mono">${escapeHtml(m.id)}</td>
        <td class="mono">${escapeHtml(m.file)}:${escapeHtml(m.line)}</td>
        <td class="mono diff"><span>${escapeHtml(m.original)}</span> &rarr; <strong>${escapeHtml(m.mutated)}</strong></td>
        <td><span class="pill ${badgeClass}">${escapeHtml(m.outcome)}</span></td>
      </tr>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BreakShift Morning Report</title>
  <style>
    :root { --bg:#0d1117; --card:#161b22; --border:#30363d; --text:#e6edf3; --muted:#8b949e; --good:#3fb950; --warn:#d29922; --bad:#f85149; --accent:#58a6ff; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }
    .wrap { max-width:960px; margin:0 auto; padding:32px 20px 64px; }
    header { display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; border-bottom:1px solid var(--border); padding-bottom:20px; }
    h1 { margin:0; font-size:28px; letter-spacing:-0.02em; }
    .sub { color:var(--muted); font-size:14px; margin-top:4px; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(175px,1fr)); gap:14px; margin:24px 0; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; }
    .label { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:0.05em; }
    .val { font-size:28px; font-weight:700; margin-top:6px; }
    .good-txt { color:var(--good); }
    .warn-txt { color:var(--warn); }
    .accent-txt { color:var(--accent); }
    section { margin-top:26px; }
    h2 { font-size:17px; margin:0 0 12px; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--border); }
    th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; border:1px solid var(--border); }
    .pill.good { color:var(--good); border-color:#238636; background:#0d2818; }
    .pill.warn { color:var(--warn); border-color:#9e6a03; background:#2b2109; }
    .pill.neutral { color:var(--muted); }
    .muted { color:var(--muted); }
    .bar { height:10px; border-radius:999px; background:#21262d; overflow:hidden; margin-top:10px; display:flex; }
    .bar-base { background:#388bfd; height:100%; }
    .bar-gain { background:#3fb950; height:100%; }
    ul { margin:0; padding-left:18px; }
    li { margin-bottom:6px; }
    .diff span { color:var(--bad); }
    footer { margin-top:36px; font-size:12px; color:var(--muted); border-top:1px solid var(--border); padding-top:16px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>&#9749; BreakShift Morning Report</h1>
        <div class="sub">Shift <span class="mono">${escapeHtml(state.shiftId)}</span> &middot; Duration ${escapeHtml(duration)} &middot; Branch <span class="mono">${escapeHtml(state.targetBranch ?? 'n/a')}</span></div>
      </div>
      <div>
        <span class="pill ${chainValid ? 'good' : 'warn'}">Omega Ledger: ${chainValid ? `VALID (${escapeHtml(meta.chainVerification?.checkedEntries ?? 0)})` : 'CHECK'}</span>
        <span class="pill ${meta.sonarCloud?.passed ? 'good' : 'neutral'}">SonarQube: ${escapeHtml(meta.sonarCloud?.status ?? 'LOCAL')}</span>
      </div>
    </header>

    <div class="grid">
      <div class="card"><div class="label">Bugs Injected</div><div class="val">${escapeHtml(state.stats.totalMutants)}</div></div>
      <div class="card"><div class="label">Missed by Tests</div><div class="val warn-txt">${escapeHtml(state.stats.survived)}</div></div>
      <div class="card"><div class="label">Killed by Tirion</div><div class="val good-txt">${escapeHtml(state.stats.killedByTirion)}</div></div>
      <div class="card"><div class="label">Mutation Score</div><div class="val accent-txt">${escapeHtml(beforePct)}% &rarr; ${escapeHtml(afterPct)}%</div></div>
      <div class="card"><div class="label">Crash Recoveries</div><div class="val">${escapeHtml(state.crashCount)}</div></div>
    </div>

    <div class="card">
      <div class="label">Overnight mutation coverage gain (+${escapeHtml(deltaPct)} pts)</div>
      <div class="bar">
        <div class="bar-base" style="width:${escapeHtml(beforePct)}%"></div>
        <div class="bar-gain" style="width:${escapeHtml(Math.max(0, afterPct - beforePct))}%"></div>
      </div>
      <div class="sub" style="margin-top:8px;">Blue: already killed by existing tests (${escapeHtml(beforePct)}%) &middot; Green: newly killed by Tirion + verified by Omega Gatekeeper</div>
    </div>

    <section class="card">
      <h2>Honest Failures &amp; Refused Changes</h2>
      <table>
        <thead><tr><th>Location</th><th>Decision</th><th>Why BreakShift refused / skipped</th></tr></thead>
        <tbody>${failureRows}</tbody>
      </table>
    </section>

    <section class="card">
      <h2>Crash / Pull-the-Plug Recoveries</h2>
      <ul>${recoveryRows}</ul>
    </section>

    <section class="card">
      <h2>Recent Mutant Activity (last 20)</h2>
      <table>
        <thead><tr><th>Mutant</th><th>File</th><th>Sabotage</th><th>Outcome</th></tr></thead>
        <tbody>${mutantRows || '<tr><td colspan="4" class="muted">No mutants completed yet.</td></tr>'}</tbody>
      </table>
    </section>

    <footer>Generated honestly by BreakShift &middot; Orchestrated by Future AGI Omega &middot; Surgical fixes by Sonar Tirion &middot; Verified with SonarQube.</footer>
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
