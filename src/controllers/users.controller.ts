import { eventsAsStood } from '../utils/correctionMask'; // audit D3 v2
import { reauthMethods, reauthRefusal } from '../utils/reauth';
import { dobChangeRefusal, enforced as parentApprovalEnforced, forgetConsent, limitedAmong } from '../utils/parentalConsent';
import { ballBowled } from '../utils/tournamentLeaders'; // P2C-28
import { inBackground } from '../utils/background';
import { matchReminderBody } from '../utils/matchReminder';
import { formatTimeIst } from '../utils/scheduleFixtures';
import { matchNamesForNotice } from '../utils/matchNames';
import { inDisplayOrder, orderedSportIds, profileSportIds } from '../utils/userSports';
import { deleteMatching } from '../utils/softDelete';
import { orIlikeContains } from '../utils/likeSearch';
import { allRows, allRowsParallel, selectAll, selectAllIn, IN_CHUNK, pagedRead } from '../utils/selectAll';
import { bumpCounter } from '../utils/otpStore';
import { hideTestFor, excludeTest, excludeTestEmbed } from '../utils/testContent';
import { Request, Response } from 'express';
import { racketStats, tennisServeStats, type RacketMatch } from '../utils/racketStats';
import { isAdminUser } from '../middleware/admin.middleware';
import { officiatedCount } from '../utils/officiated';
import { supabase } from '../utils/supabase';
import { dobShown } from '../utils/privateAttrs';
import { sanitizeError } from '../utils/response';
import { inviteFreshCutoffIso } from './invites.controller';
import { resolveSportId } from '../utils/sportId';
import { isSportInactive } from '../utils/sports';
import { LIMITS, firstInvalidUrl, firstDisallowedImageUrl } from '../utils/validation';
import { dobEditRefusal } from '../utils/dobChange';
import { RESERVED_USERNAMES, EMAIL_RE, GENDERS, GENDER_ERROR, dobProblem, localAreaProblem, cleanLocalArea } from '../utils/profileRules';
import { escapeLike } from '../utils/likeSearch';
import { isUuid } from '../utils/uuid';
import { isMissingColumn, restoreAvailabilityOnOpen, shouldCheckRestore, withRestoredAvailability } from '../utils/availability';
import { VALID_ACCOUNT_TYPES, OFFICIATING_TYPES, isValidAccountType } from '../constants/accountTypes';
import { excludeDeleted, excludeDeletedEmbed } from '../utils/activeUser';
import { blockedUserIds, excludeIds, isBlockedBetween, targetUserHidden } from '../utils/blocks';
import { istDate, istDay } from '../utils/appTime';
import { COIN_RULES } from '../utils/coinRules';
import { isByeMatch, onRecordMatchIds } from '../utils/matchCounts';
import { isRangeError, parsePagination } from '../utils/pagination';
import { shiftForVoided } from '../utils/ratingHistoryShift'; // N-R7-S115
import { notifyUsers, notifyUser } from '../utils/notify';
import { stepTimer } from '../utils/stepTimer';
import { getSport } from '../utils/sportCache';
import { isDismissal, wicketRuns, bowlerCredited } from '../utils/cricketRules';
import { aggregateGoalPlayers, aggregatePointPlayers } from './scoring.controller';

// SELF-only fields — the full row for /users/me + own-profile writes. Contains
// contact + wallet + account internals; NEVER serialize this to another viewer.
// (Still never returns password_hash — that column is simply not listed.)
const PUBLIC_FIELDS =
  'id, phone, name, username, email, city_id, local_area, account_type, profile_picture_url, bio, gender, dob, show_dob, link, coin_balance, is_available, streak_count, referral_code, is_admin, notification_preferences, discoverability, message_privacy, tag_privacy, last_active_at, created_at';

// SC-344 · presence. "online" = active within this window; the FE heartbeats more
// often than this so a continuously-active user stays green, and stops on
// background so they lapse to offline. Server computes is_online so "now" is
// single-sourced. Exported for the heartbeat + tests.
export const ONLINE_WINDOW_MS = 3 * 60 * 1000;
export function computeIsOnline(lastActiveAt: string | null | undefined): boolean {
  if (!lastActiveAt) return false;
  return Date.now() - new Date(lastActiveAt).getTime() < ONLINE_WINDOW_MS;
}

// SC-246: the ONLY fields safe to serialize to a DIFFERENT viewer (getUserById).
// Deliberately EXCLUDES phone, email, coin_balance, referral_code, is_admin,
// notification_preferences, message_privacy, discoverability, tag_privacy,
// `dob` is included but nulled below unless show_dob.
const PUBLIC_USER_FIELDS =
  'id, name, username, profile_picture_url, bio, link, city_id, local_area, gender, account_type, is_available, streak_count, last_active_at, dob, show_dob, created_at';

// Fire smart engagement notifications lazily from /users/me. Best-effort,
// never throws — failures here must not block the main profile response.
/** Exported for the unpaged-reads test (UR-136). */
export async function runSmartNotifications(userId: string): Promise<void> {
  try {
    const now = new Date();
    const fifteenMinsMs = 15 * 60 * 1000;
    const in15m = new Date(now.getTime() + fifteenMinsMs).toISOString();
    const nowIso = now.toISOString();

    // 1. Match reminders for matches starting in the next 15 minutes where
    //    the user is a participant and a reminder hasn't been sent yet.
    const { data: parts } = await pagedRead(() => supabase
      .from('match_participants')
      .select('match_id, match:matches(id, team_a_name, team_b_name, team_a_id, team_b_id, scheduled_at, status, voided_at)')
      .eq('user_id', userId));

    const soonMatches = (parts || []).filter((p) => {
      const m: any = p.match;
      if (!m) return false;
      // V007 (visual review): "starts in 15 minutes!" arrived for a match that
      // had already been played and voided. Only a match that has NOT started —
      // scheduled, not voided — can start in 15 minutes. Live, abandoned and
      // voided matches all used to slip through the old completed/cancelled test.
      if (m.status !== 'scheduled' || m.voided_at) return false;
      if (!m.scheduled_at) return false;
      const t = new Date(m.scheduled_at).toISOString();
      return t > nowIso && t <= in15m;
    });

    for (const p of soonMatches) {
      const m: any = p.match;
      // F007 (launch test plan): the same claim as the reminder sweep
      // (features.controller), so the two never both remind — this looked for a
      // notification row the sweep doesn't check, and said "in 15 minutes"
      // whatever was left.
      const { error: claimErr } = await supabase
        .from('notification_sends')
        .insert({ user_id: userId, job_type: `match_reminder:${m.id}`, sent_on: String(m.scheduled_at).slice(0, 10) });
      if (claimErr) continue;
      // SC-226: gate on the Match-updates toggle (was a direct insert bypass).
      await notifyUser({
        userId,
        type: 'match_reminder',
        title: 'Match reminder',
        // Audit #89: the teams' names (a team match stores none — it read "null vs null").
        body: matchReminderBody(await matchNamesForNotice(m), m.scheduled_at, now, formatTimeIst(m.scheduled_at)),
        data: { matchId: m.id, screen: 'MatchDetail' },
      });
    }

    // 2. Friday evening engagement nudge: if it's Friday 18:00-20:00 local
    //    (we assume IST / UTC+5:30 for the India audience) and the user
    //    hasn't created a match this week, insert a once-per-week nudge.
    const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const dayOfWeek = ist.getUTCDay(); // 5 = Friday in IST
    const hourIst = ist.getUTCHours();
    if (dayOfWeek === 5 && hourIst >= 18 && hourIst < 20) {
      // Start of current ISO week (Monday 00:00 IST).
      const weekStart = new Date(ist);
      const diffToMonday = (weekStart.getUTCDay() + 6) % 7;
      weekStart.setUTCDate(weekStart.getUTCDate() - diffToMonday);
      weekStart.setUTCHours(0, 0, 0, 0);
      const weekStartIso = new Date(weekStart.getTime() - 5.5 * 60 * 60 * 1000).toISOString();

      const { data: myMatches } = await supabase
        .from('matches')
        .select('id')
        .eq('created_by', userId)
        .gte('created_at', weekStartIso)
        .limit(1);
      if (!myMatches || myMatches.length === 0) {
        const { data: alreadySent } = await supabase
          .from('notifications')
          .select('id')
          .eq('user_id', userId)
          .eq('type', 'weekend_nudge')
          .gte('created_at', weekStartIso)
          .maybeSingle();
        if (!alreadySent) {
          // SC-226: gate on the Match-updates toggle (was a direct insert bypass).
          await notifyUser({
            userId,
            type: 'weekend_nudge',
            title: '\uD83C\uDFC6 Plan your weekend match!',
            body: 'Create a match and invite your friends before Sunday.',
            data: { screen: 'Home' },
          });
        }
      }
    }
  } catch (err) {
    // SC-112: best-effort match-reminder job, but log the failure (was silently swallowed).
    console.warn('[smart-notifications] failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * N-RWG4-6 (launch test plan): follower / following numbers counted every row,
 * deleted accounts included — while the lists (getFollowers / getFollowing) hide
 * them — so a profile could say 5 followers over a list of 4. Only follows whose
 * other side is a live account count now, matching the lists.
 */
function countLiveFollows(side: 'following_id' | 'follower_id', id: string, other: 'follower_id' | 'following_id', hideTest = false) {
  const q = supabase
    .from('follow_relationships')
    .select(`id, u:${other}!inner(id)`, { count: 'exact', head: true })
    .eq(side, id)
    .is('u.deleted_at', null);
  // N-R7-S153 (X2-207): a real viewer's counts leave out test accounts, as the lists do.
  return hideTest ? excludeTestEmbed(q, 'u') : q;
}
/** [followers, following] — live accounts only (N-RWG4-6); for a real viewer, no test accounts (N-R7-S153). */
export async function followCounts(userId: string, viewerId: string | null | undefined = userId): Promise<readonly [number, number]> {
  const hide = await hideTestFor(viewerId);
  const [f1, f2] = await Promise.all([
    countLiveFollows('following_id', userId, 'follower_id', hide),
    countLiveFollows('follower_id', userId, 'following_id', hide),
  ]);
  return [f1.count ?? 0, f2.count ?? 0] as const;
}

// GET /users/me — self profile with premium lazy expiry check.
// Wired to Fix 1: on every app-startup fetch we reconcile subscription state.
export async function getMe(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const timer = stepTimer();
  // SC-434: a lazy premium-expiry check ran here on every /users/me — it flipped
  // is_premium off and could fire an "expiring soon" notification. Both are gone
  // with the tiers, so no user is told anything when the old complimentary dates
  // pass.
  // Fire-and-forget — the profile response shouldn't wait on this.
  inBackground(runSmartNotifications(userId), 'runSmartNotifications'); // audit #99

  // Everything /me returns besides the row itself is independent of it, and was
  // read one query at a time: ~8 sequential round-trips at ~300 ms from Render
  // (~2.3 s, on every app launch and profile open). They are read together now,
  // each still best-effort (a failed stat never fails the profile), and
  // user_sports is read ONCE — it was read twice, for the coin bonus and for
  // sport_ids.
  const safe = <T,>(p: PromiseLike<T>, fallback: T): Promise<T> => Promise.resolve(p).catch(() => fallback);
  const [
    { data, error },
    sportRows,
    atRows,
    spRows,
    [followers_count, following_count],
    is_admin,
    officiated_count,
    reauth_methods,
  ] = await Promise.all([
    supabase
      .from('users')
      // SC-200: embed the city so the client gets a real city_name (the codebase's
      // established join idiom; see search/community controllers). Flattened below.
      // Phase 3 B10-F3: plus the check-in state, so Wallet can open on "Done
      // today" instead of offering a check-in the server will refuse. Own row only.
      .select(`${PUBLIC_FIELDS}, last_checkin_date, checkin_streak, city:cities!city_id(id, name)`)
      .eq('id', userId)
      .maybeSingle(),
    // SC-365: the sports you play, so Edit profile can seed its selector. Own
    // data only — this is getMe. Also the "≥1 sport" test of the completion bonus.
    // Audit #1: in the app's display order (Cricket first), never the database's.
    safe(orderedSportIds(userId), [] as string[]),
    // The full account-type set from the join table (the legacy users.account_type
    // column only holds the primary type).
    safe(supabase.from('user_account_types').select('account_type').eq('user_id', userId)
      .then(({ data: rows }) => (rows ?? []).map((r: { account_type: string }) => r.account_type)), [] as string[]),
    // SC-46/SC-328: account-level total matches across all sports.
    safe(supabase.from('user_sport_profiles').select('matches_played').eq('user_id', userId)
      .then(({ data: sp }) => (sp ?? []) as Array<{ matches_played?: number | null }>), []),
    // SC-49: follower/following counts for the own-profile header.
    safe(followCounts(userId), [0, 0] as const), // N-RWG4-6: live accounts only
    // Phase 3: the server says who is an admin (DB flag OR the env whitelist), and
    // umpires see how many matches they have officiated.
    isAdminUser(userId),
    officiatedCount(userId),
    // PR-NU-1: how this account confirms it's you (password / code), so Delete account asks up front. Own row only.
    safe(reauthMethods(userId), null as Array<'password' | 'code'> | null),
  ]);
  timer.mark('reads');
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'User not found' });

  // SC-200: flatten the embedded city → flat `city_name` string the FE expects,
  // and drop the nested object so the response shape stays clean.
  const city_name = (data as any).city?.name ?? null;
  delete (data as any).city;

  // SC-344: own profile is served with a live is_online (always true here since
  // fetching /me IS activity — also refresh last_active_at as a foreground ping so
  // presence stays warm even between explicit heartbeats). Best-effort.
  (data as any).is_online = true;
  if (reauth_methods) (data as any).reauth_methods = reauth_methods; // PR-NU-1 (left out when it couldn't be read)
  // Item 3 (25 Nov 2026): opening the app switches "Available to play" back on if the app switched it off.
  (data as any).is_available = (await withRestoredAvailability(userId, data as { is_available?: unknown })).is_available;
  void supabase.from('users').update({ last_active_at: new Date().toISOString() }).eq('id', userId);

  // Profile-completion bonus — 10 coins, once per user. Idempotent via
  // coin_events unique key. Requires name + photo + city + at least 1 sport.
  if (data.name && data.profile_picture_url && data.city_id && sportRows.length > 0) {
    void import('../utils/coins')
      .then(({ awardCoins }) => awardCoins(userId, 'complete_profile', 10, 'Completed your profile'))
      .catch(() => undefined);
  }

  // Falls back to the legacy column if the join table is empty (older accounts).
  let accountTypes = atRows;
  if (accountTypes.length === 0 && data.account_type) {
    // Validate the legacy column before leaking it — older rows can hold the
    // invalid 'fan' value, which we never want to surface to the client (A6-002).
    accountTypes = isValidAccountType(data.account_type) ? [data.account_type] : ['player'];
  }
  const total_matches = spRows.reduce((s2, p2) => s2 + (p2.matches_played ?? 0), 0);

  res.setHeader('Server-Timing', timer.header());
  return res.json({
    user: {
      ...data,
      city_name,
      account_types: accountTypes,
      total_matches,
      followers_count,
      following_count,
      sport_ids: sportRows,
      is_admin,
      officiated_count,
      // The IST calendar day decides, the same rule the check-in itself uses.
      checked_in_today: (data as any).last_checkin_date === istDay(),
    },
  });
}

// SC-344 · POST /users/me/heartbeat — presence ping. The FE calls this on app
// foreground and on a short interval while active; last_active_at drives is_online.
export async function heartbeat(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const now = new Date().toISOString();
  const { error } = await supabase.from('users').update({ last_active_at: now }).eq('id', userId);
  if (error) return res.status(500).json({ error: sanitizeError(error) });
  // Item 3: an app still running from before comes back by a heartbeat, not GET /users/me.
  if (shouldCheckRestore(userId)) void restoreAvailabilityOnOpen(userId);
  return res.json({ ok: true, last_active_at: now });
}

// GET /users/:id — public profile
export async function getUserById(req: Request, res: Response) {
  const { id } = req.params;
  // Guard non-UUID ids (e.g. a stray GET /users/search) so they 404 cleanly
  // instead of 500ing on the Postgres uuid cast (A11-002).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(id)) return res.status(404).json({ error: 'User not found' });
  // Item 22 (25 Nov 2026): the profile row, the block check and every other read were one after the
  // other (10 trips). They don't depend on each other: one round. Nothing read is returned when the
  // profile is missing, deleted or blocked.
  const viewerId = req.userId;
  const other = !!viewerId && viewerId !== id;
  const [{ data, error }, blocked, accountRows, hideTestFollows, sportRows, followRow, pendRows, gifts, officiated_count, sport_ids] = await Promise.all([
    // SC-77: a soft-deleted account 404s (never renders a "Deleted User" profile).
    excludeDeleted(supabase
      .from('users')
      // SC-246: a DIFFERENT viewer only ever gets the narrow public projection —
      // never phone/email/coin_balance/referral_code/is_admin/prefs. (getMe keeps
      // the full PUBLIC_FIELDS for the user's own data.)
      // SC-200: embed city → flat city_name (flattened into safeUser below).
      .select(`${PUBLIC_USER_FIELDS}, city:cities!city_id(id, name)`)
      .eq('id', id))
      .maybeSingle(),
    // Block gate (SC-31): if a block exists in either direction between the
    // viewer and this profile's owner, the profile is invisible — return 404 so
    // the block itself isn't disclosed. Anonymous viewers (optionalAuth with no
    // token) and self-views are unaffected.
    // E-001 (Round 6): the shared pairwise check — this inline .or().maybeSingle()
    // read a block from BOTH sides (two rows) as an error, i.e. "not blocked".
    other ? isBlockedBetween(viewerId!, id) : false,
    // SC-221: surface the FULL account-type set (join table) so OTHER users'
    // profiles can render Coach/Umpire/Business badges. getUserById previously
    // returned only the legacy singular `account_type`, so the FE (UserProfile
    // reads `user.account_types`) showed no badges for anyone but yourself
    // (getMe already returns this). Mirrors getMe's lookup + legacy fallback.
    Promise.resolve(supabase.from('user_account_types').select('account_type').eq('user_id', id))
      .then(({ data: rows }) => (rows ?? []) as Array<{ account_type: string }>, () => [] as Array<{ account_type: string }>),
    hideTestFor(viewerId), // N-R7-S153
    // SC-325/SC-328: public account-level total matches for the stats card. An
    // aggregate of user_sport_profiles (PUBLIC-by-nature; does NOT re-leak anything
    // SC-246 removed). city_rank removed — per-sport City/Global ranks now come from
    // getSportProfile. Best-effort — never fails the profile.
    Promise.resolve(supabase.from('user_sport_profiles').select('matches_played').eq('user_id', id))
      .then(({ data: rows }) => (rows ?? []) as Array<{ matches_played?: number | null }>, () => []),
    // Check if the caller follows this user (for isFollowing state on frontend)
    other ? supabase.from('follow_relationships').select('id').eq('follower_id', viewerId!).eq('following_id', id).maybeSingle() : null,
    // SC-331/SC-332: the VIEWER's PENDING, still-FRESH (<48h) play-invites to this
    // user. Drives the profile's PER-SPORT invite button — sport_ids for state,
    // invite ids so the button can WITHDRAW (SC-332 task 1). Invites are sport-scoped
    // (uq_invites_pending) and a >48h-old pending row is NOT counted (auto-frees the
    // button before the hygiene sweep even runs).
    other ? supabase.from('invites').select('id, sport_id').eq('sender_id', viewerId!).eq('receiver_id', id).eq('status', 'pending').gte('created_at', inviteFreshCutoffIso()) : null,
    // Aggregate gifts received grouped by gift type for the profile display.
    // Oct 2026 sweep: it grouped the newest 100, so the counts stopped there.
    selectAll<{ gift_id: string; gift_emoji: string; gift_name: string }>((from, to) => supabase.from('gift_transactions')
      .select('id, gift_id, gift_emoji, gift_name')
      .eq('receiver_id', id)
      .order('id', { ascending: true })
      .range(from, to)).catch(() => []),
    // Phase 3 · decision 4: an umpire's public profile shows what they've officiated.
    officiatedCount(id),
    // Audit #3: the sports they play, in display order — their profile opens on the first.
    profileSportIds(id).catch(() => [] as string[]),
  ]);
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'User not found' });
  if (blocked) return res.status(404).json({ error: 'User not found' });
  // PD-5 (A-5): an under-18 account waiting for a parent's approval has no public profile.
  if (other && (await limitedAmong([id])).has(id)) return res.status(404).json({ error: 'User not found' });
  // Counts (followers/following): they need to know whether test accounts are hidden.
  // N-RWG4-6: deleted accounts are not counted (the lists already hide them).
  const [followersRes, followingRes] = await Promise.all([
    countLiveFollows('following_id', id, 'follower_id', hideTestFollows),
    countLiveFollows('follower_id', id, 'following_id', hideTestFollows),
  ]);

  // Respect the DOB privacy toggle (PRD 17.5): if the owner hid their DOB,
  // strip it from the public response. Viewing your own profile hits
  // /users/me instead, so we don't need a self-bypass here.
  const safeUser: any = { ...data };
  // SC-200: flatten embedded city → city_name, drop the nested object.
  safeUser.city_name = safeUser.city?.name ?? null;
  delete safeUser.city;
  // SC-344: real presence — computed from THIS user's last_active_at, never
  // hardcoded. last_active_at stays in the projection so the FE can show last-seen.
  safeUser.is_online = computeIsOnline(safeUser.last_active_at);
  // N-RWG1-4 (launch test plan): only a person who switched "Show date of
  // birth" on shares it (the profile now shows it). A missing setting (null)
  // passed the date through, as only an explicit false hid it.
  if (!dobShown(safeUser)) { // re-audit round 9 N7: decided in the one private-attribute module
    safeUser.dob = null;
  }

  let accountTypes: string[] = accountRows.map((r) => r.account_type);
  if (accountTypes.length === 0 && safeUser.account_type) {
    accountTypes = isValidAccountType(safeUser.account_type) ? [safeUser.account_type] : ['player'];
  }
  safeUser.account_types = accountTypes;

  // NOTE: a "service account premium gating" block used to live here that
  // masked non-premium service profiles. It was dead code (it compared the
  // lowercase stored account_type against capitalized compound strings like
  // 'Umpire-Referee', so it never matched a real user) with no frontend
  // consumer of its `isPremiumRequired` flag. It was also redundant with the
  // /services directory, which already premium-gates provider discovery, and
  // "fixing" the casing would have wrongly masked the profiles of users who
  // self-assign a service type in Edit Profile without being premium. Removed.

  // Group gifts by type with count
  const giftMap = new Map<string, { emoji: string; name: string; count: number }>();
  for (const g of gifts) {
    const existing = giftMap.get(g.gift_id);
    if (existing) existing.count++;
    else giftMap.set(g.gift_id, { emoji: g.gift_emoji, name: g.gift_name, count: 1 });
  }
  const isFollowing = !!followRow?.data;
  const pendingInvites = ((pendRows?.data ?? []) as Array<{ id: string; sport_id: string }>).map((r) => ({ id: r.id, sport_id: r.sport_id }));
  safeUser.total_matches = sportRows.reduce((n, p) => n + (p.matches_played ?? 0), 0);
  safeUser.officiated_count = officiated_count;
  safeUser.sport_ids = sport_ids;

  return res.json({
    user: safeUser,
    followers: followersRes.count ?? 0,
    following: followingRes.count ?? 0,
    isFollowing,
    pending_invite_sport_ids: pendingInvites.map((p) => p.sport_id),
    pending_invites: pendingInvites,
    gifts: Array.from(giftMap.values()),
    totalGifts: gifts.length,
  });
}

