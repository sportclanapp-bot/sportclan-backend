// Notification helpers — insert into the notifications table AND fire a push
// to the target user's devices. Best-effort: a failure in one path never
// blocks the caller (and never throws) because push is always optional.
import { supabase } from './supabase';
import { sendPushToTokens } from './expoPush';
import { blockedUserIds } from './blocks';
import { deletedIdSet } from './activeUser';
import { getSport, normSportSlug } from './sportCache';
import { pagedRead, pagedReadIn } from './selectAll';

// Soft-deleted lookup in bounded chunks — deletedIdSet does one `.in()`, which a
// very large fan-out would overflow (the SC-4/SC-10 `.in()`-at-scale class).
async function deletedInChunks(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const s = await deletedIdSet(ids.slice(i, i + 500));
    s.forEach((x) => out.add(x));
  }
  return out;
}

export interface NotifyArgs {
  userId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}

// Map a notification `type` → a user-facing preference category (A16-006).
// Only engagement/social notifications are gated; account-critical types
// (subscription, payment, admin, security) are intentionally absent so they
// ALWAYS send regardless of preferences.
const PREF_CATEGORY: Record<string, string> = {
  // B13 (D18, decided 27 Sep 2026): new chat messages (push only) behind the
  // "Chat messages" switch. mention_in_chat is deliberately NOT here: a chat
  // @mention keeps its own path and always arrives.
  chat_message: 'chat',
  // Matches
  match_reminder: 'matches',
  match_start: 'matches',
  match_result: 'matches',
  // SC-260: open-match join/leave pings to the organiser — match engagement, so
  // the 'matches' toggle silences them (not a critical status change).
  match_joined: 'matches',
  match_left: 'matches',
  // Scheduling: a rescheduled fixture / a tournament schedule-or-venue change.
  match_rescheduled: 'matches',
  // Phase 3 / U-10: "a match was created against your team" — match news, so the
  // 'matches' toggle silences it. (match_challenge and its answers,
  // match_challenge_accepted / _declined, are deliberately UNMAPPED: a singles
  // challenge is a direct, actionable request to one person — the sibling of a
  // team join request — and must always arrive.)
  match_scheduled: 'matches',
  match_next_round: 'matches', // E64-025: through to the next round — match news
  tournament_updated: 'matches',
  score_update: 'matches',
  smart_match: 'matches',
  weekend_nudge: 'matches',
  // Social
  follow: 'social',
  new_follower: 'social',
  kudos: 'social',
  community: 'social',
  // SC-204: post engagement (comment / like / comment-reaction) is social-gated.
  comment: 'social',
  like: 'social',
  reaction: 'social',
  // SC-235: post @mention — a tagged user is notified they were mentioned in a
  // post. Social-gated (a mention is social engagement), so the Social toggle
  // silences it. Must be here or it would be an ungated bypass (the SC-232 class).
  mention: 'social',
  invite: 'social',
  play_invite: 'social',
  invite_accepted: 'social',
  invite_declined: 'social',
  // Tournament-entry decisions are left UNMAPPED (ungated) below — they're
  // organiser/team-critical and should always deliver.
  // Gifts
  gift: 'gifts',
  gift_received: 'gifts',
  // Milestones
  rating_milestone: 'milestones',
  // SC-232: the per-match ELO delta ping (fired for every ranked completion) was
  // ungated — it respected neither 'matches' nor 'milestones', so a user could
  // not silence it. Group it with its sibling rating_milestone under Milestones.
  rating_change: 'milestones',
  achievement: 'milestones',
  // Digests & nudges
  weekly_digest: 'digests',
  reengagement: 'digests',
  // SC-233 (intentional, by design — do NOT gate): match_cancelled /
  // match_abandoned are deliberately UNMAPPED here, so they ignore the 'matches'
  // toggle and always deliver. Rationale: a cancellation/abandonment is a
  // critical, actionable, one-time status change — not match-noise. A user
  // missing that their match died is worse than an unwanted ping. This is
  // consistent with the other ungated status-changes (tournament entry
  // decisions, added_to_team, match_umpire_assigned/assigned_as_official).
  // NOT a bug.
  //
  // SC-239: tournament_cancelled is likewise UNMAPPED by design (ungated — always
  // delivers), the tournament-level sibling of match_cancelled. An entrant losing
  // track of a cancelled tournament is a critical status miss, not noise. Named
  // here so it reads as classified-ungated, not accidentally-unmapped.
  //
  // SC-253: tournament_champion is UNMAPPED by design too (ungated — always
  // delivers). It fires once, when a tournament crowns its winner — a one-time
  // terminal result to the people who played, not recurring engagement noise.
  // Sibling of tournament_cancelled.
  //
  // SC-266: added_as_co_organiser is UNMAPPED by design (ungated — always
  // delivers). A role grant that hands operational authority over a tournament
  // is a status change the recipient must always see, sibling of added_to_team
  // and assigned_as_official.
  //
  // SC-267: added_as_co_captain (a team role grant — sibling of added_to_team)
  // and the team-join lifecycle — team_join_requested (→ managers, actionable),
  // team_join_approved / team_join_rejected (→ requester, a decision they asked
  // for) — are ALL UNMAPPED by design (ungated). They mirror the tournament-entry
  // decisions (entry_approved/rejected), which are ungated for the same reason.
};

