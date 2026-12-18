import { isUuid } from '../utils/uuid'; // P2C-10
import { eraseDobTraces } from '../utils/dobTraces';
import { deleteMatching } from '../utils/softDelete';
import { secretEquals } from '../utils/secretEqual';
import { disbandedTeamIds } from '../utils/teamVisibility';
import { NUMBER_HOLD_MS } from '../utils/deletedNumber';
import { findSessionByToken, hashRefreshToken } from '../utils/refreshTokenStore';
import { reauthRefusal } from '../utils/reauth';
import { deleteUserMedia } from '../utils/r2';
import { noTable as noConsentTable } from '../utils/parentalConsent';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { selectAll, selectAllIn, pagedRead } from '../utils/selectAll';
import { revokeSessionsNow } from '../utils/sessionRevocation';
import { generateAccessTokenAt } from '../utils/jwt';
import { denySessions } from '../utils/sessionDeny';
import { sessionLabel } from '../utils/sessionDevice';
import { isOlderApp, updateRequired } from '../utils/clientVersion';
import { handGroupsToHeirsOnDelete } from '../utils/chatHeirsOnDelete';
import { handTournamentsOnDelete } from '../utils/tournamentHeirsOnDelete';

// POST /account/delete — FINAL delete: immediate PII scrub + login lockout,
// hard-purged after a 30-day retention window.
//
// Privacy posture: deletion is permanent — there is NO self-service restore.
// We scrub identifiable fields immediately (Play Data Safety / DPDP "delete on
// request") and set deleted_at, which (a) blocks all further login for the
// account (see isDeleted in auth.controller) and (b) marks the row for
// hard-delete by /account/purge-expired (cron-callable) after 30 days. The
// 30-day window is a retention/audit buffer, NOT a user-facing grace period —
// the scrub is destructive (originals are overwritten, not archived).
//
// Scrubbed-now (so they vanish from any UI surface immediately):
//   name → "Deleted User"
//   username → "deleted_<short-uuid>" (preserves DB uniqueness constraint)
//   email → null
//   profile_picture_url → null
//   bio → null
//   gender, dob → null
//
// phone: kept on the dead row so login stays locked out during the grace; it is
// released (renamed to a sentinel) only if the same number re-registers, which
// creates a brand-new account (never a restore of the old one).
//
// Kept until permanent purge: user-id references on content (so threads don't
// lose their structure during the retention window).
// SC-79: a captain deleting their account must not strand their teams with a
// (soon-hidden) deleted captain. At delete time, for every team the user
// captains: promote the vice-captain if one exists, else the oldest remaining
// member (min joined_at, tie-break user_id), and demote the departing captain
// to 'player' (single-captain invariant; the row is then hidden by the roster
// read-filter). If the captain was the SOLE member, remove their membership and
// leave the team inert (0 members) — the empty team is cascade-purged at 30d.
// Runs best-effort (non-fatal): account deletion must succeed regardless.
// 17 Dec 2026 (no quantity caps): every captain row and every other member is read, 1000 at a time — one
// unranged read stops at 1000, so the teams past it kept a deleted captain.
export async function resolveCaptainciesOnDelete(userId: string): Promise<void> {
  const captainRows = await selectAll<{ team_id: string }>((from, to) => supabase
    .from('team_members')
    .select('team_id')
    .eq('user_id', userId)
    .eq('role', 'captain')
    .order('team_id', { ascending: true })
    .range(from, to));

  // Hard-delete list #6: a disbanded team's members are its former-member
  // list — nothing to hand over, and nothing there to remove.
  const disbanded = await disbandedTeamIds(captainRows.map((r) => r.team_id as string));
  for (const { team_id } of captainRows) {
    if (disbanded.has(team_id as string)) continue;
    const list = await selectAll<{ user_id: string; role: string; joined_at: string }>((from, to) => supabase
      .from('team_members')
      .select('user_id, role, joined_at')
      .eq('team_id', team_id)
      .neq('user_id', userId)
      .order('joined_at', { ascending: true })
      .order('user_id', { ascending: true })
      .range(from, to));

    if (list.length === 0) {
      // Sole member — remove the membership; the team goes inert.
      await deleteMatching('team_members', (q) => q.eq('team_id', team_id).eq('user_id', userId), userId, 'account deleted'); // audit #23
      continue;
    }
    // Vice-captain succeeds first; otherwise the oldest remaining member.
    const successor = list.find((m) => m.role === 'vice_captain') ?? list[0];
    await supabase.from('team_members').update({ role: 'captain' })
      .eq('team_id', team_id).eq('user_id', successor.user_id);
    await supabase.from('team_members').update({ role: 'player' })
      .eq('team_id', team_id).eq('user_id', userId);
  }
}

