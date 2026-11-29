/**
 * E64-020 (E2E cricket 64, 29 Nov 2026; Dipak refined Q32) · a co-organiser opening the venue hub at
 * one desk blocked EVERY umpire scoring anywhere in the tournament ("this phone can only view"). The hub
 * now locks only the matches it has taken: its list (migration 172), or — a lease without one — every
 * scheduled match with no umpire or scorer named. Umpires elsewhere keep scoring and syncing.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));

// eslint-disable-next-line import/first
import { hubDefaultTakes, hubRefusal, hubTakesMatch, HUB_RUNNING } from '../utils/hubReadOnly';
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

describe('E64-020 the rule', () => {
  test('nothing chosen: scheduled with nobody named is the hub’s; live, an umpire’s, or finished is not', () => {
    expect(hubDefaultTakes(m(M_OPEN))).toBe(true);
    expect(hubDefaultTakes(m(M_LIVE))).toBe(false);
    expect(hubDefaultTakes(m(M_UMP))).toBe(false);
    expect(hubDefaultTakes({ id: 'x', status: 'scheduled', scorer_id: UMP })).toBe(false);
    expect(hubDefaultTakes(m(M_DONE))).toBe(false);
  });
  test('taken on purpose → the hub’s; given back → not, whatever the rule says', () => {
    expect(hubTakesMatch({ match_ids: [M_LIVE] }, m(M_LIVE))).toBe(true);
    expect(hubTakesMatch({ returned_ids: [M_OPEN] }, m(M_OPEN))).toBe(false);
    expect(hubTakesMatch({ match_ids: [], returned_ids: [] }, m(M_OPEN))).toBe(true);
    expect(hubTakesMatch({ match_ids: [M_UMP], returned_ids: [M_UMP] }, m(M_UMP))).toBe(false); // given back wins
  });
  test('no match named: the old tournament-wide answer', () => {
    expect(hubTakesMatch({}, null)).toBe(true);
  });
});

describe('E64-020 who is refused', () => {
  test('the umpire scoring a live match elsewhere keeps scoring while the hub runs (the E2E case)', async () => {
    db.tables.tournament_hub_leases.push(lease());
    expect(await hubRefusal(T, UMP, 'ump-phone', m(M_LIVE))).toBeNull();
    expect(await hubRefusal(T, UMP, 'ump-phone', m(M_UMP))).toBeNull();
  });
  test('a match the hub has taken is still view-only elsewhere, in words about that match', async () => {
    db.tables.tournament_hub_leases.push(lease());
    expect(await hubRefusal(T, UMP, 'ump-phone', m(M_OPEN))).toEqual({
      code: HUB_RUNNING,
      error: 'The venue hub on Imran Shaikh’s phone is recording this match’s result, so this phone can only view it. Record it on the hub phone, or ask them to give the match back (Venue hub › Draw).',
    });
  });
  test('an umpire named for a later-round match after the hub opened scores it (the rule is read at each write)', async () => {
    db.tables.tournament_hub_leases.push(lease());
    const later = { ...m(M_OPEN), umpire_id: UMP };
    expect(await hubRefusal(T, UMP, 'ump-phone', later)).toBeNull();
  });
  test('the hub phone’s choices override the rule both ways', async () => {
    db.tables.tournament_hub_leases.push(lease({ match_ids: [M_UMP], returned_ids: [M_OPEN] }));
    expect((await hubRefusal(T, UMP, 'ump-phone', m(M_UMP)))?.code).toBe(HUB_RUNNING);
    expect(await hubRefusal(T, UMP, 'ump-phone', m(M_OPEN))).toBeNull();
  });
  test('the hub phone itself records anything', async () => {
    db.tables.tournament_hub_leases.push(lease({ returned_ids: [M_OPEN] }));
    expect(await hubRefusal(T, ORG, 'hub', m(M_LIVE))).toBeNull();
    expect(await hubRefusal(T, ORG, 'hub', m(M_OPEN))).toBeNull();
  });
});

describe('E64-020 claim and take / give back', () => {
  test('a claim writes no list: the rule is read live', async () => {
    const r = res();
    await claimHub(req({}), r);
    expect(r.statusCode).toBe(200);
    expect(db.tables.tournament_hub_leases[0].match_ids ?? null).toBeNull();
  });
  test('claiming again keeps the choices made', async () => {
    db.tables.tournament_hub_leases.push(lease({ match_ids: [M_UMP], returned_ids: [M_OPEN] }));
    const r = res();
    await claimHub(req({}), r);
    expect(r.body.lease).toMatchObject({ match_ids: [M_UMP], returned_ids: [M_OPEN] });
  });
  test('a newer app may name matches to take when it claims (open ones of this tournament only)', async () => {
    const r = res();
    await claimHub(req({ match_ids: [M_UMP, M_DONE, 'not-a-uuid'] }), r);
    expect(r.body.lease.match_ids).toEqual([M_UMP]);
  });
  test('take a match (a scorer’s phone died) and give one back (an umpire turned up)', async () => {
    db.tables.tournament_hub_leases.push(lease());
    const r = res();
    await setHubMatches(req({ take: [M_LIVE, M_DONE], give_back: [M_OPEN] }), r);
    expect(r.statusCode).toBe(200);
    expect(r.body.lease).toMatchObject({ match_ids: [M_LIVE], returned_ids: [M_OPEN] });
    expect(db.tables.tournament_hub_leases[0]).toMatchObject({ match_ids: [M_LIVE], returned_ids: [M_OPEN] });
    // taking a given-back match again moves it back
    const r2 = res();
    await setHubMatches(req({ take: [M_OPEN] }), r2);
    expect(r2.body.lease).toMatchObject({ match_ids: [M_LIVE, M_OPEN], returned_ids: [] });
  });
  test('only the phone holding the hub can change its matches', async () => {
    db.tables.tournament_hub_leases.push(lease());
    const r = res();
    await setHubMatches(req({ give_back: [M_OPEN] }, 'other-phone'), r);
    expect([r.statusCode, r.body.code]).toEqual([409, 'HUB_NOT_HELD']);
    expect(db.tables.tournament_hub_leases[0].returned_ids ?? null).toBeNull();
  });
  test('nothing asked → 400', async () => {
    db.tables.tournament_hub_leases.push(lease());
    const r = res();
    await setHubMatches(req({}), r);
    expect(r.statusCode).toBe(400);
  });
});
