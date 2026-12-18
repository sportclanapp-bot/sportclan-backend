/**
 * Phase 5 security SEC-W-10 (S-23; Dipak 12 Dec 2026): an offer to officiate a casual match held the seat until its
 * creator declined — for ever if they never answered, so nobody else could offer. An offer unanswered for 24 h now
 * lapses (checked lazily): the next person can offer, the creator can't accept the stale one, and the match page
 * no longer shows it.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const FIRST = id(2); const NEXT = id(3); const CREATOR = id(4); const CASUAL = id(21);
const HOURS = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const mkDb = (offerAt: string) => fakeDb({
  users: [FIRST, NEXT, CREATOR].map((u, i) => ({ id: u, name: `U${i}`, deleted_at: null })),
  user_account_types: [FIRST, NEXT].map((u) => ({ user_id: u, account_type: 'umpire' })),
  tournaments: [], tournament_organisers: [], tournament_officials: [],
  matches: [{ id: CASUAL, tournament_id: null, created_by: CREATOR, umpire_id: null, umpire_offer_by: FIRST, umpire_offer_at: offerAt, status: 'scheduled', is_ranked: false, team_a_name: 'C', team_b_name: 'D', sport_id: null, voided_at: null }],
  match_participants: [],
});
let db = mkDb(HOURS(1));
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(async () => undefined), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'badminton') }));
// eslint-disable-next-line import/first
import { selfAssignUmpire, answerUmpireOffer, liveUmpireOfferBy, UMPIRE_OFFER_TTL_MS } from '../controllers/matches.controller';

function call(fn: (req: any, res: any) => Promise<unknown>, userId: string, body: object = {}) {
  const out: { status: number; body: any } = { status: 200, body: null };
  const res: any = { status(c: number) { out.status = c; return res; }, json(b: unknown) { out.body = b; return res; }, once: jest.fn(), on: jest.fn() };
  return fn({ userId, params: { id: CASUAL }, body, headers: {} }, res).then(() => out);
}
const m = () => db.t('matches').find((r) => r.id === CASUAL)!;

test('the rule: 24 hours', () => {
  expect(UMPIRE_OFFER_TTL_MS).toBe(24 * 3600 * 1000);
  expect(liveUmpireOfferBy({ umpire_offer_by: FIRST, umpire_offer_at: HOURS(23) })).toBe(FIRST);
  expect(liveUmpireOfferBy({ umpire_offer_by: FIRST, umpire_offer_at: HOURS(25) })).toBeNull();
});

test('a fresh offer still holds the seat against the next person', async () => {
  db = mkDb(HOURS(2));
  const r = await call(selfAssignUmpire, NEXT);
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('OFFER_PENDING');
});

test('after 24 h unanswered the next person can offer', async () => {
  db = mkDb(HOURS(25));
  const r = await call(selfAssignUmpire, NEXT);
  expect(r.status).toBe(200);
  expect(r.body.offered).toBe(true);
  expect(m().umpire_offer_by).toBe(NEXT);
});

test('the creator can’t accept a lapsed offer; it is cleared', async () => {
  db = mkDb(HOURS(25));
  const r = await call(answerUmpireOffer, CREATOR, { accept: true });
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('OFFER_LAPSED');
  expect(m().umpire_id).toBeNull();
  expect(m().umpire_offer_by).toBeNull();
});
