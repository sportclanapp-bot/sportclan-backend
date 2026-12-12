/**
 * W-6 (Dipak, 12 Dec 2026: YES) · after Delete account (and a parent's withdrawal, W-4 — the same deleteAccountCore)
 * the person's posts, comments, chat messages, reviews they wrote and match scores STAY, shown as "Deleted User" with
 * their personal data removed. Locks: what is scrubbed at once and at the 30-day purge (local_area was never cleared —
 * fixed), that no content row is removed or re-attributed, and that the three texts (app screen, web page, privacy
 * policy) say exactly this.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sessionRevocation', () => ({ revokeSessionsNow: jest.fn(async () => 0), invalidateRevocationCache: jest.fn(), isTokenRevoked: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { deleteAccountCore, purgeExpiredAccountsCore, tombstoneFields } from '../controllers/account.controller';

const U = '77777777-7777-4777-8777-000000000001';
const O = '77777777-7777-4777-8777-000000000002';
const person = {
  id: U, phone: '+919876500001', name: 'Asha Rao', username: 'asha_r', email: 'asha@example.com', bio: 'Left-arm spin',
  link: 'https://x.example/asha', gender: 'female', dob: '1999-02-03', local_area: 'Kothrud', city_id: 'C1', state: 'MH',
  profile_picture_url: 'https://pub.r2.dev/profile-photos/a.jpg', password_hash: 'h', google_id: 'g', referral_code: 'ASHA1',
  deleted_at: null, purged_at: null,
};
const content = () => ({
  community_posts: [{ id: 'p1', author_id: U, content: 'Nets at 6?' }],
  post_comments: [{ id: 'c1', author_id: U, post_id: 'p0', content: 'In!' }],
  messages: [{ id: 'm1', sender_id: U, chat_id: 'ch1', content: 'On my way' }],
  user_reviews: [{ id: 'r1', reviewer_id: U, reviewed_id: O, rating: 5, comment: 'Great coach' }],
  match_participants: [{ id: 'mp1', match_id: 'M1', user_id: U, team_side: 'A' }],
  profile_posts: [{ id: 'w1', author_id: U, content: 'Hello wall' }],
});

beforeEach(() => { db = fakeDb({ users: [{ ...person }, { id: O, name: 'Other' }], ...content(), push_tokens: [{ user_id: U, token: 't' }], refresh_tokens: [{ id: 's1', user_id: U }] }); });

test('at deletion: every personal field on the profile is erased (local area too); the person shows as "Deleted User"', async () => {
  const r = await deleteAccountCore(U);
  expect(r.ok).toBe(true);
  const u = db.t('users').find((x) => x.id === U)!;
  expect(u).toEqual(expect.objectContaining({
    name: 'Deleted User', username: `deleted_${U.slice(0, 8)}`, email: null, profile_picture_url: null, bio: null, gender: null, dob: null,
    link: null, local_area: null, password_hash: null, google_id: null,
  }));
  expect(u.deleted_at).toBeTruthy();
  expect(u.phone).toBe(person.phone); // held 30 days so nobody can sign back in (the texts say so)
  expect(db.t('push_tokens')).toEqual([]);
  expect(db.t('refresh_tokens')).toEqual([]);
});

test('posts, comments, wall posts, chat messages, reviews written and match scores all stay, still pointing at the account', async () => {
  await deleteAccountCore(U);
  for (const [table, rows] of Object.entries(content())) expect(db.t(table)).toEqual(rows);
});

test('at the 30-day purge: the rest goes (phone, city, local area, referral…) and the content still stays', async () => {
  await deleteAccountCore(U);
  db.t('users').find((x) => x.id === U)!.deleted_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
  expect((await purgeExpiredAccountsCore()).ids).toEqual([U]);
  const u = db.t('users').find((x) => x.id === U)!;
  expect(u).toEqual(expect.objectContaining({ phone: `deleted:${U}`, name: 'Deleted User', city_id: null, state: null, local_area: null, referral_code: null, dob: null }));
  expect(tombstoneFields(U, 'now')).toHaveProperty('local_area', null);
  for (const [table, rows] of Object.entries(content())) expect(db.t(table)).toEqual(rows);
});

test('the three texts say exactly this: content stays as “Deleted User”, personal details (local area too) erased', () => {
  const be = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  const policy = be('legal/privacyPolicy.ts');
  expect(policy).toContain('Your name, photo, bio, link, email, gender, date of birth and local area are erased');
  expect(policy).toContain('Your posts, comments, messages, reviews you wrote and match scores stay, shown as “Deleted User” with no name or photo');
  const page = be('legal/deleteAccountPage.ts');
  expect(page).toContain('Your name, photo, bio, link, email, gender, date of birth and local area are erased');
  expect(page).toContain('Posts, comments and messages you wrote stay, shown as “Deleted User”');
  expect(page).toContain('Scores of matches you played stay');
  expect(page).toContain('Reviews you wrote about other players stay, shown as “Deleted User”.');
});
