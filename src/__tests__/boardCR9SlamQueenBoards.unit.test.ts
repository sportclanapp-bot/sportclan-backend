/**
 * CR-9 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · slam and queen-cover leaderboards in a carrom tournament (before:
 * wins only). The pad already records both on each board result: `slam: 'white' | 'black'` (Stage 13 · CR6) and
 * `queen: true` (the board's winner covered the queen). The rollup now keeps both per side in the match's summary
 * (`slams` as before, `slam_kinds`, `queens`), and the boards read them; a match finished before this (no `queens` in
 * its summary) is counted from its board events, so nothing played earlier is missed.
 */
import { carromBoardCounts } from '../utils/carromCounts';
import { sportBoards } from '../utils/sportLeaders';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'carrom', is_active: true })) }));
// eslint-disable-next-line import/first
import { loadLeaders } from '../controllers/features.controller';
// eslint-disable-next-line import/first
import { recomputeSummary } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import fs from 'fs';
// eslint-disable-next-line import/first
import path from 'path';

const board = (side: 'A' | 'B', extra: Record<string, unknown> = {}) => ({ event_type: 'score', payload: { kind: 'board', team_side: side, pieces_left: 3, ...extra } });

describe('CR-9 · counted from the board results', () => {
  test('slams by kind and queens covered, per side; a buzzer or a foul counts nothing', () => {
    const evs = [board('A', { slam: 'white', queen: true }), board('A', { queen: true }), board('B', { queen: false }), board('B', { slam: 'black' }), board('B', { slam: 'white', queen: true }),
      { event_type: 'note', payload: { kind: 'buzzer' } }, { event_type: 'foul', payload: { team_side: 'A', kind: 'time' } }, board('A', { slam: 'red' })];
    expect(carromBoardCounts(evs)).toEqual({ slams: { A: 1, B: 2 }, slamKinds: { A: { white: 1, black: 0 }, B: { white: 1, black: 1 } }, queens: { A: 2, B: 1 } });
    expect(carromBoardCounts([])).toEqual({ slams: { A: 0, B: 0 }, slamKinds: { A: { white: 0, black: 0 }, B: { white: 0, black: 0 } }, queens: { A: 0, B: 0 } });
  });
  test('the rollup writes them from the same count (queens always, for a board-scored carrom match)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/scoring.controller.ts'), 'utf8');
    expect(src).toMatch(/carromBoardCounts\(events/);
    expect(src).toMatch(/summary\.queens = carromQueens/);
    expect(src).toMatch(/summary\.slam_kinds = carromSlamKinds/);
  });
});

describe('CR-9 · the boards', () => {
  const m = (id: string, a: string, b: string, w: string, ss: Record<string, unknown>) => ({ id, team_a_id: a, team_b_id: b, winner_team_id: w, score_summary: { A: { score: 1 }, B: { score: 0 }, ...ss } });
  const names = { T1: 'Asha', T2: 'Bina', T3: 'Chet' };
  const ms = [
    m('m1', 'T1', 'T2', 'T1', { slams: { A: 2, B: 0 }, slam_kinds: { A: { white: 1, black: 1 }, B: { white: 0, black: 0 } }, queens: { A: 3, B: 1 } }),
    m('m2', 'T2', 'T3', 'T2', { slams: { A: 1, B: 0 }, slam_kinds: { A: { white: 0, black: 1 }, B: { white: 0, black: 0 } }, queens: { A: 2, B: 2 } }),
    { ...m('m3', 'T1', 'T3', 'T3', { queens: { A: 9, B: 9 } }), result_type: 'walkover', score_summary: { walkover: true, queens: { A: 9, B: 9 } } },
  ];
  test('Most wins, Slams (White / Black beside it), Queens covered — a walkover counts in none', () => {
    const b = sportBoards('carrom', ms as never, names);
    expect(b.map((x) => x.stat)).toEqual(['wins', 'slams', 'queens']);
    const slams = b[1]!;
    expect([slams.title, slams.kind]).toEqual(['Slams', 'team']);
    expect(slams.rows.map((r) => [r.name, r.value, r.detail])).toEqual([['Asha', 2, 'White 1 · Black 1'], ['Bina', 1, 'White 0 · Black 1']]);
    const q = b[2]!;
    expect(q.title).toBe('Queens covered');
    expect(q.rows.map((r) => [r.name, r.value, r.detail])).toEqual([['Asha', 3, '1 match'], ['Bina', 3, '2 matches'], ['Chet', 2, '1 match']]); // level: fewer matches first
  });
  test('chess keeps wins only; a carrom event with no slam or queen yet shows the two boards empty', () => {
    expect(sportBoards('chess', ms as never, names).map((x) => x.stat)).toEqual(['wins']);
    const none = sportBoards('carrom', [m('x', 'T1', 'T2', 'T1', {})] as never, names);
    expect(none.map((x) => [x.stat, x.rows.length])).toEqual([['wins', 1], ['slams', 0], ['queens', 0]]);
  });
});

