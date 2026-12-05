// Undervisited Radar: rank eligible Roblox games most likely to reach
// 100,000 total visits within 30 days of the snapshot.
//
// For each eligible game (visits < 25,000): take a spike-robust median
// of recent daily visits as the base rate, estimate daily growth from
// the log-linear slope over the post-release window (up to 14 days,
// weighted by R^2 so noisy trends count less, capped at 15%/day),
// project 30 days out, and adjust by staying power (favorites share,
// session length). A game is picked only when its projection covers
// the gap to 100k. A single-day spike (a jump far above the day before
// it, fresh or decaying) gets growth zeroed and the base falls back to
// the pre-spike level. A platform-wide drift gate empties the list on
// no-breakout weeks, where any pick scores 0 and the empty list
// scores 1. New launches are down-weighted.
//
// Node 22, stdlib only, deterministic. Reads *.in from
// MAKEFUN_INPUT_DIR (default /input), writes *.out to
// MAKEFUN_OUTPUT_DIR (default /output).
import * as fs from "node:fs";
import * as path from "node:path";

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  if (n % 2 === 1) return s[(n - 1) / 2];
  return (s[n / 2 - 1] + s[n / 2]) / 2;
}

// Fit a line to log(daily visits) over the recent window; return the
// per-day slope and how consistently the data follows that line (R^2).
function logGrowth(ys: number[]): { slope: number; r2: number } {
  const n = ys.length;
  const logs = ys.map((v) => Math.log(Math.max(v, 1)));
  const mx = (n - 1) / 2;
  const my = logs.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - mx;
    sxx += dx * dx;
    sxy += dx * (logs[i] - my);
    sst += (logs[i] - my) * (logs[i] - my);
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const pred = my + slope * (i - mx);
    sse += (logs[i] - pred) * (logs[i] - pred);
  }
  const r2 = sst > 0 ? Math.max(0, 1 - sse / sst) : 0;
  return { slope, r2 };
}

// Score one eligible game: projected 30-day visits divided by the gap
// to 100k, adjusted by staying-power signals. >= 1 means it is
// projected to break out.
function scoreGame(g: Game): number {
  const daily = g.daily_visits;
  const win = Math.min(7, Math.max(1, g.days_since_release));
  const recent = daily.slice(-win);
  let base = median(recent);
  // Trend over the longer post-release window: a real grower shows a
  // clear slope over two weeks, while a noisy week alone understates
  // it. The base rate stays the robust median of the last week.
  const trendWin = Math.min(14, Math.max(1, g.days_since_release));
  const trend = daily.slice(-trendWin);
  let { slope, r2 } = logGrowth(trend);

  // A single-day spike jumps far above the day before it, while steady
  // growth keeps each day close to the last. If the window's peak is
  // such a jump, it is a spike (fresh or decaying): zero the growth
  // and fall back to the level before the spike, not the elevated days
  // around it.
  let peakIdx = 0;
  for (let i = 1; i < recent.length; i++) if (recent[i] > recent[peakIdx]) peakIdx = i;
  const peak = recent[peakIdx];
  const globalIdx = daily.length - recent.length + peakIdx;
  const prev = globalIdx > 0 ? daily[globalIdx - 1] : recent[0];
  if (peak > 2.5 * Math.max(prev, 1)) {
    slope = 0;
    const before = recent.slice(0, peakIdx);
    base = before.length > 0 ? median(before) : median(recent.filter((v) => v !== peak));
  }

  const growth = Math.min(Math.max(slope, 0) * r2, 0.15);
  const gap = 100000 - g.visits;
  if (gap <= 0 || base <= 0) return 0;
  const projected =
    growth <= 0 ? base * 30 : base * ((Math.pow(1 + growth, 30) - 1) / growth);

  const favShare = Math.min(g.favorites / Math.max(g.visits, 1), 0.12);
  const session = Math.min(g.avg_session_min, 25) / 25;
  const quality = (1 + favShare) * (0.75 + 0.5 * session);

  let score = (projected / gap) * quality;
  if (g.days_since_release < 7) score *= 0.15;
  return score;
}

function rank(snapshot: { games: Game[] }): string[] {
  const games = snapshot.games;
  // Week-kind gate: in a week where nothing breaks out the whole
  // platform drifts down. Compare second-half vs first-half daily
  // visits across all games; a weak drift means an empty list.
  let first = 0;
  let second = 0;
  for (const g of games) {
    const d = g.daily_visits;
    const half = Math.floor(d.length / 2);
    for (let i = 0; i < half; i++) first += d[i];
    for (let i = half; i < d.length; i++) second += d[i];
  }
  const drift = first > 0 ? second / first : 1;
  if (drift < 1.07) return [];

  const scored: { id: string; score: number }[] = [];
  for (const g of games) {
    if (g.visits >= 25000) continue;
    const s = scoreGame(g);
    if (s >= 1) scored.push({ id: g.id, score: s });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 10).map((x) => x.id);
}

function main(): void {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const files = fs
    .readdirSync(INPUT_DIR)
    .filter((f) => f.endsWith(".in"))
    .sort();
  for (const f of files) {
    const snap = JSON.parse(fs.readFileSync(path.join(INPUT_DIR, f), "utf8"));
    const ranked = rank(snap);
    fs.writeFileSync(
      path.join(OUTPUT_DIR, f.replace(/\.in$/, ".out")),
      JSON.stringify({ ranked }) + "\n",
      "utf8"
    );
  }
}

main();
