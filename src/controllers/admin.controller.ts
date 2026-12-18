import { Request, Response } from 'express';
import { plural } from '../utils/plural';
import { supabase } from '../utils/supabase';
import { revokeSessionsNow } from '../utils/sessionRevocation';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination';
import { sanitizeError } from '../utils/response';
import { orIlikeContains } from '../utils/likeSearch'; // SC-237
import { canonicalisePhone } from '../utils/phone';
import { afterKeysetFilter, keysetPageMeta, parseKeysetCursor } from '../utils/keysetCursor';
import axios from 'axios';
import crypto from 'crypto';
import { getLastOtpSend } from './auth.controller';
import {
  ModeratedType, commentForWrite, isModeratorRemoval, moderatorRemoveWallItem, postForWrite, profileCommentForWrite,
  profilePostForWrite, restoreRemovedContent, softDeleteComment, softDeletePost,
} from '../utils/postVisibility';
import { logAdminAction } from '../utils/tournamentAuth';
import { restoreRemovedTeam, softDisbandTeam, teamHistoryRefusal } from '../utils/teamVisibility';
import { cleanTeamName } from './teams.controller';
import { normalizeShortName } from '../utils/validation';
import { detectProfanity } from '../utils/profanity';
import { sendPushToTokens } from '../utils/expoPush';
import { adminWhitelist } from '../middleware/admin.middleware';
import { isUuid } from '../utils/uuid';
import { pagedReadIn } from '../utils/selectAll';

/**
 * Admin controller · stats + moderation + broadcast.
 *
 * All routes assume `requireAdmin` middleware has already run, so we
 * trust req.userId to be an admin. Failures here return 5xx; missing
 * tables return zeros rather than crashing the dashboard.
 */

/**
 * Count rows for a Supabase `head:true` count query, tolerating failures
 * (missing table, network error) by returning 0. Supabase query builders are
 * PromiseLike (thenable) but not real Promises, so they have no `.catch()` —
 * we await inside try/catch instead of chaining `.then().catch()`.
 */
async function safeCount(query: PromiseLike<{ count: number | null }>): Promise<number> {
  try {
    const { count } = await query;
    return count ?? 0;
  } catch {
    return 0;
  }
}

