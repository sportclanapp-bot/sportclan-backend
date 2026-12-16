/**
 * BG-S5 (board group, 16 Dec 2026) · the TRF's starting numbers (TRF16 cols 5-8, mandatory for Pairing) are the
 * pairing numbers fixed at the draw: a player who withdraws keeps theirs and nobody is renumbered. The CH-4 field
 * (boardCH4TrfExport) with Bina (pairing number 2) withdrawn after round 2.
 */
import { trfStartNumbers } from '../utils/trf16';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', is_active: true })) }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === 'ORG'),
  isPairingsArbiter: jest.fn(async () => false),
}));
// eslint-disable-next-line import/first
import { exportTrf } from '../controllers/boardExports.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000c04';
const res = () => { const r: any = { statusCode: 200, body: null, headers: {} }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; r.send = (b: unknown) => { r.body = b; return r; }; r.setHeader = (k: string, v: string) => { r.headers[k] = v; }; return r; };
const game = (id: string, round: number, a: string, b: string, winner: string | null, at: string, status = 'completed') => ({ id, tournament_id: T, round, match_no: 0, team_a_id: a, team_b_id: b, winner_team_id: winner, status, score_summary: {}, scheduled_at: at, voided_at: null, bracket: null });
const seed = () => fakeDb({
  tournaments: [{
    id: T, name: 'Pune Rapid Open', sport_id: 'S-CHESS', created_by: 'ORG', format: 'swiss', entry_kind: 'singles', city_id: 'C1', venue: 'Hall',
    start_date: '2026-12-05', end_date: '2026-12-06', tiebreaker_rules: [], match_rules: { default: { baseMinutes: 15, incrementSeconds: 10 } }, parent_id: null,
    settings: { v: 1, swiss: { rounds: 3, paired: 3, tpn: ['P1', 'P2', 'P3', 'P4'] },
      federation: { P1: { id: '25012345', rating: 1850, country: 'IND' }, P2: { id: 'TN/1', rating: 1600, title: 'WCM' } } },
  }],
  cities: [{ id: 'C1', name: 'Pune' }],
  tournament_entries: ['P1', 'P2', 'P3', 'P4'].map((p, i) => ({ id: `e${i}`, tournament_id: T, team_id: p, status: p === 'P2' ? 'withdrawn' : 'approved', entered_at: `2026-12-0${i + 1}` })),
  teams: [{ id: 'P1', name: 'Asha Rao' }, { id: 'P2', name: 'Bina Shah' }, { id: 'P3', name: 'Chet' }, { id: 'P4', name: 'Dev Kumar' }],
  team_members: [{ id: 'm1', team_id: 'P1', user_id: 'U1' }, { id: 'm2', team_id: 'P2', user_id: 'U2' }, { id: 'm3', team_id: 'P3', user_id: 'U3' }, { id: 'm4', team_id: 'P4', user_id: 'U4' }],
  users: [{ id: 'U1', gender: 'male' }, { id: 'U2', gender: 'female' }, { id: 'U3', gender: null }, { id: 'U4', gender: 'male' }, { id: 'A1', name: 'R. Kulkarni' }],
  tournament_officials: [{ id: 'o1', tournament_id: T, user_id: 'A1', role: 'chief_referee' }],
  matches: [
    game('g1', 1, 'P1', 'P3', 'P1', '2026-12-05T04:30:00Z'), game('g2', 1, 'P2', 'P4', null, '2026-12-05T04:30:00Z'),
    game('g3', 2, 'P4', 'P1', 'P1', '2026-12-05T08:30:00Z'), game('g4', 2, 'P3', 'P2', 'P2', '2026-12-05T08:30:00Z'),
    // Bina (2) withdrew after round 2: round 3 is Dev–Chet and the pairing's bye for Asha
    { id: 'g5', tournament_id: T, round: 3, match_no: 1, team_a_id: 'P1', team_b_id: null, winner_team_id: 'P1', status: 'completed', score_summary: { bye: true }, scheduled_at: '2026-12-06T03:30:00Z', voided_at: null, bracket: null },
    game('g6', 3, 'P4', 'P3', 'P4', '2026-12-06T03:30:00Z'),
  ],
});


test('a withdrawn player keeps pairing number 2; Chet stays 3, Dev 4; each round names opponents by those numbers', async () => {
  db = seed();
  const r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: { format: 'json' } } as never, r);
  expect(r.statusCode).toBe(200);
  const pl = (r.body.file as string).split('\r\n').filter((l) => l.startsWith('001 '));
  const start = (l: string) => Number(l.slice(4, 8));
  const name = (l: string) => l.slice(14, 47).trim();
  expect(pl.map((l) => [start(l), name(l)])).toEqual([[1, 'Rao, Asha'], [2, 'Shah, Bina'], [3, 'Chet'], [4, 'Kumar, Dev']]);
  // Chet: R1 v Asha (1), R2 v Bina (2), R3 v Dev (4)
  const chet = pl.find((l) => name(l) === 'Chet')!;
  expect([91, 101, 111].map((a) => chet.slice(a, a + 4).trim())).toEqual(['1', '2', '4']);
  // Bina: R3 not paired (0000, a zero-point bye)
  const bina = pl.find((l) => name(l) === 'Shah, Bina')!;
  expect(bina.slice(111, 119)).toBe('0000 - Z');
});

test('trfStartNumbers: the draw’s numbers, then late entrants in the desk’s order, then anyone else', () => {
  const m = trfStartNumbers(['A', 'W', 'B'], ['A', 'B', 'L1', 'L2'], ['A', 'B', 'L1', 'L2', 'W']);
  expect([...m]).toEqual([['A', 1], ['W', 2], ['B', 3], ['L1', 4], ['L2', 5]]);
  // a number fixed at the draw for someone no longer in the report is not handed out again
  expect([...trfStartNumbers(['A', 'GONE', 'B'], ['A', 'B'], ['A', 'B'])]).toEqual([['A', 1], ['B', 2]]);
});
