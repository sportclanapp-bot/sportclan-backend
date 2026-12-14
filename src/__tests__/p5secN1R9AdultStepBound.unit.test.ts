/**
 * Phase 5 security, re-audit round 9 N1 · SEC-W-3o (PD-5, dormant while PARENT_APPROVAL_ENFORCED is off — real once
 * parent approval is switched on at launch): "I'm 18 now" was bound to nothing. Any `adult_confirmed` event of the
 * person, ever, counted; after an admin-approved correction to an under-18 date the old step still stood, so the profile
 * reappeared BY ITSELF on the new date's 18th birthday — the auditor's probe aud9ProbeAdultStepUnbound:
 *   tapped before: 01-06 hidden · 03-08 hidden · 03-09 hidden · 03-10 SHOWN · 03-11 SHOWN   (control: hidden every day)
 * Now the step stores the keyed fingerprint of the date it was made on and counts only while the date is that one —
 * the profile never reappears on a day derived from a changeable value; only the person's own act lifts the limits.
 */
import { fakeDb } from './helpers/fakeSupabase';

const K = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const V = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { targetUserHidden } from '../utils/blocks';
// eslint-disable-next-line import/first
import { clearConsentCache, consentState, limitedAmong, limitedBody, adultStepPrint } from '../utils/parentalConsent';
// eslint-disable-next-line import/first
import { confirmAdult } from '../controllers/parentalConsent.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r); return r;
};
const at = (day: string) => jest.useFakeTimers().setSystemTime(new Date(`${day}T06:00:00Z`));
beforeEach(() => { process.env.PARENT_APPROVAL_ENFORCED = 'on'; clearConsentCache(); });
afterEach(() => { jest.useRealTimers(); delete process.env.PARENT_APPROVAL_ENFORCED; });

const seed = (events: Array<Record<string, unknown>> = []) => {
  db = fakeDb({
    users: [
      { id: K, name: 'K', dob: '2008-12-20', show_dob: false, deleted_at: null, created_at: '2025-06-01T10:00:00Z' },
      { id: V, name: 'V', dob: '1980-01-01', show_dob: true, deleted_at: null, created_at: '2020-01-01T00:00:00Z' },
      { id: ADMIN, name: 'Admin', dob: '1980-01-01', is_admin: true, deleted_at: null, created_at: '2020-01-01T00:00:00Z' },
    ],
    parental_consents: [], parental_consent_events: events, blocks: [], user_blocks: [], dob_change_requests: [], admin_actions: [],
    tournament_invites: [], tie_fit_asks: [], team_members: [], match_participants: [], matches: [],
  });
};
const DAYS = ['2027-01-06', '2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11'];
const poll = async () => {
  const out: string[] = [];
  for (const day of DAYS) { at(day); clearConsentCache(); out.push(`${day.slice(5)}:${(await targetUserHidden(K, V)) ? 'hidden' : 'SHOWN'}`); }
  return out.join(' ');
};
/** The auditor's scenario: (tap "I'm 18 now" on 21 Dec 2026), then an adult → under-18 correction approved on 5 Jan. */
const scenario = async (tapFirst: boolean) => {
  seed();
  const steps: string[] = [];
  at('2026-12-21'); // 18 by 2008-12-20
  if (tapFirst) { clearConsentCache(); const t = await run(confirmAdult, K); steps.push(`tap:${t.statusCode}`); }
  at('2027-01-05');
  const rq = await run(requestDobChange, K, { dob: '2009-03-10' });
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body?.pending?.id, action: 'approve' });
  steps.push(`req:${rq.statusCode} approve:${ap.statusCode} dob=${(db.t('users') as any[]).find((u) => u.id === K).dob}`);
  return `${steps.join(' ')} | ${await poll()}`;
};

test('aud9 A1 (regression): an old "I\'m 18 now" does not survive an approved adult → under-18 change — no flip on the new 18th birthday', async () => {
  const never = await scenario(false);
  const tapped = await scenario(true); // (last: its rows are the ones read below)
  expect(tapped).toBe('tap:200 req:200 approve:200 dob=2009-03-10 | 01-06:hidden 03-08:hidden 03-09:hidden 03-10:hidden 03-11:hidden');
  expect(tapped.split(' | ')[1]).toBe(never.split(' | ')[1]); // identical to never having tapped: nothing derived from the date
  // the person's own act lifts it again, bound to the date they have now
  at('2027-03-12'); clearConsentCache();
  expect(limitedBody(await consentState(K)).code).toBe('ADULT_CONFIRM_NEEDED');
  expect((await run(confirmAdult, K)).body).toEqual({ ok: true, limited: false });
  const evs = (db.t('parental_consent_events') as any[]).filter((e) => e.action === 'adult_confirmed');
  expect(evs.map((e) => e.method)).toEqual([adultStepPrint(K, '2008-12-20'), adultStepPrint(K, '2009-03-10')]);
  expect(evs.every((e) => /^[0-9a-f]{32}$/.test(String(e.method)))).toBe(true); // a keyed fingerprint, no date
  expect(await targetUserHidden(K, V)).toBe(false);
});

test('a step counts only on the date it was made on: kept while unchanged; lapsed by any change (either way); unbound old steps never count', async () => {
  at('2027-01-10');
  // made on her present date → counts (both reads agree)
  seed([{ child_id: K, action: 'adult_confirmed', adult_confirmed: true, method: adultStepPrint(K, '2008-12-20') }]);
  expect([...(await limitedAmong([K]))]).toEqual([]);
  expect((await consentState(K)).limited).toBe(false);
  // her date moved by a day, still an adult and still "turned 18 on SportClan" → the step lapsed: limited again
  (db.t('users') as any[]).find((u) => u.id === K).dob = '2008-12-19'; clearConsentCache();
  expect([...(await limitedAmong([K]))]).toEqual([K]);
  expect(limitedBody(await consentState(K)).code).toBe('ADULT_CONFIRM_NEEDED');
  // a step logged before this binding (no fingerprint) never counts
  seed([{ child_id: K, action: 'adult_confirmed', adult_confirmed: true, method: null }]);
  expect([...(await limitedAmong([K]))]).toEqual([K]);
  expect((await consentState(K)).limited).toBe(true);
  // another person's step for her date doesn't count for her
  seed([{ child_id: K, action: 'adult_confirmed', adult_confirmed: true, method: adultStepPrint(V, '2008-12-20') }]);
  expect([...(await limitedAmong([K]))]).toEqual([K]);
});
