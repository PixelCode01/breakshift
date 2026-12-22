# BreakShift

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=PixelCode01_breakshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=PixelCode01_breakshift)

Overnight mutation testing that writes regression tests for bugs your suite misses.

Demo video: https://youtu.be/cU7CwlvQXGc  
SonarCloud: https://sonarcloud.io/summary/new_code?id=PixelCode01_breakshift  
6h 23m run log: [runs/night-shift.log](./runs/night-shift.log)  
Morning report: [runs/morning-report.md](./runs/morning-report.md)

Most test suites show 80% coverage by calling lines without checking edge cases. BreakShift runs in an isolated git worktree while you sleep. It injects small bugs into your JS/MJS code, finds the ones your tests miss, hands them to Sonar Tirion to write tests, and only keeps a change if Omega and SonarQube both pass it.

## How it works

BreakShift runs three agents in order inside a separate git worktree so your main branch stays untouched.

1. **Saboteur** (`src/mutator.mjs`, `src/worktree.mjs`) parses source files with Acorn and creates prioritized AST mutations (`>=` to `>`, `===` to `!==`, `&&` to `||`, `true` to `false`, `+` to `-`). Boundary and equality mutations run first. If tests still pass, the mutant survives.
2. **Surgeon** (`src/tirion-runner.mjs`) sends each surviving mutant to `tirion --prompt ... --cd <worktree> --format result-json --timeout <sec>` through Omega `SubagentSupervisor` and `LocalSandbox` with `inheritEnv: false`. Tirion can only edit test files. Production file edits are rejected and rolled back.
3. **Gatekeeper** (`src/gatekeeper.mjs`, `src/sonarqube.mjs`) re-runs the test suite twice. The new test must fail on the mutated code and pass on clean code. It also runs static cleanliness checks (`eval`, `new Function`, `.only`, `.skip`, empty `catch`, hardcoded secret literals, nesting depth over 6) and optional SonarQube Cloud API status checks. Every promote and refusal is stored via `FileOmegaProofReceiptStore` and appended to Omega's SHA-256 hash chained JSONL ledger (`createPromotionLedger`).

State is saved atomically to `runs/checkpoint.json` with write, `fsync`, and rename before and after each mutant. If the process is killed with `SIGKILL` mid mutant, restarting sweeps stale Tirion sessions via `FileSubagentSessionStore`, rolls back dirty worktree files with `git reset --hard` and `git clean -fd`, skips completed mutants, and resumes with zero duplicate work.

Cross run context such as surviving mutants and crash recoveries is stored in Omega `FileMemoryStore`.

## Live 6h 23m run results

- Log: [runs/night-shift.log](./runs/night-shift.log)
- Window: `2026-12-22T03:16:02Z` to `2026-12-22T09:39:54Z` (two chained GitHub Actions legs with checkpoint resume)
- Mutants tested: 47 across `src/auth.mjs`, `src/pricing.mjs`, `src/rateLimiter.mjs`, and `src/retry.mjs`
- Caught by existing tests: 19 (40% baseline mutation score)
- Survived: 28 real bugs missed by the passing baseline suite
- Mode: `dry-run` (Tirion was not invoked on the GitHub Actions runner, logged honestly as `skipped_no_surgeon`)
- SonarQube Cloud on `main`: Quality Gate `OK`, 0 open issues, A ratings for reliability, security, and maintainability, 0.0% duplication, 100% security hotspots reviewed

## Quick start

