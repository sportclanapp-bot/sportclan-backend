import { deleteMatching } from '../utils/softDelete';
import { selectAll, pagedRead } from '../utils/selectAll';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { notifyUser } from '../utils/notify';
import { parsePagination, isRangeError, pageMeta } from '../utils/pagination';
import { plural } from '../utils/plural';

// POST /notifications/token  { token, platform: 'ios'|'android'|'web' }
// Saves (or upserts) a push token for the authenticated user.
export async function savePushToken(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { token, platform } = req.body || {};
  if (!token || !platform) return res.status(400).json({ error: 'token and platform are required' });
  if (!['ios', 'android', 'web'].includes(platform)) {
    return res.status(400).json({ error: 'platform must be ios, android, or web' });
  }
  if (typeof token !== 'string' || token.length > 512) return res.status(400).json({ error: 'token must be a string' });
  // Phase 3 B09-F2: one phone, one account. A token saved by someone else is
  // this phone's previous account — without this, it kept getting their pushes.
  await supabase.from('push_tokens').delete().eq('token', token).neq('user_id', userId);
  const { error } = await supabase
    .from('push_tokens')
    .upsert({ user_id: userId, token, platform }, { onConflict: 'user_id,token' });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ success: true });
}

// GET /notifications  — paginated list for current user
/** V009: how many notifications are read to count the filters. */
export const TYPE_COUNT_CAP = 1000; // PostgREST's default max rows per request

export async function listNotifications(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  // SC-296: real offset pagination (reuse parsePagination — the shared list
  // contract, not a third pagination shape). The old `.limit(min(limit,100))`
  // had NO offset param at all, so a user with >100 notifications could never
  // page past their newest 100 (and the FE, asking 50, saw only 50).
  const p = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  // The page and the unread count, together (they were read one after the other).
  const [{ data, error, count }, unreadRes, typesRes, exactRes] = await Promise.all([
    supabase
      .from('notifications')
      .select('id, type, title, body, data, read, created_at', { count: 'exact' })
      .eq('user_id', userId)
      // Hard-delete list #1: a notification about a deleted post is hidden
      // (hidden_at), not deleted — out of the list, the badge and the chips.
      .is('hidden_at', null)
      .order('created_at', { ascending: false })
      .range(p.from, p.to),
    // Unread is a SEPARATE whole-inbox count (unaffected by the page window) so the
    // bell badge stays accurate no matter which page the list is scrolled to.
    supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('hidden_at', null)
      .eq('read', false),
    // V009 (visual review B13): the filter chips counted only the page held
    // (so every busy chip read "50"). The type of every notification, for the
    // whole inbox, lets the app count each filter truly. Bounded; beyond it the
    // app shows "N+".
    supabase
      .from('notifications')
      .select('type')
      .eq('user_id', userId)
      .is('hidden_at', null)
      .range(0, TYPE_COUNT_CAP - 1),
    // Audit #143: every notification counted by type (migration 151) — the sample
    // above is only the fallback until 151 is on the database.
    supabase.rpc('notification_type_counts', { p_user: userId }),
  ]);
  // SC-41: an offset landing past the end returns PGRST103 — treat it as an
  // empty final page rather than a 500.
  if (error && !isRangeError(error)) return res.status(500).json({ error: error.message });
  const rows = error ? [] : (data || []);

  const exact = !exactRes.error && exactRes.data && typeof exactRes.data === 'object' && !Array.isArray(exactRes.data)
    ? exactRes.data as Record<string, number> : null;
  const typeCounts: Record<string, number> = {};
  if (exact) for (const [t, n] of Object.entries(exact)) typeCounts[t] = Number(n) || 0;
  else for (const r of (typesRes.data ?? []) as Array<{ type: string | null }>) {
    const t = r.type ?? 'other';
    typeCounts[t] = (typeCounts[t] ?? 0) + 1;
  }
  return res.json({
    notifications: rows,
    unread: unreadRes.count ?? 0,
    type_counts: exact ? typeCounts : typesRes.error ? null : typeCounts,
    type_counts_complete: !!exact || (!typesRes.error && (count ?? 0) <= TYPE_COUNT_CAP),
    ...pageMeta(count ?? 0, p),
  });
}

// PATCH /notifications/:id/read
export async function markRead(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { data: updated, error } = await supabase
    .from('notifications')
    .update({ read: true })
    .eq('id', id)
    .eq('user_id', userId)
    .select('id');
  if (error) return res.status(500).json({ error: error.message });
  // SC-32: a 0-row update (not your notification, or missing) must 404.
  if (!updated || updated.length === 0) {
    return res.status(404).json({ error: 'Notification not found' });
  }
  return res.json({ success: true });
}

// PATCH /notifications/read-all
export async function markAllRead(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { error } = await supabase
    .from('notifications')
    .update({ read: true })
    .eq('user_id', userId)
    .eq('read', false);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ success: true });
}

