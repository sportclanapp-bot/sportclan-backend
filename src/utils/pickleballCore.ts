/**
 * BUILD 3.58 · pickleball SIDE-OUT scoring — ONE rule for the app and the server.
 *
 * This file is byte-identical in both repos:
 *   app     src/scoring/pickleballCore.ts
 *   server  src/utils/pickleballCore.ts
 * Edit both, or neither.
 *
 * Only the serving side scores. A rally the receivers win is a fault on the
 * server: in singles the serve passes straight over (a side out); in doubles
 * the partner serves next (server 2), and only after both have served does it
 * pass over. A doubles game opens with one server only — the call is "0-0-2".
 * The side that served first in one game receives first in the next.
 * The scorer's "swap server" corrects who is serving (a mis-tap, a missed
 * fault); it changes the serving side and leaves the server number.
 *
 * The events are the rallies (`score` with kind 'rally', team_side = the side
 * that WON the rally) and swaps (`serve_swap`), in order. Nothing after the
 * deciding game counts.
 */

export type PbSide = 'A' | 'B';

export interface SideOutOpts {
  target: number;
  winBy2: boolean;
  /** Games in the match (best of). */
  maxGames: number;
  doubles: boolean;
  /** Stage 10 · TT5: every game is played; the match goes to more games won. */
  allGames?: boolean;
  /** Stage 11 · PB9: a timed match — level at time: the next point wins, or it ends level. */
  timedLevel?: 'next_point' | 'draw';
}

export interface SideOutState {
  /** Points in the game in play. */
  cur: { A: number; B: number };
  /** Each finished game's score. */
  games: Array<{ A: number; B: number }>;
  won: { A: number; B: number };
  /** 1-based game in play (stays on the deciding game once decided). */
  game: number;
  server: PbSide;
  /** Doubles: 1 or 2. Singles: always 1. */
  serverNum: 1 | 2;
  winner: PbSide | null;
  /** Stage 11 · PB9: time has been called. */
  buzzer?: boolean;
  /** Stage 11 · PB9: the match ended level at time (no winner). */
  level?: boolean;
  /** N-SPP1-PKB-2 (launch test plan): rallies played in the game in play (a side out is one). */
  rallies?: number;
  /**
   * F-PB-2 (pickleball session, 5 Dec 2026; USA Pickleball 2026 Rule 21.F.2: the sides change initial
   * service for the next game): the side that served first in the game in play. A SWAP SERVER before
   * the game's first rally changes it (the toss went the other way); the next game opens with the other
   * side. Absent on an older state = A in odd games, B in even ones (as before).
   */
  first?: PbSide;
  /** PB-5 A (pickleball session, 5 Dec 2026): standard time-outs each side has taken in the game in play (USAP 21.A). */
  to?: { A: number; B: number };
  /** N-SPP1-PKB-1: who won the last point of the game in play. */
  lastPoint?: PbSide | null;
}

const other = (s: PbSide): PbSide => (s === 'A' ? 'B' : 'A');

/**
 * PB-5 A (pickleball session, 5 Dec 2026) · USA Pickleball 2026 Rule 21.A: "Two standard time-outs are
 * allowed per singles player or doubles team for each 11-point and 15-point game and three time-outs for a
 * 21-point game"; 21.A.5: one minute each. A game to another number: three from 21 up, else two.
 */
export function pbTimeoutsPerGame(target: number): number {
  return target >= 21 ? 3 : 2;
}
export const PB_TIMEOUT_SECONDS = 60;

/** Who serves first in game n: A, then alternating game by game. */
function firstServer(game: number): PbSide {
  return game % 2 === 1 ? 'A' : 'B';
}

export function sideOutStart(opts: SideOutOpts): SideOutState {
  return {
    cur: { A: 0, B: 0 },
    games: [],
    won: { A: 0, B: 0 },
    game: 1,
    server: firstServer(1),
    serverNum: opts.doubles ? 2 : 1, // "0-0-2": the first side has one server
    winner: null,
  };
}

function gameWon(a: number, b: number, opts: SideOutOpts): PbSide | null {
  const lead = opts.winBy2 ? 2 : 1;
  if (a >= opts.target && a - b >= lead) return 'A';
  if (b >= opts.target && b - a >= lead) return 'B';
  return null;
}

/** One rally, won by `winner`. */
/** A point to `side` (the game, and the match, may end on it). */
function addPoint(s: SideOutState, side: PbSide, opts: SideOutOpts): SideOutState {
  const cur = { ...s.cur, [side]: s.cur[side] + 1 };
  const w = gameWon(cur.A, cur.B, opts);
  if (!w) return { ...s, cur, lastPoint: side };
  const games = [...s.games, cur];
  const won = { ...s.won, [w]: s.won[w] + 1 };
  const need = Math.floor(opts.maxGames / 2) + 1;
  if (opts.allGames ? won.A + won.B >= opts.maxGames : won[w] >= need) return { ...s, cur: { A: 0, B: 0 }, games, won, winner: won.A > won.B ? 'A' : 'B' };
  const game = s.game + 1;
  const first = other(s.first ?? firstServer(s.game)); // F-PB-2: Rule 21.F.2
  return { cur: { A: 0, B: 0 }, games, won, game, server: first, first, serverNum: opts.doubles ? 2 : 1, winner: null };
}

