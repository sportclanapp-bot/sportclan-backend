/**
 * AD-58 (pickleball audit round 1, R1-1, 6 Dec 2026): a pickleball retirement and a conduct match forfeit (default)
 * are recorded the USA Pickleball 2026 way.
 *  - Rule 23.A.4 (retirement): games completed are kept; the game in progress records the retiring side's actual
 *    score and awards the opponent a winning score; games not played are reported 11–0 (15–0, 21–0) when needed.
 *  - Rule 22.K (match forfeit): all the forfeiting side's game scores are reported as zero (11–0, 11–0 in a best of 3;
 *    11–0, 11–0, 11–0 in a best of 5; 15–0 / 21–0 in a one-game match).
 * Before: the games as played, the game in play left unfinished ("11–7, 3–5 (unfinished)"; a default at 3–0 in
 * game 1 stored no games and 3 points to A).
 */
import { pbForfeitGames, pbRetirementGames } from '../utils/pickleballCore';
import { withPickleballRulebookGames } from '../utils/walkoverScore';
import { rollupTieSpec } from '../controllers/scoring.controller';
import { computeStats, rallyPointsOf, gamesWonOf, type GMatch } from '../utils/standings';
import { standardRules } from '../utils/matchRules';
import { type TieSpec } from '../utils/tieCore';

const BO3 = { target: 11, winBy2: true, maxGames: 3 };
const PB = { ...standardRules('pickleball'), target: 11, bestOf: 3, winBy2: true } as any;

describe('23.A.4 · pbRetirementGames', () => {
  test('PB-133 shape: 11–7, then A retires at 3–5 → 11–7, 3–11, 0–11 (B wins 2–1)', () => {
    expect(pbRetirementGames({ A: [11], B: [7] }, { A: 3, B: 5 }, 'A', BO3)).toEqual({ A: [11, 3, 0], B: [7, 11, 11] });
  });
  test('win by 2: the winning score is 2 clear of the retiring side (10–10 → 10–12; 12–11 → 12–14)', () => {
    expect(pbRetirementGames({ A: [], B: [] }, { A: 10, B: 10 }, 'B', BO3)).toEqual({ A: [12, 11], B: [10, 0] });
    expect(pbRetirementGames({ A: [], B: [] }, { A: 12, B: 11 }, 'A', BO3)).toEqual({ A: [12, 0], B: [14, 11] });
  });
  test('golden point: the winning score is the target (10–10 → 10–11)', () => {
    expect(pbRetirementGames({ A: [], B: [] }, { A: 10, B: 10 }, 'B', { ...BO3, winBy2: false })).toEqual({ A: [11, 11], B: [10, 0] });
  });
  test('the retiring side ahead keeps its points; best of 5 gives the other side every game it needs', () => {
    expect(pbRetirementGames({ A: [], B: [] }, { A: 4, B: 2 }, 'A', { ...BO3, maxGames: 5 })).toEqual({ A: [4, 0, 0], B: [11, 11, 11] });
  });
  test('15- and 21-point games, a one-game match', () => {
    expect(pbRetirementGames({ A: [], B: [] }, { A: 6, B: 9 }, 'B', { target: 15, winBy2: true, maxGames: 1 })).toEqual({ A: [15], B: [9] });
    expect(pbRetirementGames({ A: [21], B: [5] }, { A: 0, B: 0 }, 'A', { target: 21, winBy2: true, maxGames: 3 })).toEqual({ A: [21, 0, 0], B: [5, 21, 21] });
  });
  test('every game played: each game left is recorded, the game in play first', () => {
    expect(pbRetirementGames({ A: [11], B: [4] }, { A: 2, B: 1 }, 'A', { ...BO3, allGames: true })).toEqual({ A: [11, 2, 0], B: [4, 11, 11] });
  });
  test('between games (0–0) the next game is target–0; a decided match is left as it is', () => {
    expect(pbRetirementGames({ A: [11], B: [9] }, { A: 0, B: 0 }, 'B', BO3)).toEqual({ A: [11, 11], B: [9, 0] });
    expect(pbRetirementGames({ A: [11, 11], B: [9, 3] }, { A: 0, B: 0 }, 'B', BO3)).toEqual({ A: [11, 11], B: [9, 3] });
  });
});

