/**
 * FB-208 (football kit, 8 Dec 2026) · `computedAwards` Golden Boot / most assists / fair play, joint winners; `sportBoards` (football) top
 * scorers, assists, cards and clean sheets (a walkover is not a clean sheet); FIFA fair-play points.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { computedAwards } from '../controllers/awards.controller';
import { sportBoards, type SportLeaderMatch } from '../utils/sportLeaders';

jest.mock('../utils/supabase', () => ({ get supabase() { return fakeDb({}).client; } }));

const names = new Map([['tA', 'Lions'], ['tB', 'Tigers'], ['tC', 'Eagles']]);
const row = (n: string, v: number, user_id: string | null = n, team = 'Lions') => ({ user_id, name: n, team_name: team, value: v });

describe('computedAwards', () => {
  test('Golden Boot and most assists: the top value, every player on it, "1 goal" / "3 goals"', () => {
    const boards = [{ stat: 'goals', rows: [row('Ravi', 3), row('Amit', 3, 'u2', 'Tigers'), row('Dev', 1)] }, { stat: 'assists', rows: [row('Sam', 1)] }];
    const a = computedAwards('football', boards, null, [], names);
    expect(a.map((x) => [x.key, x.title, x.winners.map((w) => w.name), x.value])).toEqual([
      ['golden_boot', 'Golden Boot', ['Ravi', 'Amit'], '3 goals'], ['most_assists', 'Most assists', ['Sam'], '1 assist'],
    ]);
  });
  test('nothing scored → no award; a 0 top is not an award', () => {
    expect(computedAwards('football', [{ stat: 'goals', rows: [row('Ravi', 0)] }, { stat: 'assists', rows: [] }], null, [], names)).toEqual([]);
    expect(computedAwards('football', [], null, [], names)).toEqual([]);
  });
  test('fair play: only when someone was booked; best (nearest 0) wins; joint; never when everybody is level', () => {
    const none: never[] = [];
    const fp = (m: Array<[string, number]>, played = ['tA', 'tB', 'tC']) => computedAwards('football', none, new Map(m), played, names).find((x) => x.key === 'fair_play');
    expect(fp([['tA', -4], ['tB', -1]])).toMatchObject({ winners: [{ name: 'Eagles' }], value: 'no cards' });
    expect(fp([['tA', -4], ['tB', -1], ['tC', -2]])).toMatchObject({ winners: [{ name: 'Tigers' }], value: '−1 fair-play point' });
    expect(fp([['tA', -2], ['tB', -2], ['tC', -5]])?.winners.map((w) => w.name)).toEqual(['Lions', 'Tigers']);
    expect(fp([['tA', -3], ['tB', -3], ['tC', -3]])).toBeUndefined(); // all level
    expect(computedAwards('football', none, new Map(), ['tA', 'tB'], names)).toEqual([]); // nobody booked
    expect(computedAwards('football', none, new Map([['tA', -1]]), ['tA'], names)).toEqual([]); // one team only
    expect(computedAwards('football', none, null, ['tA', 'tB'], names)).toEqual([]);
  });
  test('another sport has its own awards; fair play is for the card sports only', () => {
    expect(computedAwards('badminton', [{ stat: 'goals', rows: [row('Ravi', 3)] }], new Map([['tA', -1]]), ['tA', 'tB'], names)).toEqual([]);
    expect(computedAwards('hockey', [{ stat: 'goals', rows: [row('Ravi', 2)] }], new Map([['tA', -1]]), ['tA', 'tB'], names).map((x) => x.key)).toEqual(['top_scorer', 'fair_play']);
  });
});

describe('football boards', () => {
  const pl = (goals: number, extra: object = {}) => ({ goals, ...extra });
  const m = (id: string, a: string, b: string, sa: number | null, sb: number | null, o: object = {}): SportLeaderMatch => ({
    id, team_a_id: a, team_b_id: b, winner_team_id: sa == null ? null : sa > (sb as number) ? a : sa < (sb as number) ? b : null,
    score_summary: { ...(sa == null ? {} : { A: { score: sa }, B: { score: sb } }), ...((o as { players?: object }).players ? { players: (o as { players: Record<string, Record<string, unknown>> }).players } : {}), ...((o as { walkover?: boolean }).walkover ? { walkover: true } : {}) },
    ...((o as { result_type?: string }).result_type ? { result_type: (o as { result_type: string }).result_type } : {}),
  });
  const board = (bs: ReturnType<typeof sportBoards>, stat: string) => bs.find((b) => b.stat === stat)!;
  const TN = { tA: 'Lions', tB: 'Tigers', tC: 'Eagles' };

  test('top scorers and assists across matches, one person by account', () => {
    const ms = [
      m('1', 'tA', 'tB', 2, 0, { players: { u1: { name: 'Ravi', side: 'A', goals: 2 }, u2: { name: 'Amit', side: 'B', assists: 1, yellow_cards: 1 } } }),
      m('2', 'tA', 'tC', 1, 1, { players: { u1: { name: 'Ravi', side: 'A', goals: 1 }, u3: { name: 'Dev', side: 'B', goals: 1, assists: 2, red_cards: 1 } } }),
    ];
    const bs = sportBoards('football', ms, TN);
    expect(board(bs, 'goals').rows.map((r) => [r.name, r.value])).toEqual([['Ravi', 3], ['Dev', 1]]);
    expect(board(bs, 'assists').rows.map((r) => [r.name, r.value])).toEqual([['Dev', 2], ['Amit', 1]]);
    expect(board(bs, 'cards').rows.map((r) => [r.name, r.value])).toEqual([['Dev', 3], ['Amit', 1]]); // a red counts 3, a yellow 1
  });
  test('clean sheets: by team, a goalless side of the other counts; a draw 0–0 is one each; an unscored match is not', () => {
    const ms = [m('1', 'tA', 'tB', 2, 0), m('2', 'tA', 'tC', 0, 0), m('3', 'tB', 'tC', 1, 3), m('4', 'tA', 'tB', null, null), m('5', 'tB', 'tC', 0, null)];
    const cs = board(sportBoards('football', ms, TN), 'clean_sheets').rows;
    expect(cs.map((r) => [r.team_name ?? r.name, r.value])).toEqual([['Lions', 2], ['Eagles', 1]]);
  });
  test('a walkover or an awarded score is not a clean sheet', () => {
    const ms = [m('1', 'tA', 'tB', 3, 0, { walkover: true }), m('2', 'tA', 'tC', 5, 0, { result_type: 'awarded' }), m('3', 'tB', 'tC', 3, 0, { result_type: 'walkover' })];
    expect(board(sportBoards('football', ms, TN), 'clean_sheets').rows).toEqual([]);
    expect(board(sportBoards('football', [...ms, m('4', 'tA', 'tB', 1, 0)], TN), 'clean_sheets').rows.map((r) => [r.team_name ?? r.name, r.value])).toEqual([['Lions', 1]]);
  });
  test('a bye (no opponent) is no match, no clean sheet', () => {
    expect(board(sportBoards('football', [{ id: 'b', team_a_id: 'tA', team_b_id: null, winner_team_id: 'tA', score_summary: { A: { score: 0 }, B: { score: 0 } } }], TN), 'clean_sheets').rows).toEqual([]);
  });
});