export function sideOutRally(s: SideOutState, winner: PbSide, opts: SideOutOpts): SideOutState {
  if (s.winner || s.level) return s;
  const played = { ...s, rallies: (s.rallies ?? 0) + 1 }; // N-SPP1-PKB-2: play has restarted
  if (winner === s.server) return afterTime(addPoint(played, winner, opts));
  // A fault on the serving side.
  if (opts.doubles && s.serverNum === 1) return { ...played, serverNum: 2 };
  return { ...played, server: other(s.server), serverNum: 1 };
}

/**
 * Stage 9 · T9 · a penalty point (a technical foul): a point to `side` whoever
 * is serving; the serve doesn't change.
 */
export function sideOutPenalty(s: SideOutState, side: PbSide, opts: SideOutOpts): SideOutState {
  if (s.winner || s.level) return s;
  return afterTime(addPoint(s, side, opts));
}

/** Stage 11 · PB9: who's ahead at the buzzer — on games won, then on points in the game in play. */
function leaderAtTime(s: SideOutState): PbSide | null {
  if (s.won.A !== s.won.B) return s.won.A > s.won.B ? 'A' : 'B';
  if (s.cur.A !== s.cur.B) return s.cur.A > s.cur.B ? 'A' : 'B';
  return null;
}
/** The match ends at time: the game in play is recorded, and counts for its leader when games were level. */
function endAtTime(s: SideOutState, winner: PbSide | null): SideOutState {
  const played = s.cur.A + s.cur.B > 0;
  const level = s.won.A === s.won.B;
  const games = played ? [...s.games, { ...s.cur }] : s.games;
  const won = played && level && winner ? { ...s.won, [winner]: s.won[winner] + 1 } : s.won;
  return { ...s, cur: played ? { A: 0, B: 0 } : s.cur, games, won, winner, buzzer: true, ...(winner ? {} : { level: true }) };
}
/** Stage 11 · PB9 · time called at the buzzer: the side ahead wins; level, the next point (or it ends level). */
export function sideOutCallTime(s: SideOutState, opts: SideOutOpts): SideOutState {
  if (s.winner || s.level || s.buzzer) return s;
  const lead = leaderAtTime(s);
  if (lead) return endAtTime(s, lead);
  if (opts.timedLevel === 'draw') return endAtTime(s, null);
  return { ...s, buzzer: true };
}
/** After a point once time is called (level then): the side now ahead wins. */
function afterTime(s: SideOutState): SideOutState {
  if (!s.buzzer || s.winner) return s;
  const lead = leaderAtTime(s);
  return lead ? endAtTime(s, lead) : s;
}

/**
 * Stage 11 · PB6 · a technical foul (USA Pickleball 22): a point off the
 * offender's score in the game; the serve doesn't change. (At 0 the app sends
 * a penalty point to the opponent instead.)
 */
export function sideOutPointOff(s: SideOutState, offender: PbSide): SideOutState {
  if (s.winner || s.cur[offender] <= 0) return s;
  return { ...s, cur: { ...s.cur, [offender]: s.cur[offender] - 1 } };
}

/** Stage 11 · PB6 · the game in play forfeited by `offender`: the opponent takes it, recorded at the target to 0 (11-0). */
export function sideOutForfeitGame(s: SideOutState, offender: PbSide, opts: SideOutOpts): SideOutState {
  if (s.winner || s.level) return s;
  const to = other(offender);
  return addPoint({ ...s, cur: { [to]: Math.max(opts.target, 0) - 1, [offender]: 0 } as { A: number; B: number } }, to, { ...opts, winBy2: false });
}

/** PB-5 A: a standard time-out for `side` — counted against its game's allowance; one past it (a stale phone, a replay) counts nothing. */
export function sideOutTimeout(s: SideOutState, side: PbSide, opts: SideOutOpts): SideOutState {
  if (s.winner || s.level) return s;
  const to = s.to ?? { A: 0, B: 0 };
  if (to[side] >= pbTimeoutsPerGame(opts.target)) return s;
  return { ...s, to: { ...to, [side]: to[side] + 1 } };
}

/** The scorer's correction: the other side is serving. */
export function sideOutSwap(s: SideOutState): SideOutState {
  if (s.winner) return s;
  // F-PB-2: before the game's first rally the swap says who serves first in this game (the next game opens with the other side).
  return { ...s, server: other(s.server), ...(s.rallies ? {} : { first: other(s.server) }) };
}