/** E64-023: ids per preferences read (a short URL; well under PostgREST's 1000 rows). */
const PREFS_CHUNK = 150;

// Opt-out model: a category is allowed unless the user has explicitly set it
// to `false`. Unmapped types (account-critical) are always allowed. Returns the
// subset of userIds who should receive a notification of this type.
export async function allowedRecipients(
  userIds: string[],
  type: string,
  ctx?: Record<string, string>,
): Promise<string[]> {
  const category = PREF_CATEGORY[type];
  if (!category || userIds.length === 0) return userIds; // ungated
  // B13 (V066, D18): a muted team's MATCH updates are skipped. Only the gated
  // 'matches' category — a cancellation or an abandon (ungated) still arrives.
  const teamIds = category === 'matches' ? await teamsOfNotification(ctx) : [];
  try {
    // E64-023: a chunk of ids at a time. One `.in()` of a whole fan-out (a big
    // tournament's followers) made a URL too long and answered at most 1000 rows,
    // so everyone past the 1000th was sent to whatever their switches said.
    const data: any[] = [];
    for (let i = 0; i < userIds.length; i += PREFS_CHUNK) {
      const { data: part } = await supabase
        .from('users')
        .select('id, notification_preferences')
        .in('id', userIds.slice(i, i + PREFS_CHUNK));
      if (!part) return userIds;
      data.push(...part);
    }
    const prefById = new Map(data.map((u: any) => [u.id, u.notification_preferences ?? {}]));
    return userIds.filter((id) => {
      const prefs = prefById.get(id);
      // Missing row or missing/true value → allowed; only an explicit false opts out.
      if (prefs && prefs[category] === false) return false;
      // B13 follow-up: a muted chat (notification_preferences.muted_chats).
      if (category === 'chat' && ctx?.chatId && mutedChat(prefs, ctx.chatId)) return false;
      return !mutedFor(prefs, teamIds);
    });
  } catch {
    // On any lookup error, fail open — never silently drop a notification.
    return userIds;
  }
}

/** True when the prefs mute this chat. */
export function mutedChat(prefs: Record<string, unknown> | undefined, chatId: string): boolean {
  return Array.isArray(prefs?.muted_chats) && (prefs!.muted_chats as unknown[]).includes(chatId);
}

/** True when the prefs mute any of these teams. */
export function mutedFor(prefs: Record<string, unknown> | undefined, teamIds: string[]): boolean {
  const muted = Array.isArray(prefs?.muted_teams) ? (prefs!.muted_teams as unknown[]) : [];
  return teamIds.some((t) => muted.includes(t));
}

/** The teams a notification is about: data.teamId, or the match's two teams. */
const matchTeamsCache = new Map<string, { ids: string[]; at: number }>();
async function teamsOfNotification(data?: Record<string, string>): Promise<string[]> {
  if (!data) return [];
  if (data.teamId) return [data.teamId];
  const matchId = data.matchId;
  if (!matchId) return [];
  const hit = matchTeamsCache.get(matchId);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.ids;
  try {
    const { data: m } = await supabase.from('matches').select('team_a_id, team_b_id').eq('id', matchId).maybeSingle();
    const row = m as { team_a_id?: string | null; team_b_id?: string | null } | null;
    const ids = [row?.team_a_id, row?.team_b_id].filter((x): x is string => !!x);
    matchTeamsCache.set(matchId, { ids, at: Date.now() });
    return ids;
  } catch {
    return [];
  }
}

