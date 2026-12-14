/**
 * Phase 5 security SEC-W-3 (S-5; Dipak 12 Dec 2026): an organiser could read anyone's exact birth date by bisection —
 * move their own event's age limit a day at a time and add / preview the player ("over the age limit" or not).
 *  - a player whose date of birth is private reads "doesn't meet this event's rules" (no rule named);
 *  - the age / birth-date / gender limits lock once the first entry exists, or once an organiser's check has run the
 *    age limits against a private birth date (settings.eligibilityLockedAt) — the organiser is told why.
 */
import { fakeDb } from './helpers/fakeSupabase';
// (SEC-W-3b: the organiser's add of a private birth date is a request to confirm — see p5secW3bNoVerdictOnPrivateDob)

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB
const PUB = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // shows DOB
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = (settings: Record<string, unknown> = { v: 1, category: { underAge: 13 } }, entries: Array<Record<string, unknown>> = []) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: '2010-03-04', show_dob: false },
    { id: PUB, name: 'Pavan', username: 'pavan', gender: 'male', dob: '2010-03-04', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'U13 Singles', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings, start_date: '2026-12-20', entry_kind: 'singles', fixtures_generated: false, format: 'knockout' }],
  tournament_entries: entries,
});
let db = mkDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { updateTournament, getTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { categoryProblem } from '../utils/tournamentSettings';

const run = async (fn: any, userId: string, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { id: EV }, query: {}, body, headers: {} } as any, r);
  return r;
};
const settings = () => (db.t('tournaments').find((t) => t.id === EV)!.settings ?? {}) as Record<string, unknown>;
const on = new Date('2026-12-20');

test('a private birth date: “doesn’t meet this event’s rules”, no rule named; a shown one keeps the reason', () => {
  for (const c of [{ underAge: 13 }, { minAge: 18 }, { bornFrom: '2012-01-01' }, { bornTo: '2000-01-01' }]) {
    expect(categoryProblem(c, [{ name: 'Kiran', dob: '2010-03-04', dobPrivate: true }], on)).toBe('Kiran doesn’t meet this event’s rules.');
    expect(categoryProblem(c, [{ name: 'Pavan', dob: '2010-03-04', dobPrivate: false }], on)).toMatch(/age limit/);
  }
  expect(categoryProblem({ pairAgeMin: 90 }, [{ name: 'A', dob: '2000-01-01', dobPrivate: true }, { name: 'B', dob: '2000-01-01' }], on)).toBe('A and B don’t meet this event’s rules.');
});

// SEC-W-3b (audit B1, 13 Dec 2026): the organiser's add no longer reads a verdict off a private birth date at all —
// the player confirms they fit (p5secW3bNoVerdictOnPrivateDob); the lock stays.
test('the organiser’s add of a private-DOB player reads no verdict (they confirm they fit), and locks the age / gender limits', async () => {
  db = mkDb();
  const r = await run(addPlayersEntry, ORG, { user_ids: [KID] });
  expect(r.statusCode).toBe(200);
  expect(r.body).toEqual(expect.objectContaining({ entry: null, confirm_fit: true }));
  expect(r.body.notice).toMatch(/^Sent — Kiran confirms they fit this event/);
  expect(settings().eligibilityLockedAt).toEqual(expect.any(String));
  const edit = await run(updateTournament, ORG, { settings: { category: { underAge: 14 } } });
  expect(edit.statusCode).toBe(409);
  expect(edit.body.code).toBe('ELIGIBILITY_LOCKED');
  expect((settings().category as { underAge: number }).underAge).toBe(13);
});

test('a player who shows their birth date: the reason, and no lock (the organiser can still fix the limit)', async () => {
  db = mkDb();
  const r = await run(addPlayersEntry, ORG, { user_ids: [PUB] });
  expect(r.body.error).toMatch(/over the age limit/);
  expect(settings().eligibilityLockedAt).toBeUndefined();
  const edit = await run(updateTournament, ORG, { settings: { category: { underAge: 17 } } });
  expect(edit.statusCode).toBe(200);
});

test('once the first entry exists the limits are locked; a non-eligibility part (the rating band) can still change', async () => {
  db = mkDb({ v: 1, category: { underAge: 13 } }, [{ id: 'e1', tournament_id: EV, team_id: 't1', status: 'approved' }]);
  const edit = await run(updateTournament, ORG, { settings: { category: { underAge: 15 } } });
  expect(edit.statusCode).toBe(409);
  expect(edit.body.error).toMatch(/can’t change now/);
  const gender = await run(updateTournament, ORG, { settings: { category: { underAge: 13, gender: 'women' } } });
  expect(gender.body.code).toBe('ELIGIBILITY_LOCKED');
  const rating = await run(updateTournament, ORG, { settings: { category: { underAge: 13, maxRating: 1500 } } });
  expect(rating.statusCode).toBe(200);
});

test('the organiser’s tournament says eligibility_locked (the edit screen says so up front)', async () => {
  db = mkDb({ v: 1, category: { underAge: 13 } }, [{ id: 'e1', tournament_id: EV, team_id: 't1', status: 'approved' }]);
  const r = await run(getTournament, ORG);
  expect(r.statusCode).toBe(200);
  expect(r.body.tournament.eligibility_locked).toBe(true);
  db = mkDb();
  expect((await run(getTournament, ORG)).body.tournament.eligibility_locked).toBe(false);
});
