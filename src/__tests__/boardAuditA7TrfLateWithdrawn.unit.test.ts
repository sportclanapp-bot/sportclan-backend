/**
 * Board audit round 1, A7 (17 Dec 2026) · BG-S5 for LATE entrants: the TRF's starting numbers never move. A late entrant
 * (no. 5) who withdraws keeps no. 5, and the later late entrant keeps no. 6 (the TRF numbered late entrants by the
 * CURRENT approved list, so the withdrawn one dropped to the end and the next one moved up). The round sheets use the
 * same numbers (they used entry order and the current list).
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
import { exportTrf, getRoundSheet } from '../controllers/boardExports.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000a07';
const res = () => { const r: any = { statusCode: 200, body: null, headers: {} }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; r.send = (b: unknown) => { r.body = b; return r; }; r.setHeader = (k: string, v: string) => { r.headers[k] = v; }; return r; };
const game = (id: string, round: number, no: number, a: string, b: string | null, winner: string | null, at: string) => ({ id, tournament_id: T, round, match_no: no, team_a_id: a, team_b_id: b, winner_team_id: winner, status: 'completed', score_summary: b ? {} : { bye: true }, scheduled_at: at, voided_at: null, bracket: null });
const NAMES: Record<string, string> = { P1: 'Asha Rao', P2: 'Bina Shah', P3: 'Chet Iyer', P4: 'Dev Kumar', P5: 'Esha Late', P6: 'Farid Later' };
// P1–P4 drawn (tpn); P5 entered late before round 2 (seed 5), P6 late before round 2 (seed 6). P5 withdrew after round 2.
const seed = () => fakeDb({
  tournaments: [{
    id: T, name: 'Late Open', sport_id: 'S-CHESS', created_by: 'ORG', format: 'swiss', entry_kind: 'singles', city_id: null, venue: 'Hall',
    start_date: '2026-12-05', end_date: '2026-12-06', tiebreaker_rules: [], match_rules: { default: { baseMinutes: 15, incrementSeconds: 10 } }, parent_id: null,
    settings: { v: 1, swiss: { rounds: 3, paired: 3, tpn: ['P1', 'P2', 'P3', 'P4'] } },
  }],
  tournament_entries: Object.keys(NAMES).map((p, i) => ({ id: `e${i}`, tournament_id: T, team_id: p, status: p === 'P5' ? 'withdrawn' : 'approved', seed: i + 1, entered_at: `2026-12-0${i + 1}T00:00:00Z`, team: { id: p, name: NAMES[p] } })),
  teams: Object.entries(NAMES).map(([id, name]) => ({ id, name })),
  team_members: Object.keys(NAMES).map((p, i) => ({ id: `m${i}`, team_id: p, user_id: `U${i}` })),
  users: Object.keys(NAMES).map((_, i) => ({ id: `U${i}`, gender: null })),
  matches: [
    game('g1', 1, 0, 'P1', 'P3', 'P1', '2026-12-05T04:30:00Z'), game('g2', 1, 1, 'P2', 'P4', 'P2', '2026-12-05T04:30:00Z'),
    game('g3', 2, 0, 'P1', 'P2', 'P1', '2026-12-05T08:30:00Z'), game('g4', 2, 1, 'P5', 'P6', 'P5', '2026-12-05T08:30:00Z'), game('g4b', 2, 2, 'P3', 'P4', 'P3', '2026-12-05T08:30:00Z'),
    // P5 withdrew after round 2: round 3 is P6–P1, P2–P3, P4's pairing bye
    game('g5', 3, 0, 'P6', 'P1', 'P1', '2026-12-06T03:30:00Z'), game('g6', 3, 1, 'P2', 'P3', 'P2', '2026-12-06T03:30:00Z'), game('g7', 3, 2, 'P4', null, 'P4', '2026-12-06T03:30:00Z'),
  ],
});

test('the withdrawn late entrant keeps no. 5, the later one keeps no. 6; rounds name them by those numbers', async () => {
  db = seed();
  const r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: { format: 'json' } } as never, r);
  expect(r.statusCode).toBe(200);
  const pl = (r.body.file as string).split('\r\n').filter((l) => l.startsWith('001 '));
  const start = (l: string) => Number(l.slice(4, 8));
  const name = (l: string) => l.slice(14, 47).trim();
  expect(pl.map((l) => [start(l), name(l)]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[1, 'Rao, Asha'], [2, 'Shah, Bina'], [3, 'Iyer, Chet'], [4, 'Kumar, Dev'], [5, 'Late, Esha'], [6, 'Later, Farid']]);
  const farid = pl.find((l) => name(l) === 'Later, Farid')!;
  expect(farid.slice(101, 105).trim()).toBe('5'); // round 2 v Esha: no. 5
  expect(farid.slice(111, 115).trim()).toBe('1'); // round 3 v Asha
});

test('the round sheets use the same numbers (round 3: Farid is 6, not 5)', async () => {
  db = seed();
  const r = res();
  await getRoundSheet({ userId: 'ORG', params: { id: T, round: '3' } } as never, r);
  expect(r.statusCode).toBe(200);
  const nos = (r.body.points_after as Array<{ name: string; start_no: number | null }>).map((x) => [x.name, x.start_no]);
  expect(nos).toEqual(expect.arrayContaining([['Esha Late', 5], ['Farid Later', 6], ['Asha Rao', 1]]));
});

// Board audit round 2 (T4, the closing audit's OC-6): only a late entrant who was PAIRED keeps a number after withdrawing —
// one who withdrew before ever being paired (no game, no number on any sheet) takes none, and the later ones don't move down.
test('a late entrant who withdrew before ever being paired takes no number (Farid stays 6)', async () => {
  db = seed();
  db.t('tournament_entries').push({ id: 'e-gone', tournament_id: T, team_id: 'P7', status: 'withdrawn', seed: 5, entered_at: '2026-12-05T12:00:00Z', team: { id: 'P7', name: 'Gita Gone' } });
  db.t('teams').push({ id: 'P7', name: 'Gita Gone' });
  const r = res();
  await exportTrf({ userId: 'ORG', params: { id: T }, query: { format: 'json' } } as never, r);
  expect(r.statusCode).toBe(200);
  const pl = (r.body.file as string).split('\r\n').filter((l) => l.startsWith('001 '));
  const name = (l: string) => l.slice(14, 47).trim();
  const no = (who: string) => Number(pl.find((l) => name(l) === who)?.slice(4, 8));
  expect(no('Later, Farid')).toBe(6);
  // listed (a TRF lists every player), after everyone who was paired — never between them
  expect(no('Gone, Gita')).toBeGreaterThan(6);
});