describe('22.K · pbForfeitGames', () => {
  test('best of 3 → 0–11, 0–11; best of 5 → three games; one game to 15 / 21; every game played → all', () => {
    expect(pbForfeitGames('A', BO3)).toEqual({ A: [0, 0], B: [11, 11] });
    expect(pbForfeitGames('B', { ...BO3, maxGames: 5 })).toEqual({ A: [11, 11, 11], B: [0, 0, 0] });
    expect(pbForfeitGames('B', { target: 15, winBy2: true, maxGames: 1 })).toEqual({ A: [15], B: [0] });
    expect(pbForfeitGames('A', { target: 21, winBy2: true, maxGames: 1 })).toEqual({ A: [0], B: [21] });
    expect(pbForfeitGames('A', { ...BO3, allGames: true })).toEqual({ A: [0, 0, 0], B: [11, 11, 11] });
  });
});

describe('withPickleballRulebookGames (completeMatch)', () => {
  const pb133 = { A: { score: 1, sets: [11], points: 3 }, B: { score: 0, sets: [7], points: 5 }, retired: { side: 'A' } };
  test('a retirement: games recorded, the game in play closed, games won follow, the played score kept', () => {
    const ss = withPickleballRulebookGames('pickleball', PB, pb133, 'B', 'retired');
    expect([ss.A.sets, ss.B.sets, ss.A.points, ss.B.points, ss.A.score, ss.B.score]).toEqual([[11, 3, 0], [7, 11, 11], 0, 0, 1, 2]);
    expect(ss.played_games).toEqual({ A: { sets: [11], points: 3 }, B: { sets: [7], points: 5 } });
    expect(ss.rulebook_games).toBe('usap_23a4');
  });
  test('PB-073 shape: a default at 3–0 in game 1 → 22.K, each game target–0 to the other side', () => {
    const at30 = { A: { score: 0, sets: [], points: 3 }, B: { score: 0, sets: [], points: 0 } };
    const aOut = withPickleballRulebookGames('pickleball', PB, at30, 'B', 'defaulted');
    expect([aOut.A.sets, aOut.B.sets, aOut.A.points, aOut.A.score, aOut.B.score, aOut.rulebook_games]).toEqual([[0, 0], [11, 11], 0, 0, 2, 'usap_22k']);
    const bOut = withPickleballRulebookGames('pickleball', PB, at30, 'A', 'defaulted');
    expect([bOut.A.sets, bOut.B.sets]).toEqual([[11, 11], [0, 0]]);
  });
  test('a default after games were played does not keep them (22.K: all their game scores zero)', () => {
    const ss = withPickleballRulebookGames('pickleball', PB, { A: { score: 1, sets: [11], points: 4 }, B: { score: 0, sets: [2], points: 6 } }, 'B', 'defaulted');
    expect([ss.A.sets, ss.B.sets, ss.A.score, ss.B.score]).toEqual([[0, 0], [11, 11], 0, 2]);
  });
  test('a score typed with the result: its unfinished last game is the game in progress', () => {
    const ss = withPickleballRulebookGames('pickleball', PB, { A: { score: 1, sets: [11, 3] }, B: { score: 1, sets: [7, 5] }, team_a_score: 1, team_b_score: 1 }, 'B', 'retired');
    expect([ss.A.sets, ss.B.sets, ss.team_a_score, ss.team_b_score]).toEqual([[11, 3, 0], [7, 11, 11], 1, 2]);
  });
  test('the same summary in gives the same out (a correction re-completes it)', () => {
    const once = withPickleballRulebookGames('pickleball', PB, pb133, 'B', 'retired');
    const twice = withPickleballRulebookGames('pickleball', PB, once, 'B', 'retired');
    expect([twice.A.sets, twice.B.sets, twice.played_games]).toEqual([once.A.sets, once.B.sets, once.played_games]);
  });
  test('golden point, best of 5, a game to 15 come from the match rules', () => {
    const g = withPickleballRulebookGames('pickleball', { ...PB, winBy2: false }, { A: { sets: [], points: 10 }, B: { sets: [], points: 10 } }, 'A', 'retired');
    expect([g.A.sets, g.B.sets]).toEqual([[11, 11], [10, 0]]);
    const five = withPickleballRulebookGames('pickleball', { ...PB, bestOf: 5 }, { A: { sets: [], points: 0 }, B: { sets: [], points: 0 } }, 'A', 'defaulted');
    expect(five.A.sets).toEqual([11, 11, 11]);
    const fifteen = withPickleballRulebookGames('pickleball', { ...PB, target: 15, bestOf: 1 }, { A: { sets: [], points: 2 }, B: { sets: [], points: 0 } }, 'B', 'retired');
    expect([fifteen.A.sets, fifteen.B.sets]).toEqual([[2], [15]]);
  });
  test('other sports and a pickleball team tie are left alone', () => {
    expect(withPickleballRulebookGames('badminton', standardRules('badminton'), pb133, 'B', 'retired')).toBe(pb133);
    expect(withPickleballRulebookGames('tennis', standardRules('tennis'), pb133, 'B', 'defaulted')).toBe(pb133);
    const tie = { ...pb133, tie: { win: 'matches' } };
    expect(withPickleballRulebookGames('pickleball', PB, tie, 'B', 'retired')).toBe(tie);
  });
  test('the table reads the recorded games: points 25–29, games 1–2 (it was 14–12 points, 1–0 games)', () => {
    const ss = withPickleballRulebookGames('pickleball', PB, pb133, 'B', 'retired');
    const m = { id: 'm1', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'b', status: 'completed', result_type: 'retired', score_summary: ss } as unknown as GMatch;
    expect(rallyPointsOf(m)).toEqual({ a: 14, b: 29 });
    expect(gamesWonOf(m)).toEqual({ a: 1, b: 2 });
    const before = { ...m, score_summary: pb133 } as unknown as GMatch;
    expect(rallyPointsOf(before)).toEqual({ a: 14, b: 12 });
    void computeStats;
  });
});

