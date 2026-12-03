/**
 * BD-12 (Dipak, 3 Dec 2026: A) · the badminton "BWF" preset follows BWF GCR 16.2 exactly:
 * two level on matches won → the match between them (16.2.2); three or more → games difference
 * (16.2.3), two left → their match (16.2.3.1); still three or more → points difference (16.2.4),
 * two left → their match (16.2.4.1); still three or more → lots (16.2.4.2). Head-to-head is never
 * used among three or more (the old preset put it first for any number level).
 */
import { rankTeams, rankTeamsDetailed } from '../utils/standings';
import { tiebreakPresetsFor, tiebreaksFor, tiebreakLabel, tiebreakRefusal, storedTiebreaks } from '../utils/tournamentSettings';
import { changeText } from '../utils/tournamentChanges';

/** A finished match: `games` are [a, b] points per game, in order. */
const m = (a: string, b: string, games: Array<[number, number]>) => {
  const as = games.map((g) => g[0]); const bs = games.map((g) => g[1]);
  const ga = games.filter((g) => g[0] > g[1]).length; const gb = games.length - ga;
  return { team_a_id: a, team_b_id: b, winner_team_id: ga > gb ? a : b, status: 'completed', score_summary: { A: { score: ga, sets: as }, B: { score: gb, sets: bs } } };
};
const W21: Array<[number, number]> = [[21, 19], [19, 21], [21, 19]]; // a 2–1 win, +2 points
const W20: Array<[number, number]> = [[21, 10], [21, 10]];          // a 2–0 win
const IDS = ['A', 'B', 'C', 'D', 'E'];
const BWF = () => tiebreakPresetsFor('badminton').find((p) => p.key === 'bwf')!.order;

// Five players; A, B, C on two wins each. Among them A beat B and C, B beat C (no circle):
// the old head-to-head-first order put A, B, C whatever the games said.
const field = (games: Record<string, Array<[number, number]>>) => [
  m('A', 'B', games.AB ?? W21), m('A', 'C', games.AC ?? W21), m('B', 'C', games.BC ?? W21),
  m('D', 'A', games.DA ?? W21), m('E', 'A', games.EA ?? W21),
  m('B', 'E', games.BE ?? W21), m('D', 'B', games.DB ?? W21),
  m('C', 'D', games.CD ?? W21), m('C', 'E', games.CE ?? W21),
  m('D', 'E', W21),
];

test('the preset: two level → their match; three or more → games, then points', () => {
  expect(tiebreakPresetsFor('badminton').find((p) => p.key === 'bwf')).toEqual({ key: 'bwf', label: 'BWF (two level: their match; three or more: games, points)', order: ['h2h_two', 'score_diff', 'points_diff'] });
  expect(tiebreakPresetsFor('badminton', true).find((p) => p.key === 'bwf_team')!.order).toEqual(['h2h_two', 'score_diff', 'games_diff', 'points_diff']);
});

test('16.2.3: three level → games difference decides, not the matches between them', () => {
  // A: wins 2–1, 2–1, losses 0–2, 0–2 → −2. B: lost A 1–2, beat C 2–1, beat E 2–0, lost D 0–2 → 0. C: lost A, B 1–2, beat D, E 2–0 → +2.
  const ms = field({ DA: W20, EA: W20, BE: W20, DB: W20, CD: W20, CE: W20 });
  expect(rankTeams(IDS, ms as never, BWF()).filter((id) => 'ABC'.includes(id))).toEqual(['C', 'B', 'A']);
  // The old order (head-to-head first for any number level) reads A, B, C.
  expect(rankTeams(IDS, ms as never, ['head_to_head', 'score_diff', 'points_diff']).filter((id) => 'ABC'.includes(id))).toEqual(['A', 'B', 'C']);
});

test('16.2.3.1: games difference leaves two level → their match, before points difference', () => {
  // Games: A 0, B 0, C +2 → C first. A beat B; B's points difference is far better (its 2–1 wins by a lot, A's losses heavy).
  const big: Array<[number, number]> = [[21, 2], [2, 21], [21, 2]];
  const ms = field({ CD: W20, CE: W20, BE: big, BC: big, DA: big, EA: big });
  const out = rankTeams(IDS, ms as never, BWF()).filter((id) => 'ABC'.includes(id));
  expect(out).toEqual(['C', 'A', 'B']);
});