/**
 * Item 31 (25 Nov 2026) · GET /users/:id/card: what a chat's header shows of the other person — the same
 * rules as their profile (a deleted account, or a block either way, is not found).
 */
export async function getUserCard(req: Request, res: Response) {
  const { id } = req.params;
  const notFound = () => res.status(404).json({ error: 'User not found', code: 'USER_NOT_FOUND' });
  if (!isUuid(id)) return notFound();
  const viewerId = req.userId;
  const [{ data, error }, blocked] = await Promise.all([
    excludeDeleted(supabase.from('users').select('id, name, username, profile_picture_url, last_active_at').eq('id', id)).maybeSingle(),
    viewerId && viewerId !== id ? isBlockedBetween(viewerId, id) : false,
  ]);
  if (error) return res.status(500).json({ error: error.message });
  if (!data || blocked) return notFound();
  // Phase 5 security S-9: PD-5 (A-5) — no card for an under-18 account waiting for approval, as no profile.
  if (viewerId !== id && (await limitedAmong([id])).has(id)) return notFound();
  const { last_active_at, ...u } = data as { last_active_at?: string | null } & Record<string, unknown>;
  return res.json({ user: { ...u, is_online: computeIsOnline(last_active_at ?? null) } });
}

// PATCH /users/me — update own profile.
// Change #4: NO size limit on profile_picture_url. We accept any URL.
const ALLOWED_FIELDS = [
  'name', 'username', 'email', 'city_id', 'profile_picture_url', 'bio',
  'local_area', // F038 (launch test plan): asked at sign-up, now kept and editable
  'link', 'gender', 'dob', 'show_dob', 'is_available',
  // A16-006 · notification preference toggles (jsonb { category: boolean }).
  'notification_preferences',
  // SC-A1 · privacy/visibility (everyone | followers | nobody).
  'discoverability', 'message_privacy', 'tag_privacy',
] as const;

const USERNAME_COOLDOWN_DAYS = 30;
/** Audit #30: email availability checks a person may make a day. */
export const EMAIL_CHECKS_PER_DAY = 20;

// SC-365 RESERVED_USERNAMES / EMAIL_RE live in utils/profileRules — sign-up
// applies the same rules (Phase 3 B01-F3).

/**
 * F042 (launch test plan): the most chats (or teams) a person can mute. The lists
 * live in users.notification_preferences, which every push reads for every
 * recipient, and each save writes the whole list back — so it stays bounded (an
 * anti-abuse limit Dipak kept, 7 Oct). A muted chat you have since left or that
 * was deleted no longer counts (see pruneMutedChats).
 */
export const MUTED_MAX = 200;

/** F042: the plain words when a mute list is full. */
export function mutedFullText(k: 'muted_teams' | 'muted_chats'): string {
  return k === 'muted_chats'
    ? `You can mute up to ${MUTED_MAX} chats. Unmute one to mute this chat.`
    : `You can mute up to ${MUTED_MAX} teams. Unmute one to mute this team.`;
}

/** B13: why a notification_preferences value is refused, or null when it's fine. */
export function notificationPrefsProblem(v: unknown): string | null {
  return notificationPrefsRefusal(v)?.error ?? null;
}

/** F042: the refusal with its code — a full list said "must be a list of ids". */
export function notificationPrefsRefusal(v: unknown): { error: string; code: string } | null {
  const bad = (error: string) => ({ error, code: 'INVALID_NOTIFICATION_PREFS' });
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return bad('Notification settings must be an object.');
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (k === 'muted_teams' || k === 'muted_chats') {
      if (!Array.isArray(val) || !val.every((t) => typeof t === 'string' && /^[0-9a-f-]{36}$/i.test(t))) {
        return bad(`${k} must be a list of ids.`);
      }
      if (val.length > MUTED_MAX) return { error: mutedFullText(k), code: 'MUTE_LIMIT' };
    } else if (typeof val !== 'boolean') {
      return bad(`Notification setting "${k}" must be on or off.`);
    }
  }
  return null;
}

/** N-RWG3-3: a mute list change by item (newer apps): `{ add?: ids, remove?: ids }`. */
type MuteDelta = { add?: string[]; remove?: string[] };
const isMuteDelta = (v: unknown): v is MuteDelta => v != null && typeof v === 'object' && !Array.isArray(v);

/**
 * N-RWG3-3 (launch test plan): why a notification_preferences CHANGE is refused,
 * or null. A change is the keys that changed: a switch is on or off; a mute
 * list is a whole list (older apps, which send everything) or
 * `{ add: [ids], remove: [ids] }` (one team or chat at a time).
 */
export function notificationPrefsChangeRefusal(v: unknown): { error: string; code: string } | null {
  const bad = (error: string) => ({ error, code: 'INVALID_NOTIFICATION_PREFS' });
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return bad('Notification settings must be an object.');
  const ids = (x: unknown) => Array.isArray(x) && x.every((t) => typeof t === 'string' && /^[0-9a-f-]{36}$/i.test(t));
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (k === 'muted_teams' || k === 'muted_chats') {
      if (Array.isArray(val)) { if (!ids(val)) return bad(`${k} must be a list of ids.`); continue; }
      if (!isMuteDelta(val) || Object.keys(val).some((x) => x !== 'add' && x !== 'remove')
        || (val.add !== undefined && !ids(val.add)) || (val.remove !== undefined && !ids(val.remove))) {
        return bad(`${k} must be a list of ids.`);
      }
    } else if (typeof val !== 'boolean') {
      return bad(`Notification setting "${k}" must be on or off.`);
    }
  }
  return null;
}

