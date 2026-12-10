/**
 * Team group build part 1 (10 Dec 2026) — Dipak's answers of 4 Dec 2026:
 *   BB-9 B  · a basketball disqualification counts as a red card for the tournament's bans;
 *   BB-10 B · an "average" (a game) beside the total on basketball's boards, the order still by the total;
 *   VB-11 B · a Throwball preset inside volleyball — its deciding set's own cap (`finalCap`).
 */
import { disciplineRecords, disqualificationCards, bannedFrom, type DCard } from '../utils/discipline';
import { sportBoards, PER_GAME_BOARDS } from '../utils/sportLeaders';
import { rollupSets } from '../controllers/scoring.controller';
import { rulesOf, setConfigOf, standardRules, rulesRefusal, timedRulesLabel, BASKETBALL_3X3 } from '../utils/matchRules';
import { typedMatchPoints } from '../utils/typedScore';

const foul = (match_id: string, side: 'A' | 'B', kind: string, player_id: string | null, player_name = 'P') => ({ match_id, event_type: 'foul', payload: { team_side: side, kind, player_id, player_name } });
const gameEnd = (match_id: string) => ({ match_id, event_type: 'note', payload: { kind: 'game_end' } });
const M = (id: string, a: string, b: string, played = true) => ({ id, team_a_id: a, team_b_id: b, played, knockout: false });

describe('BB-9 B · a basketball disqualification bans like a red card', () => {
  const ms = [{ id: 'm1', rules: null }, { id: 'm2', rules: null }];
  test('a disqualifying foul ejects at once → one red card, with why', () => {
    const c = disqualificationCards(ms, [foul('m1', 'A', 'personal', 'u1', 'Asha'), foul('m1', 'A', 'disqualifying', 'u1', 'Asha')]);
    expect(c).toEqual([{ match_id: 'm1', payload: { team_side: 'A', kind: 'red', player_id: 'u1', player_name: 'Asha', dq: 'a disqualifying foul' } }]);
  });
  test('2 technical / flagrant fouls together eject (5x5); 1 does not; personal fouls never do', () => {
    expect(disqualificationCards(ms, [foul('m1', 'B', 'technical', 'u2'), foul('m1', 'B', 'flagrant', 'u2')]).map((x) => [x.payload!.player_id, x.payload!.dq])).toEqual([['u2', '2 technical or flagrant fouls']]);
    expect(disqualificationCards(ms, [foul('m1', 'B', 'technical', 'u2')])).toEqual([]);
    expect(disqualificationCards(ms, Array.from({ length: 6 }, () => foul('m1', 'B', 'personal', 'u2')))).toEqual([]); // fouled out ≠ disqualified
  });
  test('the match’s own rules: ejectAfter 3 needs 3; 3x3 counts flagrants only', () => {
    const three = [{ id: 'm1', rules: { ...standardRules('basketball'), ejectAfter: 3 } }];
    expect(disqualificationCards(three, [foul('m1', 'A', 'technical', 'u1'), foul('m1', 'A', 'technical', 'u1')])).toEqual([]);
    expect(disqualificationCards(three, [foul('m1', 'A', 'technical', 'u1'), foul('m1', 'A', 'technical', 'u1'), foul('m1', 'A', 'flagrant', 'u1')])).toHaveLength(1);
    const x3 = [{ id: 'm1', rules: { ...standardRules('basketball'), ...BASKETBALL_3X3 } }]; // the 3x3 preset (FIBA 3x3: flagrants only)
    expect(disqualificationCards(x3, [foul('m1', 'A', 'technical', 'u1'), foul('m1', 'A', 'technical', 'u1')])).toEqual([]);
    expect(disqualificationCards(x3, [foul('m1', 'A', 'flagrant', 'u1'), foul('m1', 'A', 'flagrant', 'u1')])).toHaveLength(1);
  });
  test('a series: each game counts its own fouls; one red per match at most', () => {
    expect(disqualificationCards(ms, [foul('m1', 'A', 'technical', 'u1'), gameEnd('m1'), foul('m1', 'A', 'technical', 'u1')])).toEqual([]);
    expect(disqualificationCards(ms, [foul('m1', 'A', 'disqualifying', 'u1'), gameEnd('m1'), foul('m1', 'A', 'disqualifying', 'u1')])).toHaveLength(1);
  });
  test('a typed-in player is banned by name; a coach’s ejection bans nobody', () => {
    const c = disqualificationCards(ms, [foul('m2', 'B', 'disqualifying', null, 'Ravi K')]);
    expect(c).toEqual([{ match_id: 'm2', payload: { team_side: 'B', kind: 'red', player_id: null, player_name: 'Ravi K', dq: 'a disqualifying foul' } }]);
    expect(disqualificationCards(ms, [foul('m1', 'A', 'coach', null, ''), foul('m1', 'A', 'coach', null, '')])).toEqual([]);
  });
  test('into the bans: the red-card length, the next fixture, the reason says disqualified', () => {
    const fixtures = [M('m1', 'L', 'T'), M('m2', 'L', 'E', false), M('m3', 'X', 'L', false)];
    const cards = disqualificationCards([{ id: 'm1', rules: null }], [foul('m1', 'A', 'disqualifying', 'u1', 'Asha')]);
    const recs = disciplineRecords({ yellowsForBan: null, redBanMatches: 2 }, fixtures, cards);
    expect(recs[0]).toMatchObject({ user_id: 'u1', reds: 1, yellows: 0 });
    expect(recs[0]!.bans[0]).toMatchObject({ reason: 'disqualified (a disqualifying foul)', length: 2, covers: ['m2', 'm3'] });
    expect(bannedFrom(recs, 'm2')).toEqual([{ team_id: 'L', user_id: 'u1', name: 'Asha', reason: 'disqualified (a disqualifying foul)' }]);
    // a football red card keeps its words
    const red: DCard = { match_id: 'm1', payload: { team_side: 'A', kind: 'red', player_id: 'u9' } };
    expect(disciplineRecords({ redBanMatches: 1 }, fixtures, [red])[0]!.bans[0]!.reason).toBe('red card');
  });
});

