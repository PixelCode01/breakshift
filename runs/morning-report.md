# BreakShift morning report

Shift `shift-2026-12-22T03-16-02-180Z` · 6h 23m · branch `breakshift/night-2026-12-22`

- Mutants tested: **47**
- Caught by existing tests: **19**
- Survived (missed by tests): **28**
- Fixed by Tirion: **0**
- Mutation score: **40% → 40%** (+0 pts)
- Crash recoveries: **0**
- Ledger check: **valid (0 entries)**
- SonarQube gate: **UNCONFIGURED**

## Rejected or skipped
- `mut-e9a8b167d5` (src/auth.mjs:11) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-b64138af83` (src/auth.mjs:21) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-894dbf2fdb` (src/auth.mjs:5) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-30e0c0d21c` (src/auth.mjs:15) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-3c5687aa00` (src/auth.mjs:6) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-b7258f106b` (src/auth.mjs:9) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-4f3eb86b2e` (src/auth.mjs:16) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-04df45e170` (src/auth.mjs:21) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-c6276bcf63` (src/pricing.mjs:5) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-829edf776b` (src/pricing.mjs:13) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-dbca317878` (src/pricing.mjs:17) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)
- `mut-919128c634` (src/pricing.mjs:22) — **skipped_no_surgeon**: Running in dry-run mode (Tirion not invoked)

## Surviving mutants
- `src/auth.mjs:11` (`>` → `>=`) — skipped_no_surgeon
- `src/auth.mjs:21` (`===` → `!==`) — skipped_no_surgeon
- `src/auth.mjs:5` (`||` → `&&`) — skipped_no_surgeon
- `src/auth.mjs:15` (`||` → `&&`) — skipped_no_surgeon
- `src/auth.mjs:6` (`false` → `true`) — skipped_no_surgeon
- `src/auth.mjs:9` (`false` → `true`) — skipped_no_surgeon
- `src/auth.mjs:16` (`false` → `true`) — skipped_no_surgeon
- `src/auth.mjs:21` (`true` → `false`) — skipped_no_surgeon