// GET /admin/stats
export async function getStats(_req: Request, res: Response) {
  try {
    const oneWeekAgoIso = new Date(Date.now() - 7 * 86400000).toISOString();

    // Run all counts in parallel; tolerate individual failures.
    const [users, posts, matches, tournaments, reports, newUsers] = await Promise.all([
      // Phase 3 B12-F10: live accounts and posts only — deleted ones aren't users or posts.
      safeCount(supabase.from('users').select('id', { count: 'exact', head: true }).is('deleted_at', null)),
      safeCount(
        supabase
          .from('community_posts')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', oneWeekAgoIso)
          .is('deleted_at', null),
      ),
      safeCount(
        supabase
          .from('matches')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', oneWeekAgoIso),
      ),
      safeCount(
        supabase
          .from('tournaments')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'live')
          .eq('is_parent', false), // badminton gap 1: count events, not their parent too
      ),
      safeCount(
        supabase
          .from('content_reports')
          .select('id', { count: 'exact', head: true })
          .eq('resolved', false),
      ),
      // B15: the tile that showed "premium" (there are no tiers) now counts
      // sign-ups in the last week.
      safeCount(
        supabase
          .from('users')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', oneWeekAgoIso)
          .is('deleted_at', null),
      ),
    ]);

    return res.json({
      user_count: users,
      // SC-435: `premium_count` was an active-subscriptions count. The table is
      // dropped by migration 091 and there are no tiers to count. Kept as an
      // explicit null so an older admin build renders its em-dash rather than
      // "undefined".
      premium_count: null,
      new_users_this_week: newUsers,
      posts_this_week: posts,
      matches_this_week: matches,
      active_tournaments: tournaments,
      open_reports: reports,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load stats' });
  }
}

// GET /admin/reports
// Returns open reports enriched with a preview of the reported content and the
// reporter's name, so the moderation queue can show what's being flagged
// without a round-trip per row.
export async function getReports(req: Request, res: Response) {
  const p = parsePagination(req.query as Record<string, unknown>);
  // #3: ?status=actioned lists resolved reports with the action taken (and
  // Restore for a moderator's removal); the default is the open queue.
  const actioned = req.query.status === 'actioned';
  // N-RWD3-15/16 (launch test plan): `cursor` (the last page's `next_cursor`)
  // pages after that row, so a Restore (which moves a report to the top of
  // Actioned) can't shift the next page. `offset` still works for older apps.
  const cursor = req.query.cursor === undefined ? null : parseKeysetCursor(req.query.cursor);
  if (req.query.cursor !== undefined && !cursor) {
    return res.status(400).json({ error: 'cursor must be the next_cursor from the last page', code: 'INVALID_CURSOR' });
  }
  const sortCol = actioned ? 'resolved_at' : 'created_at';
  try {
    let q = supabase
      .from('content_reports')
      .select('id, target_type, target_id, reason, reporter_id, resolved, created_at, resolved_at, resolved_action, actioned_via', { count: 'exact' })
      .eq('resolved', actioned)
      .order(sortCol, { ascending: false, nullsFirst: false })
      .order('id', { ascending: true });
    q = cursor ? q.or(afterKeysetFilter(sortCol, cursor)).limit(p.limit) : q.range(p.from, p.to);
    const { data: reports, error, count } = await q;
    // Phase 3 B12-F6: a failed query is a failure — an empty 200 read as "the
    // queue is clear" during an outage. A page past the end is still empty.
    if (error && !isRangeError(error)) return res.status(500).json({ error: 'Could not load reports.' });
    const rows = error ? [] : (reports ?? []);
    const meta = keysetPageMeta(rows as Array<{ id: string } & Record<string, unknown>>, sortCol, count, p, cursor);
    if (rows.length === 0) return res.json({ reports: [], ...meta });

    const postIds = [...new Set(rows.filter((r) => r.target_type === 'post').map((r) => r.target_id))];
    const commentIds = [...new Set(rows.filter((r) => r.target_type === 'comment').map((r) => r.target_id))];
    const messageIds = [...new Set(rows.filter((r) => r.target_type === 'message').map((r) => r.target_id))];
    const userTargetIds = rows.filter((r) => r.target_type === 'user').map((r) => r.target_id);
    // Wall posts and wall comments (migration 108) — deleted ones included too.
    const wallPostIds = [...new Set(rows.filter((r) => r.target_type === 'profile_post').map((r) => r.target_id))];
    const wallCommentIds = [...new Set(rows.filter((r) => r.target_type === 'profile_comment').map((r) => r.target_id))];
    // N-RWG2-9: reported teams (migration 158) — gone ones included too.
    const teamIds = [...new Set(rows.filter((r) => r.target_type === 'team').map((r) => r.target_id))];
    type HeldTeam = { id: string; name: string; short_name?: string | null; logo_url?: string | null; created_by?: string | null; deleted_at?: string | null; deleted_reason?: string | null };
    const teamsRes = teamIds.length
      ? await supabase.from('teams').select('id, name, short_name, logo_url, created_by, deleted_at, deleted_reason').in('id', teamIds)
      : { data: [] as any[] };
    const teamMap = new Map(((teamsRes.data ?? []) as HeldTeam[]).map((t) => [t.id, t]));
    // Q43: a tournament its organiser left with no co-organiser (the admin decides) — its name and status.
    const tournamentIds = [...new Set(rows.filter((r) => r.target_type === 'tournament').map((r) => r.target_id))];
    const tournamentsRes = tournamentIds.length
      ? await supabase.from('tournaments').select('id, name, status').in('id', tournamentIds)
      : { data: [] as any[] };
    const tournamentMap = new Map(((tournamentsRes.data ?? []) as Array<{ id: string; name: string; status: string }>).map((t) => [t.id, t]));
    type Held = { id: string; content: string; author_id: string; deleted_at?: string | null; deleted_by?: string | null; deleted_reason?: string | null };
    const [wallPostsRes, wallCommentsRes] = await Promise.all([
      wallPostIds.length
        ? supabase.from('profile_posts').select('id, content, author_id, deleted_at, deleted_by, deleted_reason').in('id', wallPostIds)
        : Promise.resolve({ data: [] as any[] }),
      wallCommentIds.length
        ? supabase.from('profile_post_comments').select('id, content, author_id, deleted_at, deleted_by, deleted_reason').in('id', wallCommentIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);
    const wallMap = new Map<string, Held>([
      ...((wallPostsRes.data ?? []) as Held[]).map((w) => [`profile_post:${w.id}`, w] as [string, Held]),
      ...((wallCommentsRes.data ?? []) as Held[]).map((w) => [`profile_comment:${w.id}`, w] as [string, Held]),
    ]);

    // Fetch reported posts/comments/messages first so we can also resolve authors.
    const [postsRes, commentsRes, messagesRes] = await Promise.all([
      postIds.length
        // #1: deleted posts included — an admin still sees what was reported.
        ? supabase.from('community_posts').select('id, content, author_id, deleted_at, deleted_by, deleted_reason').in('id', postIds)
        : Promise.resolve({ data: [] as any[] }),
      commentIds.length
        // #2: deleted comments included — an admin still sees what was reported.
        ? supabase.from('post_comments').select('id, content, author_id, deleted_at, deleted_by, deleted_reason').in('id', commentIds)
        : Promise.resolve({ data: [] as any[] }),
      messageIds.length
        ? supabase.from('messages').select('id, content, sender_id').in('id', messageIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);
    const posts = (postsRes.data ?? []) as Array<{ id: string; content: string; author_id: string; deleted_at?: string | null; deleted_by?: string | null; deleted_reason?: string | null }>;
    const comments = (commentsRes.data ?? []) as Array<{ id: string; content: string; author_id: string; deleted_at?: string | null; deleted_by?: string | null; deleted_reason?: string | null }>;
    const messages = (messagesRes.data ?? []) as Array<{ id: string; content: string; sender_id: string }>;

    // One batched user fetch: reporters + user-targets + content authors/senders.
    const userIds = [...new Set([
      ...rows.map((r) => r.reporter_id),
      ...userTargetIds,
      ...posts.map((p) => p.author_id),
      ...comments.map((c) => c.author_id),
      ...messages.map((m) => m.sender_id),
      ...[...wallMap.values()].map((w) => w.author_id),
      ...[...teamMap.values()].map((t) => t.created_by ?? ''),
    ].filter(Boolean))];
    const usersRes = userIds.length
      ? await supabase.from('users').select('id, name, username').in('id', userIds)
      : { data: [] as any[] };
    const userMap = new Map((usersRes.data ?? []).map((u: any) => [u.id, u]));
    const postMap = new Map(posts.map((p) => [p.id, p]));
    const commentMap = new Map(comments.map((c) => [c.id, c]));
    const messageMap = new Map(messages.map((m) => [m.id, m]));

    const enriched = rows.map((r) => {
      const reporter = userMap.get(r.reporter_id);
      let content_preview: string | null = null;
      let content_exists = true;
      let content_author: { id: string; name: string | null } | null = null;
      // #1: when the reported post was deleted, and whether its author did it.
      let content_deleted_at: string | null = null;
      let content_deleted_by_author = false;
      // #3: removed by a moderator — Restore is offered for this one.
      let content_removed_by_moderator = false;
      let team_logo_url: string | null = null;
      if (r.target_type === 'post') {
        const p = postMap.get(r.target_id);
        content_exists = !!p;
        content_preview = p ? String(p.content).slice(0, 240) : null;
        if (p) content_author = { id: p.author_id, name: userMap.get(p.author_id)?.name ?? null };
        content_deleted_at = p?.deleted_at ?? null;
        content_removed_by_moderator = isModeratorRemoval(p);
        content_deleted_by_author = !!p?.deleted_at && !content_removed_by_moderator && p.deleted_by === p.author_id;
      } else if (r.target_type === 'comment') {
        const c = commentMap.get(r.target_id);
        content_exists = !!c;
        content_preview = c ? String(c.content).slice(0, 240) : null;
        if (c) content_author = { id: c.author_id, name: userMap.get(c.author_id)?.name ?? null };
        content_deleted_at = c?.deleted_at ?? null;
        content_removed_by_moderator = isModeratorRemoval(c);
        content_deleted_by_author = !!c?.deleted_at && !content_removed_by_moderator && c.deleted_by === c.author_id;
      } else if (r.target_type === 'profile_post' || r.target_type === 'profile_comment') {
        const w = wallMap.get(`${r.target_type}:${r.target_id}`);
        content_exists = !!w;
        content_preview = w ? String(w.content ?? '').slice(0, 240) || '(photo)' : null;
        if (w) content_author = { id: w.author_id, name: userMap.get(w.author_id)?.name ?? null };
        content_deleted_at = w?.deleted_at ?? null;
        content_removed_by_moderator = isModeratorRemoval(w);
        content_deleted_by_author = !!w?.deleted_at && !content_removed_by_moderator && w.deleted_by === w.author_id;
      } else if (r.target_type === 'message') {
        const m = messageMap.get(r.target_id);
        content_exists = !!m;
        content_preview = m ? String(m.content).slice(0, 240) : null;
        if (m) content_author = { id: m.sender_id, name: userMap.get(m.sender_id)?.name ?? null };
      } else if (r.target_type === 'user') {
        const u = userMap.get(r.target_id);
        content_exists = !!u;
        content_preview = u ? `@${u.username} · ${u.name}` : null;
        if (u) content_author = { id: u.id, name: u.name };
      } else if (r.target_type === 'team') {
        // N-RWG2-9: the team's name (and short name), its logo, and who made it.
        const t = teamMap.get(r.target_id);
        content_exists = !!t;
        content_preview = t ? `${t.name}${t.short_name ? ` (${t.short_name})` : ''}` : null;
        if (t?.created_by) content_author = { id: t.created_by, name: userMap.get(t.created_by)?.name ?? null };
        content_deleted_at = t?.deleted_at ?? null;
        content_removed_by_moderator = t?.deleted_reason === 'moderator';
        if (t) team_logo_url = t.logo_url ?? null;
      } else if (r.target_type === 'tournament') {
        const t = tournamentMap.get(r.target_id);
        content_exists = !!t;
        content_preview = t ? `${t.name} · ${t.status}` : null;
      }
      return {
        ...r,
        ...(r.target_type === 'team' ? { team_logo_url } : {}),
        reporter_name: reporter?.name ?? null,
        reporter_username: reporter?.username ?? null,
        content_preview,
        content_exists,
        content_author,
        content_deleted_at,
        content_deleted_by_author,
        content_removed_by_moderator,
      };
    });
    return res.json({ reports: enriched, ...meta });
  } catch {
    return res.status(500).json({ error: 'Could not load reports.' });
  }
}

// PATCH /admin/reports/:id
// Body: { action?: 'remove' | 'restore' | 'dismiss' }  (default 'dismiss')
//   dismiss → this report resolved as 'dismissed'; the content is untouched.
//   remove  → hard-delete list #3: the post / comment is REMOVED BY A MODERATOR —
//             the #1 / #2 soft delete with deleted_reason 'moderator'. Nothing
//             hanging off it is lost (comments, replies, likes, reports). This
//             report resolves as 'removed'; the other open reports on the same
//             content resolve too, as 'removed' with actioned_via = this report.
//   restore → a moderator's removal undone: the content is live everywhere
//             again, and the reports that removed it read 'restored'. An
//             author's own delete can't be restored here — it was their choice.
// Every remove, restore and dismiss is also written to admin_actions (who, when, via).
/** N-RWD3-13: what a stale Dismiss or Remove is told. */
export const ALREADY_HANDLED_TEXT = 'Another admin already handled this report. It is in Actioned now.';

export async function resolveReport(req: Request, res: Response) {
  const { id } = req.params;
  const raw = (req.body || {}).action;
  const action: 'remove' | 'restore' | 'dismiss' = raw === 'remove' || raw === 'restore' ? raw : 'dismiss';
  const adminId = req.userId!;
  try {
    // Existence check — a missing/already-handled id is a 404, not a silent ok.
    const { data: report, error: fetchErr } = await supabase
      .from('content_reports')
      .select('id, target_type, target_id, resolved, resolved_action')
      .eq('id', id)
      .maybeSingle();
    if (fetchErr) return res.status(500).json({ error: fetchErr.message });
    if (!report) return res.status(404).json({ error: 'Report not found' });
    // N-RWD3-13 (launch test plan): Dismiss and Remove are for an OPEN report. A
    // second admin's stale Dismiss turned a 'Removed' report into 'Dismissed', and
    // its Restore was lost for good.
    if (action !== 'restore' && report.resolved) {
      return res.status(409).json({ error: ALREADY_HANDLED_TEXT, code: 'ALREADY_HANDLED' });
    }

    const now = new Date().toISOString();
    const isContent = ['post', 'comment', 'profile_post', 'profile_comment'].includes(report.target_type);
    const type = report.target_type as ModeratedType;
    const resolution = (resolved_action: 'dismissed' | 'removed' | 'restored') =>
      ({ resolved: true, resolved_at: now, resolved_by: adminId, resolved_action });
    // N-R5-ops-2 (launch test plan, Round 5): Remove claims this report while it is still
    // open — the same 'first one wins' as Dismiss — BEFORE it touches the content. If the
    // removal is then refused, the claim is handed back (the report is open again).
    const claimForRemove = async (): Promise<'ok' | 'handled' | { error: string }> => {
      const { data: claimed, error: claimErr } = await supabase
        .from('content_reports')
        .update(resolution('removed'))
        .eq('id', id)
        .eq('resolved', false)
        .select('id');
      if (claimErr) return { error: claimErr.message };
      return claimed && claimed.length > 0 ? 'ok' : 'handled';
    };
    const unclaim = () => supabase
      .from('content_reports')
      .update({ resolved: false, resolved_at: null, resolved_by: null, resolved_action: null })
      .eq('id', id)
      .eq('resolved_by', adminId)
      .eq('resolved_at', now);

    // N-RWG2-9: a reported team — removed (the disband's soft mark, reason
    // 'moderator') or restored, with the other open reports on it resolved too.
    if (report.target_type === 'team' && (action === 'remove' || action === 'restore')) {
      if (action === 'restore') {
        const restored = await restoreRemovedTeam(report.target_id);
        if (!restored) {
          return res.status(409).json({ error: 'Only a team a moderator removed can be restored.', code: 'NOT_REMOVED' });
        }
        const { error: updErr } = await supabase
          .from('content_reports')
          .update(resolution('restored'))
          .eq('target_type', 'team')
          .eq('target_id', report.target_id)
          .eq('resolved_action', 'removed');
        if (updErr) return res.status(500).json({ error: updErr.message });
        await logAdminAction(adminId, 'restore_team', 'team', report.target_id, `via report ${id}`);
        return res.json({ ok: true, action, contentRestored: true });
      }
      const claim = await claimForRemove();
      if (typeof claim === 'object') return res.status(500).json({ error: claim.error });
      if (claim === 'handled') return res.status(409).json({ error: ALREADY_HANDLED_TEXT, code: 'ALREADY_HANDLED' });
      const removed = await removeTeamAsModerator(report.target_id, adminId, `via report ${id}`);
      if ('status' in removed) {
        await unclaim();
        return res.status(removed.status).json(removed.body);
      }
      const { error: e2 } = await supabase
        .from('content_reports')
        .update({ ...resolution('removed'), actioned_via: id })
        .eq('target_type', 'team')
        .eq('target_id', report.target_id)
        .eq('resolved', false)
        .neq('id', id);
      if (e2) return res.status(500).json({ error: e2.message });
      return res.json({ ok: true, action, contentRemoved: true });
    }

    if (action === 'restore') {
      if (!isContent) return res.status(400).json({ error: 'Only a post or comment can be restored' });
      const restored = await restoreRemovedContent(type, report.target_id);
      if (!restored) {
        return res.status(409).json({ error: 'Only content a moderator removed can be restored.', code: 'NOT_REMOVED' });
      }
      const { error: updErr } = await supabase
        .from('content_reports')
        .update(resolution('restored'))
        .eq('target_type', report.target_type)
        .eq('target_id', report.target_id)
        .eq('resolved_action', 'removed');
      if (updErr) return res.status(500).json({ error: updErr.message });
      await logAdminAction(adminId, `restore_${type}`, type, report.target_id, `via report ${id}`);
      return res.json({ ok: true, action, contentRestored: true });
    }

    if (action === 'remove' && isContent) {
      const target = type === 'post' ? await postForWrite(report.target_id)
        : type === 'comment' ? await commentForWrite(report.target_id)
        : type === 'profile_post' ? await profilePostForWrite(report.target_id)
        : await profileCommentForWrite(report.target_id);
      if (!target) return res.status(404).json({ error: 'Reported content not found' });
      if (target.deleted && !target.removed) {
        // Its author already deleted it; there is nothing left to remove.
        return res.status(409).json({ error: 'Its author already deleted this.', code: 'ALREADY_DELETED' });
      }
      const claim = await claimForRemove();
      if (typeof claim === 'object') return res.status(500).json({ error: claim.error });
      if (claim === 'handled') return res.status(409).json({ error: ALREADY_HANDLED_TEXT, code: 'ALREADY_HANDLED' });
      if (!target.deleted) {
        const removed = type === 'post'
          ? await softDeletePost(report.target_id, adminId, { reason: 'moderator' })
          : type === 'comment'
            ? await softDeleteComment(report.target_id, adminId, { reason: 'moderator' })
            : await moderatorRemoveWallItem(type, report.target_id, adminId);
        if (removed) await logAdminAction(adminId, `remove_${type}`, type, report.target_id, `via report ${id}`);
      }
      // This report (claimed above), then the other open ones on the same content —
      // kept, and shown as already actioned through this one.
      const { error: e2 } = await supabase
        .from('content_reports')
        .update({ ...resolution('removed'), actioned_via: id })
        .eq('target_type', report.target_type)
        .eq('target_id', report.target_id)
        .eq('resolved', false)
        .neq('id', id);
      if (e2) return res.status(500).json({ error: e2.message });
      return res.json({ ok: true, action, contentRemoved: true });
    }

    // N-RWD3-13: only while it is still open — another admin's action between the read and here wins.
    const { data: dismissed, error: updErr } = await supabase
      .from('content_reports')
      .update(resolution('dismissed'))
      .eq('id', id)
      .eq('resolved', false)
      .select('id');
    if (updErr) return res.status(500).json({ error: updErr.message });
    if (!dismissed || dismissed.length === 0) return res.status(409).json({ error: ALREADY_HANDLED_TEXT, code: 'ALREADY_HANDLED' });
    await logAdminAction(adminId, 'dismiss_report', 'report', id, `${report.target_type} ${report.target_id}`);
    return res.json({ ok: true, action: 'dismiss', contentRemoved: false });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed' });
  }
}

// POST /admin/broadcast
// Body: { title, body, confirm? }
// Inserts one notification row per active user. For now this is a simple
// fan-out; a future version should batch + use a queue.
export const BROADCAST_TITLE_MAX = 80;
export const BROADCAST_BODY_MAX = 500;
const BROADCAST_PAGE = 1000;
/**
 * Decision 14b (Dipak, 29 Sep 2026): the "Announcements" switch in Notification
 * settings. Opt-out like every other category — only an explicit false skips
 * the PUSH; the in-app notification still reaches everyone.
 */
export const ANNOUNCEMENTS_PREF = 'announcements';
export function wantsAnnouncementPush(prefs: unknown): boolean {
  return !(prefs && typeof prefs === 'object' && (prefs as Record<string, unknown>)[ANNOUNCEMENTS_PREF] === false);
}
/** Decision 14: push one broadcast chunk to every device those users have. Never throws. */
export async function pushBroadcastChunk(userIds: string[], title: string, body: string): Promise<number> {
  try {
    const { data: tokens } = await pagedReadIn(userIds, (c) => supabase.from('push_tokens').select('token').in('user_id', c));
    const list = (tokens ?? []).map((t: { token: string }) => t.token);
    if (list.length === 0) return 0;
    return await sendPushToTokens(list, { title, body, data: { type: 'system', broadcast: 'true' } });
  } catch (err: any) {
    console.error('[broadcast] push failed for a chunk:', err?.message ?? err);
    return 0;
  }
}

export async function broadcastAnnouncement(req: Request, res: Response) {
  const { confirm } = req.body || {};
  // Phase 3 B12-F13: trimmed and capped (the app caps the body at 280).
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!title) {
    return res.status(400).json({ error: 'title is required' });
  }
  if (!body) {
    return res.status(400).json({ error: 'body is required' });
  }
  if (title.length > BROADCAST_TITLE_MAX) {
    return res.status(400).json({ error: `Keep the title to ${BROADCAST_TITLE_MAX} characters or fewer.` });
  }
  if (body.length > BROADCAST_BODY_MAX) {
    return res.status(400).json({ error: `Keep the message to ${BROADCAST_BODY_MAX} characters or fewer.` });
  }

  try {
    // Active users (last 30 days), live and not suspended. Paged: a bare select
    // stops at PostgREST's 1000-row cap, which silently capped the broadcast.
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
    const users: Array<{ id: string; notification_preferences?: unknown }> = [];
    for (let from = 0; ; from += BROADCAST_PAGE) {
      const { data: page, error: usersErr } = await supabase
        .from('users')
        .select('id, notification_preferences')
        .gte('last_active_at', cutoff)
        .is('deleted_at', null)
        .is('suspended_at', null)
        .order('id')
        .range(from, from + BROADCAST_PAGE - 1);
      if (usersErr) return res.status(500).json({ error: usersErr.message });
      users.push(...((page ?? []) as Array<{ id: string; notification_preferences?: unknown }>));
      if ((page ?? []).length < BROADCAST_PAGE) break;
    }

    const rows = users.map((u) => ({
      user_id: u.id,
      type: 'system',
      title,
      body,
      data: { broadcast: true },
    }));

    if (rows.length === 0) {
      return res.json({ ok: true, recipients: 0 });
    }
    // 14b: who gets the push as well as the in-app row.
    const pushTo = new Set(users.filter((u) => wantsAnnouncementPush(u.notification_preferences)).map((u) => u.id));

    // SC-214: a bare POST used to blast every active user (~10k) with no
    // preview or confirmation — one fat-finger = mass notification. Require an
    // explicit confirm; the un-confirmed call is a dry-run that returns the
    // exact recipient count so the caller sees the blast size before sending.
    if (confirm !== true) {
      return res.status(400).json({
        error: `This will notify ${plural(rows.length, 'user', 'users')}. Pass confirm:true to send.`,
        recipients: rows.length,
        push_recipients: pushTo.size,
        needsConfirm: true,
      });
    }

    // Fan-out is a per-user insert, which at scale (10k+ active users) far
    // outlasts a single HTTP request and used to time out (SC-13). Acknowledge
    // the admin immediately, then insert in the background in chunks of 500.
    // NOTE: this is a pragmatic fix, not a durable queue — if the process
    // restarts mid-fan-out some recipients are missed. A real job queue
    // (BullMQ/Redis or a Supabase edge cron) is the proper long-term solution.
    res.json({ ok: true, recipients: rows.length, queued: true });
    await logAdminAction(req.userId!, 'broadcast', 'broadcast', req.userId!, `"${title}" to ${plural(rows.length, 'user', 'users')}`);

    void (async () => {
      let pushed = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const { error: insertErr } = await supabase.from('notifications').insert(chunk);
        if (insertErr) {
          console.error(`[broadcast] insert failed at offset ${i}/${rows.length}:`, insertErr.message);
          return;
        }
        // Decision 14 (Dipak, 29 Sep 2026): a real push too, not only the
        // in-app row (B12-F2). One token read and one Expo send (chunked to
        // 100 by the SDK) per 500 recipients. 14b: the push skips anyone who
        // turned "Announcements" off; the in-app row above went to everyone.
        const pushIds = chunk.map((r) => r.user_id).filter((id) => pushTo.has(id));
        if (pushIds.length > 0) pushed += await pushBroadcastChunk(pushIds, title, body);
      }
      console.log(`[broadcast] delivered "${title}" to ${plural(rows.length, 'user', 'users')}, push accepted for ${plural(pushed, 'device', 'devices')}`);
    })();
    return;
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Broadcast failed' });
  }
}

// Columns surfaced to the admin user-management list/detail.
const ADMIN_USER_FIELDS =
  'id, name, username, phone, email, is_admin, suspended_at, deleted_at, coin_balance, created_at';

/**
 * E-005 (Round 6): someone in the ADMIN_USER_IDS whitelist is an admin whatever
 * users.is_admin says (isAdminUser checks the list first), but the list showed
 * the column — no Admin badge, 'Make Admin' offered, and 'Remove Admin' said done
 * while changing nothing. `is_admin` is now the server's answer, and
 * `admin_by_settings` says the access comes from the server's settings.
 */
export function withAdminSource<T extends { id?: string; is_admin?: boolean | null }>(u: T): T & { is_admin: boolean; admin_by_settings: boolean } {
  const bySettings = !!u.id && adminWhitelist().includes(u.id);
  return { ...u, is_admin: bySettings || u.is_admin === true, admin_by_settings: bySettings };
}

/**
 * N-RWG1-12 (launch test plan): the search box says 'Search name, @username, or
 * phone…' and rows show '@username · +91 98765 43210', but the text went to one
 * ILIKE as typed, so '@name' and a spaced phone number found nobody. Now: the name
 * as typed, the username without its '@', and — when the text is a phone number —
 * its digits (the last 10 of a full Indian number, so +91 and older stored forms
 * both match).
 */
export function adminUserSearchFilter(q: string): string {
  const parts = [orIlikeContains(['name'], q)];
  const handle = q.replace(/^@+/, '').trim();
  if (handle) parts.push(orIlikeContains(['username'], handle));
  const digits = q.replace(/\D/g, '');
  if (/^[+\d\s().-]+$/.test(q) && digits.length >= 3) {
    const canon = canonicalisePhone(q);
    parts.push(orIlikeContains(['phone'], canon ? canon.slice(3) : digits));
  } else {
    parts.push(orIlikeContains(['phone'], q));
  }
  return parts.join(',');
}

// GET /admin/users?q=&limit=
// Search users by name / username / phone (substring). No query → most recent.
export async function adminListUsers(req: Request, res: Response) {
  const q = String(req.query.q ?? '').trim();
  const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 30, maxLimit: 100 });
  try {
    let query = supabase
      .from('users')
      .select(ADMIN_USER_FIELDS, { count: 'exact' })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }) // N-R7-S140: stable tiebreaker for offset paging (tied sign-up times)
      .range(p.from, p.to);
    if (q) query = query.or(adminUserSearchFilter(q)); // SC-237: injection-safe; N-RWG1-12: '@name' and spaced numbers
    const { data, error, count } = await query;
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
    return res.json({ users: ((data ?? []) as Array<{ id?: string; is_admin?: boolean }>).map(withAdminSource), ...pageMeta(count, p) });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to list users' });
  }
}