describe('a team tie rubber retired (rollupTieSpec)', () => {
  const side = (p: any) => (p?.team_side === 'B' ? 'B' : 'A') as 'A' | 'B';
  const pt = (s: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: s, kind: 'point', value: 1 } });
  const pts = (a: number, b: number) => (a >= b ? [...Array(b).fill(0).map(() => pt('B')), ...Array(a).fill(0).map(() => pt('A'))] : [...Array(a).fill(0).map(() => pt('A')), ...Array(b).fill(0).map(() => pt('B'))]);
  const retire = (s: 'A' | 'B') => ({ event_type: 'note', payload: { kind: 'retire', team_side: s } });
  const S = (key: string, label: string) => ({ key, label, players: 1 as const });
  const TWO: TieSpec = { rubbers: [S('S1', 'Singles 1'), S('S2', 'Singles 2'), S('S3', 'Singles 3')], win: 'games' };
  const rules = { ...standardRules('pickleball'), scoring: 'rally', target: 11, bestOf: 3, tie: TWO } as any;
  test('A retires at 5–7 in game 2 after 11–3: the rubber is 11–3, 5–11, 0–11 (units 16–25, games 1–2)', () => {
    const t = rollupTieSpec('pickleball', rules, TWO, [...pts(11, 3), ...pts(5, 7), retire('A')], side);
    expect(t.results.map((r: any) => [r.key, r.winner, r.A, r.B, r.unitsA, r.unitsB])).toEqual([['S1', 'B', 1, 2, 16, 25]]);
    expect([t.setsA, t.setsB]).toEqual([[11, 5, 0], [3, 11, 11]]);
    expect([t.scoreA, t.scoreB]).toEqual([1, 2]);
  });
  test('a golden-point rubber (side-out) awards the target', () => {
    const so = { ...rules, scoring: 'sideout', winBy2: false } as any;
    const rally = (w: 'A' | 'B') => ({ event_type: 'score', payload: { team_side: w, kind: 'rally' } });
    // A serves first in singles: A wins 2 rallies (2–0), then B retires at 0 — its actual score; A awarded the target
    const t = rollupTieSpec('pickleball', so, TWO, [rally('A'), rally('A'), retire('B')], side);
    expect(t.results.map((r: any) => [r.unitsA, r.unitsB])).toEqual([[22, 0]]);
    expect([t.setsA, t.setsB]).toEqual([[11, 11], [0, 0]]);
  });
  test('a rubber with its own rules (one game to 15) takes them: B retires at 4–6 → 15–6', () => {
    const own: TieSpec = { rubbers: [{ key: 'S1', label: 'Singles 1', players: 1, rules: { bestOf: 1, target: 15 } } as any, S('S2', 'Singles 2'), S('S3', 'Singles 3')], win: 'games' };
    const t = rollupTieSpec('pickleball', { ...rules, tie: own }, own, [...pts(4, 6), retire('B')], side);
    expect(t.results.map((r: any) => [r.key, r.winner, r.unitsA, r.unitsB])).toEqual([['S1', 'A', 15, 6]]);
  });
  test('badminton and table tennis rubbers are unchanged (games as played, the game in play in units)', () => {
    const bd = { ...standardRules('badminton'), target: 21, bestOf: 3, tie: TWO } as any;
    const t = rollupTieSpec('badminton', bd, TWO, [...pts(21, 3), ...pts(5, 7), retire('A')], side);
    expect(t.results.map((r: any) => [r.unitsA, r.unitsB])).toEqual([[26, 10]]);
    expect([t.setsA, t.setsB]).toEqual([[21], [3]]);
  });
});

