/** Voided-live (b) · VL-016: the venue hub can’t take a voided match (setup as e64020HubTakenMatches). */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));

// eslint-disable-next-line import/first

// eslint-disable-next-line import/first
import { claimHub, setHubMatches } from '../controllers/tournamentHub.controller';

const T = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const UMP = '33333333-3333-4333-8333-333333333333';
const M_LIVE = 'aaaaaaaa-0000-4000-8000-000000000001'; // Sunil is scoring it on Kothrud A
const M_UMP = 'aaaaaaaa-0000-4000-8000-000000000002'; // scheduled, umpire named
const M_OPEN = 'aaaaaaaa-0000-4000-8000-000000000003'; // scheduled, nobody named → the hub's
const M_DONE = 'aaaaaaaa-0000-4000-8000-000000000004'; // finished
const fixtures = () => [
  { id: M_LIVE, tournament_id: T, status: 'live', umpire_id: UMP, scorer_id: null, voided_at: null },
  { id: M_UMP, tournament_id: T, status: 'scheduled', umpire_id: UMP, scorer_id: null, voided_at: null },
  { id: M_OPEN, tournament_id: T, status: 'scheduled', umpire_id: null, scorer_id: null, voided_at: null },
  { id: M_DONE, tournament_id: T, status: 'completed', umpire_id: null, scorer_id: null, voided_at: null },
];
const lease = (extra: object = {}) => ({ tournament_id: T, user_id: ORG, device_id: 'hub', claimed_at: new Date().toISOString(), heartbeat_at: new Date().toISOString(), ...extra });
const res = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const req = (body: object, device = 'hub', user = ORG) => ({ userId: user, params: { id: T }, body, headers: { 'x-device-id': device }, get: () => device, header: () => device }) as never;
const m = (id: string) => fixtures().find((f) => f.id === id)!;

beforeEach(() => {
  db = fakeDb({ matches: fixtures(), users: [{ id: ORG, name: 'Imran Shaikh' }, { id: UMP, name: 'Sunil' }], tournament_hub_leases: [] });
});

test('VL-016: a voided live match is not open — the hub can’t take it', async () => {
  db.tables.tournament_hub_leases.push(lease());
  db.tables.matches.find((x) => x.id === M_LIVE)!.voided_at = '2026-12-08T06:00:00Z';
  const r = res();
  await setHubMatches(req({ take: [M_LIVE, M_OPEN] }), r);
  expect(r.statusCode).toBe(200);
  expect(r.body.lease.match_ids).toEqual([M_OPEN]);
});