export async function deleteAccount(req: Request, res: Response) {
  const userId = req.userId!;
  const { confirmation } = req.body || {};

  if (confirmation !== 'DELETE') {
    return res.status(400).json({ error: 'Type "DELETE" to confirm' });
  }
  // Audit #11: and a fresh check — the password, or a code sent to the account's number.
  const re = await reauthRefusal(req, userId);
  // Release prep 2.16.0: 2.15.0 has no way to answer the check — say what to do.
  if (re && re.body.code === 'REAUTH_REQUIRED' && isOlderApp(req)) { const u = updateRequired('delete your account'); return res.status(u.status).json(u.body); }
  if (re) return res.status(re.status).json(re.body);

  const done = await deleteAccountCore(userId);
  if (!done.ok) return res.status(500).json({ error: 'Could not deactivate account' });
  return res.json({
    success: true,
    message: 'Your account has been permanently deleted and your personal data scrubbed. This cannot be undone. Any remaining records are purged after 30 days.',
  });
}

/**
 * The one deletion pipeline (Delete account, and since W-4 a parent's withdrawal of an under-18 account): personal
 * fields scrubbed now, signed out everywhere, push tokens gone, captaincy / groups / tournaments handed on; the hourly
 * purge tombstones the row 30 days after `deleted_at`. Returns when it ran (`deleted_at` set) and the purge date.
 */
export async function deleteAccountCore(userId: string): Promise<{ ok: true; deletedAt: string; purgeOn: string } | { ok: false }> {
  const deletedAt = new Date().toISOString();
  // Scrub identifiable fields immediately.
  const shortId = userId.slice(0, 8);
  const { error } = await supabase.from('users').update({
    deleted_at: deletedAt,
    name: 'Deleted User',
    username: `deleted_${shortId}`,
    email: null,
    profile_picture_url: null,
    bio: null,
    gender: null,
    dob: null,
    link: null,
    local_area: null, // W-6 (12 Dec 2026): the typed local area is personal too (it was never cleared)
    // Sign-in is already refused for a deleted account; neither is needed.
    password_hash: null,
    google_id: null,
  }).eq('id', userId);

  if (error) return { ok: false };

  // Revoke all sessions so the user can't keep using the app on other devices
  // during the 30-day grace.
  await supabase.from('refresh_tokens').delete().eq('user_id', userId);
  // SC-384: and stop the access tokens they already hold. Deleting the refresh
  // rows alone left a just-deleted account able to keep calling the API for the
  // remaining 15 minutes of its current token.
  await revokeSessionsNow(userId);
  // Also remove push tokens — no more notifications. Best-effort: don't fail
  // account deactivation if this cleanup errors. (Supabase builders are
  // PromiseLike with no `.catch()`, so await inside try/catch.)
  try {
    await supabase.from('push_tokens').delete().eq('user_id', userId);
  } catch {
    // ignore push-token cleanup failures
  }

  // SC-79: transfer captaincy of any teams this user captained. Best-effort —
  // deletion has already succeeded; a transfer hiccup must not fail the request
  // (the roster read-filter hides the deleted captain regardless).
  // Primary path is the ATOMIC RPC finalize_captaincy_on_delete (migration 046):
  // the whole transfer runs in one transaction, so a process death mid-run can
  // never leave a team headless/two-captained. The JS loop is a transitional
  // fallback for the window before 046 is applied (same rule, non-atomic) and
  // can be removed once 046 is live.
  try {
    const { error: rpcErr } = await supabase.rpc('finalize_captaincy_on_delete', { p_user_id: userId });
    if (rpcErr) throw rpcErr;
  } catch {
    try {
      await resolveCaptainciesOnDelete(userId);
    } catch {
      // ignore captaincy-transfer failures
    }
  }

  // Phase 5 security, re-audit round 7 N2: the birth-date requests (dates then and asked) go, and the account's waiting
  // tie asks end (best effort here; the 30-day purge does it again).
  try { await eraseDobTraces(userId); } catch { /* best effort */ }

  // N-R6-13 (Round 6): and the groups it was the only admin of get one (the leave rule, SC-301).
  try { await handGroupsToHeirsOnDelete(userId); } catch { /* best-effort, like the captaincy above */ }
  // Q43 (Dipak chose B): their unfinished tournaments pass to the longest-standing co-organiser; with
  // none, into the admin queue for the app admin to decide.
  try { await handTournamentsOnDelete(userId); } catch { /* best-effort */ }

  return { ok: true, deletedAt, purgeOn: new Date(Date.parse(deletedAt) + NUMBER_HOLD_MS).toISOString() };
}

