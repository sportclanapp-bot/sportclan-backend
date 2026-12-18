/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): a team tie's order (the line-up past a big plain line-up,
 * a team's members, its squad's board order) and the venue hub (organisers, signing keys, open discrepancies). The fake
 * database answers 1000 rows a request, as PostgREST does; each test puts the deciding row past the 1000th. Test names
 * carry the read's id (UR-nnn): its mutant puts that one read back unpaged and the test fails.
 */
import { fakeDb } from './helpers/fakeSupabase';
import { N, LAST, uid, many, mockRes, req } from './helpers/unpagedKit';

let mockDb = fakeDb({}, { maxRows: 1000 });
jest.mock('../utils/supabase', () => ({ get supabase() { return mockDb.client; } }));
const mockNotifyUsers = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: (...a: unknown[]) => mockNotifyUsers(...a),
  notifyUser: jest.fn(async () => undefined),
}));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: async () => true, isTournamentOrganiserStrict: async () => true }));

// eslint-disable-next-line import/first
import { getTieLineup, setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { getOfflinePack, listDiscrepancies } from '../controllers/tournamentHub.controller';

const U = '00000000-0000-4000-8000-0000000e0001';
const M = '00000000-0000-4000-8000-0000000d0001';
const T = '00000000-0000-4000-8000-0000000d0002';
const TA = '00000000-0000-4000-8000-0000000d0004';
const TB = '00000000-0000-4000-8000-0000000d0005';
const BADMINTON = '00000000-0000-4000-8000-0000000c0004';
const CHESS = '00000000-0000-4000-8000-0000000c0005';
const sports = [{ id: BADMINTON, slug: 'badminton', name: 'Badminton', is_active: true }, { id: CHESS, slug: 'chess', name: 'Chess', is_active: true }];
const db = (seed: Record<string, Array<Record<string, any>>>) => { mockDb = fakeDb({ sports, ...seed }, { maxRows: 1000 }); return mockDb; };
const lastOf = (p: string) => uid(p, LAST);
const recipients = () => mockNotifyUsers.mock.calls.flatMap((c) => c[0] as string[]);
beforeEach(() => mockNotifyUsers.mockClear());

// A badminton tie of three (S1 D1 S2); the umpire (U) sets both orders.
const tie = (extra: Record<string, any> = {}) => ({ id: M, sport_id: BADMINTON, tournament_id: null, status: 'scheduled', rules: { rubbers: 3 }, team_a_id: TA, team_b_id: TB, team_a_name: 'A', team_b_name: 'B', umpire_id: U, created_by: U, tie_toss: null, ...extra });
const order = (side: string, ids: string[]) => [
  { id: `o-${side}-1`, match_id: M, user_id: ids[0], team_side: side, role: 'tie:S1' },
  { id: `o-${side}-2`, match_id: M, user_id: ids[1], team_side: side, role: 'tie:D1' },
  { id: `o-${side}-3`, match_id: M, user_id: ids[2], team_side: side, role: 'tie:D1' },
  { id: `o-${side}-4`, match_id: M, user_id: ids[3], team_side: side, role: 'tie:S2' },
];
const pA = ['pa1', 'pa2', 'pa3', 'pa4'].map((x, i) => `00000000-0000-4000-8000-0000000f10${i}0`);
const pB = ['pb1', 'pb2', 'pb3', 'pb4'].map((x, i) => `00000000-0000-4000-8000-0000000f20${i}0`);

test('UR-100 a side\'s order is seen though 1,100 plain line-up rows come first', async () => {
  db({ matches: [tie()], match_participants: [...many(N, (i) => ({ id: uid('mp', i), match_id: M, user_id: uid('u', i), team_side: 'A', role: null })), ...order('A', pA)], team_members: [], users: [] });
  const res = mockRes();
  await getTieLineup(req(U, { id: M }), res);
  expect(res.body.sides.A.submitted).toBe(true);
});

test('UR-101 the order screen lists all 1,100 members of a side', async () => {
  db({ matches: [tie()], match_participants: [], team_members: many(N, (i) => ({ id: uid('tm', i), team_id: TA, user_id: uid('u', i) })), users: [] });
  const res = mockRes();
  await getTieLineup(req(U, { id: M }), res);
  expect(res.body.sides.A.members).toHaveLength(N);
});

test('UR-102 an order may name the side\'s 1,100th member', async () => {
  const members = [...many(N - 4, (i) => ({ id: uid('tm', i), team_id: TA, user_id: uid('u', i) })), ...pA.map((u, k) => ({ id: `tm-p${k}`, team_id: TA, user_id: u }))];
  db({ matches: [tie()], match_participants: [], team_members: members, users: [] });
  const res = mockRes();
  await setTieLineup(req(U, { id: M }, { side: 'A', lineup: { S1: [pA[0]], D1: [pA[1], pA[2]], S2: [pA[3]] } }), res);
  expect(res.body.code).not.toBe('BAD_LINEUP');
  expect(res.statusCode).toBe(200);
});

test('UR-103 a fixed board order reads the squad\'s numbers past its 1000th row', async () => {
  const boards = { series: false, win: 'first', boardOrder: true, rubbers: [{ key: 'B1', label: 'Board 1', players: 1 }, { key: 'B2', label: 'Board 2', players: 1 }] };
  const [x, y] = [pA[0], pA[1]];
  db({
    matches: [tie({ sport_id: CHESS, tournament_id: T, rules: { tie: boards } })],
    tournaments: [{ id: T, settings: {}, entry_kind: 'team' }],
    match_participants: [],
    team_members: [{ id: 'tm-x', team_id: TA, user_id: x }, { id: 'tm-y', team_id: TA, user_id: y }],
    // 1,098 numbered squad players, then x (board 1) and y (board 2) — the two rows past the 1000th.
    tournament_squads: [...many(N - 2, (i) => ({ id: uid('sq', i), tournament_id: T, team_id: TA, user_id: uid('u', i), jersey_number: i + 10 })),
      { id: 'sq-x', tournament_id: T, team_id: TA, user_id: x, jersey_number: 1 }, { id: 'sq-y', tournament_id: T, team_id: TA, user_id: y, jersey_number: 2 }],
    users: [],
  });
  const res = mockRes();
  await setTieLineup(req(U, { id: M }, { side: 'A', lineup: { B1: [x], B2: [y] } }), res);
  expect(res.body.code).not.toBe('BOARD_ORDER');
  expect(res.statusCode).toBe(200);
});

test('UR-104 "both orders are in" reaches the 1,100th member of the two teams', async () => {
  const members = [...many(N - 4, (i) => ({ id: uid('tm', i), team_id: TA, user_id: uid('u', i) })), ...pA.map((u, k) => ({ id: `tm-p${k}`, team_id: TA, user_id: u }))];
  db({ matches: [tie()], match_participants: order('B', pB), team_members: members, users: [] });
  const res = mockRes();
  await setTieLineup(req(U, { id: M }, { side: 'A', lineup: { S1: [pA[0]], D1: [pA[1], pA[2]], S2: [pA[3]] } }), res);
  expect(recipients()).toContain(pA[3]);
});

test('UR-105 the venue hub carries the 1,100th co-organiser\'s signing key', async () => {
  db({
    tournaments: [{ id: T, name: 'Open', created_by: U }],
    tournament_entries: [], matches: [],
    tournament_organisers: many(N, (i) => ({ id: uid('o', i), tournament_id: T, user_id: uid('u', i) })),
    device_signing_keys: [{ id: 'k1', user_id: lastOf('u'), device_id: 'd1', public_key: 'pk', revoked_at: null }],
  });
  const res = mockRes();
  await getOfflinePack(req(U, { id: T }), res);
  expect(res.body.signing_keys.map((k: { user_id: string }) => k.user_id)).toContain(lastOf('u'));
});

test('UR-106 the venue hub carries all 1,100 of an organiser\'s device keys', async () => {
  db({
    tournaments: [{ id: T, name: 'Open', created_by: U }],
    tournament_entries: [], matches: [], tournament_organisers: [],
    device_signing_keys: many(N, (i) => ({ id: uid('k', i), user_id: U, device_id: uid('d', i), public_key: 'pk', revoked_at: null })),
  });
  const res = mockRes();
  await getOfflinePack(req(U, { id: T }), res);
  expect(res.body.signing_keys).toHaveLength(N);
});

test('UR-107 the hub lists all 1,100 open discrepancies', async () => {
  db({ result_discrepancies: many(N, (i) => ({ id: uid('rd', i), tournament_id: T, resolved_at: null, detected_at: '2026-12-01', match: null })) });
  const res = mockRes();
  await listDiscrepancies(req(U, { id: T }), res);
  expect(res.body.discrepancies).toHaveLength(N);
});