// PATCH /admin/users/:id
// Body (any subset): { suspended?: boolean, is_admin?: boolean }
//   suspended  → sets/clears suspended_at (enforced at login)
//   is_admin   → toggles admin access
//
// SC-435: an `is_premium` toggle lived here, granting or revoking premium and
// juggling a 1-year expiry without clobbering a longer one (ADM-003). There are
// no tiers and the columns are dropped by migration 091, so it is gone. The
// last-admin guard (ADM-002) below is untouched.
export async function adminUpdateUser(req: Request, res: Response) {
  const { id } = req.params;
  const { suspended, is_admin } = req.body || {};

  // Fetch the target up front — needed to enforce the last-admin guard (ADM-002).
  const { data: existing } = await supabase
    .from('users')
    .select('id, is_admin, deleted_at')
    .eq('id', id)
    .maybeSingle();
  if (!existing) return res.status(404).json({ error: 'User not found' });
  // Phase 3 B12-F9: a deleted account has nothing to manage.
  if (existing.deleted_at) {
    return res.status(409).json({ error: 'This account is deleted.', code: 'ACCOUNT_DELETED' });
  }

  const patch: Record<string, unknown> = {};
  if (typeof suspended === 'boolean') {
    patch.suspended_at = suspended ? new Date().toISOString() : null;
  }
  if (typeof is_admin === 'boolean') {
    patch.is_admin = is_admin;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Provide at least one of: suspended, is_admin' });
  }
  // Guard: an admin must not strip their own admin or suspend themselves and
  // lock the dashboard out from under their feet (ADM-002).
  if (id === req.userId && (patch.is_admin === false || patch.suspended_at)) {
    return res.status(400).json({ error: 'You cannot suspend or de-admin your own account here' });
  }
  // Guard: don't remove admin from the LAST remaining admin (ADM-002) — that
  // would leave the app with no one able to reach the admin dashboard.
  // E-005 (Round 6): a whitelisted admin's access is in the server's settings;
  // clearing the column would say done and change nothing.
  if (patch.is_admin === false && adminWhitelist().includes(String(id))) {
    return res.status(409).json({
      error: 'This admin is set in the server settings, so their access can’t be removed here.',
      code: 'ADMIN_BY_SETTINGS',
    });
  }
  if (patch.is_admin === false && existing.is_admin) {
    // E-004 (Round 6): the question is whether an admin OTHER than the target
    // stays. It counted the target too, so with one active admin and one
    // suspended admin, removing the suspended one was refused as "the last".
    // E-005: whitelisted admins count as well.
    const others = adminWhitelist().filter((w) => w !== id && isUuid(w));
    let q = supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .neq('id', id)
      // Phase 3 B12-F14: only admins who can still sign in count.
      .is('deleted_at', null)
      .is('suspended_at', null);
    q = others.length > 0 ? q.or(`is_admin.eq.true,id.in.(${others.join(',')})`) : q.eq('is_admin', true);
    const { count } = await q;
    if ((count ?? 0) < 1) {
      return res.status(400).json({ error: 'Cannot remove the last remaining admin' });
    }
  }
  try {
    const { data, error } = await supabase
      .from('users')
      .update(patch)
      .eq('id', id)
      .select(ADMIN_USER_FIELDS)
      .single();
    if (error) return res.status(500).json({ error: error.message });
    // SC-213: when actively suspending, kill the user's refresh tokens so an
    // existing session can't refresh around the ban. Combined with the
    // suspended_at re-check in /auth/refresh, the ban bites within one
    // (short-lived) access-token lifetime instead of never. Best-effort:
    // a revoke failure must not fail the suspend itself.
    if (patch.suspended_at) {
      await supabase
        .from('refresh_tokens')
        .update({ revoked: true })
        .eq('user_id', id)
        .eq('revoked', false);
      // Decision 15: and the access tokens already out stop on their next
      // request (SC-384's per-account cutoff), not up to 15 minutes later.
      await revokeSessionsNow(id);
    }
    // Phase 3 B12-F3: every account change an admin makes is on the record.
    if ('suspended_at' in patch) {
      await logAdminAction(req.userId!, patch.suspended_at ? 'suspend_user' : 'unsuspend_user', 'user', id, null);
    }
    if (typeof patch.is_admin === 'boolean') {
      await logAdminAction(req.userId!, patch.is_admin ? 'grant_admin' : 'revoke_admin', 'user', id, null);
    }
    return res.json({ user: data ? withAdminSource(data as { id?: string; is_admin?: boolean }) : data });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update user' });
  }
}