/**
 * N-RWG3-3 (launch test plan): a switch flipped on one phone undid a mute made on
 * another, because each save sent the phone's whole (old) copy and the server
 * stored it as the new whole. Now the stored settings are the base: only the
 * keys sent change, and a mute list changes by item when the app says
 * add/remove. A whole list (2.17.0 sends one) still replaces that list, so older
 * apps work as before.
 */
export function mergeNotificationPrefs(current: unknown, change: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = current != null && typeof current === 'object' && !Array.isArray(current)
    ? { ...(current as Record<string, unknown>) } : {};
  for (const [k, val] of Object.entries(change)) {
    if ((k === 'muted_teams' || k === 'muted_chats') && isMuteDelta(val)) {
      const had = Array.isArray(base[k]) ? (base[k] as string[]) : [];
      const drop = new Set(val.remove ?? []);
      const kept = had.filter((id) => !drop.has(id));
      for (const id of val.add ?? []) if (!kept.includes(id) && !drop.has(id)) kept.push(id);
      base[k] = kept;
    } else {
      base[k] = val;
    }
  }
  return base;
}

/**
 * F042: when the muted-chats list is over the limit, drop the chats this person
 * has left or that were deleted — nothing ever took them out, so old mutes filled
 * the list and a new mute failed. Only a list just over the limit is looked up
 * (the app adds one at a time); a far bigger one is refused as it stands.
 */
export async function pruneMutedChats(userId: string, prefs: unknown): Promise<unknown> {
  if (prefs == null || typeof prefs !== 'object' || Array.isArray(prefs)) return prefs;
  const list = (prefs as Record<string, unknown>).muted_chats;
  if (!Array.isArray(list) || list.length <= MUTED_MAX || list.length > MUTED_MAX * 2) return prefs;
  if (!list.every((t) => typeof t === 'string' && isUuid(t))) return prefs;
  // A failed look-up keeps the list as sent (the save is then refused as full).
  const rows = await selectAllIn<{ chat_id: string }>(list as string[], (ids, from, to) => supabase
    .from('chat_participants').select('chat_id, chat:chats!inner(deleted_at)')
    .eq('user_id', userId).is('left_at', null).is('chat.deleted_at', null).in('chat_id', ids)
    .order('chat_id').range(from, to)).catch(() => null);
  if (!rows) return prefs;
  const live = new Set(rows.map((r) => r.chat_id));
  return { ...(prefs as Record<string, unknown>), muted_chats: (list as string[]).filter((id) => live.has(id)) };
}

/**
 * F040 (launch test plan): the sports you play, checked — every id a real,
 * active sport (SC-335), in display order (audit #1). A refusal or the ids.
 * Shared by PATCH /me/sports and PATCH /me (Edit profile's one Save).
 */
async function checkSportIds(incoming: unknown): Promise<{ error: string; code?: string } | { ids: string[] }> {
  if (!Array.isArray(incoming)) return { error: 'sport_ids must be an array' };
  // Audit #79: no count cap — each id must be a real, active sport (below), so
  // the list can't be longer than the sports there are.
  const ids = Array.from(new Set(incoming.map((x: unknown) => String(x))));
  // Q16 (Dipak, 21 Nov 2026): at least one sport, the same rule as sign-up.
  if (ids.length === 0) return { error: 'Pick at least one sport you play.', code: 'SPORT_REQUIRED' };
  let valid: string[] = [];
  if (ids.length > 0) {
    const { data: rows } = await supabase
      .from('sports').select('id, display_order').in('id', ids).eq('is_active', true);
    // Audit #1: kept in the app's display order (Cricket first), not tap or database order.
    valid = inDisplayOrder(((rows ?? []) as Array<{ id: string; display_order?: number | null }>).map((r) => ({ sport_id: r.id, order: r.display_order ?? null })));
    const unknown = ids.filter((i) => !valid.includes(i));
    if (unknown.length > 0) return { error: 'One or more sports are not available', code: 'INVALID_SPORT' };
  }
  return { ids: valid };
}

/** F040: replace the sports you play (already checked). An error message, or null. */
async function writeSports(userId: string, valid: string[]): Promise<string | null> {
  const { error: delErr } = await supabase.from('user_sports').delete().eq('user_id', userId);
  if (delErr) return sanitizeError(delErr);
  if (valid.length > 0) {
    const { error: insErr } = await supabase
      .from('user_sports')
      .insert(valid.map((sport_id) => ({ user_id: userId, sport_id })));
    if (insErr) return sanitizeError(insErr);
  }
  return null;
}

/** F040: the account types, checked: de-duped, lowercase, one of the 10, 'player' first. */
function checkAccountTypes(incoming: unknown): { error: string } | { ordered: string[] } {
  if (!Array.isArray(incoming)) return { error: 'account_types must be an array' };
  const cleaned = Array.from(
    new Set(incoming.map((t: unknown) => String(t).toLowerCase().trim())),
  );
  if (cleaned.length === 0) return { error: 'Select at least one account type' };
  const invalid = cleaned.filter((t) => !VALID_ACCOUNT_TYPES.includes(t as never));
  if (invalid.length > 0) return { error: `Invalid account type(s): ${invalid.join(', ')}` };
  // Order the result to keep 'player' first if present, otherwise preserve the
  // user's order; the primary (legacy) column gets the first entry.
  return {
    ordered: [
      ...cleaned.filter((t) => t === 'player'),
      ...cleaned.filter((t) => t !== 'player'),
    ],
  };
}

/**
 * F040: rewrite the account-type join table (already checked): snapshot →
 * delete → insert, restoring the previous set if the insert fails so the user
 * is never left with an empty join table (A6-010). An error message, or null.
 */
async function writeAccountTypes(userId: string, ordered: string[]): Promise<string | null> {
  const { data: prevRows } = await supabase
    .from('user_account_types')
    .select('account_type')
    .eq('user_id', userId);
  const { error: delErr } = await supabase
    .from('user_account_types')
    .delete()
    .eq('user_id', userId);
  if (delErr) return delErr.message;
  const rows = ordered.map((t) => ({ user_id: userId, account_type: t }));
  const { error: insErr } = await supabase.from('user_account_types').insert(rows);
  if (insErr) {
    if (prevRows && prevRows.length > 0) {
      await supabase
        .from('user_account_types')
        .insert(prevRows.map((r) => ({ user_id: userId, account_type: r.account_type })));
    }
    return insErr.message;
  }
  return null;
}

export async function updateMe(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const patch: Record<string, unknown> = {};
  for (const k of ALLOWED_FIELDS) {
    if (k in (req.body || {})) patch[k] = req.body[k];
  }
  // F040 (launch test plan): Edit profile saved in three requests (profile, then
  // account types, then sports), so a refusal of the second or third left the
  // first saved. It may now send all three here (both optional; the separate
  // endpoints stay for older apps): everything is checked first, and nothing is
  // written unless all of it is fine.
  const body = (req.body || {}) as Record<string, unknown>;
  let types: string[] | null = null;
  if ('account_types' in body) {
    const t = checkAccountTypes(body.account_types);
    if ('error' in t) return res.status(400).json({ error: t.error, code: 'INVALID_ACCOUNT_TYPES' });
    types = t.ordered;
  }
  let sportIds: string[] | null = null;
  if ('sport_ids' in body) {
    const sp = await checkSportIds(body.sport_ids);
    if ('error' in sp) return res.status(400).json({ error: sp.error, code: sp.code ?? 'INVALID_SPORT' });
    sportIds = sp.ids;
  }
  if (types) patch.account_type = types[0]; // the legacy primary column, as PATCH /me/account-types
  if (Object.keys(patch).length === 0 && !sportIds) {
    return res.status(400).json({ error: 'No updatable fields provided' });
  }
  // SC-383: validate the visibility enums here rather than letting the DB CHECK
  // constraint reject them. Unvalidated, a bad value surfaced as a 500
  // "Internal server error" — which reads as a server fault for what is a
  // caller mistake, and leaks that there is a constraint to probe against.
  for (const k of ['discoverability', 'message_privacy', 'tag_privacy'] as const) {
    if (k in patch && !['everyone', 'followers', 'nobody'].includes(String(patch[k]))) {
      return res.status(400).json({
        error: `${k} must be one of: everyone, followers, nobody`,
        code: 'INVALID_VISIBILITY',
      });
    }
  }
  // B13: notification_preferences had no shape check at all. Category switches
  // are booleans; muted_teams (D18) is a bounded list of team ids.
  // N-RWG3-3: what is sent is merged into what is stored (only the keys sent
  // change; a mute list by item), never stored as the whole.
  if ('notification_preferences' in patch) {
    const shape = notificationPrefsChangeRefusal(patch.notification_preferences);
    if (shape) return res.status(400).json(shape);
    const { data: cur, error: curErr } = await supabase
      .from('users').select('notification_preferences').eq('id', userId).maybeSingle();
    if (curErr) return res.status(500).json({ error: curErr.message });
    const merged = mergeNotificationPrefs(
      (cur as { notification_preferences?: unknown } | null)?.notification_preferences,
      patch.notification_preferences as Record<string, unknown>,
    );
    const pruned = await pruneMutedChats(userId, merged) as Record<string, unknown>;
    // The keys sent are checked as they will be stored (a list after the change
    // may be full); keys not sent are left exactly as they were.
    const sent = Object.keys(patch.notification_preferences as Record<string, unknown>);
    const refusal = notificationPrefsRefusal(Object.fromEntries(sent.map((k) => [k, pruned[k]])));
    if (refusal) return res.status(400).json(refusal);
    patch.notification_preferences = pruned;
  }
  // B04-F1: these went to the DB unchecked, so a bad value was a 500 (a CHECK,
  // a uuid cast or a missing FK) instead of a worded 400.
  if ('gender' in patch && patch.gender !== null && !(GENDERS as readonly string[]).includes(String(patch.gender))) {
    return res.status(400).json({ error: GENDER_ERROR, code: 'INVALID_GENDER' });
  }
  for (const k of ['is_available', 'show_dob'] as const) {
    if (k in patch && typeof patch[k] !== 'boolean') {
      return res.status(400).json({ error: `${k} must be true or false`, code: 'INVALID_FIELD' });
    }
  }
  // Audit #8: remember that the person set it themselves (the default is off).
  if ('show_dob' in patch) patch.show_dob_set_at = new Date().toISOString();
  if (patch.dob === '') patch.dob = null;
  if ('city_id' in patch && patch.city_id !== null) {
    const { data: city } = isUuid(patch.city_id)
      ? await supabase.from('cities').select('id').eq('id', patch.city_id).maybeSingle()
      : { data: null };
    if (!city) return res.status(400).json({ error: 'Pick a city from the list.', code: 'INVALID_CITY' });
  }
  // Length caps (no cap existed before): bio + display name.
  if ('local_area' in patch) {
    const why = localAreaProblem(patch.local_area);
    if (why) return res.status(400).json({ error: why, code: 'INVALID_LOCAL_AREA' });
    patch.local_area = cleanLocalArea(patch.local_area);
  }
  if (typeof patch.bio === 'string' && patch.bio.length > LIMITS.bioMax) {
    return res.status(400).json({ error: `Bio must be ${LIMITS.bioMax} characters or fewer` });
  }
  if (typeof patch.name === 'string' && patch.name.length > LIMITS.teamNameMax) {
    return res.status(400).json({ error: `Name must be ${LIMITS.teamNameMax} characters or fewer` });
  }
  // SC-248: a DOB can't be in the future or imply an implausible age (>120y).
  // N-RWG4-13: the one rule sign-up uses too (utils/profileRules), by calendar date.
  if (patch.dob != null && patch.dob !== '') {
    const why = dobProblem(patch.dob);
    if (why) return res.status(400).json({ error: why });
  }
  // PD-5 (A-7): an under-18 account can't change or clear its own date of birth.
  if ('dob' in patch && parentApprovalEnforced()) {
    const { data: cur } = await supabase.from('users').select('dob').eq('id', userId).maybeSingle();
    const lock = dobChangeRefusal((cur as { dob?: string | null } | null)?.dob ?? null, patch.dob);
    if (lock) return res.status(403).json(lock);
  }
  // SEC-W-3 root fix (Dipak, 14 Dec 2026): after the first 7 days a date-of-birth change is a request an admin
  // approves (POST /users/me/dob-request) — a profile save can't change it. Adding a first date stays free.
  if ('dob' in patch) {
    const { data: cur, error: curErr } = await supabase.from('users').select('dob, created_at').eq('id', userId).maybeSingle();
    if (curErr) return res.status(500).json({ error: 'Internal server error' });
    const byRequest = dobEditRefusal((cur ?? {}) as { dob?: string | null; created_at?: string | null }, patch.dob);
    if (byRequest) return res.status(409).json(byRequest);
  }
  if ('dob' in patch) forgetConsent(userId);
  // SC-365: the display NAME could be saved empty or as pure whitespace, which
  // left a profile with no visible name anywhere it's rendered.
  if ('name' in patch) {
    if (typeof patch.name !== 'string' || patch.name.trim().length === 0) {
      return res.status(400).json({ error: 'Name can’t be empty.', code: 'INVALID_NAME' });
    }
    patch.name = patch.name.trim();
  }

  // SC-365: email had NO validation of any kind. 'not-an-email' saved happily,
  // and a duplicate hit the DB unique index and surfaced as a raw 500. This is
  // a LOGIN credential — it has to be well-formed and unique, with an error the
  // user can act on.
  if ('email' in patch && patch.email !== null && patch.email !== '') {
    const email = String(patch.email).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.', code: 'INVALID_EMAIL' });
    }
    // Audit #30: `_` and `%` in an address are literal (an address with "_" used
    // to match others and be called "taken"), and a person can't use this to
    // test many addresses: 20 tries a day.
    const tries = await bumpCounter(`emailchk:${userId}`, 86400).catch(() => 0);
    if (tries > EMAIL_CHECKS_PER_DAY) {
      return res.status(429).json({ error: 'Too many email changes today. Try again tomorrow.', code: 'RATE_LIMITED' });
    }
    const { data: emailTaken } = await supabase
      .from('users').select('id').ilike('email', escapeLike(email)).neq('id', userId).maybeSingle();
    if (emailTaken) {
      return res.status(409).json({
        error: 'That email is already used by another account.',
        code: 'EMAIL_TAKEN',
      });
    }
    patch.email = email;
  }
  if ('email' in patch) {
    // Phase 5 security SEC-W-11 (S-25, Dipak 12 Dec 2026): the sign-in email changed with a token alone. A new
    // (or cleared) address now asks "Confirm it's you" first — the same check as Change phone (password, or a code
    // to the current number). Sending the address the account already has (Edit profile saves the whole form) asks
    // nothing.
    const next = patch.email === null || patch.email === '' ? null : String(patch.email); // checked and lower-cased above
    const { data: cur } = await supabase.from('users').select('email').eq('id', userId).maybeSingle();
    const was = (cur as { email?: string | null } | null)?.email ? String((cur as { email: string }).email).trim().toLowerCase() : null;
    if (next !== was) {
      const re = await reauthRefusal(req, userId);
      if (re) return res.status(re.status).json(re.body);
    }
  }

  // SC-96: validate profile photo + link are well-formed URLs (was arbitrary text).
  // link is a legit EXTERNAL website → protocol-only; profile_picture_url is an
  // IMAGE → allowlist to our storage (SC-147; OAuth avatars on *.googleusercontent.com allowed).
  const badLink = firstInvalidUrl(patch, ['link']);
  if (badLink) return res.status(400).json({ error: `${badLink} must be a valid URL` });
  const badAvatar = firstDisallowedImageUrl(patch, ['profile_picture_url']);
  if (badAvatar) return res.status(400).json({ error: 'profile_picture_url must be an uploaded image URL', code: 'INVALID_IMAGE_URL' });

  // Username change: enforce format, 30-day cooldown, and uniqueness.
  if ('username' in patch && patch.username) {
    // SC-247: usernames must be [a-zA-Z0-9_] only (no whitespace / punctuation /
    // emoji) — a spaced username breaks @mention parsing (@([a-zA-Z0-9_]+)).
    if (typeof patch.username !== 'string' || !/^[a-zA-Z0-9_]{3,30}$/.test(patch.username)) {
      return res.status(400).json({
        error: 'Username must be 3–30 characters, using only letters, numbers, and underscores.',
        code: 'INVALID_USERNAME',
      });
    }
    if (RESERVED_USERNAMES.has(patch.username.toLowerCase())) {
      return res.status(400).json({
        error: 'That username is reserved. Please choose another.',
        code: 'USERNAME_RESERVED',
      });
    }
    const { data: current } = await supabase
      .from('users')
      .select('username, last_username_changed_at')
      .eq('id', userId)
      .single();

    // B04-F7: a change of letter case only is a rename of your own handle —
    // no clash is possible and no cooldown applies — it used to be dropped
    // while the answer said saved.
    const caseOnly = !!current && patch.username !== current.username
      && (patch.username as string).toLowerCase() === current.username?.toLowerCase();
    if (caseOnly) {
      // keep patch.username; last_username_changed_at is left alone
    } else if (current && (patch.username as string).toLowerCase() !== current.username?.toLowerCase()) {
      // Check cooldown
      if (current.last_username_changed_at) {
        const lastChanged = new Date(current.last_username_changed_at);
        const nextAllowed = new Date(lastChanged.getTime() + USERNAME_COOLDOWN_DAYS * 24 * 60 * 60 * 1000);
        if (new Date() < nextAllowed) {
          // N-RWG5-6 (launch test plan): the day in India time, the house way
          // ("3 Nov 2026"); it was the UTC date as "2026-11-02" — a day early
          // for a change made between 00:00 and 05:30 IST.
          return res.status(400).json({
            error: `Username can only be changed once every 30 days. Next change available: ${istDate(nextAllowed)}`,
            code: 'USERNAME_COOLDOWN',
            next_change_at: nextAllowed.toISOString(),
          });
        }
      }
      // Check uniqueness
      const { data: taken } = await supabase
        .from('users')
        .select('id')
        .ilike('username', escapeLike(patch.username as string)) // B01-F11: `_` is a literal
        .neq('id', userId)
        .maybeSingle();
      if (taken) return res.status(409).json({ error: 'Username already taken' });

      patch.last_username_changed_at = new Date().toISOString();
    } else {
      // Same username — remove from patch
      delete patch.username;
    }
  }

  patch.updated_at = new Date().toISOString();
  const save = (p: Record<string, unknown>) => supabase.from('users').update(p).eq('id', userId).select(PUBLIC_FIELDS).single();
  // Item 3 (25 Nov 2026): the person set it themselves, so the app's own auto-off mark goes, in the same write.
  let { data, error } = await save('is_available' in patch ? { ...patch, is_available_auto_off: false } : patch);
  if (error && 'is_available' in patch && isMissingColumn(error)) ({ data, error } = await save(patch)); // before migration 169
  if (error) return res.status(500).json({ error: error.message });
  // F040: the account types and sports, only after every check above passed.
  if (types) {
    const err = await writeAccountTypes(userId, types);
    if (err) return res.status(500).json({ error: err });
  }
  if (sportIds) {
    const err = await writeSports(userId, sportIds);
    if (err) return res.status(500).json({ error: err });
  }
  return res.json({
    user: types ? { ...data, account_types: types } : data,
    ...(types ? { account_types: types } : {}),
    ...(sportIds ? { sport_ids: sportIds } : {}),
  });
}