// POST /account/purge-expired — cron-callable endpoint (must include
// X-Cron-Secret header matching CRON_SECRET env), and the hourly in-process
// sweep in index.ts. Scrubs accounts whose deleted_at is older than 30 days.
//
// ---------------------------------------------------------------------------
// B2-a · THIS JOB NEVER DELETES A ROW. It used to.
//
// The original did `DELETE FROM users WHERE id IN (expired)` and trusted a
// comment reading "FK cascades on user_id SHOULD clear content automatically".
// The dry run against the real schema (supabase/checks/CHECK-b2a-purge-dryrun,
// findings in B2A-purge-findings.md) showed what "should" was hiding:
//
//   • teams.created_by, tournaments.created_by and matches.created_by are
//     ON DELETE CASCADE. A founder leaving would take the whole team, its
//     tournaments and the matches OTHER PEOPLE PLAYED IN with them.
//   • community_posts.author_id, post_comments.author_id, messages.sender_id
//     and user_reviews (both sides) are CASCADE too — the exact content the
//     Delete account screen promises stays.
//   • and ten FKs are NO ACTION (kudos, mvp_user_id, match_ratings,
//     team_expenses, referred_by, …), so the DELETE would throw for the WHOLE
//     batch — one statement, one failure, permanently, from the first real
//     account that had ever given kudos.
//
// So the row stays, for good, scrubbed of everything personal. What is left is
// a tombstone: no name, no number, nothing that identifies anyone — but still
// joinable, which is the only way "your posts stay, without your name" can be
// true at all. Fixing the cascades themselves (option B) is a post-launch job;
// it is recorded in FIX_PLAN.md.
// ---------------------------------------------------------------------------

/** The 30-day retention window, in ms — the same hold sign-up and Change phone honour (utils/deletedNumber). */
const PURGE_AFTER_MS = NUMBER_HOLD_MS;

/**
 * What a purged row keeps: nothing that identifies a person.
 *
 * `phone` is the one field that cannot simply be nulled — it is NOT NULL in the
 * schema (migration 001) and uniquely indexed. It takes the SAME
 * `deleted:<id>` sentinel that re-registration already writes in
 * auth.controller, rather than inventing a second shape for the same idea.
 *
 * Preferences (discoverability / message_privacy / tag_privacy) are left alone:
 * they are NOT NULL with defaults and say nothing about a person.
 */
export function tombstoneFields(userId: string, nowIso: string) {
  return {
    phone: `deleted:${userId}`,
    email: null,
    name: 'Deleted User',
    username: `deleted_${userId.slice(0, 8)}`,
    password_hash: null,
    google_id: null,
    profile_picture_url: null,
    bio: null,
    link: null,
    gender: null,
    dob: null,
    city_id: null,
    state: null,
    local_area: null, // W-6
    referral_code: null,
    referred_by: null,
    coin_balance: 0,
    is_available: false,
    streak_count: 0,
    checkin_streak: 0,
    last_active_at: null,
    last_match_date: null,
    last_checkin_date: null,
    purged_at: nowIso,
  };
}