/**
 * N-RWG2-9 (launch test plan): remove a team as a moderator — the same soft mark
 * a captain's disband leaves (migration 106; reason 'moderator', migration 158).
 * The row, its former members and its expenses all stay, and it can be restored.
 * A team with matches or tournament entries is refused (no match may point at a
 * gone team) — rename it instead.
 */
async function removeTeamAsModerator(teamId: string, adminId: string, summary: string | null): Promise<{ ok: true } | { status: number; body: Record<string, unknown> }> {
  const { data: team } = await supabase.from('teams').select('id, deleted_at, deleted_reason').eq('id', teamId).maybeSingle();
  if (!team) return { status: 404, body: { error: 'Team not found' } };
  const row = team as { deleted_at?: string | null; deleted_reason?: string | null };
  if (row.deleted_at && row.deleted_reason === 'moderator') return { ok: true }; // already removed
  if (row.deleted_at) return { status: 409, body: { error: 'Its captain already disbanded this team.', code: 'ALREADY_DELETED' } };
  const history = await teamHistoryRefusal(teamId);
  if (history) return { status: 409, body: history };
  if (await softDisbandTeam(teamId, adminId, 'moderator')) {
    await logAdminAction(adminId, 'remove_team', 'team', teamId, summary);
  }
  return { ok: true };
}