/**
 * PATCH /users/me/sports — replace the set of sports you play.
 *
 * SC-365: `user_sports` was written ONLY at registration, so the sports you
 * play could never be changed. Worse, the profile-completeness card lists
 * "sports you play" as missing and taps through to Edit profile — a screen that
 * had no way to satisfy it. A dead end by construction.
 *
 * Replacing the set does NOT touch user_sport_profiles: ELO, matches played and
 * rating history are earned records of matches that really happened, and
 * un-ticking a sport is a statement about what you play now, not a request to
 * erase your history. Re-adding the sport shows the same stats again.
 */
export async function updateMySports(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  // Every id must be a real, ACTIVE sport (SC-335: no kabaddi/athletics via a
  // crafted request).
  const sp = await checkSportIds((req.body || {}).sport_ids);
  if ('error' in sp) return res.status(400).json(sp.code ? { error: sp.error, code: sp.code } : { error: sp.error });
  const err = await writeSports(userId, sp.ids);
  if (err) return res.status(500).json({ error: err });
  return res.json({ sport_ids: sp.ids }); // audit #1: in display order
}

// PATCH /users/me/account-types — replace the user's account-type set.
// Body: { account_types: string[] }. Validates against the 10 allowed types,
// rewrites the user_account_types join table, and keeps the legacy
// users.account_type column pointed at the primary (first) type.
export async function updateAccountTypes(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const t = checkAccountTypes((req.body || {}).account_types);
  if ('error' in t) return res.status(400).json({ error: t.error });
  const ordered = t.ordered;
  const err = await writeAccountTypes(userId, ordered);
  if (err) return res.status(500).json({ error: err });

  // Keep the legacy primary column in sync.
  const { data, error } = await supabase
    .from('users')
    .update({ account_type: ordered[0], updated_at: new Date().toISOString() })
    .eq('id', userId)
    .select(PUBLIC_FIELDS)
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ user: { ...data, account_types: ordered } });
}

// POST /users/:id/follow
export async function followUser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id: target } = req.params;
  if (target === userId) return res.status(400).json({ error: 'Cannot follow yourself' });

  // Block gate (SC-31): can't follow someone you've blocked, or who has blocked
  // you. Without this, a blocked user could re-follow after the block-time
  // unfollow, defeating the block.
  // E-001 (Round 6): isBlockedBetween — the inline maybeSingle() let a mutual block through.
  if (await isBlockedBetween(userId, target)) return res.status(403).json({ error: 'Cannot follow this user' });

  // B04-F10: only a live account can be followed. An unknown id used to hit
  // the foreign key as a 500, and a deleted one was followed — then counted in
  // `followers` while every list hid it.
  const { data: live } = await excludeDeleted(supabase.from('users').select('id').eq('id', target)).maybeSingle();
  if (!live) return res.status(404).json({ error: 'User not found' });

  const { error } = await supabase
    .from('follow_relationships')
    .insert({ follower_id: userId, following_id: target });
  if (error && (error as { code?: string }).code === '23503') {
    return res.status(404).json({ error: 'User not found' });
  }
  if (error && (error as { code?: string }).code !== '23505') {
    return res.status(500).json({ error: error.message });
  }

  // SC-205: notify the followed user of a GENUINELY NEW follow. A 23505 means the
  // follow already existed (re-follow spam) → no duplicate notification. Routes to
  // the follower's profile (user_id). Fire-and-forget — never blocks the follow.
  // N-RWG4-5 (launch test plan): unfollow deletes the row, so unfollow → follow
  // passed that check every time and sent a fresh "New follower" each round. One
  // a day per follower now: the claim (UNIQUE user_id, job_type, sent_on) fails
  // on a repeat, as the match reminders' does.
  if (!error) {
    void (async () => {
      const { error: claimErr } = await supabase
        .from('notification_sends')
        .insert({ user_id: target, job_type: `follow:${userId}`, sent_on: istDay() });
      if (claimErr) return; // already told today (or the claim failed: say nothing rather than twice)
      const { data: me } = await supabase
        .from('users').select('name, username').eq('id', userId).maybeSingle();
      const name = (me?.name || me?.username || 'Someone') as string;
      await notifyUsers(
        [target],
        {
          type: 'follow',
          title: 'New follower',
          body: `${name} started following you`,
          data: { user_id: userId, actor_id: userId },
        },
        { actorId: userId },
      );
    })().catch((err) =>
      // eslint-disable-next-line no-console
      console.error('[notify] follow failed', err),
    );

    // SC-316: follower count moved → re-evaluate the Social Butterfly badge.
    try {
      const { awardBadgesSafe } = await import('./badges.controller');
      void awardBadgesSafe(userId);
    } catch {
      // best-effort
    }
  }
  return res.json({ success: true });
}

// DELETE /users/:id/follow
export async function unfollowUser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id: target } = req.params;
  const { error } = await supabase
    .from('follow_relationships')
    .delete()
    .eq('follower_id', userId)
    .eq('following_id', target);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ success: true });
}

// GET /users/:id/followers
// SC-330: annotate each listed user with is_following — the VIEWER's relationship
// to them, so a follow/following toggle can render per row. One batch query.
async function annotateFollowState(users: any[], viewerId: string | undefined): Promise<any[]> {
  if (!viewerId || users.length === 0) return users.map((u) => ({ ...u, is_following: false }));
  const ids = users.map((u) => u.id);
  const { data: rels } = await supabase
    .from('follow_relationships')
    .select('following_id')
    .eq('follower_id', viewerId)
    .in('following_id', ids);
  const followed = new Set((rels || []).map((r: any) => r.following_id));
  return users.map((u) => ({ ...u, is_following: followed.has(u.id) }));
}

export async function getFollowers(req: Request, res: Response) {
  const { id } = req.params;
  // B04-F2: a deleted or blocked target's lists are hidden like its profile.
  if (await targetUserHidden(id, req.userId)) return res.status(404).json({ error: 'User not found' });
  // SC-77: hide soft-deleted accounts. Block edge: when a viewer is present
  // (optionalAuth), also hide anyone they've blocked either direction — so a
  // blocked user never surfaces even in a third party's follower list.
  const p = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  const blocked = await blockedUserIds(req.userId);
  // Oct 2026 sweep: a name search ran over the rows already loaded; `q`
  // searches the whole list on the server.
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 50) : '';
  let base = supabase
    .from('follow_relationships')
    .select('follower_id, users:follower_id!inner (id, name, username, profile_picture_url, bio)')
    .eq('following_id', id);
  if (q) base = base.or(orIlikeContains(['name', 'username'], q.replace(/^@/, '')), { referencedTable: 'users' });
  if (await hideTestFor(req.userId)) base = excludeTestEmbed(base, 'users'); // N-R7-S153 (X2-207): no test accounts for a real viewer
  const { data, error } = await excludeIds(excludeDeletedEmbed(base
    .order('created_at', { ascending: false })
    .range(p.from, p.to), 'users'), 'follower_id', blocked);
  if (error) return res.status(500).json({ error: error.message });
  const users = await annotateFollowState((data || []).map((r: any) => r.users).filter(Boolean), req.userId);
  // SC-307: length-based has_more (block/deleted post-filter may shrink the page).
  return res.json({ users, has_more: (data || []).length === p.limit });
}

// GET /users/:id/following
export async function getFollowing(req: Request, res: Response) {
  const { id } = req.params;
  // B04-F2: a deleted or blocked target's lists are hidden like its profile.
  if (await targetUserHidden(id, req.userId)) return res.status(404).json({ error: 'User not found' });
  // SC-77: hide soft-deleted accounts. Block edge (optionalAuth viewer): hide
  // anyone the viewer has blocked either direction from a third party's list.
  const pg = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  const blocked = await blockedUserIds(req.userId);
  // Oct 2026 sweep: `q` searches the whole list on the server (the gift
  // picker's search ran over the loaded rows only).
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 50) : '';
  let base = supabase
    .from('follow_relationships')
    .select('following_id, users:following_id!inner (id, name, username, profile_picture_url, bio)')
    .eq('follower_id', id);
  if (q) base = base.or(orIlikeContains(['name', 'username'], q.replace(/^@/, '')), { referencedTable: 'users' });
  if (await hideTestFor(req.userId)) base = excludeTestEmbed(base, 'users'); // N-R7-S153 (X2-207): no test accounts for a real viewer
  const { data, error } = await excludeIds(excludeDeletedEmbed(base
    .order('created_at', { ascending: false })
    .range(pg.from, pg.to), 'users'), 'following_id', blocked);
  if (error) return res.status(500).json({ error: error.message });
  const users = await annotateFollowState((data || []).map((r: any) => r.users).filter(Boolean), req.userId);
  // SC-307: length-based has_more.
  return res.json({ users, has_more: (data || []).length === pg.limit });
}

// POST /users/:id/block
export async function blockUser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id: target } = req.params;
  if (target === userId) return res.status(400).json({ error: 'Cannot block yourself' });

  // Blocking implicitly unfollows in both directions.
  await supabase
    .from('follow_relationships')
    .delete()
    .or(`and(follower_id.eq.${userId},following_id.eq.${target}),and(follower_id.eq.${target},following_id.eq.${userId})`);

  const { error } = await supabase
    .from('user_blocks')
    .insert({ blocker_id: userId, blocked_id: target });
  // Phase 3 B11: a well-formed id that matches nobody is a foreign-key
  // violation (23503) — that's "no such person", not a server fault.
  if (error && (error as { code?: string }).code === '23503') {
    return res.status(404).json({ error: 'User not found' });
  }
  if (error && (error as { code?: string }).code !== '23505') {
    return res.status(500).json({ error: error.message });
  }
  // Q21 (Dipak, 21 Nov 2026: A): a play invite from someone blocked is hidden. The Received list
  // already leaves it out (N-R7-S55); its "sent you a play invite" notification is hidden too, both
  // ways (hidden_at, the inbox's soft hide: out of the list, the badge and the chips). Best-effort.
  const now = new Date().toISOString();
  await Promise.all([[userId, target], [target, userId]].map(([to, from]) => supabase
    .from('notifications').update({ hidden_at: now })
    .eq('user_id', to).eq('type', 'invite').eq('data->>sender_id', from).is('hidden_at', null)
    .then(() => undefined, () => undefined)));
  return res.json({ success: true });
}