// Core purge logic, callable BOTH from the cron endpoint and the in-process
// hourly sweep (SC-217 — the endpoint alone never ran because nothing called
// it). Only ever touches rows whose deleted_at is a real timestamp older than
// 30 days: the `.not deleted_at is null` guard makes it impossible to reach a
// live account.
//
// Idempotent, and idempotent for a reason that matters: the filter is
// `purged_at IS NULL`, not `deleted_at`. `deleted_at` stays set for ever, so a
// job keyed on it alone would re-scrub the same rows every hour until the end
// of time, rewriting purged_at and logging phantom work on each tick.
//
// Row by row rather than one bulk UPDATE, because the phone sentinel is derived
// from each id — and because one bad row then costs one row, not the batch,
// which is the failure mode that made the DELETE version unrecoverable.
export async function purgeExpiredAccountsCore(): Promise<{ purged: number; ids: string[] }> {
  const cutoff = new Date(Date.now() - PURGE_AFTER_MS).toISOString();

  const { data: expired, error: fetchErr } = await pagedRead(() => supabase
    .from('users')
    .select('id')
    .lt('deleted_at', cutoff)
    .not('deleted_at', 'is', null)
    .is('purged_at', null));
  if (fetchErr) throw new Error(fetchErr.message);
  if (!expired || expired.length === 0) return { purged: 0, ids: [] };

  const nowIso = new Date().toISOString();
  const done: string[] = [];
  for (const { id } of expired as { id: string }[]) {
    const { error } = await supabase
      .from('users')
      .update(tombstoneFields(id, nowIso))
      // Belt and braces: the guard is repeated on the WRITE, so a second
      // instance running the same tick cannot scrub a row twice.
      .eq('id', id)
      .is('purged_at', null);
    if (error) {
      // Best-effort, per row. A column that will not take its value is a
      // problem for that account, not a reason to strand every other one.
      console.warn('[purge-accounts] could not scrub', id, error.message); // eslint-disable-line no-console
      continue;
    }
    done.push(id);
    // Phase 5 security, re-audit round 7 N2: the birth-date traces again (deletion's own run was best effort)
    try { await eraseDobTraces(id); } catch (e) {
      console.warn('[purge-accounts] could not erase date-of-birth traces', id, e instanceof Error ? e.message : e); // eslint-disable-line no-console
    }
    // Phase 5 store rules: the account's uploaded photos / voice notes too — only when switched on (WAITING FOR DIPAK).
    if (process.env.PURGE_MEDIA_ON_ACCOUNT_PURGE === 'on') {
      try { await deleteUserMedia(id); } catch (e) {
        console.warn('[purge-accounts] could not delete media', id, e instanceof Error ? e.message : e); // eslint-disable-line no-console
      }
    }
  }
  return { purged: done.length, ids: done };
}

export async function purgeExpiredAccounts(req: Request, res: Response) {
  const secret = req.headers['x-cron-secret'];
  if (!secretEquals(secret, process.env.CRON_SECRET)) { // audit #33: constant time
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    return res.json(await purgeExpiredAccountsCore());
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Purge failed' });
  }
}

// GET /account/sessions — the caller's live sign-ins (unrevoked
// refresh_tokens rows), this device first, then most recently used. Each row is
// one sign-in: logging in again on the same phone makes a new row, and each can
// be signed out on its own.
/** How many sessions the list returns; `total` says how many are live. */
export const SESSIONS_LIMIT = 50;

