# BreakShift

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=PixelCode01_breakshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=PixelCode01_breakshift)

Overnight mutation testing that actually fixes what it finds.

Most test suites hit "80% coverage" by calling functions without asserting edge cases. BreakShift runs while you sleep: it injects small, realistic bugs into your JS/TS repo inside an isolated git worktree, checks whether your tests catch them, and hands the ones that slip through to **Sonar Tirion** to write a focused regression test. Nothing gets kept unless **Future AGI Omega's** verification gate and **SonarQube** both pass.

---

## How it works

1. **Saboteur** (`src/mutator.mjs`) parses your source files with Acorn and generates small AST mutations (`>=` -> `>`, `===` -> `!==`, `&&` -> `||`, `true` -> `false`, `+` -> `-`). Boundary and equality checks run first.
2. **Surgeon** (`src/tirion-runner.mjs`) passes each surviving mutant to `tirion --prompt` inside Omega's `SubagentSupervisor` + `LocalSandbox` (`inheritEnv: false`, so your parent env secrets stay out). Tirion is only allowed to edit test files.
3. **Gatekeeper** (`src/gatekeeper.mjs`) re-runs the test suite twice — the new test must **fail** on the mutated code and **pass** on the clean code — runs a static check matching core SonarQube rules, and records every promote and every refusal in a SHA-256 hash-chained JSONL ledger (`runs/promotion-ledger.jsonl`).

If the process gets killed mid-mutant (`SIGKILL`, laptop sleep, crash), the next run sweeps stale Tirion sessions, resets the dirty worktree, skips completed mutants, and picks up where it left off. Your main working tree is never touched.

---

## Quick start

Needs **Node.js >= 22.18** and **Git**. For real overnight fixes, install and sign in to [Tirion](https://www.tirioncode.com/) (`tirion doctor`).

```bash
npm install
npm run setup
```

`npm run setup` creates `.env` from `.env.example` and initializes `sample-target/` as a git repo so you can run immediately without extra commands.

```bash
# Run on the bundled sample repo
npm start

# Or point it at any JS/MJS repo you own
npm start -- --target /path/to/your-repo --delay-ms 15000 --hours 6.5
```

For Gemini, configure Tirion to use `TIRION_GOOGLE_KEY` and set `BREAKSHIFT_GEMINI=1`. This passes the key, `HTTPS_PROXY`, and `SSL_CERT_FILE` to the configured Tirion executable. Use a trusted binary.

### Useful commands

| Command | What it does |
|---|---|
| `npm start` | Start or resume the shift (reads `runs/checkpoint.json`) |
| `npm run status` | Show completed/remaining mutants and crash count |
| `npm run report` | Regenerate `runs/morning-report.html` and `.md` |
| `npm run verify-ledger` | Check SHA-256 integrity of `runs/promotion-ledger.jsonl` |
| `npm run pull-plug-demo` | Kill the process with `SIGKILL` mid-mutant, dirty the worktree, restart, and verify clean recovery |
| `npm test` | Run unit, Omega integration, and end-to-end tests |
| `npm run test:coverage` | Generate `coverage/lcov.info` for SonarQube Cloud |

---

## What you wake up to

Everything lands in `runs/`:

- `morning-report.html` / `morning-report.md` — mutation score before vs. after, crash recoveries, and an honest list of anything rejected or skipped
- `night-shift.log` — timestamped plain-text log
- `events.jsonl` — structured event log
- `checkpoint.json` — atomic (`fsync` + `rename`) queue state
- `promotion-ledger.jsonl` — Omega hash-chained record of every decision (including refusals)
- `proof-receipts.json` — Omega evidence receipts
- `tirion-sessions.json` — Omega subagent session records

---

## Configuration

Edit `.env` (copied from `.env.example`):

- `BREAKSHIFT_TARGET_REPO` — repo to test (defaults to `./sample-target`)
- `BREAKSHIFT_SOURCE_DIRS` — comma-separated folders to mutate (default: `src`)
- `BREAKSHIFT_TEST_CMD` — test command (default: `node --test`)
- `BREAKSHIFT_SURGEON_MODE` — `tirion` (real fixes) or `dry-run` (sabotage + report only)
- `BREAKSHIFT_CYCLE_DELAY_MS` / `BREAKSHIFT_SHIFT_HOURS` — pacing for 6+ hour runs
- `SONAR_PROJECT_KEY` / `SONAR_TOKEN` — optional read-only SonarQube Cloud quality gate check
- `DISCORD_WEBHOOK_URL` — optional webhook to send the morning report
- `BREAKSHIFT_OPEN_PR` — set to `true` to push the night-shift branch and open a draft PR via `gh` when done

---

## Demo outline (3 min)

1. Show BreakShift in Tirion + passing SonarQube Cloud gate on `main`.
2. Start a shift against `sample-target` and catch a surviving bug in `src/auth.mjs`.
3. Run `kill -9` mid-mutant, restart, and show the dirty worktree rolled back with zero repeated work.
4. Let Tirion write a test for a survivor, watch Gatekeeper verify it and commit to the ledger.
5. Open `runs/morning-report.html` and run `npm run verify-ledger`.

---

## Tools used

- **Sonar Tirion** — coding agent for regression tests via `tirion --prompt`
- **Future AGI Omega** (`@future-agi/omega-core`, `omega-sdk`, `omega-memory`) — subagent supervision, sandbox, proof receipts, promotion kernel, memory store, hash-chained ledger
- **Antigravity** — used for initial Omega v1.9.0 API lookups and starter scaffolding
- **Codex** — cloud setup, fixture fixes, and test verification

## License

MIT
