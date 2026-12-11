/**
 * CH-4 B · GET /tournaments/:id/export/trf end to end: a finished 4-player, 3-round chess Swiss, the expected file
 * typed out by hand from the TRF16 layout (see boardCH4Trf16.unit.test.ts for the columns).
 *   R1  Asha (1, W) 1–0 Chet (3) · Bina (2, W) ½–½ Dev (4)
 *   R2  Dev (4, W) 0–1 Asha (1)  · Chet (3, W) 0–1 Bina (2)
 *   R3  Asha (1, W) ½–½ Bina (2) · Dev (4, W) 1–0 Chet (3)
 *   → Asha 2.5 (1st), Bina 2.0 (2nd), Dev 1.5 (3rd), Chet 0.0 (4th).
 */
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
const seed = (over: { paired?: number; lastStatus?: string } = {}) => fakeDb({
  tournaments: [{
    id: T, name: 'Pune Rapid Open', sport_id: 'S-CHESS', created_by: 'ORG', format: 'swiss', entry_kind: 'singles', city_id: 'C1', venue: 'Hall',
    start_date: '2026-12-05', end_date: '2026-12-06', tiebreaker_rules: [], match_rules: { default: { baseMinutes: 15, incrementSeconds: 10 } }, parent_id: null,
    settings: { v: 1, swiss: { rounds: 3, paired: over.paired ?? 3, tpn: ['P1', 'P2', 'P3', 'P4'] },
      federation: { P1: { id: '25012345', rating: 1850, country: 'IND' }, P2: { id: 'TN/1', rating: 1600, title: 'WCM' } } },
  }],
  cities: [{ id: 'C1', name: 'Pune' }],
  tournament_entries: ['P1', 'P2', 'P3', 'P4'].map((p, i) => ({ id: `e${i}`, tournament_id: T, team_id: p, status: 'approved', entered_at: `2026-12-0${i + 1}` })),
  teams: [{ id: 'P1', name: 'Asha Rao' }, { id: 'P2', name: 'Bina Shah' }, { id: 'P3', name: 'Chet' }, { id: 'P4', name: 'Dev Kumar' }],
  team_members: [{ id: 'm1', team_id: 'P1', user_id: 'U1' }, { id: 'm2', team_id: 'P2', user_id: 'U2' }, { id: 'm3', team_id: 'P3', user_id: 'U3' }, { id: 'm4', team_id: 'P4', user_id: 'U4' }],
  users: [{ id: 'U1', gender: 'male' }, { id: 'U2', gender: 'female' }, { id: 'U3', gender: null }, { id: 'U4', gender: 'male' }, { id: 'A1', name: 'R. Kulkarni' }],
  tournament_officials: [{ id: 'o1', tournament_id: T, user_id: 'A1', role: 'chief_referee' }],
  matches: [
    game('g1', 1, 'P1', 'P3', 'P1', '2026-12-05T04:30:00Z'), game('g2', 1, 'P2', 'P4', null, '2026-12-05T04:30:00Z'),
    game('g3', 2, 'P4', 'P1', 'P1', '2026-12-05T08:30:00Z'), game('g4', 2, 'P3', 'P2', 'P2', '2026-12-05T08:30:00Z'),
    game('g5', 3, 'P1', 'P2', null, '2026-12-06T03:30:00Z'), game('g6', 3, 'P4', 'P3', 'P4', '2026-12-06T03:30:00Z', over.lastStatus ?? 'completed'),
  ],
});

const line = (start: number, sex: string, title: string, name: string, rating: string, fed: string, id: string, pts: string, rank: number, rounds: string[]) =>
  `001 ${String(start).padStart(4)} ${sex}${title.padStart(3)} ${name.padEnd(33)} ${rating.padStart(4)} ${fed.padEnd(3)} ${id.padStart(11)} ${' '.repeat(10)} ${pts.padStart(4)} ${String(rank).padStart(4)}  ${rounds.join('  ')}`;

test('the file, line by line', async () => {
  db = seed();
  const r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: { format: 'json' } } as never, r);
  expect(r.statusCode).toBe(200);
  expect(r.body.filename).toBe('pune-rapid-open.trf');
  expect(r.body.file.split('\r\n')).toEqual([
    '012 Pune Rapid Open',
    '022 Pune',
    '032 IND',
    '042 2026/12/05',
    '052 2026/12/06',
    '062 4',
    '072 2',
    '092 Individual: Swiss-System',
    '102 R. Kulkarni',
    '122 15 min + 10 sec a move',
    '132' + ' '.repeat(88) + '26/12/05  26/12/05  26/12/06',
    line(1, 'm', '', 'Rao, Asha', '1850', 'IND', '25012345', '2.5', 1, ['   3 w 1', '   4 b 1', '   2 w =']),
    line(2, 'w', 'WCM', 'Shah, Bina', '1600', '', '', '2.0', 2, ['   4 w =', '   3 b 1', '   1 b =']),
    line(3, ' ', '', 'Chet', '', '', '', '0.0', 4, ['   1 b 0', '   2 w 0', '   4 b 0']),
    line(4, 'm', '', 'Kumar, Dev', '', '', '', '1.5', 3, ['   2 b =', '   1 w 0', '   3 w 1']),
    '',
  ]);
  expect(r.body.warnings).toEqual(['Bina Shah: “TN/1” isn’t a FIDE ID (digits), so it’s left out.', '3 players have no FIDE ID.']);
});

test('as a file download by default', async () => {
  db = seed();
  const r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: {} } as never, r);
  expect(r.headers['Content-Type']).toBe('text/plain; charset=utf-8');
  expect(r.headers['Content-Disposition']).toBe('attachment; filename="pune-rapid-open.trf"');
  expect(String(r.body).startsWith('012 Pune Rapid Open\r\n')).toBe(true);
});

test('refused: not finished (a round to pair, a game to play), not the organiser / an arbiter, a bad federation code', async () => {
  db = seed({ paired: 2 });
  let r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: {} } as never, r);
  expect([r.statusCode, r.body.code]).toEqual([409, 'NOT_FINISHED']);
  db = seed({ lastStatus: 'live' });
  r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: {} } as never, r);
  expect([r.statusCode, r.body.code]).toEqual([409, 'NOT_FINISHED']);
  db = seed();
  r = res();
  await exportTrf({ userId: 'U1', params: { id: T }, query: {} } as never, r);
  expect(r.statusCode).toBe(403);
  r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: { fed: 'INDIA' } } as never, r);
  expect([r.statusCode, r.body.code]).toEqual([400, 'BAD_FED_COUNTRY']);
});