export async function getSessions(req: Request, res: Response) {
  const userId = req.userId!;
  const currentRefreshToken =
    (req.headers['x-refresh-token'] as string | undefined) ?? null;
  const currentHash = currentRefreshToken ? hashRefreshToken(currentRefreshToken) : null; // audit #19

  // Try the rich schema first. If some of the optional columns don't
  // exist, fall back to the minimal id/token/created_at set.
  let rows: any[] = [];
  {
    // B15 (D17, migration 100): the device columns. Signed-out sessions
    // (revoked) are not "active" and are no longer listed.
    const rich = await pagedRead(() => supabase
      .from('refresh_tokens')
      .select('id, token, token_hash, created_at, device_name, device_os, app_version, last_used_at')
      .eq('user_id', userId)
      .eq('revoked', false)
      .order('created_at', { ascending: false }));
    if (!rich.error) {
      rows = rich.data ?? [];
    } else {
      const fallback = await pagedRead(() => supabase
        .from('refresh_tokens')
        .select('id, token, created_at')
        .eq('user_id', userId)
        .eq('revoked', false)
        .order('created_at', { ascending: false }));
      if (fallback.error) return res.status(500).json({ error: fallback.error.message });
      rows = fallback.data ?? [];
    }
  }

  // Phase 3 B11-F1: every live row is its own sign-in — refresh tokens don't
  // rotate on /auth/refresh, so there is no "new row per silent refresh" to
  // collapse, and the old per-model dedupe hid a second phone of the same
  // model (which then couldn't be signed out). "This device" is found by token
  // BEFORE the cap and always listed first; the newest-row guess is only for
  // a caller that sent no X-Refresh-Token at all (an older app).
  const recency = (r: any) => String(r.last_used_at ?? r.created_at ?? '');
  const ordered = rows
    // Audit #19: by the token's hash (the plain copy goes after the deploy).
    .map((row) => ({ row, current: !!currentRefreshToken && (row.token_hash === currentHash || row.token === currentRefreshToken) }))
    .sort((a, b) => (a.current === b.current ? recency(b.row).localeCompare(recency(a.row)) : a.current ? -1 : 1));
  if (!currentRefreshToken && ordered.length > 0) ordered[0].current = true;

  const sessions = ordered.slice(0, SESSIONS_LIMIT).map(({ row, current }) => ({
    id: row.id,
    device_name: sessionLabel(row),
    device_os: row.device_os ?? null,
    app_version: row.app_version ?? null,
    ip_address: null,
    location: null,
    is_current: current,
    last_active: row.last_used_at ?? row.created_at,
    created_at: row.created_at,
  }));

  return res.json({ sessions, total: ordered.length });
}

// DELETE /account/sessions/:sessionId — delete a single refresh_tokens row.
export async function revokeSession(req: Request, res: Response) {
  const userId = req.userId!;
  const { sessionId } = req.params;

  const { data: deleted, error } = await supabase
    .from('refresh_tokens')
    .delete()
    .eq('id', sessionId)
    .eq('user_id', userId)
    .select('id');

  if (error) return res.status(500).json({ error: error.message });
  // SC-32: a 0-row delete (not your session, or missing) must 404.
  if (!deleted || deleted.length === 0) {
    return res.status(404).json({ error: 'Session not found' });
  }
  // Decision 15: that device can't renew any more, and the access token it
  // already holds is refused from its next request instead of in 15 minutes.
  await denySessions((deleted as Array<{ id: string }>).map((r) => r.id));
  return res.json({ success: true });
}

// DELETE /account/sessions/all — revoke all other refresh tokens.
// The caller's current token (X-Refresh-Token header) is preserved so they
// stay logged in on this device.
/**
 * Sign every OTHER device out, keep this one (audit #11 reuses it for a phone
 * change). Returns a fresh access token for this device (the cutoff kills the
 * one it holds), or an error message.
 */