/** Replay a match's events. */
export function sideOutReplay(
  events: ReadonlyArray<{ event_type: string; payload?: unknown }>,
  opts: SideOutOpts,
): SideOutState {
  let s = sideOutStart(opts);
  for (const e of events) {
    const p = (e.payload ?? {}) as { team_side?: unknown; kind?: unknown };
    if (e.event_type === 'serve_swap') s = sideOutSwap(s);
    else if (e.event_type === 'timeout') s = sideOutTimeout(s, p.team_side === 'B' ? 'B' : 'A', opts); // PB-5 A
    else if (e.event_type === 'note' && p.kind === 'point_off') s = afterTime(sideOutPointOff(s, p.team_side === 'B' ? 'B' : 'A')); // Stage 11 · PB6 (N-R7-S51: after time, the side now ahead wins)
    else if (e.event_type === 'note' && p.kind === 'game_forfeit') s = afterTime(sideOutForfeitGame(s, p.team_side === 'B' ? 'B' : 'A', opts));
    else if (e.event_type === 'note' && p.kind === 'buzzer') s = sideOutCallTime(s, opts); // Stage 11 · PB9
    else if (e.event_type === 'score' && p.kind === 'penalty') s = sideOutPenalty(s, p.team_side === 'B' ? 'B' : 'A', opts); // Stage 9 · T9
    else if (e.event_type === 'score') s = sideOutRally(s, p.team_side === 'B' ? 'B' : 'A', opts);
  }
  return s;
}

/** The umpire's call: server's score, receiver's score, and (doubles) the server number — "4-2-1". */
export function sideOutCall(s: SideOutState, doubles: boolean): string {
  const mine = s.cur[s.server];
  const theirs = s.cur[other(s.server)];
  return doubles ? `${mine}-${theirs}-${s.serverNum}` : `${mine}-${theirs}`;
}

/** AD-58 (pickleball audit R1-1, 6 Dec 2026): the numbers a recorded game needs. */
export interface PbGameRules {
  target: number;
  winBy2: boolean;
  /** Games in the match (best of). */
  maxGames: number;
  /** Every game is played. */
  allGames?: boolean;
}

/** AD-58: games each side won among recorded games. */
function gamesWonIn(g: { A: number[]; B: number[] }, side: PbSide): number {
  const mine = g[side];
  const theirs = g[other(side)];
  return mine.filter((v, i) => v > (theirs[i] ?? 0)).length;
}

/**
 * AD-58 (pickleball audit R1-1, 6 Dec 2026) · USA Pickleball 2026 Rule 23.A.4, a retirement: the games
 * completed are kept; in the game in progress the retiring side keeps its actual score and the opponent
 * is awarded a winning score (the target, or 2 clear of the retiring side when games are won by 2);
 * games not played are reported target-0 (11-0) when needed — enough for the opponent to win the
 * match, or every game left when every game is played. `inPlay` is the game in progress (0-0 between
 * games: recorded as target-0 too).
 */
export function pbRetirementGames(
  games: { A: ReadonlyArray<number>; B: ReadonlyArray<number> },
  inPlay: { A: number; B: number },
  retiring: PbSide,
  r: PbGameRules,
): { A: number[]; B: number[] } {
  const n = Math.min(games.A.length, games.B.length);
  const g = { A: games.A.slice(0, n), B: games.B.slice(0, n) };
  const winner = other(retiring);
  const need = Math.floor(r.maxGames / 2) + 1;
  const more = () => (r.allGames ? g.A.length < r.maxGames : gamesWonIn(g, winner) < need);
  if (!more()) return g;
  const lost = Math.max(0, inPlay[retiring]);
  g[retiring].push(lost);
  g[winner].push(Math.max(r.target, lost + (r.winBy2 ? 2 : 1)));
  while (more()) {
    g[winner].push(r.target);
    g[retiring].push(0);
  }
  return g;
}

/**
 * AD-58 · USA Pickleball 2026 Rule 22.K, a match forfeit (the conduct ladder's last step, a default):
 * all the forfeiting side's game scores are reported as zero — every game the opponent needs at the
 * target to 0 (11-0, 11-0 in a best of 3; every game when every game is played). Games played in this
 * match are not kept (only matches completed before it are).
 */
export function pbForfeitGames(forfeiting: PbSide, r: PbGameRules): { A: number[]; B: number[] } {
  const n = r.allGames ? r.maxGames : Math.floor(r.maxGames / 2) + 1;
  const win = Array.from({ length: n }, () => r.target);
  const nil = Array.from({ length: n }, () => 0);
  return forfeiting === 'A' ? { A: nil, B: win } : { A: win, B: nil };
}
