/**
 * PD-5 (Dipak, 4 Dec 2026; built 12 Dec 2026) · parent approval for under-18 users (DPDP Rule 10).
 * Spec: sportclan-v2/test-plan/personas/DECISIONS.md "PD-5 · parent approval". Decisions: test-plan/phase5-early/EARLY_LOG.md.
 * An under-18 account (by DOB) asks a parent by mobile; the parent approves on their own account with an OTP to their
 * own number (+ "18 or over" + "parent / guardian"); until then the child is limited; the parent can withdraw (child
 * signed out, locked); every step is logged. Limits apply only with PARENT_APPROVAL_ENFORCED=on.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
let missingTables = false;
const missing = () => { const b: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: any) => ok({ data: null, error: { code: 'PGRST205', message: 'no table' } }) : () => b) }); return b; };
jest.mock('../utils/supabase', () => ({ get supabase() { return { from: (t: string) => (missingTables && t.startsWith('parental') ? missing() : db.client.from(t)) }; } }));
const reauth = jest.fn(async (_req: unknown, _u: string): Promise<unknown> => null);
jest.mock('../utils/reauth', () => ({ reauthRefusal: (req: unknown, u: string) => reauth(req, u) }));
const notified: Array<{ userId: string; type: string }> = [];
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(async (a: { userId: string; type: string }) => { notified.push(a); }),
  notifyUnlessBlocked: jest.fn(async (_actor: string, a: { userId: string; type: string }) => { notified.push(a); }), // Phase 5 S-8
}));
const revoked: string[] = [];
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn(async (u: string) => { revoked.push(u); return 0; }) }));
// eslint-disable-next-line import/first
import {
  ageOnDay, isMinorDob, indiaToday, refuseLimitedMinor, refuseLimitedTarget, limitedAmong, consentState,
  clearConsentCache, dobChangeRefusal, signupDobRefusal,
} from '../utils/parentalConsent';
// eslint-disable-next-line import/first
import { exportData } from '../controllers/account.controller';
// eslint-disable-next-line import/first
import { getMyParentalState, requestParentApproval, listMyChildren, approveChild, withdrawChild, maskPhone } from '../controllers/parentalConsent.controller';

const CHILD = '11111111-1111-4111-8111-000000000001';
const PARENT = '11111111-1111-4111-8111-000000000002';
const OTHER = '11111111-1111-4111-8111-000000000003';
const KIDPARENT = '11111111-1111-4111-8111-000000000004';
const ADULT = '11111111-1111-4111-8111-000000000005';
const yearsAgo = (n: number, dayShift = 0) => {
  const t = indiaToday();
  const d = new Date(Date.UTC(Number(t.slice(0, 4)) - n, Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)) + dayShift));
  return d.toISOString().slice(0, 10);
};
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const OLD_ACCOUNT = '2025-01-01T00:00:00Z'; // SEC-W-5: an approver's account older than the request
const seed = (consents: Array<Record<string, unknown>> = []) => fakeDb({
  users: [
    { id: CHILD, name: 'Kiran', username: 'kiran', phone: '+919811111111', dob: yearsAgo(14), created_at: OLD_ACCOUNT },
    { id: PARENT, name: 'Meera', username: 'meera', phone: '9822222222', dob: yearsAgo(40), created_at: OLD_ACCOUNT }, // a legacy 10-digit form
    { id: OTHER, name: 'Ravi', username: 'ravi', phone: '+919833333333', dob: null, created_at: OLD_ACCOUNT },
    { id: KIDPARENT, name: 'Teen', username: 'teen', phone: '+919844444444', dob: yearsAgo(16), created_at: OLD_ACCOUNT },
    { id: ADULT, name: 'Asha', username: 'asha', phone: '+919855555555', dob: yearsAgo(25), created_at: OLD_ACCOUNT },
  ],
  parental_consents: consents,
  parental_consent_events: [],
});
const pending = { child_id: CHILD, parent_phone: '+919822222222', parent_id: null, status: 'pending', requested_at: '2026-12-12T00:00:00Z' };
const call = async (fn: (req: any, res: any) => unknown, userId: string, body: unknown = {}, params: Record<string, string> = {}) => {
  const r = res(); await fn({ userId, body, params, headers: {} }, r); return r;
};
const guard = async (mw: (req: any, res: any, next: () => void) => unknown, userId: string, body: unknown = {}) => {
  const r = res(); let passed = false; await mw({ userId, body }, r, () => { passed = true; }); return { passed, r };
};

beforeEach(() => {
  db = seed(); missingTables = false; clearConsentCache(); notified.length = 0; revoked.length = 0;
  reauth.mockReset(); reauth.mockResolvedValue(null);
  process.env.PARENT_APPROVAL_ENFORCED = 'on'; delete process.env.SIGNUP_REQUIRE_DOB;
});
afterAll(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

describe('PD-5 · who is a minor (A-1)', () => {
  test('under 18 on the day, by India’s date; the 18th birthday ends it; no DOB is not a minor', () => {
    expect(ageOnDay('2008-12-13', '2026-12-12')).toBe(17);
    expect(ageOnDay('2008-12-12', '2026-12-12')).toBe(18);
    expect(isMinorDob(yearsAgo(18, 1))).toBe(true); // 18 tomorrow
    expect(isMinorDob(yearsAgo(18))).toBe(false); // 18 today
    expect(isMinorDob(yearsAgo(10))).toBe(true);
    expect(isMinorDob(null)).toBe(false);
    expect(isMinorDob('junk')).toBe(false);
  });
});

describe('PD-5 · the limits (A-5) and the switch (W-2)', () => {
  test('a minor with no approval is refused on a limited route; an adult and a no-DOB account pass', async () => {
    let g = await guard(refuseLimitedMinor, CHILD);
    expect(g.passed).toBe(false);
    expect(g.r.statusCode).toBe(403);
    expect(g.r.body.code).toBe('PARENT_APPROVAL_NEEDED');
    expect((await guard(refuseLimitedMinor, ADULT)).passed).toBe(true);
    expect((await guard(refuseLimitedMinor, OTHER)).passed).toBe(true);
    db = seed([pending]); clearConsentCache();
    g = await guard(refuseLimitedMinor, CHILD);
    expect(g.r.body.code).toBe('PARENT_APPROVAL_NEEDED'); // pending is still limited
  });
  test('approved passes; withdrawn is locked with its own code', async () => {
    db = seed([{ ...pending, status: 'approved' }]);
    expect((await guard(refuseLimitedMinor, CHILD)).passed).toBe(true);
    db = seed([{ ...pending, status: 'withdrawn' }]); clearConsentCache();
    const g = await guard(refuseLimitedMinor, CHILD);
    expect(g.passed).toBe(false);
    expect(g.r.body.code).toBe('PARENT_WITHDREW');
  });
  test('switched off (the default): nothing is limited', async () => {
    delete process.env.PARENT_APPROVAL_ENFORCED;
    expect((await guard(refuseLimitedMinor, CHILD)).passed).toBe(true);
    expect((await limitedAmong([CHILD])).size).toBe(0);
    expect((await guard(refuseLimitedTarget('user_id'), ADULT, { user_id: CHILD })).passed).toBe(true);
  });
  test('others: limitedAmong finds the limited ones; a DM / group / team add naming one is refused', async () => {
    db = seed([{ child_id: KIDPARENT, parent_phone: '+919800000000', status: 'approved' }]);
    expect([...(await limitedAmong([CHILD, KIDPARENT, ADULT, OTHER]))]).toEqual([CHILD]);
    const g = await guard(refuseLimitedTarget('member_ids'), ADULT, { member_ids: [OTHER, CHILD] });
    expect(g.passed).toBe(false);
    expect(g.r.body.code).toBe('USER_NEEDS_PARENT_APPROVAL');
    expect((await guard(refuseLimitedTarget('other_user_id', 'user_id'), ADULT, { user_id: KIDPARENT })).passed).toBe(true);
  });
  test('the state is cached for a minute and dropped on every write', async () => {
    expect((await consentState(CHILD)).limited).toBe(true);
    db.t('parental_consents').push({ ...pending, status: 'approved' });
    expect((await consentState(CHILD)).limited).toBe(true); // cached
    clearConsentCache();
    expect((await consentState(CHILD)).limited).toBe(false);
  });
});

describe('PD-5 · the child asks a parent (spec 2)', () => {
  test('a minor asks by mobile: pending, logged, the parent (an account on that number) gets an in-app note', async () => {
    const r = await call(requestParentApproval, CHILD, { parent_phone: '98222 22222' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toEqual({ ok: true, status: 'pending', parent_phone: '+91 98•••••222' });
    expect(db.t('parental_consents')).toEqual([expect.objectContaining({ child_id: CHILD, parent_phone: '+919822222222', status: 'pending' })]);
    expect(db.t('parental_consent_events')).toEqual([expect.objectContaining({ child_id: CHILD, action: 'requested', parent_phone: '+919822222222' })]);
    expect(notified).toEqual([expect.objectContaining({ userId: PARENT, type: 'parent_approval_request' })]);
    const me = await call(getMyParentalState, CHILD);
    expect(me.body).toEqual(expect.objectContaining({ enforced: true, minor: true, status: 'pending', limited: true, parent_phone: '+91 98•••••222' }));
  });
  test('refused: an adult, a bad number, the child’s own number; after a withdrawal the child can’t ask anyone else', async () => {
    expect((await call(requestParentApproval, ADULT, { parent_phone: '9822222222' })).body.code).toBe('NOT_A_MINOR');
    expect((await call(requestParentApproval, CHILD, { parent_phone: '12345' })).body.code).toBe('INVALID_PHONE');
    expect((await call(requestParentApproval, CHILD, { parent_phone: '9811111111' })).body.code).toBe('OWN_PHONE');
    db = seed([{ ...pending, status: 'withdrawn' }]);
    const r = await call(requestParentApproval, CHILD, { parent_phone: '9833333333' });
    expect(r.statusCode).toBe(409);
    expect(r.body.code).toBe('CONSENT_WITHDRAWN');
    expect(db.t('parental_consents')[0]!.parent_phone).toBe('+919822222222');
  });
  test('while pending the number can be changed; once approved it can’t', async () => {
    db = seed([pending]);
    expect((await call(requestParentApproval, CHILD, { parent_phone: '9833333333' })).statusCode).toBe(200);
    expect(db.t('parental_consents')[0]!.parent_phone).toBe('+919833333333');
    db.t('parental_consents')[0]!.status = 'approved';
    expect((await call(requestParentApproval, CHILD, { parent_phone: '9822222222' })).body.code).toBe('ALREADY_APPROVED');
  });
  test('migration 186 not run yet: a clear 503, not a 500', async () => {
    missingTables = true;
    const r = await call(requestParentApproval, CHILD, { parent_phone: '9822222222' });
    expect(r.statusCode).toBe(503);
    expect(r.body.code).toBe('PARENT_APPROVAL_NOT_READY');
  });
});

describe('PD-5 · the parent approves on their own account (spec 3, 7)', () => {
  const ok = { adult: true, guardian: true, consent_version: 'draft-0', reauth_code: '123456' };
  test('the parent sees the request; approving with the two ticks and an OTP lifts the limits; logged with the method', async () => {
    db = seed([pending]);
    const list = await call(listMyChildren, PARENT);
    expect(list.body.children).toEqual([expect.objectContaining({ child_id: CHILD, name: 'Kiran', status: 'pending' })]);
    expect((await call(listMyChildren, OTHER)).body.children).toEqual([]);
    const r = await call(approveChild, PARENT, ok, { childId: CHILD });
    expect(r.statusCode).toBe(200);
    expect(r.body.status).toBe('approved');
    expect(reauth).toHaveBeenCalledTimes(1);
    expect(db.t('parental_consents')[0]).toEqual(expect.objectContaining({ status: 'approved', parent_id: PARENT, method: 'otp_reauth', consent_version: 'draft-0' }));
    expect(db.t('parental_consent_events')).toEqual([expect.objectContaining({
      child_id: CHILD, parent_id: PARENT, action: 'approved', method: 'otp_reauth', consent_version: 'draft-0', adult_confirmed: true, guardian_confirmed: true,
    })]);
    expect((await guard(refuseLimitedMinor, CHILD)).passed).toBe(true);
    expect(notified.some((n) => n.userId === CHILD && n.type === 'parent_approval_approved')).toBe(true);
  });
  test('only the number the child typed; both ticks; an OTP (not a password); an adult; not oneself', async () => {
    db = seed([pending]);
    expect((await call(approveChild, OTHER, ok, { childId: CHILD })).statusCode).toBe(404);
    expect((await call(approveChild, PARENT, { ...ok, guardian: false }, { childId: CHILD })).body.code).toBe('CONFIRM_BOTH');
    expect((await call(approveChild, PARENT, { ...ok, adult: 'yes' }, { childId: CHILD })).body.code).toBe('CONFIRM_BOTH');
    expect((await call(approveChild, PARENT, { ...ok, consent_version: '' }, { childId: CHILD })).body.code).toBe('CONSENT_VERSION');
    expect((await call(approveChild, PARENT, { ...ok, current_password: 'pw' }, { childId: CHILD })).body.code).toBe('PARENT_OTP_REQUIRED');
    reauth.mockResolvedValueOnce({ status: 403, body: { error: 'x', code: 'REAUTH_REQUIRED' } });
    expect((await call(approveChild, PARENT, ok, { childId: CHILD })).body.code).toBe('REAUTH_REQUIRED');
    db.t('users').find((u) => u.id === PARENT)!.dob = yearsAgo(17);
    expect((await call(approveChild, PARENT, ok, { childId: CHILD })).body.code).toBe('NOT_ADULT');
    expect((await call(approveChild, CHILD, ok, { childId: CHILD })).body.code).toBe('NOT_YOUR_CHILD');
    expect(db.t('parental_consents')[0]!.status).toBe('pending');
    expect(db.t('parental_consent_events')).toEqual([]);
  });
});

describe('PD-5 · the parent withdraws (spec 5)', () => {
  test('W-4: a withdrawal logs, signs the child out and STARTS the normal account deletion; the parent sees the date', async () => {
    db = seed([{ ...pending, status: 'approved', parent_id: PARENT }]);
    db.t('push_tokens').push({ user_id: CHILD, token: 'ExponentPushToken[x]' });
    const before = Date.now();
    const r = await call(withdrawChild, PARENT, {}, { childId: CHILD });
    expect(r.statusCode).toBe(200);
    expect(db.t('parental_consents')[0]!.status).toBe('withdrawn');
    expect(revoked).toEqual([CHILD]);
    expect(db.t('parental_consent_events')).toEqual([expect.objectContaining({ action: 'withdrawn', parent_id: PARENT })]);
    // The same pipeline as Delete account: deleted now, personal fields scrubbed, push tokens gone.
    const kid = db.t('users').find((u) => u.id === CHILD)!;
    expect(kid.deleted_at).toBe(r.body.deleted_at);
    expect(Date.parse(kid.deleted_at)).toBeGreaterThanOrEqual(before);
    expect(kid).toEqual(expect.objectContaining({ name: 'Deleted User', username: `deleted_${CHILD.slice(0, 8)}`, dob: null, email: null }));
    expect(db.t('push_tokens')).toEqual([]);
    expect(Date.parse(r.body.purge_on) - Date.parse(r.body.deleted_at)).toBe(30 * 86_400_000);
    // The parent's list keeps the closed account with its date; nothing left to approve or withdraw.
    const list = await call(listMyChildren, PARENT);
    expect(list.body.children).toEqual([expect.objectContaining({ child_id: CHILD, status: 'withdrawn', name: 'Deleted User', purge_on: r.body.purge_on })]);
    expect((await call(withdrawChild, PARENT, {}, { childId: CHILD })).body.code).toBe('NOTHING_TO_WITHDRAW');
    const again = await call(approveChild, PARENT, { adult: true, guardian: true, consent_version: 'draft-0', reauth_code: '1' }, { childId: CHILD });
    expect(again.statusCode).toBe(410);
    expect(again.body.code).toBe('CHILD_ACCOUNT_CLOSED');
  });
  test('W-4: a withdrawal whose deletion didn’t run can be sent again (logged once)', async () => {
    db = seed([{ ...pending, status: 'withdrawn', parent_id: PARENT, withdrawn_at: '2026-12-12T00:00:00Z' }]);
    const r = await call(withdrawChild, PARENT, {}, { childId: CHILD });
    expect(r.statusCode).toBe(200);
    expect(r.body.withdrawn_at).toBe('2026-12-12T00:00:00Z');
    expect(db.t('parental_consent_events')).toEqual([]);
    expect(db.t('users').find((u) => u.id === CHILD)!.deleted_at).toBeTruthy();
  });
  // integration/next (p5-early W-4 + p5-sec2 SEC-W-6 merged): a declined request is kept as 'declined' (SQL 188) and logged
  // 'declined' (SEC-W-6, p5secW6PendingWithdrawIsDecline) instead of W-4's dropped row; W-4's outcome for the child holds:
  // nothing is closed, no session revoked, and the child can name another number.
  test('declining a request (never approved) is a decline — nothing is closed; the child can ask again', async () => {
    db = seed([pending]);
    const r = await call(withdrawChild, PARENT, {}, { childId: CHILD });
    expect(r.body).toEqual({ ok: true, status: 'declined', declined_at: expect.any(String) });
    expect(db.t('parental_consents')).toEqual([expect.objectContaining({ child_id: CHILD, status: 'declined' })]);
    expect(db.t('parental_consent_events')).toEqual([expect.objectContaining({ action: 'declined' })]);
    expect(db.t('users').find((u) => u.id === CHILD)!.deleted_at).toBeUndefined();
    expect(revoked).toEqual([]);
    expect((await call(requestParentApproval, CHILD, { parent_phone: '9833333333' })).statusCode).toBe(200);
  });
  test('W-4: Delete account and the withdrawal share one pipeline (no second one)', () => {
    const acc = readFileSync(join(__dirname, '..', 'controllers/account.controller.ts'), 'utf8');
    expect(acc).toMatch(/export async function deleteAccount\(req[\s\S]{0,1200}const done = await deleteAccountCore\(userId\);/);
    const pc = readFileSync(join(__dirname, '..', 'controllers/parentalConsent.controller.ts'), 'utf8');
    expect(pc).toMatch(/const done = await deleteAccountCore\(got\.row\.child_id\);/);
    expect(pc).not.toMatch(/from\('users'\)\.update/);
  });
  test('another number can’t withdraw', async () => {
    db = seed([{ ...pending, status: 'approved' }]);
    expect((await call(withdrawChild, ADULT, {}, { childId: CHILD })).statusCode).toBe(404);
    expect(db.t('parental_consents')[0]!.status).toBe('approved');
    expect(revoked).toEqual([]);
  });
});

describe('PD-5 · DOB lock (A-7) and DOB at sign-up (W-3)', () => {
  test('a minor can’t change or clear their DOB; an adult can; off when the limits are off', () => {
    expect(dobChangeRefusal(yearsAgo(14), yearsAgo(30))?.code).toBe('DOB_LOCKED_MINOR');
    expect(dobChangeRefusal(yearsAgo(14), null)?.code).toBe('DOB_LOCKED_MINOR');
    expect(dobChangeRefusal(yearsAgo(14), yearsAgo(14))).toBeNull();
    expect(dobChangeRefusal(yearsAgo(30), yearsAgo(14))).toBeNull();
    expect(dobChangeRefusal(null, yearsAgo(14))).toBeNull();
    delete process.env.PARENT_APPROVAL_ENFORCED;
    expect(dobChangeRefusal(yearsAgo(14), yearsAgo(30))).toBeNull();
  });
  test('W-3 (Dipak: YES): sign-up requires a DOB by default; SIGNUP_REQUIRE_DOB=off (the local test backend) turns it off', () => {
    expect(signupDobRefusal(undefined)).toEqual({ error: 'Please add your date of birth.', code: 'DOB_REQUIRED' });
    expect(signupDobRefusal('')?.code).toBe('DOB_REQUIRED');
    process.env.SIGNUP_REQUIRE_DOB = 'off';
    expect(signupDobRefusal(undefined)).toBeNull();
    process.env.SIGNUP_REQUIRE_DOB = 'on';
    expect(signupDobRefusal(undefined)?.code).toBe('DOB_REQUIRED');
    expect(signupDobRefusal(' ')?.code).toBe('DOB_REQUIRED');
    expect(signupDobRefusal('2010-01-01')).toBeNull();
  });
  test('maskPhone keeps the first two and last three digits', () => {
    expect(maskPhone('+919876543210')).toBe('+91 98•••••210');
    expect(maskPhone(null)).toBeNull();
  });
});

describe('PD-5 · wired (source scan)', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  test('the limited routes carry the guard', () => {
    const lines = (p: string) => src(p).split('\n');
    const has = (p: string, frag: string) => expect(lines(p).find((l) => l.includes(frag)) ?? `${frag} missing`).toMatch(/refuseLimited(Minor|Target)/);
    has('routes/teams.routes.ts', "router.post('/', ");
    has('routes/teams.routes.ts', "router.post('/join'");
    has('routes/teams.routes.ts', "router.post('/:id/join-requests'");
    has('routes/teams.routes.ts', "router.post('/:id/members'");
    has('routes/invites.routes.ts', "router.patch('/:id'");
    for (const f of ["router.post('/join'", "router.post('/:id/entries',", "router.post('/:id/enter-self'", "router.post('/:id/entries/players'", "router.post('/:id/pair-invites'", "router.post('/:id/pair-invites/:inviteId"]) has('routes/tournaments.routes.ts', f);
    has('routes/matches.routes.ts', "router.post('/:id/join',");
    has('routes/matches.routes.ts', "router.post('/:id/join-requests'");
    has('routes/community.routes.ts', "router.post('/posts',");
    has('routes/profilePosts.routes.ts', "router.post('/',");
    has('routes/messages.routes.ts', "router.post('/dm'");
    has('routes/messages.routes.ts', "router.post('/groups',");
    expect(src('routes/messages.routes.ts')).toMatch(/router\.use\(\(req, res, next\) => \(req\.method === 'GET' && req\.path === '\/unread-count' \? next\(\) : refuseLimitedMinor/);
    expect(src('index.ts')).toMatch(/app\.use\('\/parental', parentalRoutes\)/);
  });
  test('profile, search, Discover and Rival hide a limited child; sign-up and Edit profile apply the DOB rules', () => {
    expect(src('controllers/users.controller.ts')).toMatch(/if \(other && \(await limitedAmong\(\[id\]\)\)\.has\(id\)\) return res\.status\(404\)/);
    expect(src('controllers/users.controller.ts').match(/if \(!limited\.has\(u\.id\)\) userMap\.set/g)).toHaveLength(2);
    expect(src('controllers/search.controller.ts')).toMatch(/if \(limited\.has\(r\.id\)\) return false;/);
    expect(src('controllers/users.controller.ts')).toMatch(/const lock = dobChangeRefusal\(/);
    expect(src('controllers/auth.controller.ts')).toMatch(/const dobNeeded = signupDobRefusal\(dob\);[^\n]*\n\s+if \(dobNeeded\) return res\.status\(400\)/);
  });
});

describe('PD-5 · the child’s data export carries the approval record', () => {
  const exportOf = async () => {
    const r: any = { headers: {}, body: '' };
    r.setHeader = (k: string, v: string) => { r.headers[k] = v; };
    r.status = () => r; r.json = (b: unknown) => { r.body = JSON.stringify(b); return r; }; r.send = (b: string) => { r.body = b; return r; };
    await exportData({ userId: CHILD, body: {}, headers: {} } as never, r);
    return JSON.parse(r.body);
  };
  test('the events, without the parent’s number; before migration 186 an empty section, not a failed one', async () => {
    db = seed();
    db.t('parental_consent_events').push({ child_id: CHILD, parent_phone: '+919822222222', action: 'approved', method: 'otp_reauth', consent_version: 'draft-0', adult_confirmed: true, guardian_confirmed: true, created_at: '2026-12-12T00:00:00Z' });
    const out = await exportOf();
    expect(out.parent_approval).toEqual([expect.objectContaining({ action: 'approved', method: 'otp_reauth' })]);
    // The fake ignores the column list: the list itself names no parent number.
    expect(readFileSync(join(__dirname, '..', 'controllers/account.controller.ts'), 'utf8')).toMatch(/exportAll\('parental_consent_events', 'action, method, consent_version, adult_confirmed, guardian_confirmed, created_at'/);
    missingTables = true;
    const out2 = await exportOf();
    expect(out2.parent_approval).toEqual([]);
    expect(out2.incompleteSections).not.toContain('parent_approval');
  });
});