Needs **Node.js >= 22.18** and **Git**. For live fixes, install and sign in to [Tirion](https://www.tirioncode.com/) and check it with `tirion doctor`.

```bash
npm install
npm run setup
```

`npm run setup` copies `.env.example` to `.env`, initializes `sample-target/` as a local git repo, and checks whether `tirion` and `gh` are available.

```bash
# Run on the bundled sample repo
npm start

# Run on another JS/MJS repo you own
npm start -- --target /path/to/your-repo --delay-ms 15000 --hours 6.5
```

For Gemini, configure Tirion to use `TIRION_GOOGLE_KEY` and set `BREAKSHIFT_GEMINI=1`. That passes `TIRION_GOOGLE_KEY`, `HTTPS_PROXY`, and `SSL_CERT_FILE` into the sandboxed Tirion executable. Only use a trusted binary.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start or resume a shift from `runs/checkpoint.json` |
| `npm run setup` | Create `.env` and initialize `sample-target/` as a git repo |
| `npm run status` | Print completed count, remaining queue, stats, and crash count |
| `npm run report` | Regenerate `runs/morning-report.html` and `runs/morning-report.md` |
| `npm run verify-ledger` | Verify the SHA-256 chain in `runs/promotion-ledger.jsonl` |
| `npm run pull-plug-demo` | Send `SIGKILL` mid mutant, dirty the worktree, restart, and verify rollback with zero duplicates |
| `npm test` | Run unit, Omega integration, and end to end tests |
| `npm run test:coverage` | Generate `coverage/lcov.info` for SonarQube Cloud |

CLI flags for `node src/cli.mjs run`: `--target <path>`, `--source-dirs <dirs>`, `--test-cmd <cmd>`, `--mode tirion|dry-run`, `--max-mutants <n>`, `--max-per-file <n>`, `--delay-ms <ms>`, `--hours <h>`, `--runs-dir <path>`, and `--open-pr`.

## Output files in `runs/`

- `night-shift.log` timestamped plain text log
- `events.jsonl` structured event log
- `checkpoint.json` atomic queue and stats snapshot
- `morning-report.html` and `morning-report.md` summary with score delta, recoveries, and refused or skipped items
- `promotion-ledger.jsonl` Omega SHA-256 hash chained decision ledger
- `proof-receipts.json` Omega evidence proof receipts
- `tirion-sessions.json` Omega durable subagent session records
- `omega-memory.json` Omega episodic memory records

## Configuration

Set values in `.env` (copied from `.env.example`):

- `BREAKSHIFT_TARGET_REPO` target git repo path (default `./sample-target`)
- `BREAKSHIFT_SOURCE_DIRS` comma separated source directories to mutate (default `src`)
- `BREAKSHIFT_TEST_CMD` test command run in the worktree (default `node --test`)
- `BREAKSHIFT_SURGEON_MODE` `tirion` for live fixes or `dry-run` for mutation scan and report only
- `TIRION_BIN` path to the Tirion CLI (default `tirion`)
- `TIRION_TIMEOUT_SEC` per mutant timeout in seconds (default `180`)
- `BREAKSHIFT_MAX_MUTANTS` cap mutants per run (`0` runs full queue)
- `BREAKSHIFT_CYCLE_DELAY_MS` delay between mutants for overnight pacing
- `BREAKSHIFT_SHIFT_HOURS` time cap in hours
- `SONAR_HOST_URL` SonarQube host (default `https://sonarcloud.io`)
- `SONAR_PROJECT_KEY`, `SONAR_TOKEN`, `SONAR_BRANCH` optional read only SonarQube API check
- `DISCORD_WEBHOOK_URL` optional webhook for morning report delivery
- `BREAKSHIFT_OPEN_PR` set to `true` to push the night shift branch and open a draft PR with `gh` when tests are promoted

## Key modules

- `src/mutator.mjs` Acorn AST mutant generator and span verified applier
- `src/worktree.mjs` isolated git worktree setup, dirty rollback recovery, test commits, and optional draft PR creation
- `src/tirion-runner.mjs` Omega `SubagentSupervisor` and `LocalSandbox` wrapper around `tirion --prompt`
- `src/gatekeeper.mjs` Omega `createGroundTruthContract`, `createGroundTruthReceipt`, `decidePromotion`, custom `sonarqube_quality_gate_passed` rule, proof receipt store, and hash chained ledger
- `src/sonarqube.mjs` local linear static checks and SonarQube Cloud quality gate API client
- `src/exec.mjs` fixed directory executable resolver for `git`, `gh`, and `tirion`
- `src/state.mjs` atomic checkpoint persistence and PID lock file
- `src/crew.mjs` main Saboteur, Surgeon, and Gatekeeper loop
- `src/report.mjs` HTML and Markdown morning report generator
- `src/cli.mjs` CLI entry point

## Tools used

- **Sonar Tirion** coding agent for regression tests via `tirion --prompt`
- **Future AGI Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` v1.9.0) subagent supervision, sandbox, proof receipts, promotion kernel, memory store, and hash chained ledger
- **Antigravity** initial Omega API research, scaffolding, demo video rendering, and SonarCloud cleanup
- **Codex** cloud setup, fixture fixes, opt in Gemini env support, and test verification

## License

MIT
