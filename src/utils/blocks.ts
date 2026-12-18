import { supabase } from './supabase';
import { excludeDeleted } from './activeUser';
import { pagedRead } from './selectAll';
import { isUuid } from './uuid';
import { limitedAmong } from './parentalConsent';

/**
 * SC-81/82 — hide BLOCKED users (either direction) from a viewer's read paths.
 *
 * Blocks are bidirectional and viewer-relative: if A blocks B (or B blocks A),
 * then B must not surface in A's feed / search / rival / discovery, and vice
 * versa. This is a DIFFERENT filter class from `activeUser.ts` (deleted_at):
 *   • deleted_at   → absolute/global (a deleted user is hidden from EVERYONE),
 *                    applied as an inner-join / query predicate.
 *   • user_blocks  → relative (depends on WHO is asking), so it's always a
 *                    per-request id-set exclusion keyed on the viewer.
 * Kept as its own util (parallel in style to activeUser.ts) so each filter
 * class stays single-responsibility.
 *
 * Mirrors the block-set fetch that `discoverPlayers` already uses. Does NOT
 * include the viewer themselves (callers must not hide their own content).
 */
export async function blockedUserIds(viewerId?: string): Promise<Set<string>> {
  if (!viewerId) return new Set();
  const [outRes, inRes] = await Promise.all([
    pagedRead(() => supabase.from('user_blocks').select('blocked_id').eq('blocker_id', viewerId)),
    pagedRead(() => supabase.from('user_blocks').select('blocker_id').eq('blocked_id', viewerId)),
  ]);
  // Re-audit round 10 N10-4: a failed read is not "no blocks" — it was read as an empty set, so for that request blocks
  // weren't applied (feeds, team adds, bulk add, mentions …). Fails CLOSED: throw (as selectAllIn does); the caller
  // answers 500 / skips its best-effort work, and nothing is shown or done across a block it couldn't check.
  if (outRes.error || inRes.error) throw new Error(`blockedUserIds: user_blocks read failed (${((outRes.error ?? inRes.error) as { code?: string } | null)?.code ?? 'error'})`);
  const s = new Set<string>();
  for (const b of outRes.data || []) s.add((b as { blocked_id: string }).blocked_id);
  for (const b of inRes.data || []) s.add((b as { blocker_id: string }).blocker_id);
  return s;
}

/**
 * Apply a `NOT IN (blocked ids)` filter on `column` of a Supabase query.
 * No-op when the set is empty (the common case), so normal reads are untouched.
 */
export function excludeIds<Q>(q: Q, column: string, ids: Set<string>): Q {
  if (ids.size === 0) return q;
  return (q as unknown as { not: (c: string, op: string, v: string) => Q })
    .not(column, 'in', `(${[...ids].join(',')})`);
}

/**
 * True iff `userA` and `userB` have blocked each other in EITHER direction.
 * Single query — for hot pairwise checks (like/comment/interaction gates) where
 * pulling the full blockedUserIds set would be wasteful. Returns false when the
 * two ids are equal (a user can always interact with their own content).
 */
export async function isBlockedBetween(userA?: string, userB?: string): Promise<boolean> {
  if (!userA || !userB || userA === userB) return false;
  // Phase 5 security S-1: both ids go into the `.or()` filter STRING below, and some callers pass an id
  // straight from the request body (kudos toUserId, invite receiver_id, match opponent_id …). A crafted
  // value with commas / parentheses rewrote the filter. A value that isn't a uuid can't be a user, so
  // there is no block to find — answer without building the filter.
  if (!isUuid(userA) || !isUuid(userB)) return false;
  const { data, error } = await supabase
    .from('user_blocks')
    .select('id')
    .or(`and(blocker_id.eq.${userA},blocked_id.eq.${userB}),and(blocker_id.eq.${userB},blocked_id.eq.${userA})`)
    // E-001 (Round 6): two people who blocked EACH OTHER match two rows, and
    // maybeSingle() over two rows is an error with no data — the block read as
    // "not blocked". One row is all the answer needs.
    .limit(1)
    .maybeSingle();
  // Re-audit round 10 N10-4 (same class as blockedUserIds): a failed read was "not blocked" — fails closed now (throw)
  if (error) throw new Error(`isBlockedBetween: user_blocks read failed (${(error as { code?: string }).code ?? 'error'})`);
  return !!data;
}

// SC-106 — a user-scoped read (heatmap / rating-history / sport-profile, and
// since B04-F2 recap / insights / rival / badges / kudos / follow lists) must
// be invisible when its target is soft-deleted OR blocked either direction with
// the caller, exactly as getUserById gates the profile page itself. Mirrors that
// guard: excludeDeleted existence check → 404, then a pairwise block check → 404
// (isBlockedBetween is the single-query form of getUserById's inline .or()).
// Returns true (and the caller should 404) when the target must be hidden.
export async function targetUserHidden(targetId: string, viewerId?: string): Promise<boolean> {
  // Both checks together — one round-trip, not two, in front of every profile
  // sub-resource (sport profile, heatmap, recap, rating history…).
  const other = viewerId !== targetId;
  const [{ data }, blocked, limited] = await Promise.all([
    excludeDeleted(supabase.from('users').select('id').eq('id', targetId)).maybeSingle(),
    viewerId && other ? isBlockedBetween(viewerId, targetId) : Promise.resolve(false),
    // Phase 5 security S-9: PD-5 (A-5) — an under-18 account waiting for a parent's approval has no public profile,
    // so none of its parts either (followers, sport profile, heatmap, ratings, badges, kudos, honours …), as
    // getUserById already answers. Free when the limits are off.
    other ? limitedAmong([targetId]).then((s) => s.has(targetId)) : Promise.resolve(false),
  ]);
  if (!data) return true;
  return blocked || limited;
}
