/**
 * Phase 5 security, re-audit round 9 N7 — THE ROOT-LEVEL GUARD (static).
 *
 * After nine rounds the common root cause was one shape: a standing confirmation / a decision about X not tied to the
 * value it was about, reading a mutable private attribute of Y at a time the asker can choose. Rounds 1–9 closed it by
 * enumeration (the auditor's path table); this test keeps it closed by construction:
 *
 *  A. Every source file that touches a private attribute — `dob` (and a request's `current_dob` / `requested_dob`),
 *     `show_dob`, the consent tables, the privacy columns, `user_blocks` — is on the allow-list below, with the kinds it
 *     may touch and WHY (one line each). A new file that touches one fails here until it is reviewed against the rule
 *     (bind every standing confirmation to the values it was about; decide privacy toward the viewer in
 *     utils/privateAttrs) and listed. A listed file that no longer touches a kind fails too (the list stays true).
 *  B. Whether a date of birth is private is decided ONLY in utils/privateAttrs (`dobShown` / `dobPrivacyFor`): no other
 *     file reads `.show_dob` off a row.
 *  C. Fingerprints are made ONLY in utils/privateAttrs (no other `createHmac`): every binding is the same keyed one.
 *
 * The scan parses each file with the TypeScript compiler (identifiers and string / template text; comments ignored).
 */
import { join } from 'path';
import { guard, scan, ALLOW } from './helpers/privateAttrGuard';

/**
 * Re-audit round 10 N10-1: the rules now live in ./helpers/privateAttrGuard (A–G and S — see its header, including what a
 * static test can never prove); this file runs them on the real tree, and p5secN10R10GuardPlants proves each rule
 * rejects the auditor's planted violations in a throw-away copy.
 */
const ROOT = join(__dirname, '..', '..');

test('the tree is clean: every rule (A–G, S) holds on src/ and supabase/migrations', () => {
  expect(guard(ROOT)).toEqual([]);
});

test('A: the allow-list is the reviewed one — every entry has a reason and pinned counts', () => {
  for (const [f, a] of Object.entries(ALLOW)) {
    expect([f, a.why.trim().length >= 20]).toEqual([f, true]);
    expect([f, Object.keys(a.uses).length > 0]).toEqual([f, true]);
  }
  expect(Object.keys(ALLOW).length).toBe(42); // round 9 reviewed 26; round 10 added 16 decision files — a change here is a reviewed change
});

test('the scan itself: identifiers and string text count; comments and look-alikes do not', () => {
  const s = scan(`// dob show_dob user_blocks
    /* parental_consents */
    const a = 'id, name, dob'; const b = x.show_dob; const c = \`\${y}discoverability\`;
    const d = '/me/dob-request'; const e = 'dob_change_requests'; const f = asked_dob; createHmac('sha256', k);`);
  expect([...s.uses.keys()].sort()).toEqual(['dob', 'privacy', 'show_dob']);
  expect(s.uses.get('dob')).toBe(2); // 'id, name, dob' and asked_dob (round 10: a derived word counts)
  expect(s.showDobReads).toBe(1);
  expect(s.hmac).toBe(1);
  // a new file that reads a private attribute is caught (the guard's point)
  const fresh = scan(`export async function f(id: string) { const { data } = await supabase.from('users').select('id, dob').eq('id', id); return data; }`);
  expect(fresh.uses.has('dob')).toBe(true);
});

// eslint-disable-next-line import/first
import { standingPrint, standingHolds, dobPrint, dobShown, dobPrivacyFor } from '../utils/privateAttrs';

test('the binding primitive: a standing confirmation holds only while every attribute it was about is unchanged', () => {
  const U = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
  const p = standingPrint('adult', U, { dob: '2008-12-20' });
  expect(standingHolds(p, 'adult', U, { dob: '2008-12-20' })).toBe(true);
  expect(standingHolds(p, 'adult', U, { dob: '2009-03-10' })).toBe(false); // the value moved: lapsed by itself
  expect(standingHolds(p, 'other', U, { dob: '2008-12-20' })).toBe(false); // another kind of confirmation
  expect(standingHolds(p, 'adult', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', { dob: '2008-12-20' })).toBe(false);
  expect(standingHolds(null, 'adult', U, { dob: '2008-12-20' })).toBe(false); // made before its binding: never counts
  expect(standingHolds('', 'adult', U, { dob: '2008-12-20' })).toBe(false);
  expect(standingPrint('k', U, { b: 1, a: 2 })).toBe(standingPrint('k', U, { a: 2, b: 1 })); // key order aside
  expect(p).not.toContain('2008'); // no date in the stored value
  expect(dobPrint('ev', U, '1990-01-01')).toHaveLength(24);
});

test('privacy toward a viewer is decided here: shown only on an explicit "show"', async () => {
  expect(dobShown({ show_dob: true })).toBe(true);
  expect(dobShown({ show_dob: false })).toBe(false);
  expect(dobShown({ show_dob: null })).toBe(false);
  expect(dobShown(undefined)).toBe(false);
  const priv = await dobPrivacyFor([], []);
  expect([priv({ show_dob: true }), priv({ show_dob: null })]).toEqual([false, true]);
});
