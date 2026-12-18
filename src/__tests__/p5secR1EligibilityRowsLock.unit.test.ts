/**
 * Phase 5 security, round-6 class sweep R1 (14 Dec 2026). Every confirmation that a player fits an event is safe only
 * while the age limits and the age-on day stay where they were — the eligibility lock. The lock was a settings stamp
 * written best effort (a failure swallowed), and the record was written BEFORE it: an organiser racing settings saves
 * could make the stamp fail after a confirmation, then move the limits (or the start date) and re-check her private
 * date against new ones. Now the eligibility rows themselves (an ask or a confirmation, any status) hold the lock, the
 * lock is written before the record, and a failed read counts as locked.
 */
import { fakeDb } from './helpers/fakeSupabase';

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
// the stamp can't be written (settings saves racing it): lockEligibility gives up silently
jest.mock('../utils/settingsKeys', () => ({ ...jest.requireActual('../utils/settingsKeys'), writeSettings: jest.fn(async () => { throw new Error('collided 5 times'); }) }));
// eslint-disable-next-line import/first
import { updateTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { recordFit, eligibilityLocked } from '../utils/eligibilityLock';

const run = async (fn: any, userId: string, body: object = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { id: EV }, query: {}, body, headers: {} } as any, r);
  return r;
};
const ev = () => db.t('tournaments').find((t) => t.id === EV)! as { id: string; settings: Record<string, unknown>; start_date: string };
const dobOf = (u: string) => (db.t('users').find((x: any) => x.id === u) as any)?.dob;

test('PROBE R1: a confirmation row locks the limits even when the stamp never landed', async () => {
  db = mkDb();
  // re-audit round 8 B2 (SEC-W-3m): with the stamp failing, her record is no longer made at all (the day isn't held)
  expect(await recordFit(ev(), KID, null, dobOf)).toBe(false);
  expect(db.t('tournament_invites')).toEqual([]);
  // a confirmation row that exists (made before this round, or with the stamp since cleared) still holds the lock
  db.t('tournament_invites').push({ id: 'i0', kind: 'eligibility', tournament_id: EV, user_id: KID, invited_by: KID, status: 'accepted', options: null });
  expect(ev().settings.eligibilityLockedAt).toBeUndefined(); // the stamp never landed
  expect(await eligibilityLocked(ev())).toBe(true);
  const edit = await run(updateTournament, ORG, { settings: { category: { underAge: 14 } } });
  expect(edit.statusCode).toBe(409);
  expect(edit.body.code).toBe('ELIGIBILITY_LOCKED');
});

test('an ask alone (someone asked to confirm they fit, not answered yet) holds the lock too', async () => {
  db = mkDb();
  db.t('tournament_invites').push({ id: 'i1', kind: 'eligibility', tournament_id: EV, user_id: KID, invited_by: ORG, status: 'pending', options: null });
  expect(await eligibilityLocked(ev())).toBe(true);
});

test('kept: an event nobody was asked about, with no entry, can still change its limits', async () => {
  db = mkDb();
  expect(await eligibilityLocked(ev())).toBe(false);
  db.t('tournament_invites').push({ id: 'i2', kind: 'entry', tournament_id: EV, user_id: KID, invited_by: ORG, status: 'pending', options: null });
  expect(await eligibilityLocked(ev())).toBe(false);
});

test('the lock is written before the record', async () => {
  db = mkDb();
  const order: string[] = [];
  const realFrom = db.client.from;
  (db.client as any).from = (t: string) => { if (t === 'tournament_invites') order.push('record'); if (t === 'tournaments') order.push('lock'); return realFrom(t); };
  const sk = jest.requireMock('../utils/settingsKeys') as { writeSettings: jest.Mock };
  sk.writeSettings.mockImplementationOnce(async () => { order.push('lock'); return { ok: true, settings: {}, row: { id: EV } }; });
  expect(await recordFit({ ...ev() }, KID, null, dobOf)).toBe(true);
  expect(order.indexOf('lock')).toBeGreaterThanOrEqual(0);
  expect(order.lastIndexOf('lock')).toBeLessThan(order.lastIndexOf('record'));
});