// DELETE /users/:id/block
export async function unblockUser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id: target } = req.params;
  const { error } = await supabase
    .from('user_blocks')
    .delete()
    .eq('blocker_id', userId)
    .eq('blocked_id', target);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ success: true });
}

// GET /users/me/blocked
export async function getBlockedUsers(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { data, error } = await pagedRead(() => supabase
    .from('user_blocks')
    .select('blocked_id, users:blocked_id (id, name, username, profile_picture_url)')
    .eq('blocker_id', userId)
    .order('created_at', { ascending: false }));
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ users: (data || []).map((r: any) => r.users).filter(Boolean) });
}

// GET /users/me/profile-completeness
// Simple % score based on filled-in fields. Tweak weights freely.
export async function getProfileCompleteness(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { data: user, error } = await supabase
    .from('users')
    .select('phone, name, email, city_id, profile_picture_url, bio')
    .eq('id', userId)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!user) return res.status(404).json({ error: 'User not found' });

  // A verified mobile number is the ONLY way this account can be recovered —
  // there is no email provider, so nothing can ever be sent to an address.
  // Accounts created through the old phone-less email signup carry a `+0…`
  // placeholder that was never a number anyone held; for them this is the one
  // item on the list that is not cosmetic, which is why it is listed FIRST and
  // weighted as heavily as the photo. Everyone signing up now arrives with a
  // real number, so for them it is always filled.
  const hasRealPhone = !!user.phone && !String(user.phone).startsWith('+0');

  const checks: Array<{ field: string; filled: boolean; weight: number }> = [
    { field: 'phone', filled: hasRealPhone, weight: 25 },
    { field: 'name', filled: !!user.name, weight: 15 },
    { field: 'email', filled: !!user.email, weight: 10 },
    { field: 'city_id', filled: !!user.city_id, weight: 10 },
    { field: 'profile_picture_url', filled: !!user.profile_picture_url, weight: 25 },
  ];
  // Sport count contributes the remaining 15 points.
  const { count: sportCountRaw } = await supabase
    .from('user_sports')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  const sportCount = sportCountRaw ?? 0;
  const sportPoints = Math.min(15, sportCount * 5);

  const filledPoints = checks.reduce((sum, c) => sum + (c.filled ? c.weight : 0), 0);
  const percent = Math.min(100, filledPoints + sportPoints);

  const missing = checks.filter((c) => !c.filled).map((c) => c.field);
  if (sportCount === 0) missing.push('sports');

  return res.json({ percent, missing });
}

// GET /users/discover?sport_id=&mode=singles|doubles
// Returns players within ±15% rating, same city, not blocked, sorted by last_active.
export async function discoverPlayers(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { sport_id: rawSport, mode, match_type } = req.query as Record<string, string | undefined>;
  if (!rawSport) return res.status(400).json({ error: 'sport_id is required' });
  // B03 device check: a slug (?sport_id=cricket) went straight into a uuid
  // column and came back a 500. Resolve UUID-or-slug like the leaderboard; an
  // unknown sport is a 400.
  const sport_id = await resolveSportId(rawSport);
  if (!sport_id) return res.status(400).json({ error: 'Unknown sport_id' });

  // Get requesting user's city and sport profile
  const { data: me } = await supabase
    .from('users')
    .select('city_id')
    .eq('id', userId)
    .maybeSingle();
  if (!me) return res.status(404).json({ error: 'User not found' });

  const { data: myProfile } = await supabase
    .from('user_sport_profiles')
    .select('rating')
    .eq('user_id', userId)
    .eq('sport_id', sport_id)
    .maybeSingle();

  const myRating = myProfile?.rating ?? 1200;
  const ratingLow = myRating * 0.85;
  const ratingHigh = myRating * 1.15;

  // Get blocked user IDs (in both directions)
  const { data: blocksOut } = await pagedRead(() => supabase
    .from('user_blocks')
    .select('blocked_id')
    .eq('blocker_id', userId));
  const { data: blocksIn } = await pagedRead(() => supabase
    .from('user_blocks')
    .select('blocker_id')
    .eq('blocked_id', userId));

  const blockedIds = new Set<string>();
  blockedIds.add(userId);
  for (const b of blocksOut || []) blockedIds.add(b.blocked_id);
  for (const b of blocksIn || []) blockedIds.add(b.blocker_id);

  // Query user_sport_profiles within rating range for this sport
  let query = supabase
    .from('user_sport_profiles')
    .select('user_id, rating, matches_played, wins, last_match_at, play_type')
    .eq('sport_id', sport_id)
    .gte('rating', ratingLow)
    .lte('rating', ratingHigh)
    .order('last_match_at', { ascending: false, nullsFirst: false })
    .limit(50);
  // Doubles partner filter: only show players with Doubles/Mixed play_type
  if (match_type === 'doubles') {
    query = query.overlaps('play_type', ['Doubles', 'Mixed']);
  }

  const { data: profiles, error } = await query;
  if (error) return res.status(500).json({ error: error.message });

  // Filter out blocked users
  const filteredProfiles = (profiles || []).filter((p) => !blockedIds.has(p.user_id));
  if (filteredProfiles.length === 0) return res.json({ players: [] });

  // Fetch user details for matched profiles
  const matchedIds = filteredProfiles.map((p) => p.user_id);
  let usersQ = supabase
    .from('users')
    .select('id, name, username, profile_picture_url, city_id, is_available, streak_count, discoverability')
    .in('id', matchedIds)
    .is('deleted_at', null); // SC-77: exclude soft-deleted accounts from discovery
  // B03 (V245, D3): test accounts drop out of a real viewer's suggestions; the
  // rows missing from userMap below are already skipped.
  if (await hideTestFor(userId)) usersQ = excludeTest(usersQ);
  const { data: users } = await usersQ;

  const userMap = new Map<string, any>();
  // PD-5 (A-5): an under-18 account waiting for a parent's approval isn't suggested.
  const limited = await limitedAmong((users || []).map((u) => u.id));
  for (const u of users || []) if (!limited.has(u.id)) userMap.set(u.id, u);

  // SC-A1 · "who can find me" — hide 'nobody'; 'followers' only shows to my
  // own followers.
  const restrictedIds = (users || []).filter((u) => u.discoverability === 'followers').map((u) => u.id);
  const iFollow = new Set<string>();
  if (restrictedIds.length > 0) {
    const { data: fr } = await supabase
      .from('follow_relationships')
      .select('following_id')
      .eq('follower_id', userId)
      .in('following_id', restrictedIds);
    for (const f of fr || []) iFollow.add(f.following_id);
  }

  // Filter by same city if user has one, then rank by availability + rating.
  const players = filteredProfiles
    .map((p) => {
      const u = userMap.get(p.user_id);
      if (!u) return null;
      if (me.city_id && u.city_id && u.city_id !== me.city_id) return null;
      const disc = u.discoverability ?? 'everyone';
      if (u.id !== userId && (disc === 'nobody' || (disc === 'followers' && !iFollow.has(u.id)))) return null;
      return {
        user_id: p.user_id,
        name: u.name,
        username: u.username,
        profile_picture_url: u.profile_picture_url,
        city_id: u.city_id,
        is_available: !!u.is_available,
        streak_count: u.streak_count ?? 0,
        rating: p.rating,
        matches_played: p.matches_played,
        wins: p.wins,
        last_active: p.last_match_at,
      };
    })
    .filter(Boolean) as any[];

  // SC-434: Premium used to sort first here, which was the "Higher priority"
  // line on the old plans page. Suggestions are now ordered by who is actually
  // available and whose rating is closest — both of which are about the match
  // being a good one.
  players.sort((a, b) => {
    if (a.is_available !== b.is_available) return a.is_available ? -1 : 1;
    // Closest rating to the requesting user ranks higher
    const diffA = Math.abs((a.rating ?? 1200) - myRating);
    const diffB = Math.abs((b.rating ?? 1200) - myRating);
    return diffA - diffB;
  });

  return res.json({ players, mode: mode || 'singles' });
}

// GET /users/:id/activity-heatmap — returns an entry per day for the last
// 84 days. `type` is one of 'none' | 'played' | 'won'. Cheap to compute
// on demand; the frontend caches it per-user.
export async function getActivityHeatmap(req: Request, res: Response) {
  const { id } = req.params;
  // SC-106: hide the heatmap of a soft-deleted or blocked target.
  if (await targetUserHidden(id, req.userId)) {
    return res.status(404).json({ error: 'User not found' });
  }
  // SC-415: the grid must be anchored to IST days, because the per-match keys
  // below are IST days (SC-392). It used to walk server (UTC) midnights, so the
  // last emitted cell was today's UTC date while a match played after 18:30 UTC
  // keys to TOMORROW in IST — i.e. every match between 00:00 and 05:30 IST fell
  // outside the grid and vanished from the heatmap until the UTC day rolled
  // over. That is a real ~5.5h window every single day.
  // Query a day wider than the grid so the oldest IST cell can't be clipped.
  const since = new Date(Date.now() - 84 * 86400000);
  const sinceIso = since.toISOString();

  // Fetch this user's match participations joined with the match row so we
  // can tell who won. Cast team_side to 'A' | 'B' for the winner check.
  // Oct 2026: every participation (it read 500, oldest first, so a busy
  // player's recent days fell off the 84-day grid).
  let data: any[];
  try {
    // N-R7-S169 (Step 2 B17, SIDE-A1-2): it read EVERY participation with the whole score_summary
    // (1.8 s for a player with 15k matches). The database now keeps only completed, unvoided matches
    // touched in the window (completed_at / updated_at / scheduled_at ≥ since: a superset of the day
    // picked below, which still checks each row), and only score_summary's winner_side.
    // The pages are read at the same time after one count (16 pages one after another for 15k).
    const inWindow = (q: any) => q
      .eq('user_id', id)
      .eq('match.status', 'completed')
      .is('match.voided_at', null)
      .or(`completed_at.gte.${sinceIso},updated_at.gte.${sinceIso},scheduled_at.gte.${sinceIso}`, { referencedTable: 'match' });
    data = await allRowsParallel(
      // SC-415: completed_at is the day the match was really played.
      () => inWindow(supabase.from('match_participants')
        .select('team_side, match:matches!inner(id, scheduled_at, completed_at, status, winner_team_id, team_a_id, team_b_id, team_a_name, team_b_name, tournament_id, winner_side:score_summary->>winner_side, updated_at, voided_at)')),
      () => inWindow(supabase.from('match_participants').select('id, match:matches!inner(id)', { count: 'exact', head: true })),
    );
  } catch (error) {
    return res.status(500).json({ error: (error as { message?: string })?.message ?? 'Internal server error' });
  }

  // SC-334: count matches + wins PER DAY (not just a shade) so each cell is
  // inspectable — the FE tooltip shows "N matches · M wins" and the legend maps
  // count → shade.
  const byDay = new Map<string, { matches: number; wins: number }>();
  for (const row of data || []) {
    const match: any = row.match;
    if (!match) continue;
    if (match.status !== 'completed') continue;
    if (match.voided_at) continue; // SC-424: a voided match counts nowhere
    if (isByeMatch(match)) continue; // F188/F189: a bye is not a match played (or won)
    // SC-415: prefer the real completion stamp (migration 085). updated_at moves
    // on ANY later edit, so a match's heatmap day used to drift whenever its row
    // was touched; completed_at is fixed at the moment the match ended.
    const ts = match.completed_at ?? match.updated_at ?? match.scheduled_at;
    if (!ts) continue;
    const d = new Date(ts);
    if (d < since) continue;
    // SC-392: bucket by the IST calendar day, not the UTC one. toISOString()
    // slices a UTC date, so a match at 00:15 IST (18:45Z the day before) landed
    // on the PREVIOUS day's cell — every 00:00-05:30 IST match was attributed
    // to yesterday. istDay() is the app's existing IST-day helper.
    const key = istDay(d);

    // Winner detection: my side won the match. SC-285: a TEAMLESS pickup has no
    // winner_team_id (free-text sides) — its winner is score-derived and stored
    // as score_summary.winner_side (the SAME signal Z-10/completeMatch uses to
    // count the win on the profile). Use both so a real pickup WIN counts as a win,
    // not a grey 'played' that disagrees with the participation card.
    const mySideTeamId = row.team_side === 'A' ? match.team_a_id : match.team_b_id;
    const winnerSide = match.winner_side ?? (match.score_summary as { winner_side?: 'A' | 'B' } | null)?.winner_side ?? null; // N-R7-S169: selected alone
    const iWon =
      (match.winner_team_id && match.winner_team_id === mySideTeamId) ||
      (winnerSide != null && winnerSide === row.team_side);

    const cur = byDay.get(key) ?? { matches: 0, wins: 0 };
    cur.matches += 1;
    if (iWon) cur.wins += 1;
    byDay.set(key, cur);
  }

  // Emit an 84-day dense array, oldest first. `type` is retained (backward-compat)
  // and derived from the counts; `matches`/`wins` are the real per-day values.
  const out: Array<{ date: string; matches: number; wins: number; type: 'none' | 'played' | 'won' }> = [];
  const nowMs = Date.now();
  for (let i = 0; i < 84; i++) {
    // SC-415: step back whole days from NOW and take the IST day of each, so the
    // final cell is always today-in-IST. Anchoring on a UTC midnight made the
    // grid end on the UTC date and drop the 00:00-05:30 IST window.
    const d = new Date(nowMs - (83 - i) * 86400000);
    // SC-392: the grid keys must use the SAME IST-day convention as the match
    // keys above, or the two sides can never line up.
    const key = istDay(d);
    const cell = byDay.get(key);
    const matches = cell?.matches ?? 0;
    const wins = cell?.wins ?? 0;
    const type = matches === 0 ? 'none' : wins > 0 ? 'won' : 'played';
    out.push({ date: key, matches, wins, type });
  }
  return res.json({ heatmap: out });
}