// GET /notifications/digest — computes the user's 7-day activity summary,
// inserts (at most) one `weekly_digest` row per week, and returns the stats.
// Cheap enough to run on demand — no cron required.
export async function weeklyDigest(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });

  const sinceIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  // Matches played in the last 7 days (via participation).
  // SC-370: this selected and filtered on match_participants.created_at — a
  // column that DOES NOT EXIST on that table (migration 004 defines id,
  // match_id, user_id, team_side, role, jersey_number, batting_order). The
  // query errored, the discarded error left the result null, and
  // matches_played was 0 for every user, always — the same shape as the
  // `posts` bug fixed in SC-368, in this same function.
  //
  // The participation row carries no timestamp, so the MATCH's does the dating,
  // exactly as the activity heatmap already does it.
  // Oct 2026 sweep: it read 500 participations (in no order), so a player with
  // more lost matches from the count. Completed ones only, every page.
  const myParticipations = await selectAll<{ match_id: string; match: unknown }>((from, to) => supabase
    .from('match_participants')
    .select('id, match_id, match:matches!inner(status, updated_at, scheduled_at, voided_at)')
    .eq('user_id', userId)
    .eq('match.status', 'completed')
    .order('id', { ascending: true })
    .range(from, to)).catch(() => []);
  const sinceMs = new Date(sinceIso).getTime();
  const matches_played = (myParticipations ?? []).filter((row: any) => {
    const m = row.match;
    // V041 (visual review): a voided match doesn't count in the digest either.
    if (!m || m.status !== 'completed' || m.voided_at) return false;
    const ts = m.updated_at ?? m.scheduled_at;
    if (!ts) return false;
    return new Date(ts).getTime() >= sinceMs;
  }).length;

  // Rating delta sum from rating_history.
  const { data: deltas } = await pagedRead(() => supabase
    .from('rating_history')
    .select('delta, match:matches!inner(voided_at)')
    .eq('user_id', userId)
    .is('match.voided_at', null)
    .gte('created_at', sinceIso));
  const rating_change = (deltas || []).reduce((sum, row: any) => sum + (row.delta ?? 0), 0);

  // New followers.
  const { count: new_followers } = await supabase
    .from('follow_relationships')
    .select('id', { count: 'exact', head: true })
    .eq('following_id', userId)
    .gte('created_at', sinceIso);

  // Likes received on own posts. Two-step: find my posts, then count likes.
  // SC-368: this read `.from('posts').eq('user_id', …)`. There is no `posts`
  // table — community posts live in `community_posts`, keyed on `author_id` —
  // so the query errored, the discarded error left myPosts null, and the weekly
  // digest reported "0 likes received" for everyone, always. Found by sweeping
  // for tables the code references that no migration creates.
  const { data: myPosts } = await pagedRead(() => supabase
    .from('community_posts')
    .select('id')
    .eq('author_id', userId)
    .is('deleted_at', null)); // hard-delete list #1
  const postIds = (myPosts || []).map((p) => p.id);
  let posts_liked = 0;
  if (postIds.length > 0) {
    const { count } = await supabase
      .from('post_likes')
      .select('id', { count: 'exact', head: true })
      .in('post_id', postIds)
      .gte('created_at', sinceIso);
    posts_liked = count ?? 0;
  }

  const stats = {
    matches_played,
    rating_change: Math.round(rating_change * 100) / 100,
    new_followers: new_followers ?? 0,
    posts_liked,
  };

  // Only insert one digest row per week — check if the most recent
  // weekly_digest is newer than `sinceIso`.
  const { data: recent } = await supabase
    .from('notifications')
    .select('id, created_at')
    .eq('user_id', userId)
    .eq('type', 'weekly_digest')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!recent || new Date(recent.created_at).getTime() < Date.now() - 7 * 24 * 60 * 60 * 1000) {
    // SC-224: gate the self-recap on the Digests toggle (the cron digest is
    // gated via batchNotify; this direct-insert path bypassed it).
    await notifyUser({
      userId,
      type: 'weekly_digest',
      title: 'Your Week in Sports',
      body: `${plural(stats.matches_played, 'match', 'matches')} \u00B7 ${stats.rating_change >= 0 ? '+' : ''}${stats.rating_change} rating \u00B7 ${plural(stats.new_followers, 'new follower', 'new followers')}`,
      data: stats as any,
    });
  }

  return res.json({ stats });
}

// DELETE /notifications/:id — user can swipe-to-delete individual rows.
// Scoped to user_id so a user can only delete their own notifications.
export async function deleteNotification(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  // Audit #24: archived (who and why), not erased.
  const del = await deleteMatching('notifications', (q) => q.eq('id', id).eq('user_id', userId), userId, 'dismissed by its owner');
  const deleted = del.ids;
  const error = del.error;
  if (error) return res.status(500).json({ error });
  // SC-32: a 0-row delete (not your notification, or missing) must 404.
  if (!deleted || deleted.length === 0) {
    return res.status(404).json({ error: 'Notification not found' });
  }
  return res.json({ success: true });
}