test('16.2.4.2: three still level on games and points → lots, never the matches between them', () => {
  const ms = field({}); // every match 2–1 by 21–19, 19–21, 21–19: A, B, C level on games (0) and points (0)
  const r = rankTeamsDetailed(IDS, ms as never, BWF());
  expect(r.level).toContainEqual(expect.arrayContaining(['A', 'B', 'C']));
  expect(r.level.find((cl) => cl.includes('A'))!.length).toBe(3);
  // A draw of lots recorded by the organiser places them.
  expect(rankTeams(IDS, ms as never, BWF(), undefined, { lots: ['C', 'A', 'B'] }).filter((id) => 'ABC'.includes(id))).toEqual(['C', 'A', 'B']);
});

test('16.2.2: two level on matches → their match, whatever the games and points say', () => {
  // A and B on two wins; A beat B 2–1 narrowly and lost to D 0–2 heavily; B's wins are 2–0 by a lot.
  const heavy: Array<[number, number]> = [[21, 3], [21, 3]];
  const ms = [m('A', 'B', W21), m('A', 'C', W21), m('B', 'C', heavy), m('B', 'D', heavy), m('C', 'D', W21), m('D', 'A', heavy)];
  expect(rankTeams(['A', 'B', 'C', 'D'], ms as never, BWF()).slice(0, 2)).toEqual(['A', 'B']);
});

test('the step: badminton only, named, checked and stored', () => {
  expect(tiebreaksFor('badminton')).toContain('h2h_two');
  expect(tiebreaksFor('football')).not.toContain('h2h_two');
  expect(tiebreakLabel('badminton', 'h2h_two')).toBe('Head-to-head (when two are level)');
  expect(tiebreakRefusal('badminton', ['h2h_two', 'score_diff'])).toBeNull();
  expect(tiebreakRefusal('football', ['h2h_two'])!.error).toBe('Head-to-head (when two are level) isn’t a tie-break for this sport.');
  expect(storedTiebreaks(['head_to_head_two', 'h2h_if_two'])).toEqual(['h2h_two', 'h2h_two']);
});

// ── BD-12 review (should-fix 3): the engine against an independent model of GCR 16.2 / 16.3, over many seeded random
// round robins — 4 to 6 players (or teams), some matches not played, game scores with deuce. The model is written from
// the regulation text with a step index (never restarting from the top), so it shares no code or shape with the engine:
// two level → their match (16.2.2 / .3.1 / .4.1; not played → the next step); three or more → each difference in turn
// (16.2.3 / 16.2.4; a part of two goes to their match, three or more to the next difference); still level → lots.
type Mx = ReturnType<typeof m>;
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function game(r: () => number, aWins: boolean): [number, number] {
  const lose = r() < 0.8 ? Math.floor(r() * 20) : 20 + Math.floor(r() * 8); const win = lose >= 20 ? lose + 2 : 21;
  return aWins ? [win, lose] : [lose, win];
}
/** A random round robin; `team` = each fixture a tie of 5 rubbers (score = rubbers won, sets = every rubber's games). */
function league(seed: number, n: number, team: boolean): Mx[] {
  const r = rng(seed); const ids = IDS.concat(['F']).slice(0, n); const out: Mx[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (r() < 0.2) continue; // not played (yet)
    const aWins = r() < 0.5;
    if (!team) {
      const third = r() < 0.4; const gs = third ? [game(r, aWins), game(r, !aWins), game(r, aWins)] : [game(r, aWins), game(r, aWins)];
      out.push(m(ids[i]!, ids[j]!, gs));
    } else {
      const rubA = aWins ? 3 : Math.floor(r() * 3); const rubB = aWins ? Math.floor(r() * 3) : 3; const sets: Array<[number, number]> = [];
      for (let k = 0; k < rubA + rubB; k++) { const aR = k < rubA; sets.push(game(r, aR), game(r, aR)); }
      out.push({ team_a_id: ids[i]!, team_b_id: ids[j]!, winner_team_id: aWins ? ids[i]! : ids[j]!, status: 'completed', score_summary: { A: { score: rubA, sets: sets.map((g) => g[0]) }, B: { score: rubB, sets: sets.map((g) => g[1]) } } });
    }
  }
  return out;
}
/** What the model met on the way, so the test knows the run reached each rule. */
const seen = { threeLevel: 0, pairByMatchAfterDiff: 0, pairNeverMet: 0, lastDiffUsed: 0, lots: 0 };
function gcrModel(ids: string[], ms: Mx[], team: boolean): string[][] {
  const st = new Map(ids.map((id) => [id, { w: 0, sd: 0, gd: 0, pd: 0 }]));
  for (const x of ms) {
    const A = x.score_summary.A, B = x.score_summary.B; const a = st.get(x.team_a_id)!, b = st.get(x.team_b_id)!;
    (x.winner_team_id === x.team_a_id ? a : b).w++;
    a.sd += A.score - B.score; b.sd += B.score - A.score;
    const ga = A.sets.filter((v, i) => v > B.sets[i]!).length, gb = B.sets.filter((v, i) => v > A.sets[i]!).length;
    a.gd += ga - gb; b.gd += gb - ga;
    const pa = A.sets.reduce((s, v) => s + v, 0), pb = B.sets.reduce((s, v) => s + v, 0);
    a.pd += pa - pb; b.pd += pb - pa;
  }
  const diffs: Array<(id: string) => number> = team ? [(id) => st.get(id)!.sd, (id) => st.get(id)!.gd, (id) => st.get(id)!.pd] : [(id) => st.get(id)!.gd, (id) => st.get(id)!.pd];
  const split = (list: string[], f: (id: string) => number) => [...new Set(list.map(f))].sort((x, y) => y - x).map((v) => list.filter((id) => f(id) === v));
  const theirMatch = (p: string, q: string) => ms.find((x) => (x.team_a_id === p && x.team_b_id === q) || (x.team_a_id === q && x.team_b_id === p))?.winner_team_id ?? null;
  const tied = (list: string[], from: number): string[][] => {
    if (list.length <= 1) return [list];
    if (list.length === 2) {
      const w = theirMatch(list[0]!, list[1]!);
      if (w) { if (from > 0) seen.pairByMatchAfterDiff++; return [[w], list.filter((id) => id !== w)]; }
      seen.pairNeverMet++;
    }
    for (let i = from; i < diffs.length; i++) {
      const parts = split(list, diffs[i]!);
      if (parts.length > 1) { if (i === diffs.length - 1) seen.lastDiffUsed++; return parts.flatMap((p) => tied(p, i + 1)); }
    }
    seen.lots++;
    return [list]; // lots
  };
  const byWins = split(ids, (id) => st.get(id)!.w);
  seen.threeLevel += byWins.filter((g) => g.length >= 3).length;
  return byWins.flatMap((g) => tied(g, 0));
}