describe('CR-9 · a match finished before the rollup kept queens', () => {
  const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000c09';
  test('its board events count (once): the summary’s own counts when it has them, else the events', async () => {
    db = fakeDb({
      tournaments: [{ id: T, sport_id: 'S-CARROM' }],
      teams: [{ id: 'T1', name: 'Asha' }, { id: 'T2', name: 'Bina' }],
      matches: [
        { id: 'old', tournament_id: T, team_a_id: 'T1', team_b_id: 'T2', winner_team_id: 'T1', status: 'completed', result_type: null, voided_at: null, score_summary: { A: { score: 1 }, B: { score: 0 }, slams: { A: 1, B: 0 } } },
        { id: 'new', tournament_id: T, team_a_id: 'T2', team_b_id: 'T1', winner_team_id: 'T2', status: 'completed', result_type: null, voided_at: null, score_summary: { A: { score: 1 }, B: { score: 0 }, queens: { A: 1, B: 0 } } },
      ],
      match_events: [
        { id: 'e1', match_id: 'old', event_type: 'score', payload: { kind: 'board', team_side: 'A', slam: 'black', queen: true } },
        { id: 'e2', match_id: 'old', event_type: 'score', payload: { kind: 'board', team_side: 'B', queen: true } },
        { id: 'e3', match_id: 'new', event_type: 'score', payload: { kind: 'board', team_side: 'A', queen: true } },
        { id: 'e4', match_id: 'new', event_type: 'score', payload: { kind: 'board', team_side: 'A', queen: true } }, // the summary says 1: it wins
      ],
      tournament_changes: [],
    });
    const out = await loadLeaders(T);
    const q = out!.boards.find((b) => b.stat === 'queens')!;
    expect(q.rows.map((r) => [r.name, r.value])).toEqual([['Bina', 2], ['Asha', 1]]);
    const s = out!.boards.find((b) => b.stat === 'slams')!;
    expect(s.rows.map((r) => [r.name, r.value, r.detail])).toEqual([['Asha', 1, 'White 0 · Black 1']]);
  });
});

describe('CR-9 · the rollup keeps them in the summary', () => {
  test('a board-scored carrom match: slams, slam_kinds and queens recomputed from its boards', async () => {
    db = fakeDb({
      matches: [{ id: 'cm', sport_id: 'S-CARROM', status: 'live', tournament_id: null, rules: null, format: null, overs: null, score_summary: {} }],
      match_events: [
        { id: 'a1', match_id: 'cm', event_type: 'score', payload: { kind: 'board', team_side: 'A', pieces_left: 4, queen: true, slam: 'white' }, clock_seconds: null, period: null },
        { id: 'a2', match_id: 'cm', event_type: 'score', payload: { kind: 'board', team_side: 'B', pieces_left: 2, queen: true }, clock_seconds: null, period: null },
        { id: 'a3', match_id: 'cm', event_type: 'score', payload: { kind: 'board', team_side: 'B', pieces_left: 1, queen: false }, clock_seconds: null, period: null },
      ],
    });
    const s = await recomputeSummary('cm', { persist: false });
    expect(s!.slams).toEqual({ A: 1, B: 0 });
    expect(s!.slam_kinds).toEqual({ A: { white: 1, black: 0 }, B: { white: 0, black: 0 } });
    expect(s!.queens).toEqual({ A: 1, B: 1 });
  });
});
