/**
 * BG-9 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · a pairing sheet and a round results sheet for the arbiter's wall.
 * The app draws the sheet (HTML → PDF, the BD-5 / P2C-4 paper pattern in src/export/printouts.ts); the server gives
 * one round's data: GET /tournaments/:id/rounds/:round/sheet — each board in order with both players (starting number,
 * BG-10 ID, CH-5 rating, points before the round), the result once in, the byes, and everyone's points after it.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async (id: string) => ({ slug: id === 'S-CARROM' ? 'carrom' : id === 'S-FOOT' ? 'football' : 'chess', is_active: true })) }));
// eslint-disable-next-line import/first
import { roundSheet, sheetResult } from '../utils/boardSheets';
// eslint-disable-next-line import/first
import { getRoundSheet } from '../controllers/boardExports.controller';

const g = (id: string, round: number, no: number, a: string, b: string | null, winner: string | null, ss: Record<string, unknown> = {}, status = 'completed') =>
  ({ id, round, match_no: no, team_a_id: a, team_b_id: b, winner_team_id: winner, status, score_summary: ss, group_label: null, bracket: null, voided_at: null });

describe('BG-9 · the result words', () => {
  test('chess: 1–0, 0–1, ½–½, a forfeit +– / –+, not in yet null', () => {
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', 'A'))).toBe('1–0');
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', 'B'))).toBe('0–1');
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', null))).toBe('½–½');
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', 'A', { walkover: true }))).toBe('+–');
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', 'B', {}, 'abandoned'))).toBe('–+');
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', null, {}, 'scheduled'))).toBeNull();
    expect(sheetResult('chess', g('x', 1, 0, 'A', 'B', null, {}, 'live'))).toBeNull();
  });
  test('carrom: the games won (2–1), a forfeit +– / –+', () => {
    expect(sheetResult('carrom', g('x', 1, 0, 'A', 'B', 'A', { A: { score: 2 }, B: { score: 1 } }))).toBe('2–1');
    expect(sheetResult('carrom', g('x', 1, 0, 'A', 'B', 'B', { walkover: true }))).toBe('–+');
  });
});

describe('BG-9 · one round’s sheet', () => {
  const ms = [
    g('a', 1, 0, 'P1', 'P3', 'P1'), g('b', 1, 1, 'P2', 'P4', null), g('c', 1, 2, 'P5', null, 'P5', { bye: true }),
    g('d', 2, 1, 'P3', 'P5', null, {}, 'scheduled'), g('e', 2, 0, 'P4', 'P1', 'P1'), g('f', 2, 2, 'P2', null, null, { bye: true, bye_kind: 'half', requested: true }),
  ];
  const names = new Map([['P1', 'Asha'], ['P2', 'Bina'], ['P3', 'Chet'], ['P4', 'Dev'], ['P5', 'Esha']]);
  const sheet = roundSheet({
    sport: 'chess', round: 2, matches: ms, teamIds: ['P1', 'P2', 'P3', 'P4', 'P5'], names, pts: { win: 1, draw: 0.5, loss: 0 } as never,
    startNo: new Map([['P1', 1], ['P2', 2], ['P3', 3], ['P4', 4], ['P5', 5]]), fed: { P1: { id: '25012345', rating: 1850, title: 'FM' } },
  });
  test('the boards in board order, with each side’s number, ID, rating and points before the round (chess: side a has White)', () => {
    expect(sheet.colours).toBe(true);
    expect(sheet.boards).toEqual([
      { board: 1, match_id: 'e', status: 'completed', result: '0–1', group: null,
        a: { team_id: 'P4', name: 'Dev', start_no: 4, fed_id: null, fed_rating: null, fed_title: null, points_before: 0.5, points_after: 0.5 },
        b: { team_id: 'P1', name: 'Asha', start_no: 1, fed_id: '25012345', fed_rating: 1850, fed_title: 'FM', points_before: 1, points_after: 2 } },
      { board: 2, match_id: 'd', status: 'scheduled', result: null, group: null,
        a: { team_id: 'P3', name: 'Chet', start_no: 3, fed_id: null, fed_rating: null, fed_title: null, points_before: 0, points_after: 0 },
        b: { team_id: 'P5', name: 'Esha', start_no: 5, fed_id: null, fed_rating: null, fed_title: null, points_before: 1, points_after: 1 } },
    ]);
  });
  test('the byes (with their kind and points) and the standings after the round, best first', () => {
    expect(sheet.byes).toEqual([{ team_id: 'P2', name: 'Bina', start_no: 2, kind: 'half', points_before: 0.5, points_after: 1 }]);
    expect(sheet.complete).toBe(false);
    expect(sheet.points_after.map((p) => [p.name, p.points])).toEqual([['Asha', 2], ['Bina', 1], ['Esha', 1], ['Dev', 0.5], ['Chet', 0]]);
  });
  test('round 1: points before are 0; the pairing-allocated bye is "pairing"; complete once every game is in', () => {
    const r1 = roundSheet({ sport: 'chess', round: 1, matches: ms, teamIds: ['P1', 'P2', 'P3', 'P4', 'P5'], names, pts: { win: 1, draw: 0.5, loss: 0 } as never, startNo: null, fed: {} });
    expect(r1.boards.map((b) => [b.board, b.a.name, b.b.name, b.result, b.a.points_before, b.a.start_no])).toEqual([[1, 'Asha', 'Chet', '1–0', 0, null], [2, 'Bina', 'Dev', '½–½', 0, null]]);
    expect(r1.byes).toEqual([{ team_id: 'P5', name: 'Esha', start_no: null, kind: 'pairing', points_before: 0, points_after: 1 }]);
    expect(r1.complete).toBe(true);
  });
});

describe('BG-9 · the endpoint', () => {
  const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000b09';
  const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
  const seed = (sport = 'S-CHESS', format = 'swiss') => fakeDb({
    tournaments: [{ id: T, name: 'Club Swiss', sport_id: sport, format, settings: { v: 1, swiss: { rounds: 3, paired: 1, tpn: ['P2', 'P1'] }, federation: { P1: { id: '7' } } }, match_rules: null }],
    tournament_entries: [{ id: 'e1', tournament_id: T, team_id: 'P1', status: 'approved' }, { id: 'e2', tournament_id: T, team_id: 'P2', status: 'approved' }],
    teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }],
    matches: [{ ...g('m1', 1, 0, 'P2', 'P1', 'P1'), tournament_id: T }, { ...g('k1', 1, 0, 'P1', 'P2', 'P1'), tournament_id: T, bracket: 'ko' }],
  });
  test('any signed-in viewer: the round’s sheet (a Swiss: its rounds, not the knockout after it; numbers from the draw)', async () => {
    db = seed();
    const r = res();
    await getRoundSheet({ userId: 'V', params: { id: T, round: '1' } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(r.body.tournament).toEqual({ id: T, name: 'Club Swiss', sport: 'chess', rounds: 3 });
    expect(r.body.round).toBe(1);
    expect(r.body.boards).toHaveLength(1);
    expect(r.body.boards[0]).toMatchObject({ board: 1, result: '0–1', a: { name: 'Bina', start_no: 1 }, b: { name: 'Asha', start_no: 2, fed_id: '7' } });
  });
  test('refused: a round that isn’t a whole number ≥ 1; not chess or carrom; no games in that round yet', async () => {
    db = seed();
    let r = res();
    await getRoundSheet({ userId: 'V', params: { id: T, round: 'x' } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([400, 'BAD_ROUND']);
    r = res();
    await getRoundSheet({ userId: 'V', params: { id: T, round: '2' } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([404, 'NO_ROUND']);
    db = seed('S-FOOT', 'league');
    r = res();
    await getRoundSheet({ userId: 'V', params: { id: T, round: '1' } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([400, 'NOT_BOARD_SPORT']);
  });
});