describe('the exports / poster games line (gamesText) keeps how it ended', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { gamesText } = require('../controllers/tournaments.controller');
  test('a recorded retirement: "11–7, 3–11, 0–11 (ret.)"; a recorded default: "0–11, 0–11 (def.)"', () => {
    const ret = withPickleballRulebookGames('pickleball', PB, { A: { sets: [11], points: 3 }, B: { sets: [7], points: 5 }, retired: { side: 'A' } }, 'B', 'retired');
    expect(gamesText(ret)).toBe('11–7, 3–11, 0–11 (ret.)');
    const def = withPickleballRulebookGames('pickleball', PB, { A: { sets: [], points: 3 }, B: { sets: [], points: 0 }, defaulted: { side: 'A' } }, 'B', 'defaulted');
    expect(gamesText(def)).toBe('0–11, 0–11 (def.)');
  });
  test('a badminton retirement still reads its unfinished game (unchanged)', () => {
    expect(gamesText({ A: { sets: [21], points: 4 }, B: { sets: [15], points: 9 }, retired: { side: 'A' } })).toBe('21–15, 4–9 (ret.)');
  });
});

describe('the player profile counts only what was played (racketStats reads played_games)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { racketStats } = require('../utils/racketStats');
  test('A retired at 3–5 after 11–7: A won 1 game, lost 0, points 14–12 (not 1–2 games, 14–29)', () => {
    const ss = withPickleballRulebookGames('pickleball', PB, { A: { score: 1, sets: [11], points: 3 }, B: { score: 0, sets: [7], points: 5 }, retired: { side: 'A' } }, 'B', 'retired');
    const st = racketStats([{ id: 'm1', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'b', score_summary: ss }], new Map([['m1', 'A']]), new Map([['m1', 1]]));
    expect([st.games_won, st.games_lost, st.points_won, st.points_lost, st.singles_lost]).toEqual([1, 0, 14, 12, 1]);
  });
});
