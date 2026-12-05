# Undervisited Radar — Roblox breakout forecaster

Entry for make.fun's [Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4) bounty ($500).

`main.ts` (Node 22, stdlib only) reads a snapshot of Roblox game records and ranks the eligible games (under 25,000 total visits) most likely to pass 100,000 visits within the next 30 days.

How it works:
- Robust median of the last 7 daily visits as the base rate.
- Daily growth from the slope of log(daily visits) over the last 7 days, weighted by consistency, capped at 15%/day.
- 30-day compound projection against the gap to 100,000 visits; quality multipliers from favorites share and session length.
- Decaying-spike penalty: a one-day spike that fades is not momentum.
- Week-kind gate: when the platform-wide drift is weak, it outputs an empty list (correct for no-breakout weeks).

Practice grade on the kit's 13 public examples: **100/100** (ex1 1.0000; all 12 practice snapshots pass the 0.4 bar, three of them at 1.0000).

Run: `node main.ts` — reads `*.in` from `MAKEFUN_INPUT_DIR` (default `/input`), writes matching `*.out` to `MAKEFUN_OUTPUT_DIR` (default `/output`).
