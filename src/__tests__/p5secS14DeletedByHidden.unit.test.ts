/**
 * Phase 5 security S-14: a deleted comment, as the thread shows it, hid its author and words but kept `deleted_by`
 * (the list reads select('*')) — the author's own id when they deleted it (so not anonymous after all), and a
 * moderator's account id when one removed it (which told anyone who the moderators are).
 */
jest.mock('../utils/supabase', () => ({ supabase: {} }));
// eslint-disable-next-line import/first
import { asDeletedPlaceholder, asDeletedWallComment } from '../utils/postVisibility';

const AUTHOR = '11111111-1111-4111-8111-111111111111';
const MOD = '22222222-2222-4222-8222-222222222222';

test('a community comment deleted by its author doesn\'t name them', () => {
  const out = asDeletedPlaceholder({ id: 'c1', author_id: AUTHOR, content: 'hi', deleted_by: AUTHOR, deleted_reason: 'author' });
  expect(out.deleted_by).toBeNull();
  expect(JSON.stringify(out)).not.toContain(AUTHOR);
});

test('a comment a moderator removed doesn\'t name the moderator', () => {
  const out = asDeletedPlaceholder({ id: 'c2', author_id: AUTHOR, content: 'x', deleted_by: MOD, deleted_reason: 'moderator' });
  expect(JSON.stringify(out)).not.toContain(MOD);
  expect((out as Record<string, unknown>).removed_by_moderator).toBe(true);
});

test('a wall comment likewise', () => {
  const out = asDeletedWallComment({ id: 'w1', author_id: AUTHOR, content: 'x', deleted_by: MOD, deleted_reason: 'moderator' });
  expect(JSON.stringify(out)).not.toContain(MOD);
  expect(JSON.stringify(out)).not.toContain(AUTHOR);
});
