/**
 * Phase 5 security re-audit N3-b (AUDIT_FIXES_2, 14 Dec 2026): the PD-5 target guard (`refuseLimitedTarget`, on
 * POST /messages/dm, /messages/groups, /messages/groups/:id/members, /teams/:id/members, /invites) caught the error
 * `limitedAmong` now throws and called next() — a DM, a group, a team add or a play invite went ahead with a limited
 * child whenever the read failed. Now a failed read answers 503 ("try again") and nothing goes ahead.
 * The re-auditor's probe (aud2ProbeB2N3, guard part) is the first test.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
// eslint-disable-next-line import/first
import { refuseLimitedTarget } from '../utils/parentalConsent';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = uid(1); const CHILD = uid(7); const ADULT = uid(8);
let usersFail = false;
beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on'; usersFail = false; mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:users') {
      if (usersFail) return { data: null, error: { code: '57014', message: 'timeout' } };
      const c = q.find((x) => x.startsWith('in:["id"'));
      const ids = c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : [];
      return { data: ids.map((id) => ({ id, dob: id === CHILD ? '2015-01-01' : '1990-01-01' })) };
    }
    if (q[0] === 'from:parental_consents') return { data: [] };
    return { data: [] };
  };
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });
const guard = async (field: string, value: unknown) => {
  const r = res(); const next = jest.fn();
  await refuseLimitedTarget(field)({ userId: ME, body: { [field]: value } } as any, r, next);
  return { r, next };
};

test('PROBE aud2 N3-b: the users read fails → nothing goes ahead (503, next not called) — for every field the routes guard', async () => {
  usersFail = true;
  for (const [field, value] of [['member_ids', [ADULT, CHILD]], ['user_id', CHILD], ['other_user_id', CHILD], ['receiver_id', CHILD]] as const) {
    const { r, next } = await guard(field, value);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(503);
    expect(r.body.code).toBe('TRY_AGAIN');
  }
});

test('the read works: a limited child is refused, an adult goes ahead', async () => {
  const kid = await guard('user_id', CHILD);
  expect(kid.next).not.toHaveBeenCalled();
  expect(kid.r.statusCode).toBe(403);
  const ok = await guard('user_id', ADULT);
  expect(ok.next).toHaveBeenCalled();
});