// GET /users/:id/rival?sport_id=... — finds a rival player: the user in the
// same sport with the closest higher rating. Searches progressively wider
// scopes (city → state → country) and returns the first match. Returns null
// if the caller is the top player in the wider pool.
export async function getRival(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const rawSportId = req.query.sport_id as string | undefined;
  if (!rawSportId) return res.status(400).json({ error: 'sport_id is required' });
  // B04-F3: an unknown sport is a 400 — it used to reach a uuid column as a
  // 500, or come back as a made-up rating-1200 profile.
  const sportId = await resolveSportId(rawSportId);
  if (!sportId) return res.status(400).json({ error: 'Unknown sport', code: 'INVALID_SPORT' });
  // SC-335: never surface per-sport data for an out-of-scope sport (no kabaddi/athletics).
  if (await isSportInactive(sportId)) return res.status(404).json({ error: 'Sport not available' });
  // B04-F2: `:id`'s rating is read here — hidden like the profile when deleted/blocked.
  if (await targetUserHidden(id, userId)) return res.status(404).json({ error: 'User not found' });

  // Get the requester's rating + location.
  const { data: myProfile } = await supabase
    .from('user_sport_profiles')
    .select('rating, matches_played')
    .eq('user_id', id)
    .eq('sport_id', sportId)
    .maybeSingle();
  if (!myProfile) return res.json({ rival: null });

  const { data: me } = await supabase
    .from('users')
    .select('city_id')
    .eq('id', id)
    .maybeSingle();
  const myCityId = me?.city_id ?? null;

  // Resolve the requester's state for the state-level fallback. cities has a
  // `state` text column only (no state_id) — selecting a non-existent column
  // errored the query, so this used to resolve to null and the state tier never
  // fired. We hold the state NAME here.
  let myState: string | null = null;
  if (myCityId) {
    const { data: cityRow } = await supabase
      .from('cities')
      .select('state')
      .eq('id', myCityId)
      .maybeSingle();
    myState = cityRow?.state ?? null;
  }

  // Query all candidate profiles with higher rating and sort by delta.
  // N-R7-S125: the rival card is a discovery read — a real user is never shown
  // a test player (is_test_seed) to chase, like Rankings (B03); test accounts
  // still see each other. Filtered in the query (embedded users join), so the
  // nearest-higher window isn't spent on hidden rows.
  const hideTest = await hideTestFor(userId);
  let higherQ: any = supabase
    .from('user_sport_profiles')
    .select(hideTest ? 'user_id, rating, matches_played, wins, tu:users!user_id!inner(is_test_seed)' : 'user_id, rating, matches_played, wins')
    .eq('sport_id', sportId)
    .gt('rating', myProfile.rating);
  if (hideTest) higherQ = higherQ.eq('tu.is_test_seed', false);
  const { data: higher } = await higherQ
    .order('rating', { ascending: true })
    .limit(200) as { data: Array<{ user_id: string; rating: number; matches_played: number; wins: number }> | null };

  if (!higher || higher.length === 0) {
    return res.json({ rival: null });
  }

  // SC-82: a user blocked either direction can't be surfaced as a rival.
  const blockedRival = await blockedUserIds(userId);
  const candidateIds = higher.map((h) => h.user_id).filter((uid) => uid !== id && !blockedRival.has(uid));
  if (candidateIds.length === 0) return res.json({ rival: null });

  const { data: users } = await supabase
    .from('users')
    .select('id, name, username, profile_picture_url, city_id')
    .in('id', candidateIds)
    .is('deleted_at', null); // SC-77: a deleted account can't be surfaced as a rival
  const userMap = new Map<string, any>();
  // PD-5 (A-5): an under-18 account waiting for a parent's approval isn't suggested.
  const limited = await limitedAmong((users || []).map((u) => u.id));
  for (const u of users || []) if (!limited.has(u.id)) userMap.set(u.id, u);

  // Helper: resolve a candidate's state from their city.
  const stateCache = new Map<string, string | null>();
  const resolveState = async (cityId: string | null): Promise<string | null> => {
    if (!cityId) return null;
    if (stateCache.has(cityId)) return stateCache.get(cityId) ?? null;
    const { data: cityRow } = await supabase
      .from('cities')
      .select('state')
      .eq('id', cityId)
      .maybeSingle();
    const s = cityRow?.state ?? null;
    stateCache.set(cityId, s);
    return s;
  };

  // Tiered search: city first, then state, then country-wide. The candidates
  // array is already ordered by rating ascending, so the first match we keep
  // for each tier is the closest-higher rival.
  const pickTier = async (tier: 'city' | 'state' | 'country') => {
    for (const h of higher) {
      if (h.user_id === id) continue;
      const u = userMap.get(h.user_id);
      if (!u) continue;
      if (tier === 'city' && myCityId && u.city_id !== myCityId) continue;
      if (tier === 'state') {
        if (!myState) continue;
        const s = await resolveState(u.city_id);
        if (s !== myState) continue;
      }
      return { profile: h, user: u };
    }
    return null;
  };

  const match = (await pickTier('city')) ?? (await pickTier('state')) ?? (await pickTier('country'));
  if (!match) return res.json({ rival: null });

  return res.json({
    rival: {
      user_id: match.profile.user_id,
      name: match.user.name,
      username: match.user.username,
      profile_picture_url: match.user.profile_picture_url,
      city_id: match.user.city_id,
      rating: match.profile.rating,
      matches_played: match.profile.matches_played,
      wins: match.profile.wins,
      points_ahead: Math.round((match.profile.rating - myProfile.rating) * 100) / 100,
    },
  });
}

// GET /users/:id/rating-history?sport_id=... — last-10 rating history rows
// for the given user/sport, oldest-first so the chart can render straight
// left→right without client-side reversal.
export async function getRatingHistory(req: Request, res: Response) {
  const { id } = req.params;
  const rawSportId = req.query.sport_id as string | undefined;
  if (!rawSportId) return res.status(400).json({ error: 'sport_id is required' });
  // B04-F3: an unknown sport is a 400 — it used to reach a uuid column as a
  // 500, or come back as a made-up rating-1200 profile.
  const sportId = await resolveSportId(rawSportId);
  if (!sportId) return res.status(400).json({ error: 'Unknown sport', code: 'INVALID_SPORT' });
  // The visibility check and the read together; nothing is returned if hidden.
  const [hidden, inactive, { data, error }] = await Promise.all([
    // SC-106: hide the rating history of a soft-deleted or blocked target.
    targetUserHidden(id, req.userId),
    // SC-335: never surface per-sport data for an out-of-scope sport (no kabaddi/athletics).
    isSportInactive(sportId),
    // N-R7-S115 (OBS-P6-1): every row, the voided ones too: a voided game's delta came off
    // the rating, so the later games are shown that much lower (shiftForVoided). The voided
    // rows themselves are still never shown (V041/V211).
    selectAll<any>((from, to) => supabase
      .from('rating_history')
      .select('old_rating, new_rating, delta, created_at, match:matches!inner(id, voided_at)')
      .eq('user_id', id)
      .eq('sport_id', sportId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to))
      .then((data) => ({ data, error: null as null | { message: string } }), (e) => ({ data: null, error: { message: String(e?.message ?? e) } })),
  ]);
  if (hidden) return res.status(404).json({ error: 'User not found' });
  if (inactive) return res.status(404).json({ error: 'Sport not available' });
  if (error) return res.status(500).json({ error: error.message });

  // Oldest → newest, the last 10 kept games; the response keeps its old shape.
  const ordered = shiftForVoided((data ?? []).map(({ match, ...row }: any) => ({ ...row, voided_at: match?.voided_at ?? null })), 10);
  return res.json({ history: ordered });
}

// GET /users/:id/chess-ratings — BUILD 3.71: the player's chess rating in each
// time control (bullet / blitz / rapid / classical) they've played rated.
// Same visibility rule as the rating history.
export async function getChessRatings(req: Request, res: Response) {
  const { id } = req.params;
  const [hidden, { data, error }] = await Promise.all([
    targetUserHidden(id, req.userId),
    supabase
      .from('user_chess_ratings')
      .select('time_control, rating, matches_played, wins, losses, draws')
      .eq('user_id', id),
  ]);
  if (hidden) return res.status(404).json({ error: 'User not found' });
  if (error) return res.status(500).json({ error: error.message });
  const order = ['bullet', 'blitz', 'rapid', 'classical'];
  const ratings = ((data ?? []) as Array<{ time_control: string; rating: number; matches_played: number }>)
    .filter((r) => r.matches_played > 0)
    .map((r) => ({ ...r, rating: Math.round(Number(r.rating)) }))
    .sort((a, b) => order.indexOf(a.time_control) - order.indexOf(b.time_control));
  return res.json({ ratings });
}

// GET /users/:id/sport-profile/:sportId — per-sport rating + stats
// Every preference column the frontend can edit. Centralised here so
// getSportProfile and updateSportProfile agree on what's allowed.
/** Audit #31: a sport-profile preference is a short label. */
export const SPORT_PREF_MAX = 60;
const SPORT_PROFILE_PREFS = [
  'batting_style', 'bowling_style', 'role',
  'dominant_hand', 'play_type', 'preferred_position', 'playing_level',
  'preferred_foot', 'position', 'play_style',
  'backhand_type', 'grip_type', 'preferred_side',
  'playing_style', 'stick_type',
] as const;

const SPORT_PROFILE_SELECT =
  'rating, matches_played, wins, losses, draws, last_match_at, ' +
  SPORT_PROFILE_PREFS.join(', ');

