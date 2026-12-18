/**
 * Phase 5 security, re-audit round 8 N3 (PD-5, while PARENT_APPROVAL_ENFORCED=on): visibility followed the private date.
 *  - 18th-birthday flip: a limited minor's profile (404, like no account) appeared by itself on the 18th birthday —
 *    aud8ProbeMinorFlip M1 "12-18 hidden · 12-19 hidden · 12-20 SHOWN · 12-21 SHOWN": a daily poll read the birth date.
 *    Now the limits lift only by the person's own act ("I'm 18 now" in Parent approval, logged) — never the calendar.
 *  - timing: a visible (approved) minor cost one more read than an adult (M2 "approved-minor reads=4 | adult reads=3").
 *    Now the same reads, whoever it is.
 */
import { fakeDb } from './helpers/fakeSupabase';

const K = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const V = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
const J = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { targetUserHidden } from '../utils/blocks';
// eslint-disable-next-line import/first
import { limitedAmong, consentState, clearConsentCache, limitedBody } from '../utils/parentalConsent';
// eslint-disable-next-line import/first
import { confirmAdult } from '../controllers/parentalConsent.controller';

const run = async (fn: any, userId: string) => {
  const r: any = { statusCode: 200, body: null }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: {}, query: {}, body: {}, headers: {} } as any, r); return r;
};
const at = (day: string) => jest.useFakeTimers().setSystemTime(new Date(`${day}T06:00:00Z`));
beforeEach(() => { process.env.PARENT_APPROVAL_ENFORCED = 'on'; clearConsentCache(); });
afterEach(() => { jest.useRealTimers(); delete process.env.PARENT_APPROVAL_ENFORCED; });

test('M1 (aud8): a limited minor does not appear by itself on the 18th birthday — only by their own "I\'m 18 now"', async () => {
  db = fakeDb({
    users: [{ id: K, name: 'K', dob: '2008-12-20', show_dob: false, deleted_at: null, created_at: '2025-06-01T10:00:00Z' }, { id: V, name: 'V', dob: '1980-01-01', show_dob: true, deleted_at: null, created_at: '2020-01-01T00:00:00Z' }],
    parental_consents: [], parental_consent_events: [], blocks: [], user_blocks: [],
  });
  const out: string[] = [];
  for (const day of ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']) {
    at(day);
    out.push(`${day}:${(await targetUserHidden(K, V)) ? 'hidden' : 'SHOWN'}`);
  }
  expect(out.join(' ')).toBe('2026-12-18:hidden 2026-12-19:hidden 2026-12-20:hidden 2026-12-21:hidden');
  // the person's own state says why, and their own act lifts it
  at('2026-12-21');
  clearConsentCache();
  expect(limitedBody(await consentState(K)).code).toBe('ADULT_CONFIRM_NEEDED');
  const ok = await run(confirmAdult, K);
  expect(ok.body).toEqual({ ok: true, limited: false });
  expect((db.t('parental_consent_events') as any[]).map((e) => `${e.child_id === K ? 'K' : '?'}:${e.action}:${e.adult_confirmed}`)).toEqual(['K:adult_confirmed:true']);
  expect(await targetUserHidden(K, V)).toBe(false);
});

test('M1 as the auditor wrote it (no sign-up time in the read): still no flip — an unknown sign-up time fails closed', async () => {
  db = fakeDb({
    users: [{ id: K, name: 'K', dob: '2008-12-20', show_dob: false, deleted_at: null }, { id: V, name: 'V', dob: '1980-01-01', show_dob: true, deleted_at: null }],
    parental_consents: [], parental_consent_events: [], blocks: [], user_blocks: [],
  });
  const out: string[] = [];
  for (const day of ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']) { at(day); out.push(`${day}:${(await targetUserHidden(K, V)) ? 'hidden' : 'SHOWN'}`); }
  expect(out.join(' ')).toBe('2026-12-18:hidden 2026-12-19:hidden 2026-12-20:hidden 2026-12-21:hidden');
  expect(await targetUserHidden(V, K)).toBe(false); // an adult long before any account: not held
});

test('"I\'m 18 now" before 18 is refused; for someone never limited it changes nothing', async () => {
  db = fakeDb({
    users: [{ id: K, name: 'K', dob: '2008-12-20', created_at: '2025-06-01T10:00:00Z', deleted_at: null }, { id: A, name: 'A', dob: '1990-01-01', created_at: '2025-06-01T10:00:00Z', deleted_at: null }],
    parental_consents: [], parental_consent_events: [],
  });
  at('2026-12-19');
  expect(`${(await run(confirmAdult, K)).statusCode}:${(await run(confirmAdult, K)).body?.code}`).toBe('400:NOT_ADULT_YET');
  expect((await run(confirmAdult, A)).body).toEqual({ ok: true, limited: false });
  expect(db.t('parental_consent_events')).toEqual([]);
});

test('M2 (aud8): the same reads for an approved minor, an adult, a limited minor and an 18-year-old (no timing tell)', async () => {
  db = fakeDb({
    users: [
      { id: K, name: 'K', dob: '2010-01-01', deleted_at: null, created_at: '2025-01-01T00:00:00Z' },
      { id: A, name: 'A', dob: '1990-01-01', deleted_at: null, created_at: '2025-01-01T00:00:00Z' },
      { id: J, name: 'J', dob: '2011-01-01', deleted_at: null, created_at: '2025-01-01T00:00:00Z' },
      { id: V, name: 'V', dob: '1980-01-01', deleted_at: null, created_at: '2020-01-01T00:00:00Z' },
    ],
    parental_consents: [{ child_id: K, status: 'approved' }], parental_consent_events: [], blocks: [], user_blocks: [],
  });
  at('2026-12-15');
  const calls: string[] = []; const from = db.client.from.bind(db.client); (db.client as any).from = (t: string) => { calls.push(t); return from(t); };
  const reads = async (u: string) => { calls.length = 0; await limitedAmong([u]); return [...calls].sort().join(','); };
  const minor = await reads(K); const adult = await reads(A); const limited = await reads(J);
  expect(minor).toBe('parental_consent_events,parental_consents,users');
  expect(adult).toBe(minor);
  expect(limited).toBe(minor);
  const view = async (u: string) => { calls.length = 0; const h = await targetUserHidden(u, V); return `${h ? 'hidden' : 'shown'}:${[...calls].sort().join(',')}`; };
  expect((await view(K)).split(':')[1]).toBe((await view(A)).split(':')[1]);
});

test('kept: an adult who joined as one, and a minor a parent approved, are never held at 18', async () => {
  db = fakeDb({
    users: [
      { id: A, name: 'A', dob: '1990-01-01', deleted_at: null, created_at: '2025-01-01T00:00:00Z' },
      { id: K, name: 'K', dob: '2008-12-20', deleted_at: null, created_at: '2025-01-01T00:00:00Z' },
      { id: J, name: 'J', dob: '2008-06-01', deleted_at: null, created_at: '2026-07-01T00:00:00Z' }, // joined at 18
    ],
    parental_consents: [{ child_id: K, status: 'approved' }], parental_consent_events: [],
  });
  at('2026-12-21');
  expect([...(await limitedAmong([A, K, J]))]).toEqual([]);
  // and a limited minor is still limited while a minor
  db.t('users').push({ id: V, name: 'V', dob: '2012-01-01', deleted_at: null, created_at: '2025-01-01T00:00:00Z' });
  expect([...(await limitedAmong([V]))]).toEqual([V]);
});