/**
 * N-RWG2-9 · PATCH /admin/teams/:id  { name?, short_name?, logo_url: null }
 * An admin renames a team, or clears its logo — the captain-only edit had no
 * moderator way in. The name gets create's checks (length, bad language).
 */
export async function adminUpdateTeam(req: Request, res: Response) {
  const { id } = req.params;
  const body = req.body || {};
  const { data: team } = await supabase.from('teams').select('id, name, deleted_at').eq('id', id).maybeSingle();
  if (!team) return res.status(404).json({ error: 'Team not found' });
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const clean = cleanTeamName(body.name);
    if (clean.error) {
      return res.status(400).json(clean.detected_words ? { error: clean.error, detected_words: clean.detected_words } : { error: clean.error });
    }
    patch.name = clean.value;
  }
  if (body.short_name !== undefined) {
    const sn = normalizeShortName(body.short_name);
    if (sn.error) return res.status(400).json({ error: sn.error, code: 'INVALID_SHORT_NAME' });
    const bad = sn.value ? detectProfanity(sn.value) : [];
    if (bad.length > 0) return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: bad });
    patch.short_name = sn.value ?? null;
  }
  // An offensive logo is cleared, never replaced by an admin's own upload.
  if (body.logo_url !== undefined) {
    if (body.logo_url !== null) return res.status(400).json({ error: 'An admin can only clear a team’s logo (logo_url: null).' });
    patch.logo_url = null;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Provide at least one of: name, short_name, logo_url (null)' });
  }
  try {
    const { data, error } = await supabase.from('teams').update(patch).eq('id', id).select('id, name, short_name, logo_url, deleted_at').single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const was = (team as { name?: string }).name ?? '';
    const what = [
      'name' in patch ? `name “${was}” → “${String(patch.name)}”` : null,
      'short_name' in patch ? 'short name' : null,
      'logo_url' in patch ? 'logo cleared' : null,
    ].filter(Boolean).join(', ');
    await logAdminAction(req.userId!, 'update_team', 'team', String(id), what);
    return res.json({ team: data });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update team' });
  }
}

