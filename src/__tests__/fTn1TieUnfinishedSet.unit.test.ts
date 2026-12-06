/**
 * F-TN-1 (tennis Phase 2 server kit, 5 Dec 2026): a tennis rubber that ends inside a set — a player retires (the
 * 'retire' note, N-R7-S108) or time is called on a timed rubber — keeps that set's games, as a tennis match does
 * (N-R7-S11: the games of a set left unfinished were played; the table, the profile and the Games board count them).
 * Inside a tie they were dropped: the rubber's units (and so a "most games" tie's score, and the games a tie adds)
 * counted only its completed sets.
 */
import { rollupTieSpec } from '../controllers/scoring.controller';
import { type TieSpec } from '../utils/tieCore';
import { standardRules } from '../utils/matchRules';

const side = (p: any) => (p?.team_side === 'B' ? 'B' : 'A') as 'A' | 'B';
const pt = (s: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: s } });
/** Games won 4–0 by each side in turn ('A', 'B', …): 4 points each. */
const games = (...ws: Array<'A' | 'B'>) => ws.flatMap((w) => [pt(w), pt(w), pt(w), pt(w)]);
const set60 = (w: 'A' | 'B') => games(w, w, w, w, w, w);
const retire = (s: 'A' | 'B') => ({ event_type: 'note', payload: { kind: 'retire', team_side: s } });
const buzzer = { event_type: 'note', payload: { kind: 'buzzer' } };
const S = (key: string, label: string) => ({ key, label, players: 1 as const });
const D = (key: string, label: string) => ({ key, label, players: 2 as const });
const FOUR: TieSpec = { rubbers: [S('MS', 'Men’s singles'), S('WS', 'Women’s singles'), D('MD', 'Men’s doubles'), D('XD', 'Mixed doubles')], win: 'games' };
const rules = { ...standardRules('tennis'), bestOf: 3, tie: FOUR };

test('a retirement inside a set: the rubber goes to the other side and its unfinished set’s games count (1–4)', () => {
  // MS: A 6–0 6–0. WS: B leads 4–1 in set 1, then A’s player retires.
  const t = rollupTieSpec('tennis', rules, FOUR, [...set60('A'), ...set60('A'), ...games('B', 'A', 'B', 'B', 'B'), retire('A')], side);
  expect(t.results.map((r) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['MS', 'A', 12, 0], ['WS', 'B', 1, 4]]);
  expect([t.tie.unitsA, t.tie.unitsB]).toEqual([13, 4]);
});

test('a retirement after a completed set: that set and the unfinished one both count (6–3, 2–4 → 8–7)', () => {
  const set63 = games('A', 'B', 'A', 'B', 'A', 'B', 'A', 'A', 'A');
  const t = rollupTieSpec('tennis', rules, FOUR, [...set63, ...games('B', 'A', 'B', 'A', 'B', 'B'), retire('A')], side);
  expect(t.results.map((r) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['MS', 'B', 8, 7]]);
});

test('a "most games" tie counts the unfinished set’s games — here they decide it: A 27 – B 24 (without them 22–24, B)', () => {
  // MS A 6–0 6–0; WS B 6–0 6–0; MD B 6–0 6–4; XD: A 6–0, 5–0, then B retires → rubbers 2–2, games A 12 + 4 + 11 = 27, B 24
  const md = [...set60('B'), ...games('B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'B')];
  const t = rollupTieSpec('tennis', rules, FOUR, [...set60('A'), ...set60('A'), ...set60('B'), ...set60('B'), ...md, ...set60('A'), ...games('A', 'A', 'A', 'A', 'A'), retire('B')], side);
  expect(t.results.map((r) => [r.key, r.unitsA, r.unitsB])).toEqual([['MS', 12, 0], ['WS', 0, 12], ['MD', 4, 12], ['XD', 11, 0]]);
  expect([t.scoreA, t.scoreB, t.tie.decided]).toEqual([27, 24, 'A']);
});

test('time called inside a set of a timed rubber: the leader wins it and the set’s games count (3–2)', () => {
  const timed = { ...rules, timeLimitMinutes: 60 };
  const t = rollupTieSpec('tennis', timed, FOUR, [...games('A', 'B', 'A', 'B', 'A'), buzzer], side);
  expect(t.results.map((r) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['MS', 'A', 3, 2]]);
});

test('a rubber played to its end is unchanged: its sets’ games only (6–4, 7–6 → 13–10)', () => {
  const set64 = games('A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'A');
  const set76 = [...games('A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'B'), ...Array.from({ length: 7 }, () => pt('A'))];
  const t = rollupTieSpec('tennis', rules, FOUR, [...set64, ...set76], side);
  expect(t.results.map((r) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['MS', 'A', 13, 10]]);
});

test('a badminton rubber retired inside a game: its game in play counts in points, never as tennis games (QUEUE 4b, AD-56)', () => {
  const spec: TieSpec = { rubbers: [S('S1', 'Singles 1'), S('S2', 'Singles 2'), S('S3', 'Singles 3')], win: 'games' };
  const br = { ...standardRules('badminton'), bestOf: 3, tie: spec };
  const ten = (s: 'A' | 'B', n: number) => Array.from({ length: n }, () => pt(s));
  const t = rollupTieSpec('badminton', br, spec, [...ten('A', 21), ...ten('B', 13), ...ten('A', 10), retire('A')], side);
  // S1 15–0, 15–13; S2 retired at 1–0 inside game 1. Before QUEUE 4b (AD-56, Dipak 6 Dec 2026) the 1–0 was dropped (0–0).
  expect(t.results.map((r) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['S1', 'A', 30, 13], ['S2', 'B', 1, 0]]);
});