export async function getSportProfile(req: Request, res: Response) {
  const { id, sportId: rawSportId } = req.params;
  // Accept either a slug ('cricket') or a UUID; the app passes slugs. (Cached.)
  // B04-F3: an unknown sport is a 400 — it used to reach a uuid column as a
  // 500, or come back as a made-up rating-1200 profile.
  const sportId = await resolveSportId(rawSportId);
  if (!sportId) return res.status(400).json({ error: 'Unknown sport', code: 'INVALID_SPORT' });
  // ~6 sequential round-trips (~2.3 s) before. The visibility check, the
  // profile row, the user's city and their match list do not depend on each
  // other: one round. Nothing read here is returned when the target is hidden.
  const cityP = Promise.resolve(supabase.from('users').select('city_id').eq('id', id).maybeSingle());
  // SC-424: through an !inner join on matches so a VOIDED match drops out here,
  // once, for every per-sport branch below (see statsTask).
  // F-53 (MATCH_CREATE_TEST_5): THIS sport's completed matches only. The list
  // had no sport or status filter, so once the stats read the credited player a
  // basketball profile summed that player's badminton and carrom points too
  // (75 for a player with 5), and abandoned matches counted.
  // Oct 2026: every match (an unpaged read stopped at 1000).
  const partsP = allRows(() => supabase
    .from('match_participants')
    .select('match_id, match:matches!inner(id, voided_at, sport_id, status, attributed_user_ids:score_summary->attributed_user_ids, walkover:score_summary->walkover)')
    .eq('user_id', id)
    .is('match.voided_at', null)
    .eq('match.sport_id', sportId)
    .eq('match.status', 'completed')).then((data) => ({ data }));
  cityP.catch(() => undefined);
  partsP.catch(() => undefined);
  const [hidden, inactive, { data: profile }] = await Promise.all([
    // SC-106: hide the sport profile of a soft-deleted or blocked target.
    targetUserHidden(id, req.userId),
    // SC-335: never surface a per-sport profile for an out-of-scope sport — no
    // crafted request can pull a Kabaddi/Athletics tab or stat. (Cached.)
    isSportInactive(sportId),
    supabase
      .from('user_sport_profiles')
      .select(SPORT_PROFILE_SELECT)
      .eq('user_id', id)
      .eq('sport_id', sportId)
      .maybeSingle(),
  ]);
  if (hidden) return res.status(404).json({ error: 'User not found' });
  if (inactive) return res.status(404).json({ error: 'Sport not available' });

  // N-R7-S10 (Step 2, SP-TEN-061): no rated match yet (no profile row) is the new-player card —
  // 1200, nothing played, no rank — but the stats from the player's casual matches still count
  // below. It used to return here, so a casual-only player's sets, games and aces never showed.
  const NEW_PLAYER = { rating: 1200, matches_played: 0, wins: 0, losses: 0, draws: 0, last_match_at: null };

  // Calculate city + global rank by counting how many players have a
  // strictly higher rating in the same sport. Rank = count + 1.
  let cityRank: number | null = null;
  let globalRank: number | null = null;

  const p = (profile ?? NEW_PLAYER) as any;
  const rate = p.rating as number;
  const mp = (p.matches_played ?? 0) as number;
  // N-R7-114 (Step 2, SP-PKB-C25): the rank is the RANKING's rank (leaderboard.controller
  // all-time): a competition rank — players rated strictly higher + 1, so ties share a number —
  // among players with >=1 rated match, without test accounts for a real viewer (B03). It was an
  // ordinal rank (ties broken by matches played, then id) counting test accounts too, so the
  // Sport hub showed 'YOUR PICKLEBALL RANK #22' over a ranking that put the same player at =15.
  const hideTestRank = await hideTestFor(req.userId);
  const rankBase = (cols: string) => {
    let qb: any = supabase
      .from('user_sport_profiles')
      .select(`${cols}, tu:users!user_id!inner(is_test_seed, deleted_at, suspended_at)`, { count: 'exact', head: true }) // N-R7-S107: the user always joined
      .eq('sport_id', sportId)
      .gte('matches_played', 1)
      .gt('rating', rate);
    if (hideTestRank) qb = qb.eq('tu.is_test_seed', false);
    qb = qb.is('tu.deleted_at', null); // N-R7-S107: a deleted account is not ranked above you (as the ranking)
    qb = qb.is('tu.suspended_at', null); // Q19 + Q46: nor a suspended one (as the ranking)
    return qb;
  };
  // SC-329: ranks and sport-specific stats are INDEPENDENT → compute them
  // CONCURRENTLY so the endpoint's serial DB round-trips (was ~6-8 sequential)
  // overlap. Each branch is best-effort and writes its own result vars.
  let sportStats: Record<string, number> | null = null;
  const ranksTask = (async () => {
    try {
      // The global-rank COUNT and the city-id fetch don't depend on each other.
      const [globalRes, cityRow] = await Promise.all([
        mp >= 1
          ? rankBase('user_id')
          : Promise.resolve({ count: null as number | null }),
        cityP,
      ]);
      // Global (SC-328): >=1-match + tie-break across all cities; null for no match.
      globalRank = mp >= 1 ? (globalRes.count ?? 0) + 1 : null;
      // City (SC-326): same predicate restricted to the SAME city; the join filters
      // users.city_id (idx_users_city_id, migration 068). No city / no match → null.
      const cityId = (cityRow.data as { city_id?: string | null } | null)?.city_id ?? null;
      if (cityId && mp >= 1) {
        const { count: aboveCity } = await rankBase('user_id, users!inner(city_id)').eq('users.city_id', cityId);
        cityRank = (aboveCity ?? 0) + 1;
      } else {
        cityRank = null;
      }
    } catch {
      // Non-critical — leave ranks null if the calculation fails
    }
  })();

  // Sport-specific stats aggregated from match_events. Best-effort — if the query
  // fails or no events exist we just omit sportStats.
  const statsTask = (async () => {
    try {
    const sportRow = await getSport(sportId);
    // SC-343: normalize the slug (hyphen/underscore/whitespace/case) before the
    // per-sport branch checks — the DB slug is 'table-tennis' but the checks below
    // (e.g. the 'tabletennis' array) use the compact form. Without this, Table
    // Tennis fell through and its serve/point sportStats were silently omitted.
    const slug = (sportRow?.slug ?? '').toLowerCase().replace(/[-_\s]/g, '');

    // P2C-28 (Dipak, 2 Dec 2026: A): an abandoned match where a ball was bowled counts in the career figures too. Its
    // per-innings rows exist only then (written at the abandon), so the abandoned matches the player was in are added
    // to the ones on record (not voided — a voided one counts nowhere).
    const abandonedP = slug === 'cricket'
      ? allRows<any>(() => supabase.from('match_participants')
        .select('match_id, match:matches!inner(id, voided_at, sport_id, status, players:score_summary->players)')
        .eq('user_id', id).is('match.voided_at', null).eq('match.sport_id', sportId).eq('match.status', 'abandoned'))
      : Promise.resolve([] as any[]);
    abandonedP.catch(() => undefined);
    const inningsP = slug === 'cricket'
      ? allRows<any>(() => supabase
        .from('innings_stats')
        .select('match_id, runs, balls_faced, fours, sixes, is_out, bowling_overs, bowling_runs, bowling_wickets, catches, runouts')
        .eq('user_id', id))
      : Promise.resolve([] as any[]);
    inningsP.catch(() => undefined);
    // Get user's match IDs.
    // SC-424: through an !inner join on matches so a VOIDED match drops out here,
    // once, for every per-sport branch below. Before this the per-sport career
    // figures (cricket runs/wickets, football goals, basketball points, rally
    // points) were aggregated over EVERY match the user had ever been a
    // participant in, with no exclusion of any kind — so a voided match, and
    // indeed a still-live one, contributed to a lifetime stat.
    const { data: parts } = await partsP;
    // N-R7-S131 (Step 2 B11, SP-BKB-074): a match whose result leaves this person off its list of
    // whose record it changed (attributed_user_ids — they never said In) is not theirs: its points
    // made a basketball profile read 46 for the 23 on the record (matches_played 1).
    const matchIds = onRecordMatchIds((parts ?? []) as any[], id);

    if (slug === 'cricket') {
      // Use innings_stats table for accurate per-innings aggregates
      // SC-424: scoped to this user's NON-VOIDED matches. It used to select every
      // innings_stats row for the user with no match filter whatsoever, so a
      // voided match's innings still moved their batting average, strike rate,
      // highest score, 50s/100s and bowling economy — permanently.
      // Oct 2026: every match (it read the first 500).
      // Item 23 (25 Nov 2026): by the player, and the matches picked here (it was the match ids 150 at a
      // time, one read after another). Read while the match list is.
      // P2C-28: an abandoned match counts once a ball was bowled (the rule leaders use); a failed read leaves them out, not the profile
      const abandonedPlayed = ((await abandonedP.catch(() => [])) as Array<{ match_id: string; match?: { players?: Record<string, never> | null } | null }>)
        .filter((p) => ballBowled(p.match?.players ?? null)).map((p) => p.match_id);
      const onRecord = new Set([...matchIds, ...abandonedPlayed]); // P2C-28
      const innings = (await inningsP).filter((i) => onRecord.has(i.match_id));

      if (innings && innings.length > 0) {
        const totalRuns = innings.reduce((s, i) => s + (i.runs ?? 0), 0);
        const totalBalls = innings.reduce((s, i) => s + (i.balls_faced ?? 0), 0);
        const totalFours = innings.reduce((s, i) => s + (i.fours ?? 0), 0);
        const totalSixes = innings.reduce((s, i) => s + (i.sixes ?? 0), 0);
        const dismissals = innings.filter((i) => i.is_out).length;
        const hs = Math.max(...innings.map((i) => i.runs ?? 0));
        const fifties = innings.filter((i) => (i.runs ?? 0) >= 50 && (i.runs ?? 0) < 100).length;
        const hundreds = innings.filter((i) => (i.runs ?? 0) >= 100).length;
        // bowling_overs is stored in cricket ball-notation (e.g. 0.4 = 0 overs
        // 4 balls, NOT 0.4 of an over). Convert each innings' notation to balls
        // and sum the BALLS, so the economy = runs / real-overs (balls/6) — not
        // runs / the literal decimal (which read 0.4 as 0.4 overs → inflated).
        const oversNotationToBalls = (o: number): number => {
          const whole = Math.floor(o);
          const balls = Math.round((o - whole) * 10);
          return whole * 6 + balls;
        };
        const bowlBalls = innings.reduce((s, i) => s + oversNotationToBalls(Number(i.bowling_overs ?? 0)), 0);
        const bowlOvers = bowlBalls / 6; // real overs
        const bowlRuns = innings.reduce((s, i) => s + (i.bowling_runs ?? 0), 0);
        const bowlWickets = innings.reduce((s, i) => s + (i.bowling_wickets ?? 0), 0);
        const totalCatches = innings.reduce((s, i) => s + (i.catches ?? 0), 0);
        const totalRunouts = innings.reduce((s, i) => s + (i.runouts ?? 0), 0);

        sportStats = {
          total_runs: totalRuns,
          batting_average: dismissals > 0 ? Math.round((totalRuns / dismissals) * 100) / 100 : totalRuns,
          strike_rate: totalBalls > 0 ? Math.round((totalRuns / totalBalls) * 10000) / 100 : 0,
          highest_score: hs,
          balls_faced: totalBalls,
          fours: totalFours,
          sixes: totalSixes,
          fifties,
          hundreds,
          total_wickets: bowlWickets,
          bowling_economy: bowlOvers > 0 ? Math.round((bowlRuns / bowlOvers) * 100) / 100 : 0,
          bowling_average: bowlWickets > 0 ? Math.round((bowlRuns / bowlWickets) * 100) / 100 : 0,
          catches: totalCatches,
          runouts: totalRunouts,
        };
      } else {
        // Fallback to match_events aggregation
        // Oct 2026: every match (it read the first 100), every event.
        const events = await eventsAsStood(await selectAllIn(matchIds, (c, f, to) => supabase
          .from('match_events')
          .select('match_id, event_type, payload, created_by')
          .in('match_id', c).order('id').range(f, to)), matchIds, () => true); // audit D3 v2
        // SC-371: attribute a ball to the BATSMAN who faced it, not to whoever
        // entered it. `created_by` is the scorer — usually the umpire or captain
        // — so a player who never scores a match got 0 runs while the scorer was
        // credited with everyone's. Fall back to created_by only when the event
        // carries no batsman_id (older rows).
        const facedBy = (e: any) => {
          const pay: any = e.payload ?? {};
          const batter = pay.batsman_id ?? pay.batter_id ?? null;
          return batter ? batter === id : e.created_by === id;
        };
        // F141: a run-out of the batter at the other end is THEIR dismissal (out_batsman_id).
        const mine = (events ?? []).filter((e: any) => facedBy(e) || (e.event_type === 'wicket' && (e.payload as any)?.out_batsman_id === id));
        // SC-371: highest_score used to track the max of the RUNNING CUMULATIVE
        // total, which is just the final total — so BEST always equalled RUNS,
        // a number that could never differ. Tally per match and take the best.
        const perMatch = new Map<string, number>();
        let runs = 0, balls = 0, f4 = 0, s6 = 0, wkts = 0, dismissals = 0;
        for (const e of mine) {
          const pay: any = e.payload ?? {};
          if (e.event_type === 'ball') {
            const r = Number(pay.runs ?? 0);
            runs += r; balls++;
            if (r === 4 && pay.boundary !== false) f4++; // audit #136
            if (r === 6) s6++;
            perMatch.set(e.match_id, (perMatch.get(e.match_id) ?? 0) + r);
          }
          // Audit #83: here a wicket is the batter's own DISMISSAL (it was also
          // counted as a wicket taken). Retired hurt is not a dismissal.
          const outHere = e.event_type === 'wicket' ? (pay.out_batsman_id ? pay.out_batsman_id === id : facedBy(e)) : false;
          if ((outHere && isDismissal(pay.wicket_type ?? pay.type)) || (e.event_type !== 'wicket' && pay.wicket)) dismissals++;
          // Audit #48: runs completed before a run-out are the batter's (the one who faced).
          if (e.event_type === 'wicket' && facedBy(e)) { const ro = wicketRuns(pay); runs += ro; if (ro) perMatch.set(e.match_id, (perMatch.get(e.match_id) ?? 0) + ro); }
        }
        // Audit #83: wickets TAKEN are the ones bowled by this player (bowler_id),
        // the same rule as the scorecard — not run-outs or retirements.
        for (const e of (events ?? []) as Array<{ event_type: string; payload: any }>) {
          const pay: any = e.payload ?? {};
          if (e.event_type !== 'wicket' || pay.bowler_id !== id) continue;
          const wt = String(pay.wicket_type ?? pay.type ?? '').toLowerCase().replace(/[^a-z]/g, '');
          if (bowlerCredited(wt)) wkts++; // E64 NEW-2: the shared rule (run-outs, retirements and the rare outs aren't the bowler's)
        }
        const hs2 = perMatch.size > 0 ? Math.max(...perMatch.values()) : 0;
        sportStats = {
          total_runs: runs,
          // Same definition as the primary path: runs per dismissal, and the
          // raw run total when a batter has never been out. Previously absent
          // here entirely, so AVG rendered as an em-dash forever.
          batting_average: dismissals > 0 ? Math.round((runs / dismissals) * 100) / 100 : runs,
          total_wickets: wkts,
          balls_faced: balls,
          strike_rate: balls > 0 ? Math.round((runs / balls) * 10000) / 100 : 0,
          highest_score: hs2,
          fours: f4,
          sixes: s6,
          fifties: 0,
          hundreds: 0,
        };
      }
    } else if ((slug === 'football' || slug === 'hockey') && matchIds.length > 0) {
      // F-53 (MATCH_CREATE_TEST_5): this counted event types the scorer never
      // sends ('goal', 'yellow_card') by who ENTERED them, so a player credited
      // with a goal read 0 and the scorer would have got everyone's. It reads
      // the same per-player rollup as the scorecard now: the credited player_id.
      // Oct 2026: every match (it read the first 100) — only this player's events.
      const events = await eventsAsStood(await selectAllIn(matchIds, (c, f, to) => supabase.from('match_events').select('match_id, event_type, payload').in('match_id', c).eq('payload->>player_id', id).order('id').range(f, to)), matchIds, (e) => String(e.payload?.player_id ?? '') === id); // audit D3 v2
      const ev = (events ?? []) as { event_type: string; payload: any }[];
      const line = aggregateGoalPlayers(ev)[id];
      const cards = (kind: string) => ev.filter((e) => e.event_type === 'card' && e.payload?.player_id === id && e.payload?.kind === kind).length;
      sportStats = {
        goals: line?.goals ?? 0,
        assists: line?.assists ?? 0,
        yellow_cards: cards('yellow'),
        red_cards: cards('red'),
        ...(slug === 'hockey' ? { green_cards: cards('green') } : {}),
      };
    } else if (slug === 'basketball' && matchIds.length > 0) {
      // F-53: the credited player's points (payload.value), not the scorer's.
      // Oct 2026: every match (it read the first 100) — only this player's events.
      const events = await eventsAsStood(await selectAllIn(matchIds, (c, f, to) => supabase.from('match_events').select('match_id, event_type, payload').in('match_id', c).eq('payload->>player_id', id).order('id').range(f, to)), matchIds, (e) => String(e.payload?.player_id ?? '') === id); // audit D3 v2
      const ev = (events ?? []) as { event_type: string; payload: any }[];
      sportStats = {
        total_points: aggregatePointPlayers(ev)[id]?.points ?? 0,
        fouls: ev.filter((e) => e.event_type === 'foul' && e.payload?.player_id === id).length,
      };
    } else if (['badminton', 'tabletennis', 'pickleball'].includes(slug) && matchIds.length > 0) {
      // Badminton 7.15: from the scores — games, rally points, singles and doubles apart.
      // (The serve columns are never written for these sports; tennis keeps them.)
      const side = new Map<string, 'A' | 'B'>();
      const sideSize = new Map<string, number>();
      // Oct 2026: every match, every row (no cap).
      const [all, ms] = await Promise.all([
        selectAllIn<{ match_id: string; user_id: string; team_side: 'A' | 'B' | null }>(matchIds, (c, f, to) => supabase.from('match_participants').select('match_id, user_id, team_side').in('match_id', c).order('id').range(f, to)),
        selectAllIn<RacketMatch>(matchIds, (c, f, to) => supabase.from('matches').select('id, team_a_id, team_b_id, winner_team_id, score_summary').in('id', c).order('id').range(f, to)),
      ]);
      for (const r of all) if (r.user_id === id && r.team_side) side.set(r.match_id, r.team_side);
      for (const r of all) if (r.team_side && side.get(r.match_id) === r.team_side) sideSize.set(r.match_id, (sideSize.get(r.match_id) ?? 0) + 1);
      sportStats = racketStats(ms, side, sideSize);
    } else if (slug === 'tennis' && matchIds.length > 0) {
      // Stage 9 · T11: from the scores, like the other racket sports — singles
      // and doubles records, sets and games won–lost — plus aces and double
      // faults from each match's serve stats (singles the player's own, doubles
      // the pair's). The old serve columns were never written (they read 0);
      // first-serve % and break points aren't recorded, so they're not sent.
      const side = new Map<string, 'A' | 'B'>();
      const sideSize = new Map<string, number>();
      const [all, ms] = await Promise.all([
        selectAllIn<{ match_id: string; user_id: string; team_side: 'A' | 'B' | null }>(matchIds, (c, f, to) => supabase.from('match_participants').select('match_id, user_id, team_side').in('match_id', c).order('id').range(f, to)),
        selectAllIn<RacketMatch & { score_summary?: any }>(matchIds, (c, f, to) => supabase.from('matches').select('id, team_a_id, team_b_id, winner_team_id, score_summary').in('id', c).order('id').range(f, to)),
      ]);
      for (const r of all) if (r.user_id === id && r.team_side) side.set(r.match_id, r.team_side);
      for (const r of all) if (r.team_side && side.get(r.match_id) === r.team_side) sideSize.set(r.match_id, (sideSize.get(r.match_id) ?? 0) + 1);
      const rk = racketStats(ms, side, sideSize);
      const sv = tennisServeStats(ms, side, sideSize);
      sportStats = {
        ...rk,
        sets_won: rk.games_won, sets_lost: rk.games_lost, tennis_games_won: rk.points_won, tennis_games_lost: rk.points_lost,
        total_aces: sv.aces, total_double_faults: sv.double_faults, doubles_aces: sv.doubles_aces, doubles_double_faults: sv.doubles_double_faults,
      };
    }
    } catch {
      // Non-critical — sportStats stays null
    }
  })();

  await Promise.all([ranksTask, statsTask]);

  return res.json({ profile: { ...p, cityRank, globalRank, sportStats } });
}