/** N-RWG2-9 · DELETE /admin/teams/:id — remove a team as a moderator (soft; see removeTeamAsModerator). */
export async function adminRemoveTeam(req: Request, res: Response) {
  try {
    const r = await removeTeamAsModerator(String(req.params.id), req.userId!, null);
    if ('status' in r) return res.status(r.status).json(r.body);
    // E-008 (Round 6): the team is gone, so its open reports are handled — the
    // report path resolves them; this direct path left them in the queue.
    const { error } = await supabase
      .from('content_reports')
      .update({ resolved: true, resolved_at: new Date().toISOString(), resolved_by: req.userId!, resolved_action: 'removed' })
      .eq('target_type', 'team')
      .eq('target_id', String(req.params.id))
      .eq('resolved', false);
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    return res.json({ ok: true, removed: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to remove team' });
  }
}

/** N-RWG2-9 · POST /admin/teams/:id/restore — undo a moderator's removal. */
export async function adminRestoreTeam(req: Request, res: Response) {
  try {
    const restored = await restoreRemovedTeam(String(req.params.id));
    if (!restored) return res.status(409).json({ error: 'Only a team a moderator removed can be restored.', code: 'NOT_REMOVED' });
    // E-008 (Round 6): as the report path does, the reports that removed it read 'restored'.
    const { error } = await supabase
      .from('content_reports')
      .update({ resolved: true, resolved_at: new Date().toISOString(), resolved_by: req.userId!, resolved_action: 'restored' })
      .eq('target_type', 'team')
      .eq('target_id', String(req.params.id))
      .eq('resolved_action', 'removed');
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    await logAdminAction(req.userId!, 'restore_team', 'team', String(req.params.id), null);
    return res.json({ ok: true, restored: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to restore team' });
  }
}

/**
 * SC-401 · GET /admin/otp-diagnostics
 *
 * Answers, from the vendor rather than from a dashboard reading:
 *   - what the SMS and VOICE balances actually are
 *   - what 2Factor reported for the last send this instance made
 *
 * Exists because the evidence conflicted: the dashboard showed 0.00 voice
 * credits, an explicit voice send returns 503, and yet a real handset received a
 * voice call from a request we made as SMS. Guessing at the vendor's behaviour
 * was not converging, so this asks it directly.
 */
export async function otpDiagnostics(_req: Request, res: Response) {
  const apiKey = process.env.TWOFACTOR_API_KEY;
  if (!apiKey) {
    return res.json({ configured: false, note: 'TWOFACTOR_API_KEY is not set on this instance.' });
  }
  const ask = async (path: string) => {
    try {
      const { data } = await axios.get(`https://2factor.in/API/V1/${apiKey}/${path}`, { timeout: 8000 });
      return data;
    } catch (err: any) {
      return { error: err?.response?.status ?? err?.message ?? 'request failed' };
    }
  };
  const [sms, voice, addon] = await Promise.all([
    ask('BAL/SMS'),
    ask('BAL/VOICE'),
    ask('BAL/ADDON_SERVICES'),
  ]);
  return res.json({
    configured: true,
    // Which key is live, without any of it (Phase 3 B12-F12: it showed 8 characters).
    keyFingerprint: crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12),
    balances: { sms, voice, addon },
    lastSend: getLastOtpSend(),
  });
}

/** Decision 10: the two states an admin moves feedback between. */
export const FEEDBACK_STATUSES = ['open', 'resolved'] as const;

// GET /admin/feedback?status=open|resolved&limit&offset|cursor
// Decision 10 (B11-F11): nothing read the feedback table. Newest first, with
// who sent it. The default is every message.
// F052 / N-R3C2-4 (launch test plan): `cursor` (the last row's `next_cursor`)
// pages after that row, so marking feedback done or two quick "Load more" taps
// can't skip any. `offset` still works for older apps.
export async function adminListFeedback(req: Request, res: Response) {
  const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 30, maxLimit: 100 });
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status !== undefined && !(FEEDBACK_STATUSES as readonly string[]).includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${FEEDBACK_STATUSES.join(', ')}` });
  }
  const cursor = req.query.cursor === undefined ? null : parseKeysetCursor(req.query.cursor);
  if (req.query.cursor !== undefined && !cursor) {
    return res.status(400).json({ error: 'cursor must be the next_cursor from the last page', code: 'INVALID_CURSOR' });
  }
  let q = supabase
    .from('feedback')
    .select('id, user_id, category, message, rating, email, status, created_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .order('id', { ascending: true });
  if (status) q = q.eq('status', status);
  q = cursor ? q.or(afterKeysetFilter('created_at', cursor)).limit(p.limit) : q.range(p.from, p.to);
  const { data, error, count } = await q;
  if (error && !isRangeError(error)) return res.status(500).json({ error: 'Could not load feedback.' });
  const rows = error ? [] : (data ?? []);
  const userIds = [...new Set(rows.map((r: any) => r.user_id).filter(Boolean))];
  const users = new Map<string, { id: string; name: string | null; username: string | null }>();
  if (userIds.length) {
    const { data: us } = await supabase.from('users').select('id, name, username').in('id', userIds);
    for (const u of (us ?? []) as Array<{ id: string; name: string | null; username: string | null }>) users.set(u.id, u);
  }
  const feedback = rows.map((r: any) => ({ ...r, user: users.get(r.user_id) ?? null }));
  return res.json({ feedback, ...keysetPageMeta(rows as Array<{ id: string; created_at?: string | null }>, 'created_at', count, p, cursor) });
}

// PATCH /admin/feedback/:id  { status: 'open' | 'resolved' }
// F052 (launch test plan): only a change is written. Feedback already in that
// state (another admin got there first, or a stale list) is a 409 with words.
export async function adminUpdateFeedback(req: Request, res: Response) {
  const { id } = req.params;
  const { status } = req.body || {};
  if (!(FEEDBACK_STATUSES as readonly unknown[]).includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${FEEDBACK_STATUSES.join(', ')}` });
  }
  const { data, error } = await supabase.from('feedback').update({ status }).eq('id', id).neq('status', status).select('id, status').maybeSingle();
  if (error) return res.status(500).json({ error: 'Could not update that feedback.' });
  if (!data) {
    const { data: row, error: readErr } = await supabase.from('feedback').select('id, status').eq('id', id).maybeSingle();
    if (readErr) return res.status(500).json({ error: 'Could not update that feedback.' });
    if (!row) return res.status(404).json({ error: 'Feedback not found.' });
    return res.status(409).json({
      error: status === 'resolved' ? 'Another admin already marked this done. Pull down to refresh.' : 'Another admin already reopened this. Pull down to refresh.',
      code: 'ALREADY_SET',
    });
  }
  await logAdminAction(req.userId!, status === 'resolved' ? 'resolve_feedback' : 'reopen_feedback', 'feedback', id, null);
  return res.json({ feedback: data });
}