export async function signOutOtherDevices(req: Request, userId: string): Promise<{ accessToken: string } | { error: string }> {
  const currentRefreshToken =
    (req.headers['x-refresh-token'] as string | undefined) ?? null;

  let query = supabase
    .from('refresh_tokens')
    .delete()
    .eq('user_id', userId);
  // Audit #19: this device's own session, found by its token's hash.
  const mineSess = currentRefreshToken ? await findSessionByToken(currentRefreshToken).catch(() => null) : null;
  if (mineSess) {
    query = query.neq('id', mineSess.row.id);
  } else if (currentRefreshToken) {
    query = query.neq('token', currentRefreshToken);
  }
  const { error } = await query;
  if (error) return { error: error.message };

  // SC-384: deleting the refresh tokens only stops those devices RENEWING. The
  // access token each one already holds stays valid for its full 15-minute life,
  // so without this the device the user just signed out kept full API access for
  // a quarter of an hour — exactly the window that matters when the reason for
  // tapping this is a lost or stolen phone. Stamping sessions_revoked_at makes
  // every token minted before now fail on its next request.
  const cutoffMs = await revokeSessionsNow(userId);

  // Phase 3 B09-F2: the signed-out phones stop getting pushes too. Only when
  // this phone says which token is its own (X-Push-Token) — an older build
  // doesn't, and would otherwise lose its own pushes until it signs in again.
  const keepPushToken = req.headers['x-push-token'];
  if (typeof keepPushToken === 'string' && keepPushToken) {
    await supabase.from('push_tokens').delete().eq('user_id', userId).neq('token', keepPushToken);
  }

  // That stamp would also kill the caller's own token, so hand this device a
  // replacement that provably postdates the cutoff. `iat` is whole seconds
  // while the cutoff has milliseconds, so a normally-minted replacement lands
  // in the SAME second and is ambiguous; stamping it with the next whole second
  // means every other token from that second is still revoked. Returning it
  // keeps the promise the UI makes — other devices out, this one still signed in.
  // Decision 15: the replacement stays tied to this device's sign-in, so this
  // device can later be signed out on its own like any other.
  let sid: string | null = null;
  if (currentRefreshToken) {
    sid = mineSess && (!mineSess.row.user_id || mineSess.row.user_id === userId) ? mineSess.row.id : null; // audit #19
  }
  const accessToken = generateAccessTokenAt(userId, Math.floor(cutoffMs / 1000) + 1, sid);
  return { accessToken };
}

export async function revokeAllSessions(req: Request, res: Response) {
  const userId = req.userId!;
  const out = await signOutOtherDevices(req, userId);
  if ('error' in out) return res.status(500).json({ error: out.error });
  const accessToken = out.accessToken;
  return res.json({
    success: true,
    message: 'All other sessions revoked',
    accessToken,
  });
}

// POST /account/export-data — DPDP Act right-to-portability.
// Assembles a JSON bundle of everything we store about the authenticated user
// that they've actually produced (profile, posts, matches, messages, txns,
// social graph). Inline, no background job yet — dataset sizes are small.
/**
 * GET /account/export — "Download everything we store about you (JSON)".
 *
 * SC-383 rewrite. The old version made three promises it did not keep:
 *   · messages were capped at 100 and every other section was UNPAGED, so a
 *     busy account silently exported a PostgREST page rather than its data —
 *     the same "page length passed off as the total" class this app has
 *     shipped repeatedly;
 *   · whole categories the app stores were simply absent (teams, tournaments,
 *     notifications, gifts, badges, blocks, reviews, coin ledger, ...);
 *   · nothing stopped stored markup from travelling verbatim into a file that
 *     might later be opened as HTML.
 *
 * What it must NEVER contain is equally explicit: no credentials. otp_codes
 * and push_tokens are not read at all, and refresh_tokens (the "sessions"
 * section) is read by an explicit column list so `token` cannot leak — a
 * select('*') there would hand every device's sign-in to anyone who got the file.
 */