// PATCH /users/:id/sport-profile/:sportId
// Updates any subset of the per-sport preference columns. Only the owner
// of the profile (id === req.userId) can update. Creates the row if it
// doesn't yet exist so the first-edit flow works.
export async function updateSportProfile(req: Request, res: Response) {
  const callerId = req.userId;
  if (!callerId) return res.status(401).json({ error: 'Unauthorized' });
  const { id, sportId: rawSportId } = req.params;
  if (id !== callerId) return res.status(403).json({ error: 'Can only update your own sport profile' });
  // B04-F3: an unknown sport is a 400 — it used to reach a uuid column as a
  // 500, or come back as a made-up rating-1200 profile.
  const sportId = await resolveSportId(rawSportId);
  if (!sportId) return res.status(400).json({ error: 'Unknown sport', code: 'INVALID_SPORT' });

  // Whitelist the incoming patch against SPORT_PROFILE_PREFS so arbitrary
  // fields (like rating) can't be overwritten through this endpoint.
  const incoming = req.body ?? {};
  const patch: Record<string, unknown> = {};
  for (const key of SPORT_PROFILE_PREFS) {
    if (!(key in incoming)) continue;
    const v = incoming[key];
    // Audit #31: each is a short label ("Right-arm fast", "Left foot") shown to
    // others — text of any length (up to the body limit) used to be stored.
    if (v !== null && typeof v !== 'string') return res.status(400).json({ error: `${key} must be text.`, code: 'BAD_PREFERENCE' });
    const t = typeof v === 'string' ? v.trim() : null;
    if (t && t.length > SPORT_PREF_MAX) return res.status(400).json({ error: `${key} is ${SPORT_PREF_MAX} characters or fewer.`, code: 'PREFERENCE_TOO_LONG' });
    patch[key] = t || null;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'No updatable fields provided' });
  }

  // Upsert on (user_id, sport_id). Supabase's upsert needs the full target
  // row, so we look up first and choose insert vs update.
  const { data: existing } = await supabase
    .from('user_sport_profiles')
    .select('id')
    .eq('user_id', id)
    .eq('sport_id', sportId)
    .maybeSingle();

  if (existing) {
    const { error } = await supabase
      .from('user_sport_profiles')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (error) return res.status(500).json({ error: error.message });
  } else {
    const { error } = await supabase
      .from('user_sport_profiles')
      .insert({ user_id: id, sport_id: sportId, ...patch });
    if (error) return res.status(500).json({ error: error.message });
  }

  // Return the fresh row so the client can render immediately.
  const { data: profile } = await supabase
    .from('user_sport_profiles')
    .select(SPORT_PROFILE_SELECT)
    .eq('user_id', id)
    .eq('sport_id', sportId)
    .maybeSingle();

  return res.json({ profile });
}

// ── Reviews for service accounts ────────────────────────────────────────────

export async function getReviews(req: Request, res: Response) {
  const { id } = req.params;
  try {
    // B2-a · a review by a deleted account STAYS, anonymously.
    //
    // SC-77 hid it entirely, which made the Delete account screen's "reviews you
    // wrote about other users remain anonymous" false — and quietly rewrote a
    // provider's reputation every time one of their reviewers left the app.
    // The reviewer renders as the scrubbed row: "Deleted User", no avatar.
    //
    // Block edge (optionalAuth) is unchanged: reviews by anyone the viewer has
    // blocked either direction are still hidden from THAT viewer.
    const blocked = await blockedUserIds(req.userId);
    // Oct 2026 sweep: the newest 50 were the whole list. Paged now (limit /
    // offset, has_more).
    const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 });
    const { data, error } = await excludeIds(supabase
      .from('user_reviews')
      .select('id, rating, comment, created_at, reviewer:users!reviewer_id!inner(id, name, profile_picture_url, deleted_at)')
      .eq('reviewed_id', id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(p.from, p.to), 'reviewer_id', blocked);
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });

    // SC-370: `count` and `avgRating` used to be computed from `data` — which is
    // the DISPLAY PAGE (.limit(50)). So a provider with more than 50 reviews
    // showed "50" forever, and their headline rating was the mean of only the
    // newest 50 presented as their overall score. Aggregate over EVERY matching
    // row instead, with the same soft-delete and block exclusions, and keep the
    // 50 only for rendering.
    // B2-a: and it keeps COUNTING towards the average, for the same reason —
    // a rating that was honestly given does not become wrong because the person
    // who gave it left.
    // Oct 2026 sweep: that read itself stopped at 1000 rows (PostgREST's cap);
    // every page is read now.
    const allRatings = await selectAll<{ rating: number | null }>((from, to) => excludeIds(supabase
      .from('user_reviews')
      .select('rating, reviewer:users!reviewer_id!inner(id)')
      .eq('reviewed_id', id)
      .order('id', { ascending: true })
      .range(from, to), 'reviewer_id', blocked));
    const ratings = allRatings.map((r) => r.rating as number).filter((n) => typeof n === 'number');
    const avgRating = ratings.length > 0
      ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10
      : null;
    return res.json({ reviews: data ?? [], avgRating, count: ratings.length, has_more: p.offset + (data ?? []).length < ratings.length, limit: p.limit, offset: p.offset });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-324: reviews are for PROFESSIONALS, not players. Type sets drive the gate.
//   ungated (offline services, no in-app proof) → anyone may review
//   gated (in-app proof exists)                 → only someone who was in the match/tournament
//   player only                                 → no reviews at all
const REVIEW_UNGATED_TYPES = new Set([
  'coach', 'commentator', 'business', 'association', 'club', 'leagues', 'other',
]);
// B16: an official (other sports) is gated like an umpire — reviewed only by
// someone who played a match they officiated.
// E-123 (Round 6): and the legacy 'referee', who still officiates (OFFICIATING_TYPES).
const REVIEW_GATED_TYPES = new Set(['umpire', 'official', 'referee', 'organiser']);

/** The reviewed user's account types (multi-type; legacy singular fallback). */
async function reviewedUserTypes(reviewedId: string): Promise<string[]> {
  const { data: atRows } = await supabase
    .from('user_account_types')
    .select('account_type')
    .eq('user_id', reviewedId);
  const types = (atRows ?? []).map((r: { account_type: string }) => r.account_type);
  if (types.length > 0) return types;
  const { data: u } = await supabase
    .from('users').select('account_type').eq('id', reviewedId).maybeSingle();
  return u?.account_type ? [u.account_type] : ['player'];
}

/** SC-324 UMPIRE proof — the reviewer played in a match this user umpired.
 *  E-122 (Round 6): a match that was played — completed and not voided, the
 *  officiated count's rule (utils/officiated). A scheduled, cancelled or voided
 *  match with them named was enough before. */
async function playedUnderUmpire(reviewerId: string, umpireId: string): Promise<boolean> {
  const { data } = await supabase
    .from('match_participants')
    .select('match_id, match:matches!inner(umpire_id, status, voided_at)')
    .eq('user_id', reviewerId)
    .eq('match.umpire_id', umpireId)
    .eq('match.status', 'completed')
    .is('match.voided_at', null)
    .limit(1);
  return !!(data && data.length > 0);
}

/** SC-324 ORGANISER proof — the reviewer played in a tournament this user ran
 *  (organiser set = created_by ∪ tournament_organisers, per SC-266). */
// 17 Dec 2026 (no quantity caps): every team of the reviewer, 1000 at a time (one unranged read stopped at 1000), their
// approved entries with the team ids in chunks, and the tournaments checked a chunk at a time (thousands of ids in one
// `.in()` is past what a URL holds).
export async function playedInTournamentOrganisedBy(reviewerId: string, organiserId: string): Promise<boolean> {
  const tms = await selectAll<{ team_id: string }>((from, to) => supabase
    .from('team_members').select('team_id').eq('user_id', reviewerId).order('team_id', { ascending: true }).range(from, to));
  const teamIds = [...new Set(tms.map((t) => t.team_id).filter(Boolean))];
  if (teamIds.length === 0) return false;
  const entries = await selectAllIn<{ tournament_id: string }>(teamIds, (ids, from, to) => supabase
    .from('tournament_entries')
    .select('tournament_id, team_id')
    .in('team_id', ids)
    .eq('status', 'approved')
    .order('team_id', { ascending: true })
    .order('tournament_id', { ascending: true })
    .range(from, to));
  const tourIds = Array.from(new Set(entries.map((e) => e.tournament_id)));
  for (let i = 0; i < tourIds.length; i += IN_CHUNK) {
    const chunk = tourIds.slice(i, i + IN_CHUNK);
    const { data: owned } = await supabase
      .from('tournaments').select('id').in('id', chunk).eq('created_by', organiserId).limit(1);
    if (owned && owned.length > 0) return true;
    const { data: coOrg } = await supabase
      .from('tournament_organisers')
      .select('tournament_id').in('tournament_id', chunk).eq('user_id', organiserId).limit(1);
    if (coOrg && coOrg.length > 0) return true;
  }
  return false;
}

export async function submitReview(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    if (id === userId) return res.status(400).json({ error: 'Cannot review yourself' });
    // SC-96: block gate — can't review a user you're blocked-either-direction with.
    if (await isBlockedBetween(userId, id)) {
      return res.status(403).json({ error: 'You can’t review this user.' });
    }

    // SC-324: the review GATE MATRIX, keyed on the reviewed user's account types.
    const types = await reviewedUserTypes(id);
    const hasUngated = types.some((t) => REVIEW_UNGATED_TYPES.has(t));
    const hasGated = types.some((t) => REVIEW_GATED_TYPES.has(t));
    if (hasUngated) {
      // Offline professional (coach/vendor/…) — no in-app proof to gate on; anyone
      // may review. Mixed types resolve here too: ungated wins.
    } else if (hasGated) {
      // Umpire / organiser — must have a real in-app relationship.
      let eligible = false;
      if (types.some((t) => (OFFICIATING_TYPES as readonly string[]).includes(t))) eligible = await playedUnderUmpire(userId, id);
      if (!eligible && types.includes('organiser')) {
        eligible = await playedInTournamentOrganisedBy(userId, id);
      }
      if (!eligible) {
        return res.status(403).json({
          error: 'You can only review them if you played in a match they officiated or a tournament they ran.',
          code: 'REVIEW_NOT_ELIGIBLE',
        });
      }
    } else {
      // Player only — a player's quality is their ELO / W-L / H2H, not stars.
      return res.status(403).json({
        error: 'Players are rated by their match record, not reviews.',
        code: 'REVIEW_PLAYER_NOT_REVIEWABLE',
      });
    }

    const { rating } = req.body || {};
    const comment = req.body?.comment ?? req.body?.text;
    // B04-F17: a whole number of stars (3.5 or "5" used to reach the integer
    // column), and a bounded comment (there was no cap).
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'rating 1-5 required' });
    if (comment != null && (typeof comment !== 'string' || comment.length > LIMITS.postTextMax)) {
      return res.status(400).json({ error: `Keep the review under ${LIMITS.postTextMax} characters.`, code: 'INVALID_COMMENT' });
    }
    // Person-level one-per-pair: UNIQUE(reviewer_id, reviewed_id) + upsert = edit.
    const { data, error } = await supabase
      .from('user_reviews')
      .upsert({ reviewer_id: userId, reviewed_id: id, rating, comment: comment ?? null }, { onConflict: 'reviewer_id,reviewed_id' })
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    return res.json({ review: data });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /users/:id/reviews — remove the caller's OWN review of :id (SC-324).
export async function deleteReview(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    // Audit #24: archived (who and why) — own row only, as before.
    const { error } = await deleteMatching('user_reviews', (q) => q.eq('reviewer_id', userId).eq('reviewed_id', id), userId, 'deleted by its writer');
    if (error) return res.status(500).json({ error: sanitizeError({ message: error }) });
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ── Daily check-in (SC-A1) ────────────────────────────────────────────────────
// POST /users/me/check-in — grants CHECKIN_COINS once per IST calendar day
// (idempotent via awardCoins' unique event key) and advances a check-in streak
// (distinct from the match-play streak_count).
const CHECKIN_COINS = COIN_RULES.checkIn; // F020/F067: the shared coin rules (utils/coinRules)

// istDay lives in ../utils/appTime (SC-93: one IST source of truth).

export async function checkIn(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const today = istDay();
    const { awardCoins } = await import('../utils/coins');
    const { awarded, newBalance } = await awardCoins(userId, `daily_checkin_${today}`, CHECKIN_COINS, 'Daily check-in');

    const { data: u } = await supabase
      .from('users')
      .select('checkin_streak, last_checkin_date')
      .eq('id', userId)
      .maybeSingle();
    let streak = u?.checkin_streak ?? 0;
    const yesterday = istDay(new Date(Date.now() - 86400000));
    const last = u?.last_checkin_date ?? null;

    if (awarded) {
      streak = last === yesterday ? streak + 1 : 1;
      await supabase.from('users').update({ checkin_streak: streak, last_checkin_date: today }).eq('id', userId);
    } else if (last !== today) {
      // N-R7-S164 (SCR-B-085): two check-ins at once — this one lost the award to a
      // request that hasn't written today's streak yet, so the row still holds
      // yesterday's. Answer the streak that request is writing (same rule), not the old one.
      streak = last === yesterday ? streak + 1 : 1;
    }

    return res.json({
      awarded,
      already_checked_in_today: !awarded,
      reward: CHECKIN_COINS,
      coin_balance: newBalance,
      checkin_streak: streak,
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