test.each([[false, 'bwf'], [true, 'bwf_team']] as const)('GCR 16.2 / 16.3 over 400 random round robins (team ties: %s)', (team, key) => {
  const order = tiebreakPresetsFor('badminton', true).find((p) => p.key === key)!.order;
  for (const k of Object.keys(seen) as Array<keyof typeof seen>) seen[k] = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const n = 4 + (seed % 3); const ids = IDS.concat(['F']).slice(0, n); const ms = league(seed * 7919, n, team);
    const exp = gcrModel(ids, ms, team);
    const got = rankTeamsDetailed(ids, ms as never, order);
    let pos = 0;
    for (const g of exp) { expect([seed, got.order.slice(pos, pos + g.length).sort()]).toEqual([seed, g.slice().sort()]); pos += g.length; }
    expect([seed, got.level.map((c) => c.slice().sort()).sort()]).toEqual([seed, exp.filter((g) => g.length > 1).map((g) => g.slice().sort()).sort()]);
  }
  // the run reached every rule: three or more level; a pair left by a difference, then their match (16.2.3.1 / .4.1);
  // two level who never met; the last difference deciding; lots (seen 3 Dec 2026: bwf 171 / 52 / 131 / 61 / 1, bwf_team 168 / 45 / 127 / 41 / 0)
  expect(seen.threeLevel).toBeGreaterThan(100);
  expect(seen.pairByMatchAfterDiff).toBeGreaterThan(20);
  expect(seen.pairNeverMet).toBeGreaterThan(0);
  expect(seen.lastDiffUsed).toBeGreaterThan(0);
  if (!team) expect(seen.lots).toBeGreaterThan(0); // three differences all level is too rare at random for ties (the 16.2.4.2 test above pins lots)
});

test('BD-12 review: the History words a tie-break change in the sport’s words, never as codes', () => {
  const row = { kind: 'settings_changed', reason: null, before: null, closed_at: null, outcome: null, match_id: null,
    after: { changes: [{ key: 'tiebreaker_rules', before: ['head_to_head', 'score_diff', 'points_diff'], after: ['h2h_two', 'score_diff', 'points_diff'] }] } };
  expect(changeText(row as never, { match: () => null, team: () => 'X', sport: 'badminton' }))
    .toBe('Settings changed: tie-breaks Head-to-head, Game difference, Points difference → Head-to-head (when two are level), Game difference, Points difference');
  const fb = { ...row, after: { changes: [{ key: 'tiebreaker_rules', before: [], after: ['score_diff'] }] } };
  expect(changeText(fb as never, { match: () => null, team: () => 'X', sport: 'football' })).toBe('Settings changed: tie-breaks the standard → Goal difference');
});