/** Read every row of a user-owned slice, paging so nothing is silently capped. */
async function exportAll(
  table: string,
  columns: string,
  filter: (q: any) => any,
): Promise<{ rows: any[]; error: unknown }> {
  const PAGE = 1000;
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    // Unpaged-reads sweep (18 Dec 2026): the pages in a stable order (the slice's own order first, then id) —
    // unordered pages could repeat a row and leave another out of the file.
    const { data, error } = await filter(
      supabase.from(table).select(columns),
    ).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { rows, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return { rows, error: null };
}

export async function exportData(req: Request, res: Response) {
  const userId = req.userId!;

  const slices: Array<[string, Promise<{ rows: any[]; error: unknown }>]> = [
    ['sport_profiles', exportAll('user_sport_profiles', 'sport_id, rating, matches_played, wins, losses, draws, last_match_at', (q) => q.eq('user_id', userId))],
    ['sports', exportAll('user_sports', '*', (q) => q.eq('user_id', userId))],
    // #1: a post you deleted is still yours and still held — exported, marked.
    ['posts', exportAll('community_posts', 'id, content, image_url, created_at, deleted_at', (q) => q.eq('author_id', userId))],
    ['profile_posts', exportAll('profile_posts', '*', (q) => q.eq('author_id', userId))],
    ['matches', exportAll('match_participants', 'match_id, team_side, role, match:matches(id, sport_id, scheduled_at, status, winner_team_id)', (q) => q.eq('user_id', userId))],
    ['messages', exportAll('messages', 'id, chat_id, content, created_at', (q) => q.eq('sender_id', userId))],
    ['transactions', exportAll('transactions', 'id, type, amount_inr, coins, description, status, created_at', (q) => q.eq('user_id', userId))],
    ['coin_ledger', exportAll('coin_events', 'id, event_type, coins, created_at', (q) => q.eq('user_id', userId))],
    ['followers', exportAll('follow_relationships', 'follower_id, created_at', (q) => q.eq('following_id', userId))],
    ['following', exportAll('follow_relationships', 'following_id, created_at', (q) => q.eq('follower_id', userId))],
    // #6: a disbanded team stays in your export, marked (team.deleted_at).
    ['teams', exportAll('team_members', 'team_id, role, joined_at, team:teams(id, name, short_name, sport_id, deleted_at)', (q) => q.eq('user_id', userId))],
    ['notifications', exportAll('notifications', 'id, type, title, body, read, created_at', (q) => q.eq('user_id', userId))],
    ['gifts_sent', exportAll('gift_transactions', '*', (q) => q.eq('sender_id', userId))],
    ['gifts_received', exportAll('gift_transactions', '*', (q) => q.eq('receiver_id', userId))],
    ['badges', exportAll('user_badges', '*', (q) => q.eq('user_id', userId))],
    ['blocked_users', exportAll('user_blocks', '*', (q) => q.eq('blocker_id', userId))],
    ['reviews_written', exportAll('user_reviews', '*', (q) => q.eq('reviewer_id', userId))],
    ['feedback', exportAll('feedback', 'id, category, message, rating, created_at', (q) => q.eq('user_id', userId))],
    ['rating_history', exportAll('rating_history', '*', (q) => q.eq('user_id', userId))],
    // SC-435: a 'subscriptions' export lived here. The table is dropped by
    // migration 091; exporting it would 500 the whole GDPR download. Coins and
    // gifts still export — they are the parts of the ledger that survive.
    // Phase 3 B11-F7: sign-ins live in refresh_tokens (the legacy `sessions`
    // table is never written, so this section was always empty). Explicit
    // columns — NEVER select('*') here: `token` is the credential itself.
    ['sessions', exportAll('refresh_tokens', 'id, device_name, device_os, app_version, created_at, last_used_at, revoked', (q) => q.eq('user_id', userId))],
    ['comments', exportAll('post_comments', 'id, post_id, parent_id, content, created_at, deleted_at', (q) => q.eq('author_id', userId))],
    ['profile_post_comments', exportAll('profile_post_comments', 'id, post_id, content, created_at, deleted_at', (q) => q.eq('author_id', userId))],
    // PD-5: an under-18 account's parent-approval record (requests, approvals, withdrawals). Before migration 186 the
    // table is missing: an empty section, not a failed one.
    ['parent_approval', exportAll('parental_consent_events', 'action, method, consent_version, adult_confirmed, guardian_confirmed, created_at', (q) => q.eq('child_id', userId))
      .then((r) => (noConsentTable(r.error as { code?: string } | null) ? { rows: [], error: null } : r))],
  ];

  // Tournament entries are keyed by TEAM, so they have to be resolved through
  // the user's teams — filtering them by user id would have quietly produced an
  // empty section for everyone.
  // 17 Dec 2026 (no quantity caps): every team of the user, 1000 at a time (one unranged read stopped at 1000),
  // then their entries with the team ids in chunks (thousands of ids in one `.in()` is past what a URL holds).
  const myTeams = await exportAll('team_members', 'team_id', (q) => q.eq('user_id', userId).order('team_id', { ascending: true }));
  const myTeamIds = [...new Set(myTeams.rows.map((t: any) => t.team_id).filter(Boolean))] as string[];
  if (myTeams.error) {
    slices.push(['tournament_entries', Promise.resolve({ rows: [], error: myTeams.error })]);
  } else if (myTeamIds.length > 0) {
    slices.push(['tournament_entries', selectAllIn<any>(myTeamIds, (ids, from, to) => supabase
      .from('tournament_entries')
      .select('tournament_id, team_id, status, seed, group_label, entered_at')
      .in('team_id', ids)
      .order('team_id', { ascending: true })
      .order('tournament_id', { ascending: true })
      .range(from, to))
      .then((rows) => ({ rows, error: null as unknown }), (error: unknown) => ({ rows: [] as any[], error }))]);
  }

  const { data: profile, error: profileErr } = await supabase
    .from('users')
    .select('id, phone, name, username, email, bio, link, gender, dob, show_dob, city_id, created_at, coin_balance, referral_code, referred_by, discoverability, message_privacy, tag_privacy, notification_preferences')
    .eq('id', userId)
    .maybeSingle();

  const payload: Record<string, any> = {
    exportedAt: new Date().toISOString(),
    profile: profile ?? null,
  };

  // SC-162: a broken sub-query used to be masked by a `?? []` and silently drop
  // a whole section. Report per-section failures IN the file as well as the log,
  // so a missing section is never mistaken for "we hold nothing here".
  const failed: string[] = [];
  if (profileErr) failed.push('profile');
  for (const [name, p] of slices) {
    const { rows, error } = await p;
    if (error) {
      console.error(`[export-data] section '${name}' failed for ${userId}:`, error);
      failed.push(name);
    }
    payload[name] = rows;
  }
  payload.incompleteSections = failed;

  // SC-383: neutralise markup so the file cannot execute wherever it is opened.
  // res.json() escapes what JSON requires — quotes and backslashes — but not
  // '<', '>' or '&', so a stored name like "<script>alert(1)</script>" (which
  // this app does hold; names are not stripped at rest) would survive intact
  // into a file a user might open in a browser or paste into a page. Encoding
  // them as \u00XX keeps the JSON byte-for-byte equivalent on parse while
  // making it inert as markup.
  const body = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sportclan-export.json"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(body);
}

/** The app's feedback categories; anything else is filed as 'general'. */
export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'praise', 'complaint', 'general'];