describe('BB-10 B · the total a game beside the total; the order stays by the total', () => {
  const line = (side: 'A' | 'B', points: number, extra: Record<string, number> = {}) => ({ side, points, assists: 0, ...extra });
  const match = (id: string, players: Record<string, Record<string, unknown>>) => ({ id, team_a_id: 'T1', team_b_id: 'T2', winner_team_id: 'T1', score_summary: { A: { score: 50 }, B: { score: 40 }, players } });
  const ms = [
    match('m1', { a: line('A', 20, { rebounds: 3 }), b: line('B', 12) }),
    match('m2', { a: line('A', 10, { rebounds: 4 }), b: line('B', 12) }),
    match('m3', { a: line('A', 15, { rebounds: 2 }) }),
  ];
  const boards = sportBoards('basketball', ms, { T1: 'Tigers', T2: 'Bulls' });
  test('points: a 45 in 3 matches = 15.0; b 24 in 2 = 12.0 — ranked by the total', () => {
    const b = boards.find((x) => x.stat === 'points')!;
    expect(b.rows.map((r) => [r.user_id, r.value, r.per_game, r.detail])).toEqual([['a', 45, 15, '3 matches'], ['b', 24, 12, '2 matches']]);
  });
  test('a higher average never jumps a higher total', () => {
    const ms2 = [match('m1', { a: line('A', 30), b: line('B', 10) }), match('m2', { b: line('B', 12) }), match('m3', { b: line('B', 12) })];
    const b = sportBoards('basketball', ms2, {}).find((x) => x.stat === 'points')!;
    expect(b.rows.map((r) => [r.user_id, r.value, r.per_game])).toEqual([['b', 34, 11.3], ['a', 30, 30]]);
  });
  test('one decimal, every counting board; none on the shooting shares or other sports', () => {
    expect(boards.find((x) => x.stat === 'rebounds')!.rows.map((r) => r.per_game)).toEqual([3]);
    expect([...PER_GAME_BOARDS].sort()).toEqual(['assists', 'blocks', 'efficiency', 'points', 'rebounds', 'steals', 'turnovers']);
    const shots = sportBoards('basketball', [match('m1', { a: line('A', 4, { fgm: 2, fga: 5 }) })], {}).find((x) => x.stat === 'fg_pct')!;
    expect(shots.rows[0]!.per_game).toBeUndefined();
    const fb = sportBoards('football', [{ id: 'm1', team_a_id: 'T1', team_b_id: 'T2', winner_team_id: 'T1', score_summary: { A: { score: 1 }, B: { score: 0 }, players: { a: { side: 'A', goals: 1 } } } }], {});
    expect(fb.find((x) => x.stat === 'goals')!.rows[0]!.per_game).toBeUndefined();
  });
});

