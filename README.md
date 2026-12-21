# BreakShift — Overnight Mutation-Testing Crew

> **While you sleep, your AI agents try to sabotage your codebase with tiny realistic bugs. Every bug your tests *miss*, Sonar Tirion writes a surgical regression test to kill it — verified by Future AGI Omega's anti-theater promotion kernel and SonarQube Cloud.**

Most repos have "80% test coverage" that lies — tests *run* lines without *asserting* behavior. **BreakShift** turns mutation testing into a crash-resilient, trustworthy night shift.

---

## Architecture

```mermaid
flowchart LR
    S["1. Saboteur (Acorn AST)"] -->|"Mutant survives"| T["2. Surgeon (Tirion --prompt)"]
    T -->|"New test only"| G["3. Gatekeeper (Omega Kernel)"]
    G -->|"Mutant fails + clean passes + Sonar OK"| C["Commit on branch + Proof Receipt"]
    G -->|"Any check fails"| R["Rollback + Honest Rejection"]
    C --> L["SHA-256 Promotion Ledger"]
    R --> L
    L --> M["Morning Report (HTML + MD + Discord)"]
```

### How Omega, Tirion & SonarQube work together
- **Future AGI Omega (`@future-agi/omega-core`, `omega-sdk`, `omega-memory`):**
  - `SubagentSupervisor` + `FileSubagentSessionStore` + `LocalSandbox` (`inheritEnv: false`) supervises every headless `tirion --prompt` call with timeouts, secret isolation, and stale-session sweeping after crashes.
  - `createGroundTruthContract` + `createGroundTruthReceipt` + `decidePromotion` enforces **independent verification** (Tirion produces the test; Gatekeeper executes it against both mutated & clean code — never self-graded) plus an add-only **`sonarqube_quality_gate_passed`** custom rule.
  - `createOmegaEvidenceProofReceipt` + `FileOmegaProofReceiptStore` archives immutable evidence for every decision.
  - `createPromotionLedger` writes every promote **and** every refusal to a **SHA-256 hash-chained JSONL ledger** (`runs/promotion-ledger.jsonl`) that survives torn writes on `SIGKILL` and detects tampering.
  - `FileMemoryStore` persists surviving mutant patterns and crash-recovery episodes across restarts.
- **Sonar Tirion:** Built with Tirion and invoked headlessly via `tirion --prompt ... --cd <worktree> --format result-json --timeout <sec>` to write minimal regression tests only (never modifying production source files).
- **SonarQube Cloud:** Enforces the hackathon Quality Gate on `main` and gates every promoted test file via static anti-smell checks + SonarQube Cloud Web API verification.
- **Crash-safe `git worktree`:** Every mutation runs inside an isolated git worktree on `breakshift/night-YYYY-MM-DD`. If someone kills the process (`SIGKILL`) mid-mutant, restarting cleanly rolls back the dirty worktree, sweeps stale Tirion sessions, logs the recovery, and resumes from the exact next mutant — **never repeating finished work**.

---

## Quick Start

Requires **Node.js >= 22.18.0** and **Git**.

```bash
npm install
cp .env.example .env
```

Initialize the bundled sample target repo (or point `BREAKSHIFT_TARGET_REPO` in `.env` at any real JS/MJS repo you own):

```bash
git -C sample-target init -b main
git -C sample-target add .
git -C sample-target commit -m "baseline"
```

### Run the real overnight shift (with Tirion)
Ensure `tirion` is installed and authenticated (`tirion doctor`), then start:

```bash
npm start -- --target ./sample-target --mode tirion --delay-ms 15000 --hours 6.5
```

### Other commands
```bash
npm test                  # Run full unit + Omega integration + e2e test suite
npm run test:coverage     # Generate coverage/lcov.info for SonarQube Cloud
npm run pull-plug-demo    # Run real SIGKILL pull-the-plug crash-recovery proof
npm run status            # Inspect checkpoint progress
npm run verify-ledger     # Verify SHA-256 hash chain integrity of Omega ledger
npm run report            # Regenerate runs/morning-report.{html,md}
```

---

## Outputs (in `runs/`)
- `night-shift.log` — human-readable timestamped run log (for the 6+ hour requirement)
- `events.jsonl` — structured event log
- `checkpoint.json` — atomically written (`fsync` + `rename`) state snapshot
- `promotion-ledger.jsonl` — Omega SHA-256 hash-chained decision ledger (promotes + refusals)
- `proof-receipts.json` — Omega validated evidence receipts
- `tirion-sessions.json` — durable Omega subagent session records
- `morning-report.html` / `morning-report.md` — honest morning summary (includes failures & crash recoveries)

---

## 3-Minute Demo Video Outline
1. **0:00–0:30** — Show Tirion building/iterating on BreakShift + SonarQube Cloud Quality Gate green on `main`.
2. **0:30–1:15** — Run BreakShift on `sample-target`: Saboteur breaks `rateLimiter.mjs`, existing tests falsely pass!
3. **1:15–1:55** — **Pull the plug:** `kill -9` mid-mutant, restart, watch dirty worktree auto-rollback, zero repeated mutants, resume from exact next mutant.
4. **1:55–2:35** — Watch `tirion --prompt` write the boundary test, Gatekeeper verify kill + clean pass + SonarQube audit, commit, and append to the hash-chained ledger.
5. **2:35–3:00** — Open `runs/morning-report.html` + run `npm run verify-ledger`.

---

## AI Tools Disclosure
Per Night Shift rules, list every AI coding tool used during development:
- **Sonar Tirion** (primary build tool & runtime Surgeon agent via `tirion --prompt`)
- **Antigravity** (used for initial project research, Omega v1.9.0 API verification, and starter scaffolding)

---

## License
MIT — see [LICENSE](./LICENSE).