// Push-only — sends to the user's devices WITHOUT inserting a notifications row.
// For callers that insert their own row (e.g. the cron jobs, which need to detect
// insert failure to release their notification_sends claim, SC-143) but still want
// a push. Assumes prefs were already checked by the caller (SC-140).
export async function sendPushToUser(userId: string, payload: Omit<NotifyArgs, 'userId'>): Promise<void> {
  try {
    const { data: tokens } = await pagedRead(() => supabase.from('push_tokens').select('token').eq('user_id', userId));
    if (tokens && tokens.length > 0) {
      await sendPushToTokens(
        tokens.map((t) => t.token),
        { title: payload.title, body: payload.body, data: { type: payload.type, ...(payload.data ?? {}) } },
      );
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[notify] push-only failed', payload.type, err);
  }
}

// Bulk push-only — one token fetch for MANY users (each with their own payload),
// then a per-user send. Lets a batched cron job (SC-141) push a whole chunk with a
// single push_tokens round-trip instead of one per user. No notifications rows.
export async function sendPushToUsers(
  items: { userId: string; type: string; title: string; body: string; data?: Record<string, string> }[],
): Promise<void> {
  if (items.length === 0) return;
  try {
    const ids = items.map((i) => i.userId);
    const { data: tokens } = await pagedReadIn<{ user_id: string; token: string }>(ids, (c) => supabase.from('push_tokens').select('user_id, token').in('user_id', c));
    const byUser = new Map<string, string[]>();
    for (const t of tokens ?? []) {
      const arr = byUser.get(t.user_id) ?? [];
      arr.push(t.token);
      byUser.set(t.user_id, arr);
    }
    for (const it of items) {
      const toks = byUser.get(it.userId);
      if (toks && toks.length > 0) {
        await sendPushToTokens(toks, { title: it.title, body: it.body, data: { type: it.type, ...(it.data ?? {}) } });
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[notify] bulk push failed', err);
  }
}

/**
 * Every notification about a match carries its sport, so the app can show that
 * sport's icon — it showed 🏏 for every match notification, basketball included.
 * Added here once rather than at each of the many call sites. The match → sport
 * lookup is cached briefly: a score fan-out would otherwise repeat it per push.
 */
const matchSportCache = new Map<string, { slug: string | null; at: number }>();
export async function withSport(data: Record<string, string> | undefined): Promise<Record<string, string>> {
  const d = { ...(data ?? {}) };
  const matchId = d.matchId || null;
  if (!matchId || d.sport) return d;
  try {
    const hit = matchSportCache.get(matchId);
    let slug = hit && Date.now() - hit.at < 10 * 60 * 1000 ? hit.slug : undefined;
    if (slug === undefined) {
      const { data: m } = await supabase.from('matches').select('sport_id').eq('id', matchId).maybeSingle();
      slug = normSportSlug((await getSport((m as { sport_id?: string } | null)?.sport_id))?.slug) || null;
      matchSportCache.set(matchId, { slug, at: Date.now() });
    }
    if (slug) d.sport = slug;
  } catch { /* an icon is not worth failing a notification over */ }
  return d;
}

// Send to one user — inserts a row and pushes.
export async function notifyUser(args: NotifyArgs): Promise<void> {
  try {
    args = { ...args, data: await withSport(args.data) };
    const allowed = await allowedRecipients([args.userId], args.type, args.data);
    if (allowed.length === 0) return; // user opted out of this category
    await supabase.from('notifications').insert({
      user_id: args.userId,
      type: args.type,
      title: args.title,
      body: args.body,
      data: args.data ?? {},
    });

    const { data: tokens } = await pagedRead(() => supabase
      .from('push_tokens')
      .select('token')
      .eq('user_id', args.userId));

    if (tokens && tokens.length > 0) {
      await sendPushToTokens(
        tokens.map((t) => t.token),
        {
          title: args.title,
          body: args.body,
          data: { type: args.type, ...(args.data ?? {}) },
        },
      );
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[notify] failed', args.type, err);
  }
}

// Fan-out to many users. Filters the recipient set (self/blocked/deleted/prefs),
// then inserts + pushes in bounded chunks.
//   opts.actorId — the user whose action triggered this fan-out. When present,
//   the actor is never notified of their own action (SC-135) and anyone
//   blocked-either-direction with them is dropped (SC-134). Omit it for system/
//   ungated fan-outs (e.g. season announcements) or match-critical notifications
//   a block must never suppress.
export async function notifyUsers(
  userIds: string[],
  payload: Omit<NotifyArgs, 'userId'>,
  opts: { actorId?: string } = {},
): Promise<void> {
  try {
    // dedup (existing) → self → blocked → deleted → prefs (existing).
    let ids = Array.from(new Set(userIds.filter(Boolean)));
    const { actorId } = opts;
    if (actorId) ids = ids.filter((id) => id !== actorId); // SC-135: no self-notify
    if (actorId && ids.length > 0) {
      const blocked = await blockedUserIds(actorId); // SC-134: block either-direction
      if (blocked.size > 0) ids = ids.filter((id) => !blocked.has(id));
    }
    if (ids.length > 0) {
      const deleted = await deletedInChunks(ids); // SC-136: no rows for deleted accounts
      if (deleted.size > 0) ids = ids.filter((id) => !deleted.has(id));
    }
    const uniqueIds = await allowedRecipients(ids, payload.type, payload.data);
    if (uniqueIds.length === 0) return;
    payload = { ...payload, data: await withSport(payload.data) };

    const rows = uniqueIds.map((userId) => ({
      user_id: userId,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      data: payload.data ?? {},
    }));

    // SC-137: chunk the insert so a large fan-out can't hit a payload/statement
    // ceiling. Stays non-blocking (SC-112), but a TOTAL drop is logged loudly —
    // never silently swallowed.
    const CHUNK = 500;
    let inserted = 0;
    let lastErr: unknown = null;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const slice = rows.slice(i, i + CHUNK);
      const { error } = await supabase.from('notifications').insert(slice);
      if (error) lastErr = error;
      else inserted += slice.length;
    }
    if (inserted === 0 && rows.length > 0) {
      // eslint-disable-next-line no-console
      console.error(`[notify] fanout TOTAL FAILURE (0/${rows.length})`, payload.type, lastErr);
    } else if (lastErr) {
      // eslint-disable-next-line no-console
      console.error(`[notify] fanout PARTIAL (${inserted}/${rows.length})`, payload.type, lastErr);
    }

    // Push in the same chunks (bounds the `.in()` token fetch too).
    for (let i = 0; i < uniqueIds.length; i += CHUNK) {
      const slice = uniqueIds.slice(i, i + CHUNK);
      const { data: tokens } = await pagedReadIn<{ token: string }>(slice, (c) => supabase.from('push_tokens').select('token').in('user_id', c));
      if (tokens && tokens.length > 0) {
        await sendPushToTokens(
          tokens.map((t) => t.token),
          {
            title: payload.title,
            body: payload.body,
            data: { type: payload.type, ...(payload.data ?? {}) },
          },
        );
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[notify] fanout failed', payload.type, err);
  }
}

/**
 * Notify `args.userId` about `actorId`'s action — UNLESS the two have blocked
 * each other (either direction). Used by approval/decision notifications so a
 * block is never crossed. Best-effort; fails open on lookup error.
 */
export async function notifyUnlessBlocked(actorId: string, args: NotifyArgs): Promise<void> {
  try {
    if (actorId && actorId !== args.userId) {
      const blocked = await blockedUserIds(args.userId);
      if (blocked.has(actorId)) return;
    }
  } catch {
    // fail open — a block-lookup error must not drop a legitimate notification
  }
  await notifyUser(args);
}

// SC-270: the audience for a match change (reschedule / cancel / abandon) = its
// lineup (match_participants) UNION the two teams' rosters (team_members of
// team_a_id / team_b_id), deduped. A tournament BRACKET fixture has no
// participants until scoring, so a participants-only audience reached NOBODY on
// a pre-match change (the normal case) — the entered teams were never told. A
// TBD/null team side is skipped (nobody there yet). Casual matches with
// free-text teams (null team ids) fall back to participants only.
/**
 * W-5: the people who pressed Follow on a match. They get every set/game push
 * while it runs, so they get the result too — they used to hear each set and
 * never who won.
 */
export async function matchFollowerIds(matchId: string): Promise<string[]> {
  const { data } = await pagedRead(() => supabase.from('match_followers').select('user_id').eq('match_id', matchId));
  return Array.from(new Set((data ?? []).map((f: { user_id: string }) => f.user_id).filter(Boolean)));
}

/** N-R7-471 (RW-G3-027): a match's audience plus its creator (once) — a void / restore by someone else reaches them too. */
export function withMatchCreator(audience: string[], createdBy: string | null | undefined): string[] {
  return createdBy && !audience.includes(createdBy) ? [...audience, createdBy] : audience;
}

export async function matchAudienceIds(
  matchId: string,
  teamAId: string | null | undefined,
  teamBId: string | null | undefined,
): Promise<string[]> {
  const teamIds = [teamAId, teamBId].filter(Boolean) as string[];
  const [pRes, mRes] = await Promise.all([
    pagedRead(() => supabase.from('match_participants').select('user_id').eq('match_id', matchId)),
    teamIds.length
      ? pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', teamIds))
      : Promise.resolve({ data: [] as { user_id: string }[] }),
  ]);
  const set = new Set<string>();
  for (const p of (pRes.data ?? [])) if (p.user_id) set.add(p.user_id as string);
  for (const m of ((mRes as { data: { user_id: string }[] | null }).data ?? [])) if (m.user_id) set.add(m.user_id as string);
  return Array.from(set);
}
