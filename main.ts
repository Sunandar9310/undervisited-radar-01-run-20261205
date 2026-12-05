// Undervisited Radar: rank eligible Roblox games most likely to reach
// 100,000 total visits within 30 days of the snapshot.
//
// Approach: for each eligible game (visits < 25,000) estimate its daily
// visit rate from a spike-robust median of recent days, estimate its daily
// growth from the slope of log(daily visits) over the last week (weighted
// by how consistent that trend is), project 30 days out, and adjust by
// staying-power signals (favorites share, session length). A game is
// picked only when its projected 30-day visits reach the visits it still
// needs. Platform-wide drift detects no-breakout weeks, where the empty
// list is the right answer. Single-day spikes that are already fading are
// penalised so they do not crowd out steady growers.
//
// Node 22, stdlib only, deterministic. Reads every *.in file in
// MAKEFUN_INPUT_DIR (default /input) and writes the matching *.out file
// to MAKEFUN_OUTPUT_DIR (default /output).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const TARGET = 100_000;
const ELIGIBLE_MAX = 25_000;
const MAX_PICKS = 10;
const HORIZON_DAYS = 30;
// A week whose platform-wide daily visits drift below this is treated as
// a no-breakout week: any pick scores 0 there, the empty list scores 1.
const DRIFT_GATE = 1.07;
// A game is picked only when its projected 30-day visits cover the gap.
const PICK_THRESHOLD = 1.0;
// Daily growth is capped: the simulation's growers rarely sustain more.
const GROWTH_CAP = 0.15;
// New launches (under a week of history) are noisy and often crash after
// a strong first days, so their scores are down-weighted hard.
const NEW_LAUNCH_WEIGHT = 0.15;

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Slope and R^2 of log(daily) against day over the last `n` days.
// Returns [slope, r2]; slope <= 0 means flat or shrinking.
function logSlope(daily: number[], n: number): [number, number] {
  const recent = daily.slice(-n);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < recent.length; i++) {
    if (recent[i] > 0) {
      xs.push(i);
      ys.push(Math.log(recent[i]));
    }
  }
  if (xs.length < 3) return [0, 0];
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let den = 0;
  let num = 0;
  for (let i = 0; i < xs.length; i++) {
    den += (xs[i] - mx) ** 2;
    num += (xs[i] - mx) * (ys[i] - my);
  }
  if (den === 0) return [0, 0];
  const slope = num / den;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < xs.length; i++) {
    const fit = my + slope * (xs[i] - mx);
    ssTot += (ys[i] - my) ** 2;
    ssRes += (ys[i] - fit) ** 2;
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  return [slope, r2];
}

// Platform-wide drift: average daily visits over the second half of the
// window divided by the first half. Viral weeks drift up, normal weeks
// are flat, quiet weeks drift down, no-breakout weeks are slowest.
function platformDrift(games: any[]): number {
  if (games.length === 0) return 1;
  const n = games[0].daily_visits.length;
  const tot = new Array<number>(n).fill(0);
  for (const g of games) {
    const d: number[] = g.daily_visits;
    for (let i = 0; i < n; i++) tot[i] += d[i] ?? 0;
  }
  const h = Math.floor(n / 2);
  const first = tot.slice(0, h).reduce((a, b) => a + b, 0) / Math.max(h, 1);
  const second = tot.slice(h).reduce((a, b) => a + b, 0) / Math.max(n - h, 1);
  return second / Math.max(first, 1);
}

// Score one eligible game: projected 30-day visits (with quality
// multipliers) divided by the visits it still needs to reach TARGET.
function scoreGame(g: any): number {
  const visits: number = g.visits;
  const need = TARGET - visits;
  if (need <= 0) return 0;
  const d: number[] = g.daily_visits;
  const days: number = Math.max(g.days_since_release, 1);
  const k = Math.min(7, days);
  let base = median(d.slice(-k));
  let gday: number;

  if (days < 7) {
    // A new launch: only a few days of history. Credit a modest daily
    // growth when the latest day holds up against the first, else little.
    const rec = d.slice(-days);
    gday = rec.length >= 2 && rec[rec.length - 1] >= rec[0] * 0.8 ? 0.08 : 0.02;
  } else {
    const [slope, r2] = logSlope(d, 7);
    gday = Math.min(Math.max(slope, 0), GROWTH_CAP) * (0.5 + 0.5 * Math.max(r2, 0));
    // Decaying spike: a huge day in the last week, well above the recent
    // median, with the latest day already far below that peak. The spike
    // is fading, so trust neither the growth nor the inflated median.
    if (d.length >= 7) {
      const recent3 = median(d.slice(-3));
      const max7 = Math.max(...d.slice(-7));
      if (max7 > 2.5 * Math.max(recent3, 1) && d[d.length - 1] < 0.8 * max7) {
        gday = 0;
        base = recent3;
      }
    }
  }

  // Compound the daily rate forward 30 days.
  let proj = 0;
  let rate = base;
  for (let t = 0; t < HORIZON_DAYS; t++) {
    proj += rate;
    rate *= 1 + gday;
  }

  // Staying power, noisy but real: a higher share of visits that became
  // favorites and longer sessions both point to a game that keeps players.
  const fav = g.favorites / Math.max(visits, 1);
  const sess: number = g.avg_session_min;
  const quality = (1 + Math.min(fav, 0.12) * 2) * (1 + 0.15 * Math.min(sess, 25) / 25);

  let score = (proj * quality) / need;
  if (days < 7) score *= NEW_LAUNCH_WEIGHT;
  return score;
}

function rankSnapshot(snapshot: any): string[] {
  const games: any[] = snapshot.games ?? [];
  if (platformDrift(games) < DRIFT_GATE) return [];
  const scored: [string, number][] = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_MAX) continue;
    const s = scoreGame(g);
    if (s >= PICK_THRESHOLD) scored.push([String(g.id), s]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  return scored.slice(0, MAX_PICKS).map(([id]) => id);
}

mkdirSync(OUTPUT_DIR, { recursive: true });
for (const name of readdirSync(INPUT_DIR)) {
  if (!name.endsWith('.in')) continue;
  const snap = JSON.parse(readFileSync(join(INPUT_DIR, name), 'utf8'));
  const ranked = rankSnapshot(snap);
  writeFileSync(join(OUTPUT_DIR, `${name.slice(0, -3)}.out`), JSON.stringify({ ranked }) + '\n');
}