describe('VB-11 B · throwball: the deciding set’s own cap (finalCap)', () => {
  const tb = { ...standardRules('volleyball'), bestOf: 3, target: 25, finalTarget: 15, cap: 27, finalCap: 17, players: 7, maxSubs: 5, reentry: 'free', liberos: 0 };
  const pts = (seq: string) => [...seq].map((c) => ({ event_type: 'score', payload: { team_side: c } }));
  const sideOf = (p: { team_side: 'A' | 'B' }) => p.team_side;
  const run = (side: 'A' | 'B', n: number) => side.repeat(n);
  const toLevel = (n: number) => 'AB'.repeat(n);
  test('valid, kept by rulesOf, in the config; refused under the deciding target', () => {
    expect(rulesRefusal('volleyball', tb)).toBeNull();
    expect(rulesOf('volleyball', { rules: tb }).finalCap).toBe(17);
    expect(setConfigOf(rulesOf('volleyball', { rules: tb }))).toMatchObject({ cap: 27, finalTarget: 15, finalCap: 17 });
    expect(rulesRefusal('volleyball', { ...tb, finalCap: 14 })).toMatchObject({ field: 'finalCap' });
    expect(rulesRefusal('volleyball', { ...tb, finalTarget: null })).toMatchObject({ field: 'finalCap' }); // L3: no deciding set of its own
    expect(rulesOf('volleyball', { rules: standardRules('volleyball') }).finalCap).toBeUndefined();
    expect(timedRulesLabel('volleyball', rulesOf('volleyball', { rules: tb }))).toContain('decider cap 17');
  });
  test('set 1 at 26-all: the 27th point wins (27–26)', () => {
    const r = rollupSets(setConfigOf(rulesOf('volleyball', { rules: tb })), pts(toLevel(26) + 'A'), sideOf);
    expect([r.setsA, r.setScoresA, r.setScoresB]).toEqual([1, [27], [26]]);
  });
  test('the deciding set at 16-all: the 17th point wins (17–16); without finalCap it runs on', () => {
    const two = run('A', 25) + run('B', 25); // 1–1 in sets
    const r = rollupSets(setConfigOf(rulesOf('volleyball', { rules: tb })), pts(two + toLevel(16) + 'B'), sideOf);
    expect([r.decided, r.setScoresA, r.setScoresB]).toEqual(['B', [25, 0, 16], [0, 25, 17]]);
    const plain = rollupSets(setConfigOf(rulesOf('volleyball', { rules: { ...tb, finalCap: undefined } })), pts(two + toLevel(16) + 'B'), sideOf);
    expect(plain.decided).toBeNull(); // capped at 27 only: 17–16 isn't the end
  });
  test('typed: a deciding 17–16 stands; a 17–16 in set 1 does not', () => {
    const rules = rulesOf('volleyball', { rules: tb });
    expect(typedMatchPoints('volleyball', rules, [{ a: 25, b: 20 }, { a: 20, b: 25 }, { a: 16, b: 17 }]).winner).toBe('B');
    expect(typedMatchPoints('volleyball', rules, [{ a: 17, b: 16 }]).problem).toBeTruthy();
    // L3: a finalCap with no deciding target is read nowhere (as the pad): a deciding 26–25 isn't over at cap 30
    expect(typedMatchPoints('volleyball', { ...rules, cap: 30, finalTarget: null, finalCap: 26 }, [{ a: 25, b: 20 }, { a: 20, b: 25 }, { a: 26, b: 25 }]).problem).toBeTruthy();
  });
});

describe('VB-11 B (Dipak, 10 Dec 2026) · the DEFAULT throwball chip: sets to 15, win by 2, no cap', () => {
  const tb = { ...standardRules('volleyball'), bestOf: 3, target: 15, finalTarget: 15, cap: null, players: 7, maxSubs: 5, reentry: 'free' as const, liberos: 0 };
  const ev = (seq: string) => [...seq].map((s) => ({ event_type: 'score', payload: { team_side: s, kind: 'point', value: 1 } }));
  const side = (p: { team_side?: string }) => (p.team_side === 'B' ? 'B' : 'A') as 'A' | 'B';
  test('the rules are valid and keep no cap', () => {
    expect(rulesRefusal('volleyball', tb)).toBeNull();
    expect(setConfigOf(rulesOf('volleyball', { rules: tb }))).toMatchObject({ target: 15, maxSets: 3 });
    expect(setConfigOf(rulesOf('volleyball', { rules: tb })).cap).toBeUndefined();
  });
  test('15–14 isn’t over; 16–14 is; 30–28 is (no cap); 20–20 plays on', () => {
    const cfg = setConfigOf(rulesOf('volleyball', { rules: tb }));
    const run = (s: string) => rollupSets(cfg, ev(s), (p) => side(p as { team_side?: string }));
    expect(run('AB'.repeat(14) + 'A')).toMatchObject({ setsA: 0, curA: 15, curB: 14 });
    expect(run('AB'.repeat(14) + 'AA')).toMatchObject({ setsA: 1, setScoresA: [16], setScoresB: [14] });
    expect(run('AB'.repeat(28) + 'AA')).toMatchObject({ setsA: 1, setScoresA: [30], setScoresB: [28] });
    expect(run('AB'.repeat(20))).toMatchObject({ setsA: 0, setsB: 0 });
  });
  test('typed: 15–14 isn’t a finished set; 30–28 is; a deciding 16–14 stands', () => {
    const rules = rulesOf('volleyball', { rules: tb });
    expect(typedMatchPoints('volleyball', rules, [{ a: 15, b: 14 }]).problem).toBeTruthy();
    expect(typedMatchPoints('volleyball', rules, [{ a: 30, b: 28 }, { a: 15, b: 3 }]).winner).toBe('A');
    expect(typedMatchPoints('volleyball', rules, [{ a: 15, b: 10 }, { a: 12, b: 15 }, { a: 16, b: 14 }]).winner).toBe('A');
  });
});