// POST /account/feedback  { category, message, rating?, email? }
export async function submitFeedback(req: Request, res: Response) {
  const userId = req.userId!;
  const { category, message, rating, email, tournament_id } = req.body || {};

  // Phase 3 B11-F2: a non-string message or a rating the table's CHECK refuses
  // used to reach .trim() / the insert and come back as a 500.
  if (typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({ error: 'message required' });
  }
  if (rating !== undefined && rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    return res.status(400).json({ error: 'Rating must be a whole number from 1 to 5.' });
  }
  let cleanEmail: string | null = null;
  if (email !== undefined && email !== null && email !== '') {
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).json({ error: 'That email address doesn\u2019t look right.' });
    }
    cleanEmail = email.trim();
  }

  // P2C-10 (Dipak, 1 Dec 2026: A): support about a tournament carries it — its name and id, read here (never typed),
  // on a line of its own before the person's words, so the admin knows which one without asking.
  let about = '';
  if (tournament_id != null && tournament_id !== '') {
    if (!isUuid(tournament_id)) return res.status(400).json({ error: 'That tournament isn’t one we know.' });
    const { data: t } = await supabase.from('tournaments').select('id, name').eq('id', tournament_id).maybeSingle();
    if (!t) return res.status(400).json({ error: 'That tournament isn’t one we know.' });
    about = `[Tournament: ${(t as { name?: string }).name ?? 'Untitled'} · ${(t as { id: string }).id}]\n`;
  }
  const { error } = await supabase.from('feedback').insert({
    user_id: userId,
    category: FEEDBACK_CATEGORIES.includes(category) ? category : 'general',
    // N-R7-417 (SCR-B-257): 1000 characters, as the app counts them (an emoji is one; `slice` cut by UTF-16 units and could split one).
    message: about + Array.from(message.trim()).slice(0, 1000).join(''),
    rating: rating ?? null,
    email: cleanEmail,
  });

  if (error) return res.status(500).json({ error: error.message });
  // Decision 10 (B11-F11): "We reply within 48h" wasn't a promise anyone could
  // keep — the form has no reply path. Admins read it in Admin › Feedback.
  return res.json({ success: true, message: 'Thanks — we read every message.' });
}
