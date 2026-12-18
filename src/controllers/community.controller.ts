import { inBackground } from '../utils/background';
import { isValidHttpUrl } from '../utils/validation';
import { selectAll } from '../utils/selectAll';
import {
  asDeletedPlaceholder, commentForWrite, commentGone, hiddenFrom, isDeletedPost, livePosts, postForWrite, postGone,
  profileCommentForWrite, profilePostForWrite,
  softDeleteComment, softDeletePost,
} from '../utils/postVisibility';
import { attachTeamNames } from '../utils/teamNames';
import { isAdminUser } from '../middleware/admin.middleware';
import { hideTestFor, excludeTest, excludeTestEmbed } from '../utils/testContent';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { sanitizeError } from '../utils/response';
import { normalizeClientKey } from '../utils/idempotency';
import { LIMITS, ARRAY_LIMITS, tooManyItems, firstDisallowedImageUrl, isPostType, POST_TYPES } from '../utils/validation';
import { excludeDeleted } from '../utils/activeUser';
import { blockedUserIds, excludeIds, isBlockedBetween } from '../utils/blocks';
import { limitedAmong } from '../utils/parentalConsent';
import { istDay, istDayStartIso, istMonthStartIso } from '../utils/appTime';
import { parsePagination } from '../utils/pagination';
import { isUuid } from '../utils/uuid';
import { getTeamRole } from '../utils/teamAuth';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { teamGone } from '../utils/teamVisibility';
import { notifyUsers } from '../utils/notify';
import { taggableBy } from '../utils/tagPrivacy';
import { COIN_RULES } from '../utils/coinRules';

/** Short display name for a user id, for notification bodies. Best-effort. */
async function displayName(userId: string): Promise<string> {
  try {
    const { data } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
    return (data?.name || data?.username || 'Someone') as string;
  } catch {
    return 'Someone';
  }
}

/** SC-204: fire-and-forget engagement notification (comment / like / reaction).
 *  EVERYTHING here — the actor-name lookup, prefs/block/self/deleted filtering
 *  (notifyUsers), and the insert+push — runs OFF the response path inside a
 *  `void` async with `.catch`, so a notification failure or its cost can NEVER
 *  affect the underlying action's response (SC-112). Self is skipped up front. */
function notifyEngagement(
  recipientId: string | null | undefined,
  actorId: string,
  opts: { type: string; title: string; data: Record<string, string>; body: (actorName: string) => string },
): void {
  if (!recipientId || recipientId === actorId) return;
  void (async () => {
    const name = await displayName(actorId);
    await notifyUsers(
      [recipientId],
      { type: opts.type, title: opts.title, body: opts.body(name), data: opts.data },
      { actorId },
    );
  })().catch((err) =>
    // eslint-disable-next-line no-console
    console.error('[notify] engagement failed', opts.type, err),
  );
}

// ─── Basic profanity word list ───────────────────────────────────────────────
// SC-356: exported so profile posts run the SAME filter (and the same word list)
// rather than growing a second copy that drifts. N-RWG6-2: it lives in
// utils/profanity now (team names use it too); re-exported for the old importers.
import { detectProfanity } from '../utils/profanity';

export { detectProfanity };

// SC-234: attach the viewer's OWN poll vote to each poll post so the FE can mark
// the selected option (✓ + highlight) after a reload. votePoll returns
// my_vote_option_id inline, but the feed/detail reads (listPosts + getPost — the
// same sibling pair as SC-193/SC-229) never joined poll_votes, so a voted poll
// rendered "unvoted" once the vote response was gone. One batched query per page.
async function attachMyVotes<
  T extends {
    id: string;
    poll_options?: unknown;
    my_vote_option_id?: string | null;
    my_vote_option_ids?: string[];
  },
>(posts: T[], userId: string | undefined): Promise<void> {
  if (!userId || posts.length === 0) return;
  const pollIds = posts.filter((p) => p.poll_options).map((p) => p.id);
  if (pollIds.length === 0) return;
  // SC-347: a voter can have MULTIPLE rows per poll now (multi-choice). Only the
  // caller's own rows are fetched (small), grouped into an array per poll.
  const { data: votes } = await supabase
    .from('poll_votes')
    .select('post_id, option_id')
    .eq('user_id', userId)
    .in('post_id', pollIds);
  const voteMap = new Map<string, string[]>();
  for (const v of (votes ?? []) as Array<{ post_id: string; option_id: string }>) {
    const arr = voteMap.get(v.post_id) ?? [];
    arr.push(v.option_id);
    voteMap.set(v.post_id, arr);
  }
  for (const p of posts) {
    if (p.poll_options) {
      const mine = voteMap.get(p.id) ?? [];
      p.my_vote_option_ids = mine;
      p.my_vote_option_id = mine[0] ?? null; // legacy single field
    }
  }
}

// SC-348: attach the VIEWER's liked-state to each post. is_liked is not a column
// (likes_count is the trigger-maintained cache); without this both the feed AND
// getPost returned no is_liked, so the FE reset the heart to empty on every refetch
// while the count (correct) stayed — the heart never persisted and diverged from the
// count. One batched query over the caller's own post_likes rows (mirrors
// attachMyVotes). Anonymous viewer → everything false.
// SC-356: the likes TABLE is a parameter now, so profile posts reuse this exact
// helper instead of getting a second hand-written read. SC-348 was precisely that
// bug — the server never returned is_liked, so the heart reset on every refetch —
// and the cheapest way not to reintroduce it in a new feature is to not write the
// read twice. Defaults to community posts, so every existing call is unchanged.
export async function attachLikes<T extends { id: string; is_liked?: boolean }>(
  posts: T[],
  userId: string | undefined,
  table: 'post_likes' | 'profile_post_likes' = 'post_likes',
): Promise<void> {
  if (posts.length === 0) return;
  if (!userId) {
    for (const p of posts) p.is_liked = false;
    return;
  }
  const ids = posts.map((p) => p.id);
  const { data } = await supabase
    .from(table)
    .select('post_id')
    .eq('user_id', userId)
    .in('post_id', ids);
  const liked = new Set((data ?? []).map((r: { post_id: string }) => r.post_id));
  for (const p of posts) p.is_liked = liked.has(p.id);
}

/**
 * B03-F8: the feed's keyset cursor, "created_at|id" (or a legacy bare
 * created_at). Returns false for anything else — it is interpolated into a
 * PostgREST filter, so only a real timestamp and a real uuid get through.
 */
export function parseFeedCursor(raw: unknown): { ts: string; id: string | null } | false {
  if (typeof raw !== 'string' || !raw) return false;
  const parts = raw.split('|');
  if (parts.length > 2) return false;
  const [ts, id] = parts;
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(ts) || Number.isNaN(Date.parse(ts))) return false;
  if (id !== undefined && !isUuid(id)) return false;
  return { ts, id: id ?? null };
}

// ─── LIST POSTS (feed) ──────────────────────────────────────────────────────
export async function listPosts(req: Request, res: Response) {
  const { sport_id, city_id, post_type, author_id, user_id, cursor, limit = '20', sort } = req.query;
  // The app's profile grid sends `user_id`; the feed historically used
  // `author_id`. Accept either so "My posts" filters to the profile owner
  // instead of silently returning the whole feed.
  const authorFilter = (author_id ?? user_id) as string | undefined;
  // B03-F8: ids are checked before they reach PostgREST (a malformed one was a
  // 500), and the cursor is parsed rather than spliced raw into `.or()`.
  for (const [name, v] of [['sport_id', sport_id], ['city_id', city_id], ['author_id', authorFilter]] as const) {
    if (v !== undefined && !isUuid(v)) return res.status(400).json({ error: `Invalid ${name}` });
  }
  if (post_type !== undefined && typeof post_type !== 'string') return res.status(400).json({ error: 'Invalid post_type' });
  const parsedCursor = cursor === undefined ? null : parseFeedCursor(cursor);
  if (parsedCursor === false) return res.status(400).json({ error: 'Invalid cursor' });
  const limitNum = parseInt(String(limit), 10);
  const pageSize = Math.min(Math.max(Number.isFinite(limitNum) ? limitNum : 20, 1), 50);
  const sortMode = (sort as string) || 'recent';
  // SC-197: feed curation mode. for_you = the default feed (unchanged). following
  // = only posts by users the viewer follows. tournaments = only posts linked to a
  // match that belongs to a tournament (real data via the 057 match_id link).
  const mode = ((req.query.mode as string) || 'for_you').toLowerCase();
  // Tournaments needs the match embed as an INNER join so we can require a
  // non-null tournament on the linked match; other modes keep the outer embed so
  // ordinary (match-less) posts still appear.
  const matchJoin = mode === 'tournaments' ? 'matches!match_id!inner' : 'matches!match_id';
  // When trending, only consider posts from the last 24h and order by likes
  // desc. `likes_count` already exists on the table (post_likes count cache).
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // NOTE: this used to build two extra queries — a dead `user_account_types!inner`
  // builder that was never executed, and a second query whose result was
  // discarded — before running the real `q` below (A6-011). Both removed; `q`
  // is the single source of truth (and we no longer fire a wasted round-trip).
  // B2-a · a deleted author's post STAYS. It used to be dropped here — `!inner`
  // plus excludeDeletedEmbed removes the PARENT row, not the name — which made
  // the Delete account screen's "posts you made stay visible (without your
  // name)" false from the moment anyone deleted their account, three years
  // before the 30-day purge would have been blamed for it.
  //
  // The author now renders as the scrubbed row itself: "Deleted User", no
  // avatar. `deleted_at` rides along so the app knows not to offer a tap
  // through to a profile that 404s. The PERSON stays hidden everywhere else —
  // search, discovery, rosters, the leaderboard — exactly as before.
  // Oct 2026 (no caps): Following filters on the follow itself, in the database
  // (it sent every followed id in the URL — at most 2000, and a long list broke).
  const followJoin = mode === 'following' && req.userId ? ',\n      fol:users!author_id!inner(f:follow_relationships!following_id!inner(follower_id))' : '';
  let q = supabase
    .from('community_posts')
    .select(`
      *,
      author:users!author_id!inner(id, name, username, profile_picture_url, deleted_at),
      sport:sports!sport_id(id, name, emoji),
      city:cities!city_id(id, name),
      match:${matchJoin}(id, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, score_summary, sport_id, venue, tournament_id)${followJoin}
    `)
    .limit(pageSize);
  // Hard-delete list #1: a deleted post is in no feed, no profile grid.
  q = livePosts(q);
  if (sortMode === 'trending') {
    // SC-138: deterministic order even when likes_count ties (created_at, then id).
    q = q
      .gte('created_at', since24h)
      .order('likes_count', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
  } else {
    // SC-138: id is the FINAL tie-break → a total order, so keyset pagination can
    // never skip posts that share a created_at (was: created_at only).
    q = q.order('created_at', { ascending: false }).order('id', { ascending: false });
  }

  if (sport_id) q = q.eq('sport_id', sport_id as string);
  if (city_id) q = q.eq('city_id', city_id as string);
  if (post_type) q = q.eq('post_type', post_type as string);
  if (authorFilter) q = q.eq('author_id', authorFilter);

  // SC-197: Following — restrict to authors the viewer follows. An unauthenticated
  // viewer or one who follows nobody gets an empty feed (not the global one).
  if (mode === 'following') {
    if (!req.userId) return res.json({ items: [], posts: [], nextCursor: null, hasMore: false });
    const { count: follows } = await supabase
      .from('follow_relationships')
      .select('id', { count: 'exact', head: true })
      .eq('follower_id', req.userId);
    if (!follows) {
      return res.json({ items: [], posts: [], nextCursor: null, hasMore: false });
    }
    q = q.eq('fol.f.follower_id', req.userId);
  } else if (mode === 'tournaments') {
    // Only posts whose inner-joined match actually belongs to a tournament.
    q = q.not('match.tournament_id', 'is', null);
  }
  // SC-138: compound keyset cursor "created_at|id" — a post at the boundary
  // timestamp is no longer skipped (paginate on the (created_at, id) tuple).
  // Backward-compat: an OLD ts-only cursor (no "|") falls back to the previous
  // .lt('created_at') behaviour, so the current app keeps working mid-deploy.
  if (parsedCursor && sortMode !== 'trending') {
    const { ts: cts, id: cid } = parsedCursor;
    if (cid) {
      q = q.or(`created_at.lt.${cts},and(created_at.eq.${cts},id.lt.${cid})`);
    } else {
      q = q.lt('created_at', cts);
    }
  }

  // Hide not-yet-published scheduled posts from everyone EXCEPT the author
  // viewing their own profile grid (author_id === the requester).
  const viewingOwn = authorFilter && authorFilter === req.userId;
  if (!viewingOwn) {
    q = q.is('scheduled_at', null);
  }

  // SC-81: hide posts authored by blocked-either-direction users from the feed.
  q = excludeIds(q, 'author_id', await blockedUserIds(req.userId));
  // B03 (V245, D3): test posts, and posts by test accounts, are hidden from a
  // real viewer. The embed is already !inner, so the post row drops.
  if (!viewingOwn && (await hideTestFor(req.userId))) q = excludeTestEmbed(excludeTest(q), 'author');

  const result = await q;

  if (result.error) return res.status(500).json({ error: sanitizeError(result.error) });

  const items = (result.data || []) as unknown as Array<Record<string, any>>;
  // Oct 2026: the Following filter's join isn't part of a post.
  for (const it of items) delete it.fol;
  await attachMyVotes(items as Array<{ id: string; poll_options?: unknown; my_vote_option_id?: string | null }>, req.userId);
  // SC-348: real per-viewer liked-state so the heart persists across refetch and
  // agrees between feed + detail (was: never sent → heart reset to empty on refetch).
  await attachLikes(items as Array<{ id: string; is_liked?: boolean }>, req.userId);

  // SC-354: total post count for an author-filtered list. The profile grid showed
  // `loadedPosts.length` as "My posts · N", so the number GREW as you scrolled
  // (20 → 40 → …) and read as a wrong post count on first paint. Only computed
  // for the author-filtered case (the profile grid); the main feed has no use for
  // a total and shouldn't pay for the count. Same visibility rules as the list
  // itself: scheduled posts counted ONLY when you're looking at your own grid,
  // and blocked authors excluded.
  let total: number | undefined;
  if (authorFilter) {
    let cq = supabase
      .from('community_posts')
      .select('id', { count: 'exact', head: true })
      .eq('author_id', authorFilter);
    cq = livePosts(cq); // #1: the count agrees with the grid
    if (!viewingOwn) cq = cq.is('scheduled_at', null);
    const { count } = await cq;
    total = count ?? undefined;
  }

  // Migration 110: a match-result card carries each registered side's name and
  // short name (the match row stores neither for a registered team).
  await attachTeamNames(items.map((p: any) => p.match).filter(Boolean));
  return res.json({
    items,
    posts: items,
    ...(total !== undefined ? { total } : {}),
    nextCursor: items.length === pageSize
      ? (sortMode === 'trending'
          ? items[items.length - 1]?.created_at // trending doesn't keyset-paginate
          : `${items[items.length - 1]?.created_at}|${items[items.length - 1]?.id}`)
      : null,
    hasMore: items.length === pageSize,
  });
}

// ─── GET SPORT STORY COUNTS ─────────────────────────────────────────────────
// Powers the "Stories row" at the top of the community feed. Returns, per
// sport, how many posts exist newer than `since` (defaults to 7 days ago).
// The frontend passes the user's last-visit timestamp from AsyncStorage.
export async function getSportStoryCounts(req: Request, res: Response) {
  // B03-F8: a `since` that isn't a date was a 500; now it's a 400.
  const rawSince = req.query.since;
  if (rawSince !== undefined && rawSince !== '' && (typeof rawSince !== 'string' || Number.isNaN(Date.parse(rawSince)))) {
    return res.status(400).json({ error: 'since must be a date' });
  }
  const since = rawSince ? new Date(rawSince).toISOString() :
    new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  // SC-106: block-filtered either direction (SC-82). B2-a: posts by a deleted
  // author are COUNTED now, because they are still in the feed — a story count
  // that disagrees with the list it is counting is worse than either number.
  const blocked = await blockedUserIds(req.userId);
  const hide = await hideTestFor(req.userId);
  // Oct 2026 sweep: one read stopped at 1000 posts (PostgREST's cap), so a busy
  // week's counts stopped there too. Every page is read.
  let data: Array<{ sport_id: string; sport: unknown }>;
  try {
    data = await selectAll((from, to) => {
      let query = supabase
        .from('community_posts')
        .select('id, sport_id, sport:sports!sport_id(id, name, emoji), author:users!author_id!inner(id)')
        .gt('created_at', since)
        .not('sport_id', 'is', null)
        .is('scheduled_at', null); // SC-218: don't let unpublished scheduled posts inflate the story count
      query = livePosts(query); // #1: nor deleted ones
      query = excludeIds(query, 'author_id', blocked);
      // B03 (V245, D3): the story count agrees with the feed it counts.
      if (hide) query = excludeTestEmbed(excludeTest(query), 'author');
      return query.order('id', { ascending: true }).range(from, to);
    });
  } catch (error) {
    return res.status(500).json({ error: sanitizeError(error as never) });
  }

  const counts = new Map<string, { sport_id: string; name: string; emoji: string; count: number }>();
  for (const row of data) {
    const sport: any = row.sport;
    if (!sport?.id) continue;
    const existing = counts.get(sport.id);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(sport.id, { sport_id: sport.id, name: sport.name, emoji: sport.emoji, count: 1 });
    }
  }

  const result = Array.from(counts.values()).sort((a, b) => b.count - a.count);
  return res.json({ sports: result });
}

// ─── GET SINGLE POST ────────────────────────────────────────────────────────
export async function getPost(req: Request, res: Response) {
  const { id } = req.params;
  // SC-77: `!inner` on author → a post by a soft-deleted author returns no row,
  // so the post is no longer openable by direct id (treated as 404).
  // SC-81: also 404 if the author is blocked either direction (req.userId set
  // via optionalAuth on the route).
  let query = supabase
    .from('community_posts')
    .select(`
      *,
      author:users!author_id!inner(id, name, username, profile_picture_url, deleted_at),
      sport:sports!sport_id(id, name, emoji),
      city:cities!city_id(id, name),
      match:matches!match_id(id, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, score_summary, sport_id, venue, tournament_id)
    `)
    // B2-a: no deleted-author filter. This is the same post the feed shows; a
    // post you can see in a list and not open is the worse of the two bugs.
    .eq('id', id);
  query = excludeIds(query, 'author_id', await blockedUserIds(req.userId));
  const { data, error } = await query.maybeSingle();

  if (error) return res.status(500).json({ error: sanitizeError(error) });
  if (!data) return res.status(404).json({ error: 'Post not found' });
  // Hard-delete list #1: a deleted post opened by link says so (410); an admin
  // still sees it, with deleted_at / deleted_by on the row.
  if (isDeletedPost(data as { deleted_at?: string | null })
      && !(req.userId && (await isAdminUser(req.userId)))) {
    return res.status(410).json(postGone(data as { deleted_at?: string | null; deleted_reason?: string | null }));
  }
  // SC-218: mirror the feed's embargo on this sibling path — a not-yet-published
  // scheduled post (scheduled_at in the future) is visible ONLY to its author.
  // The feed hid these; getPost didn't, so any user with the id could read an
  // embargoed post via direct GET.
  const sa = (data as { scheduled_at?: string | null }).scheduled_at;
  if (sa && new Date(sa).getTime() > Date.now() && (data as { author_id?: string }).author_id !== req.userId) {
    return res.status(404).json({ error: 'Post not found' });
  }
  // SC-234: include the viewer's own poll vote on the single-post read too (the
  // getPost sibling of the listPosts fix), so a voted poll opened via detail /
  // deep-link / notification still shows the selected option.
  await attachMyVotes([data as { id: string; poll_options?: unknown; my_vote_option_id?: string | null }], req.userId);
  // SC-348: attach the viewer's liked-state on the detail read too (feed ↔ detail
  // now agree; the heart persists after a refetch/deep-link/notification open).
  await attachLikes([data as { id: string; is_liked?: boolean }], req.userId);
  const m = (data as { match?: unknown }).match;
  if (m) await attachTeamNames([m]);
  return res.json({ data, post: data });
}

// ─── CREATE POST ────────────────────────────────────────────────────────────
export async function createPost(req: Request, res: Response) {
  const userId = req.userId!;
  const {
    content,
    text: textAlias, // frontend historically sends `text`
    image_url,
    media_urls, // frontend historically sends `media_urls: string[]`
    // SC-236 · audit #32 (11 Oct 2026): link_url is checked below — an http(s)
    // URL only (no javascript:/data:), within the URL length limit.
    link_url,
    sport_id,
    city_id,
    post_type,
    mentions,
    idempotency_key,
    poll_options: rawPollOptions,
    allow_multiple: rawAllowMultiple, // SC-347: poll single(false) vs multiple(true) choice
    type, // frontend sends 'type' which can be 'poll', 'general', etc.
    scheduled_at, // optional ISO string · scheduled publishing, for everyone (F045: no Premium)
    match_id, // SC-193: optional — links a match_result post to a completed match
  } = req.body;
  // Audit #32: a link is an http(s) URL or nothing.
  if (link_url != null && link_url !== '' && !isValidHttpUrl(link_url)) {
    return res.status(400).json({ error: 'A link must be a web address starting with http:// or https://.', code: 'BAD_LINK' });
  }

  // Normalise frontend field names to the columns we store.
  const bodyContent = (content ?? textAlias) as string | undefined;
  const bodyImage = (image_url ?? (Array.isArray(media_urls) ? media_urls[0] : undefined)) as
    | string
    | undefined;

  // SC-146/SC-147: validate any supplied image URL(s) point at our storage (https,
  // allowlisted host) — was UNVALIDATED (javascript:/data:/external/non-URL all passed).
  const imageCandidates = [image_url, ...(Array.isArray(media_urls) ? media_urls : [])];
  for (const cand of imageCandidates) {
    if (cand !== undefined && cand !== null && cand !== '' && firstDisallowedImageUrl({ img: cand }, ['img'])) {
      return res.status(400).json({ error: 'image_url must be an uploaded image URL', code: 'INVALID_IMAGE_URL' });
    }
  }

  // F008 (launch test plan): the app stops at 4 photos and editing refuses a 5th,
  // but creating stored every entry — so a new post could carry 6. Same cap, same words.
  if (Array.isArray(media_urls) && media_urls.filter((u: unknown) => typeof u === 'string' && u !== '').length > 4) {
    return res.status(400).json({ error: 'Maximum 4 images per post' });
  }

  // B03-F8: a number or object as the content was a 500 at .trim().
  if (typeof bodyContent !== 'string' || bodyContent.trim().length === 0) {
    return res.status(400).json({ error: 'Content is required' });
  }
  // N320 side finding 4: only a type the app can show.
  for (const t of [type, post_type]) {
    if (t !== undefined && t !== null && !isPostType(t)) {
      return res.status(400).json({ error: `Unknown post type. Use one of: ${POST_TYPES.join(', ')}.`, code: 'INVALID_POST_TYPE' });
    }
  }
  // Length cap (SC-40) — over-length previously hit the DB CHECK and 500'd.
  if (bodyContent.length > LIMITS.postTextMax) {
    return res.status(400).json({ error: `Post must be ${LIMITS.postTextMax} characters or fewer` });
  }

  // Profanity check
  const detected = detectProfanity(bodyContent);
  if (detected.length > 0) {
    return res.status(400).json({
      error: 'PROFANITY_DETECTED',
      detected_words: detected,
    });
  }
  // AUDIT-5: cap mentions array.
  if (tooManyItems(mentions, ARRAY_LIMITS.mentions)) {
    return res.status(400).json({ error: `Too many mentions (max ${ARRAY_LIMITS.mentions})` });
  }
  // B03-F8: mentions go straight to the RPC as uuid[] — anything else was a 500.
  if (mentions !== undefined && mentions !== null && (!Array.isArray(mentions) || !mentions.every(isUuid))) {
    return res.status(400).json({ error: 'mentions must be a list of user ids' });
  }

  // E-148 (Round 6): the type the post will carry (as p_post_type below). A
  // result card is made only from a real match link (SC-193), and a poll only
  // with its options — `post_type: 'match_result'` alone, or `post_type: 'poll'`
  // with no options, stored a card that had nothing behind it.
  const askedType = type || post_type || 'general';
  if (askedType === 'match_result' && !match_id) {
    return res.status(400).json({ error: 'A result is shared from its match: open the match and tap Share.', code: 'MATCH_REQUIRED' });
  }

  // Poll validation: accept string[] from frontend; convert to JSONB with
  // generated option_id + zero votes.
  let pollOptions: { id: string; text: string; vote_count: number }[] | null = null;
  if (askedType === 'poll' || Array.isArray(rawPollOptions)) {
    if (!Array.isArray(rawPollOptions) || rawPollOptions.length < 2 || rawPollOptions.length > 5) {
      return res.status(400).json({ error: 'Polls need 2-5 options' });
    }
    // B03-F10: blank or repeated options made a poll of empty radios; the app
    // already refuses both, so the server does too.
    const texts = rawPollOptions.map((o: unknown) => (typeof o === 'string' ? o.trim().slice(0, 80) : ''));
    const keys = texts.map((s: string) => s.toLowerCase());
    if (texts.some((s: string) => !s) || new Set(keys).size !== keys.length) {
      return res.status(400).json({ error: "Poll options can't be blank or repeated." });
    }
    pollOptions = texts.map((text: string, i: number) => ({
      id: `opt_${i + 1}`,
      text,
      vote_count: 0,
    }));
  }

  // SC-434/435: a live premium read stood here, driving image posts, scheduling
  // and the free-tier post cap. All three are gone and so are the columns.
  // reads gating on the stale flag (an expired-but-unflipped user kept these ~1h).
  // SC-434: image posts and scheduling were Premium-only, and free accounts were
  // capped at 5 posts a month. All three are gone — see migration 090 for the cap.

  // Scheduled publishing · for everyone (F045), must be a future timestamp.
  // The publishScheduledPosts job clears scheduled_at once the time passes,
  // at which point the post becomes visible in the normal feed query.
  let scheduledAtIso: string | null = null;
  if (scheduled_at) {
    const when = new Date(scheduled_at);
    if (Number.isNaN(when.getTime())) {
      return res.status(400).json({ error: 'Invalid scheduled_at' });
    }
    if (when.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'scheduled_at must be in the future' });
    }
    scheduledAtIso = when.toISOString();
  }

  // SC-193: a match_result post must link a REAL completed match the author took
  // part in. Validate BEFORE inserting so we never persist a fabricated/foreign
  // scorecard link. Non-participant → 403; not-completed/absent → 400.
  let validatedMatchId: string | null = null;
  if (match_id) {
    const { data: m } = await supabase
      .from('matches')
      .select('id, status, created_by, voided_at')
      .eq('id', match_id)
      .maybeSingle();
    if (!m || m.status !== 'completed') {
      return res
        .status(400)
        .json({ error: 'A result can only be shared for a completed match', code: 'MATCH_NOT_COMPLETED' });
    }
    // N-R6-11 (Round 6): a voided match doesn't count, so its result isn't shared as one.
    if ((m as { voided_at?: string | null }).voided_at) {
      return res.status(409).json({ error: 'This match was voided, so its result can’t be shared.', code: 'MATCH_VOIDED' });
    }
    let isParticipant = m.created_by === userId;
    if (!isParticipant) {
      const { data: part } = await supabase
        .from('match_participants')
        .select('id')
        .eq('match_id', match_id)
        .eq('user_id', userId)
        .maybeSingle();
      isParticipant = !!part;
    }
    if (!isParticipant) {
      return res
        .status(403)
        .json({ error: 'Only a participant can share this match result', code: 'NOT_MATCH_PARTICIPANT' });
    }
    validatedMatchId = m.id;
  }

  // create_post_capped holds a per-user pg_advisory_xact_lock so the dedup and
  // the insert are one critical section — SC-130: a retry is deduped via
  // p_client_key (or a 2s backstop when no key) INSIDE the RPC, so a double-tap
  // is one post.
  //
  // SC-434/435: the 5-a-month cap is gone (migration 090) and `p_is_premium` is
  // off the signature (091).
  const rpcArgs: Record<string, any> = {
    p_author_id: userId,
    p_content: bodyContent.trim(),
    p_image_url: bodyImage || null,
    p_link_url: link_url || null,
    p_sport_id: sport_id || null,
    p_city_id: city_id || null,
    // A validated match link forces the match_result type so the feed card + the
    // SC-197 Tournaments filter key off it consistently.
    p_post_type: validatedMatchId ? 'match_result' : type || post_type || 'general',
    p_mentions: mentions || [],
    p_poll_options: pollOptions ?? null,
    p_scheduled_at: scheduledAtIso,
  };
  // SC-193: only attach p_match_id when there IS a link — so ordinary posts keep
  // resolving to the pre-057 RPC signature until migration 057 is applied.
  if (validatedMatchId) rpcArgs.p_match_id = validatedMatchId;
  // SC-435: a PGRST202 ladder sat here while migration 091 was in flight — it
  // asked for the post-091 signature and retried with the `p_is_premium` one if
  // the migration had not landed yet. 091 is applied, the old signature no
  // longer exists, and a retry could only fail, so the ladder is gone.
  //
  // SC-179: a non-UUID key would raise 22P02 (invalid uuid) → 500. Coerce a
  // malformed key to null so the post still succeeds (dedup just skipped).
  const { data, error } = await supabase
    .rpc('create_post_capped', { ...rpcArgs, p_client_key: normalizeClientKey(idempotency_key) })
    .single();

  if (error) {
    return res.status(500).json({ error: sanitizeError(error) });
  }

  // SC-347: persist the poll's single-vs-multiple mode chosen at create time. Done
  // as a follow-up UPDATE (only when true) so the create_post_capped RPC signature
  // is untouched. allow_multiple defaults false, so single-choice needs no write.
  {
    const createdId = (data as { id?: string })?.id;
    if (createdId && rpcArgs.p_poll_options != null && rawAllowMultiple === true) {
      await supabase.from('community_posts').update({ allow_multiple: true }).eq('id', createdId);
      (data as { allow_multiple?: boolean }).allow_multiple = true;
    }
  }

  // SC-350: persist ALL attached images, not just the first. The composer offers
  // 4 (`IMAGES · n/4`) but `image_url` is a single column, so `media_urls[0]` was
  // stored and images 2-4 were silently dropped — a 201 with no warning.
  // `image_url` is still written (first image) so every existing reader keeps
  // working; `media_urls` carries the full ordered set. Follow-up UPDATE, so the
  // create_post_capped RPC signature is untouched (same pattern as SC-347 above),
  // and best-effort: pre-migration-074 the column is missing and the post still
  // succeeds exactly as it does today.
  {
    const createdId = (data as { id?: string })?.id;
    const all = Array.isArray(media_urls)
      ? media_urls.filter((u: unknown): u is string => typeof u === 'string' && u !== '')
      : [];
    // SC-354: `> 1` was wrong — a SINGLE-image post then left media_urls NULL while
    // migration 074 had backfilled every pre-existing row to ARRAY[image_url]. So
    // new single-image posts were the only rows in the table with an image but no
    // media_urls. Readers that trust media_urls alone (the FE only survives via an
    // image_url fallback) would miss them. Write it whenever there IS an image.
    if (createdId && all.length >= 1) {
      const { error: mErr } = await supabase
        .from('community_posts')
        .update({ media_urls: all })
        .eq('id', createdId);
      if (!mErr) (data as { media_urls?: string[] }).media_urls = all;
    }
  }

  // Award coins: 2 per post, capped at 5/day via a date-scoped event type.
  // F020 (launch test plan): the numbers are the shared coin rules the Wallet says.
  try {
    const { awardCoins } = await import('../utils/coins');
    // SC-92: bucket the daily coin award by IST day (agrees with check-in).
    const today = istDay();
    const { count: postsToday } = await supabase
      .from('community_posts')
      .select('id', { count: 'exact', head: true })
      .eq('author_id', userId)
      .gte('created_at', istDayStartIso());
    const todayN = postsToday ?? 1;
    if (todayN <= COIN_RULES.postsPerDay) {
      inBackground(awardCoins(userId, `community_post_${today}_${todayN}`, COIN_RULES.post, 'Community post'), 'awardCoins'); // audit #99
    }
  } catch {
    // best-effort
  }

  // SC-235: notify each @mentioned user that they were tagged in this post. Chat
  // mentions already notified; post mentions were render-only, so a tagged user
  // never knew. notifyUsers applies dedup + self + block(either-direction) +
  // deleted + the 'mention' prefs gate (social — see PREF_CATEGORY), so we never
  // notify a self-mention or a blocked target, and a user mentioned twice gets
  // one notification. Routes to the post (data.post_id → PostDetail). Best-effort
  // and not awaited — a notification failure must not block the post response.
  try {
    const newPostId = (data as { id?: string })?.id;
    const mentionIds = Array.isArray(mentions)
      ? mentions.filter((m: unknown): m is string => typeof m === 'string')
      : [];
    // B15 (V069): only people whose "Who can tag you" allows this author.
    const taggable = await taggableBy(userId, mentionIds);
    if (newPostId && taggable.length > 0) {
      const authorName = await displayName(userId);
      void notifyUsers(
        taggable,
        {
          type: 'mention',
          title: 'You were mentioned',
          body: `${authorName} mentioned you in a post`,
          data: { post_id: newPostId, actor_id: userId, screen: 'PostDetail' },
        },
        { actorId: userId },
      );
    }
  } catch {
    // best-effort — never block the post response on a mention fan-out failure
  }

  // SC-316: post count moved → re-evaluate the Community Star badge (best-effort).
  try {
    const { awardBadgesSafe } = await import('./badges.controller');
    void awardBadgesSafe(userId);
  } catch {
    // best-effort — never block the post response on a badge fan-out failure
  }

  return res.status(201).json({ data, post: data });
}

// ─── UPDATE POST ────────────────────────────────────────────────────────────
export async function updatePost(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;
  const { content, sport_id, city_id, post_type, link_url, media_urls, scheduled_at } = req.body;
  // Audit #32: a link is an http(s) URL or nothing.
  if (link_url != null && link_url !== '' && !isValidHttpUrl(link_url)) {
    return res.status(400).json({ error: 'A link must be a web address starting with http:// or https://.', code: 'BAD_LINK' });
  }

  // N320 side finding 4: an edit can't set an unknown type either.
  if (post_type !== undefined && post_type !== null && !isPostType(post_type)) {
    return res.status(400).json({ error: `Unknown post type. Use one of: ${POST_TYPES.join(', ')}.`, code: 'INVALID_POST_TYPE' });
  }

  // B03-F9: '' or '   ' used to skip every check (`if (content)`) and then be
  // written as a blank post; a non-string was a 500 at .trim().
  if (content !== undefined && (typeof content !== 'string' || content.trim().length === 0)) {
    return res.status(400).json({ error: 'Content is required' });
  }
  if (content) {
    if (content.length > LIMITS.postTextMax) {
      return res.status(400).json({ error: `Post must be ${LIMITS.postTextMax} characters or fewer` });
    }
    const detected = detectProfanity(content);
    if (detected.length > 0) {
      return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: detected });
    }
  }

  // #1: a deleted post can't be edited (or brought back by an edit).
  const editTarget = await postForWrite(id);
  if (editTarget?.deleted && editTarget.author_id === userId) return res.status(410).json(postGone(editTarget));

  // SC-355: media + schedule are editable now. Both need the CURRENT row first —
  // rescheduling is only legal while the post is still pending, and we must not
  // let an edit resurrect a schedule on something already published.
  let current: { scheduled_at?: string | null; post_type?: string | null } | null = null;
  if (media_urls !== undefined || scheduled_at !== undefined || post_type != null) {
    const { data: row } = await supabase
      .from('community_posts')
      .select('scheduled_at, post_type')
      .eq('id', id)
      .eq('author_id', userId)
      .maybeSingle();
    if (!row) return res.status(404).json({ error: 'Post not found or not yours' });
    current = row;
  }

  // E-148 (Round 6): an edit can't turn a post INTO a match result or a poll —
  // those are made with what they carry (a checked match link, the options), and
  // an edit sets neither. Keeping the post's own type is fine (the app sends it).
  if ((post_type === 'match_result' || post_type === 'poll') && current?.post_type !== post_type) {
    return res.status(400).json({
      error: post_type === 'poll'
        ? 'A post can’t be changed into a poll. Start a new post and choose Poll.'
        : 'A post can’t be changed into a match result. Share the result from its match.',
      code: 'POST_TYPE_FIXED',
    });
  }

  // SC-355: images are editable — the only way to fix a post whose image is dead.
  // Same allowlist as create (SC-146/147): an edit must not be a back door for an
  // arbitrary external URL.
  let mediaPatch: Record<string, unknown> = {};
  if (media_urls !== undefined) {
    if (!Array.isArray(media_urls)) {
      return res.status(400).json({ error: 'media_urls must be an array' });
    }
    const clean = media_urls.filter((u: unknown): u is string => typeof u === 'string' && u !== '');
    if (clean.length > 4) return res.status(400).json({ error: 'Maximum 4 images per post' });
    for (const cand of clean) {
      if (firstDisallowedImageUrl({ img: cand }, ['img'])) {
        return res.status(400).json({ error: 'image_url must be an uploaded image URL', code: 'INVALID_IMAGE_URL' });
      }
    }
    // Keep image_url mirroring media_urls[0] (migration 074's contract). Editing
    // down to ZERO images must clear BOTH — leaving a stale image_url behind is
    // how a "removed" picture comes back on any reader using the legacy column.
    mediaPatch = { media_urls: clean.length > 0 ? clean : null, image_url: clean[0] ?? null };
  }

  // SC-355: reschedule / publish-now.
  let schedulePatch: Record<string, unknown> = {};
  if (scheduled_at !== undefined) {
    const stillPending = !!current?.scheduled_at;
    if (!stillPending) {
      // Already live — there is nothing to re-time. The FE hides the control in
      // this case; this is the server saying so too.
      return res.status(400).json({
        error: 'This post has already been published and can’t be rescheduled.',
        code: 'ALREADY_PUBLISHED',
      });
    }
    if (scheduled_at === null) {
      // publish now. B03-F12: restamp created_at, as the scheduled-post job
      // does (SC-350) — otherwise it lands at its compose-time slot, buried.
      schedulePatch = { scheduled_at: null, created_at: new Date().toISOString() };
    } else {
      const when = new Date(scheduled_at);
      if (Number.isNaN(when.getTime())) return res.status(400).json({ error: 'Invalid scheduled_at' });
      if (when.getTime() <= Date.now()) {
        return res.status(400).json({ error: 'scheduled_at must be in the future' });
      }
      schedulePatch = { scheduled_at: when.toISOString() };
    }
  }

  const { data, error } = await supabase
    .from('community_posts')
    .update({
      ...(content !== undefined && { content: content.trim() }),
      ...(sport_id !== undefined && { sport_id }),
      ...(city_id !== undefined && { city_id }),
      ...(post_type !== undefined && { post_type }),
      ...(link_url !== undefined && { link_url }),
      ...mediaPatch,
      ...schedulePatch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('author_id', userId)
    .is('deleted_at', null)
    .select()
    .single();

  // SC-32: a 0-row update (wrong owner or missing) must 404, not a false 200
  // with null data.
  if (error || !data) return res.status(404).json({ error: 'Post not found or not yours' });
  return res.json({ data, post: data });
}

// ─── DELETE POST ────────────────────────────────────────────────────────────
export async function deletePost(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;

  // Hard-delete list #1: marked, not removed — other people's comments, the
  // likes and the reports against the post all stay. Its notifications are
  // hidden, not deleted.
  let deleted: boolean;
  try {
    deleted = await softDeletePost(id, userId, { authorId: userId });
  } catch (err) {
    return res.status(500).json({ error: sanitizeError(err as { message?: string }) });
  }
  // SC-32: a 0-row delete (wrong owner, missing, or already deleted) must 404.
  // N-INV1-R4-2 (launch test plan): except the author deleting their own post
  // again (from an old feed on another phone) — it IS deleted, which is what they
  // asked for, so that's a success (the app put it back with 'Could not delete').
  // A moderator's removal says so (410).
  if (!deleted) {
    const t = await postForWrite(id).catch(() => null);
    if (t && t.author_id === userId && t.deleted) {
      if (t.removed) return res.status(410).json(postGone(t));
      return res.json({ success: true, already_deleted: true });
    }
    return res.status(404).json({ error: 'Post not found or not yours' });
  }
  return res.json({ success: true });
}

// ─── CLOSE POST ─────────────────────────────────────────────────────────────
export async function closePost(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;

  const { data, error } = await supabase
    .from('community_posts')
    .update({ is_closed: true, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('author_id', userId)
    .is('deleted_at', null) // #1
    .select()
    .single();

  if (error) return res.status(404).json({ error: 'Post not found or not yours' });
  return res.json({ data });
}

// ─── LIKE / UNLIKE ──────────────────────────────────────────────────────────

/**
 * F-32 + the 0-likes report · ONE like notification per post, and it tells the
 * truth about the post right now.
 *
 * Two symptoms, one cause. The report was "a post shows 0 likes while a like
 * notification for it exists", and the earlier pass found "10+ consecutive
 * identical 'Z326 Agra liked your post' rows". Both come from the same place:
 * likePost inserted a notification and unlikePost did nothing at all. So a
 * like / unlike / like cycle — a tap, a second thought, a tap again — left a
 * new row every time, and if the last action was an unlike, every one of those
 * rows was about a like that no longer exists.
 *
 * The count is not cached anywhere here. Both paths re-read post_likes and
 * rewrite the ONE notification to match:
 *
 *   0 likes  → the notification is deleted. The event was retracted; it is not
 *              history worth keeping, and leaving it is exactly the complaint.
 *   1 like   → "<name> liked your post"
 *   n likes  → "<newest name> and n-1 others liked your post"
 *
 * A NEW like re-raises the row (unread, fresh timestamp) because it is news. An
 * unlike only corrects the wording — it never marks something unread to tell
 * someone that less has happened.
 */
async function syncLikeNotification(postId: string, authorId: string | null | undefined, actorId: string, liked: boolean): Promise<void> {
  if (!authorId || authorId === actorId) return;

  const { count } = await supabase
    .from('post_likes')
    .select('post_id', { count: 'exact', head: true })
    .eq('post_id', postId);
  const likes = count ?? 0;

  const { data: rows } = await supabase
    .from('notifications')
    .select('id, data, read')
    .eq('user_id', authorId)
    .eq('type', 'like')
    .eq('data->>post_id', postId)
    .order('created_at', { ascending: false });
  const existing = (rows ?? []) as { id: string; data: Record<string, string> | null; read: boolean }[];

  if (likes === 0) {
    if (existing.length > 0) {
      await supabase.from('notifications').delete().in('id', existing.map((r) => r.id));
    }
    return;
  }

  // Whoever liked it most recently leads the sentence — not necessarily the
  // actor of THIS request, because an unlike can leave someone else on top.
  const { data: newest } = await supabase
    .from('post_likes')
    .select('user_id')
    .eq('post_id', postId)
    .order('created_at', { ascending: false })
    .limit(1);
  const leadId = ((newest ?? [])[0] as { user_id?: string } | undefined)?.user_id ?? actorId;
  const leadName = await displayName(leadId);
  const others = likes - 1;
  const body = others === 0
    ? `${leadName} liked your post`
    : `${leadName} and ${others} other${others === 1 ? '' : 's'} liked your post`;

  if (existing.length === 0) {
    // No row yet — create it through the normal path so every gate still runs
    // (self, block, soft-deleted, notification preferences).
    notifyEngagement(authorId, actorId, {
      type: 'like',
      title: 'New like',
      body: () => body,
      data: { post_id: postId, actor_id: leadId, actor_count: String(likes) },
    });
    return;
  }

  // Collapse any rows an earlier build already left behind, so the fix also
  // tidies the pile it is preventing.
  const [keep, ...dupes] = existing;
  if (dupes.length > 0) {
    await supabase.from('notifications').delete().in('id', dupes.map((r) => r.id));
  }
  await supabase
    .from('notifications')
    .update({
      body,
      ...(liked ? { read: false, created_at: new Date().toISOString() } : {}),
      data: { ...(keep!.data ?? {}), post_id: postId, actor_id: leadId, actor_count: String(likes) },
    })
    .eq('id', keep!.id);
}

/** Off the response path, like every other notification write (SC-112). */
function syncLikeNotificationAsync(postId: string, authorId: string | null | undefined, actorId: string, liked: boolean): void {
  void syncLikeNotification(postId, authorId, actorId, liked).catch((err) =>
    // eslint-disable-next-line no-console
    console.error('[notify] like sync failed', err),
  );
}

export async function likePost(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;

  // Block gate: a blocked user (either direction) can't like the author's post.
  const likePostRow = await postForWrite(id);
  if (!likePostRow || hiddenFrom(likePostRow, userId)) return res.status(404).json({ error: 'Post not found' }); // B03-F13
  if (likePostRow.deleted) return res.status(410).json(postGone(likePostRow)); // #1 / #3
  if (await isBlockedBetween(userId, likePostRow.author_id)) {
    // N-R6-9 (Round 6): plain words; the code stays 'BLOCKED'.
    return res.status(403).json({ error: 'You can’t like this post.', code: 'BLOCKED' });
  }

  const { error } = await supabase
    .from('post_likes')
    .insert({ post_id: id, user_id: userId });

  if (error?.code === '23505') return res.json({ liked: true }); // already liked → no re-notify
  if (error) return res.status(500).json({ error: sanitizeError(error) });

  // SC-204: notify the post author of a NEW like (self-like already filtered).
  // F-32: one row per post, rewritten from the live count — see
  // syncLikeNotification for why ten of them used to pile up.
  syncLikeNotificationAsync(id, likePostRow.author_id, userId, true);
  return res.json({ liked: true });
}

export async function unlikePost(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;
  // #1: a deleted post's likes stay as they were.
  const unlikeTarget = await postForWrite(id);
  if (unlikeTarget?.deleted) return res.status(410).json(postGone(unlikeTarget));

  await supabase
    .from('post_likes')
    .delete()
    .eq('post_id', id)
    .eq('user_id', userId);

  // The notification outlived the like it was about. That is the whole of the
  // "0 likes, but a like notification exists" report.
  const { data: row } = await supabase
    .from('community_posts').select('author_id').eq('id', id).maybeSingle();
  syncLikeNotificationAsync(id, (row as { author_id?: string } | null)?.author_id, userId, false);

  return res.json({ liked: false });
}

// ─── COMMENTS ───────────────────────────────────────────────────────────────
export async function listComments(req: Request, res: Response) {
  const { id } = req.params;
  // #1: a deleted post's comments stay, but only an admin reads them.
  const threadPost = await postForWrite(id);
  // B03-F18: a post that doesn't exist was a 200 with no comments.
  // B03-F13: nor can anyone but its author read a scheduled post's thread.
  if (!threadPost || hiddenFrom(threadPost, req.userId)) return res.status(404).json({ error: 'Post not found' });
  if (threadPost.deleted && !(req.userId && (await isAdminUser(req.userId)))) {
    return res.status(410).json(postGone(threadPost));
  }

  // SC-77: hide comments authored by a soft-deleted account.
  // SC-81: hide comments authored by blocked-either-direction users (viewer via
  // optionalAuth).
  const lcp = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
  // SC-371: count: 'exact' so the header can show the REAL total rather than
  // the length of the page it happens to have loaded. The count honours the
  // same soft-delete and block filters as the rows, so the number and the list
  // can never disagree about who is visible.
  let cq = supabase
    .from('post_comments')
    .select(`
      *,
      author:users!author_id!inner(id, name, username, profile_picture_url, deleted_at)
    `, { count: 'exact' })
    .eq('post_id', id)
    // B2-a: a deleted author's comment stays, attributed to "Deleted User".
    // Removing it silently rewrote the thread it was part of — replies to it
    // were left answering nothing.

    .order('created_at', { ascending: true })
    .range(lcp.from, lcp.to);
  const blocked = await blockedUserIds(req.userId);
  const hideTest = await hideTestFor(req.userId);
  cq = excludeIds(cq, 'author_id', blocked);
  // B03 (V245, D3): comments by test accounts are hidden from real viewers.
  if (hideTest) cq = excludeTestEmbed(cq, 'author');
  // Hard-delete list #2: the header counts live comments only. The page itself
  // still holds a deleted comment's place (below), so paging uses `count`.
  let lq = supabase
    .from('post_comments')
    .select('id, author:users!author_id!inner(id)', { count: 'exact', head: true })
    .eq('post_id', id)
    .is('deleted_at', null);
  lq = excludeIds(lq, 'author_id', blocked);
  if (hideTest) lq = excludeTestEmbed(lq, 'author');
  const [{ data, error, count }, live] = await Promise.all([cq, lq]);

  if (error) return res.status(500).json({ error: sanitizeError(error) });
  // #2: a deleted comment keeps its place so its replies still answer something
  // — "This comment was deleted" to a normal user; an admin reads the text.
  const admin = !!req.userId && (await isAdminUser(req.userId));
  const rows = (data || []).map((c) =>
    (c as { deleted_at?: string | null }).deleted_at && !admin
      ? asDeletedPlaceholder(c as Record<string, unknown>)
      : c);
  const all = count ?? rows.length;
  const total = live.count ?? rows.filter((c) => !(c as { deleted?: boolean }).deleted).length;
  return res.json({
    data: rows,
    comments: rows,
    total,
    has_more: lcp.from + rows.length < all,
  });
}

export async function createComment(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;
  const { content, parent_id, mentions } = req.body;
  // SC-179: coerce a non-UUID key to null (client_key is uuid-typed) so a
  // malformed key can't 500 the comment insert — the comment still posts.
  const idempotency_key = normalizeClientKey(req.body?.idempotency_key);

  // B03-F8: a non-string content was a 500 at .trim().
  if (typeof content !== 'string' || content.trim().length === 0) {
    return res.status(400).json({ error: 'Content is required' });
  }
  if (content.length > LIMITS.postTextMax) {
    return res.status(400).json({ error: `Comment must be ${LIMITS.postTextMax} characters or fewer` });
  }
  // AUDIT-5: cap mentions array.
  if (tooManyItems(mentions, ARRAY_LIMITS.mentions)) {
    return res.status(400).json({ error: `Too many mentions (max ${ARRAY_LIMITS.mentions})` });
  }

  const detected = detectProfanity(content);
  if (detected.length > 0) {
    return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: detected });
  }

  // Block gate: a blocked user (either direction) can't comment on the post.
  const commentPostRow = await postForWrite(id);
  if (!commentPostRow || hiddenFrom(commentPostRow, userId)) return res.status(404).json({ error: 'Post not found' }); // B03-F13
  if (commentPostRow.deleted) return res.status(410).json(postGone(commentPostRow)); // #1 / #3
  if (await isBlockedBetween(userId, commentPostRow.author_id)) {
    // N-R6-9 (Round 6): plain words; the code stays 'BLOCKED'.
    return res.status(403).json({ error: 'You can’t comment on this post.', code: 'BLOCKED' });
  }
  // #2: no reply to a deleted comment.
  if (parent_id) {
    const parentRow = await commentForWrite(parent_id);
    if (!parentRow || parentRow.post_id !== id) return res.status(404).json({ error: 'Comment not found' });
    if (parentRow.deleted) return res.status(410).json(commentGone(parentRow));
    // E-146 (Round 6): a reply goes to the comment's author too (they are told
    // and see it), so a block with THEM stops it — as reacting to their comment does.
    if (await isBlockedBetween(userId, parentRow.author_id)) {
      return res.status(403).json({ error: 'You can’t reply to this comment.', code: 'BLOCKED' });
    }
  }

  // SC-130: idempotent comment. With a key → insert-first (unique index dedups a
  // retry → return the existing, not a 500). No key → a 2s backstop on
  // (post_id, author_id, content). Falls back if the client_key column isn't there yet.
  const commentSelect = `
      *,
      author:users!author_id(id, name, username, profile_picture_url)
    `;
  const basePayload: Record<string, any> = {
    post_id: id,
    author_id: userId,
    parent_id: parent_id || null,
    content: content.trim(),
    mentions: mentions || [],
  };
  const insertComment = async (withKey: boolean) =>
    supabase
      .from('post_comments')
      .insert(withKey ? { ...basePayload, client_key: idempotency_key } : basePayload)
      .select(commentSelect)
      .single();

  if (!idempotency_key) {
    // No-key backstop: identical comment on the same post within 2s = a retry.
    const { data: recent } = await supabase
      .from('post_comments')
      .select('id')
      .eq('post_id', id)
      .eq('author_id', userId)
      .eq('content', content.trim())
      .gt('created_at', new Date(Date.now() - 2000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (recent) {
      const { data: existing } = await supabase.from('post_comments').select(commentSelect).eq('id', recent.id).single();
      return res.status(200).json({ data: existing, comment: existing, alreadyPosted: true });
    }
  }

  let ins = await insertComment(!!idempotency_key);
  // Same-key retry → unique violation on uq_post_comments_author_client_key → return
  // the original comment. CHECK THIS FIRST: the 23505 message contains the substring
  // 'client_key' (the constraint name), so it must not be mistaken for a missing column.
  if (idempotency_key && (ins.error as { code?: string } | null)?.code === '23505') {
    const { data: existing } = await supabase
      .from('post_comments').select(commentSelect)
      .eq('author_id', userId).eq('client_key', idempotency_key).maybeSingle();
    return res.status(200).json({ data: existing, comment: existing, alreadyPosted: true });
  }
  // Pre-migration fallback: the client_key COLUMN isn't there yet (PostgREST schema-cache
  // miss, code PGRST204) — retry the insert without it.
  if (ins.error && (ins.error as { code?: string }).code === 'PGRST204') {
    ins = await insertComment(false);
  }
  if (ins.error) return res.status(500).json({ error: sanitizeError(ins.error) });

  // SC-204: notify the post author of the new comment (the alreadyPosted/dedup
  // paths above return 200 and never reach here, so a retry never re-notifies).
  const newCommentId = (ins.data as { id?: string } | null)?.id ?? '';
  notifyEngagement(commentPostRow.author_id, userId, {
    type: 'comment',
    title: 'New comment',
    body: (n) => `${n} commented on your post`,
    data: { post_id: id, comment_id: newCommentId, actor_id: userId },
  });
  // On a REPLY, also notify the PARENT comment's author — but only if they're not
  // the post author (already notified above) and not the replier (self-filtered).
  if (parent_id) {
    const { data: parent } = await supabase
      .from('post_comments').select('author_id').eq('id', parent_id).maybeSingle();
    if (parent?.author_id && parent.author_id !== commentPostRow.author_id) {
      notifyEngagement(parent.author_id, userId, {
        type: 'comment',
        title: 'New reply',
        body: (n) => `${n} replied to your comment`,
        data: { post_id: id, comment_id: newCommentId, actor_id: userId },
      });
    }
  }
  return res.status(201).json({ data: ins.data, comment: ins.data });
}

export async function deleteComment(req: Request, res: Response) {
  const userId = req.userId!;
  const { commentId } = req.params;

  // Hard-delete list #2: marked, not removed — the replies to it and the
  // reports against it stay; its notifications are hidden, not deleted.
  let deleted: boolean;
  try {
    deleted = await softDeleteComment(commentId, userId, { authorId: userId });
  } catch (err) {
    return res.status(500).json({ error: sanitizeError(err as { message?: string }) });
  }
  // SC-32: a 0-row delete (wrong owner, missing, or already deleted) must 404.
  if (!deleted) return res.status(404).json({ error: 'Comment not found or not yours' });
  return res.json({ success: true });
}

export async function reactToComment(req: Request, res: Response) {
  const userId = req.userId!;
  const { commentId } = req.params;
  const { emoji } = req.body;

  const validEmojis = ['❤️', '😂', '😮', '😢', '👏', '🔥'];
  if (!validEmojis.includes(emoji)) {
    return res.status(400).json({ error: 'Invalid emoji reaction' });
  }

  // Get current reactions
  const { data: comment } = await supabase
    .from('post_comments')
    .select('reactions, author_id, post_id, deleted_at, deleted_reason')
    .eq('id', commentId)
    .single();

  if (!comment) return res.status(404).json({ error: 'Comment not found' });
  if (comment.deleted_at) return res.status(410).json(commentGone(comment)); // #2 / #3
  // #1: the comments on a deleted post stay as they were.
  const reactPost = await postForWrite(comment.post_id as string);
  if (reactPost?.deleted) return res.status(410).json(postGone(reactPost));

  // SC-96: block gate — can't react to a blocked-either-direction user's comment.
  if (await isBlockedBetween(userId, comment.author_id)) {
    // N-R6-9 (Round 6): plain words; the code stays 'BLOCKED'.
    return res.status(403).json({ error: 'You can’t react to this comment.', code: 'BLOCKED' });
  }

  const reactions = (comment.reactions as Record<string, string[]>) || {};
  const users = reactions[emoji] || [];

  const added = !users.includes(userId);
  if (!added) {
    reactions[emoji] = users.filter((u: string) => u !== userId);
    if (reactions[emoji].length === 0) delete reactions[emoji];
  } else {
    reactions[emoji] = [...users, userId];
  }

  const { error } = await supabase
    .from('post_comments')
    .update({ reactions })
    .eq('id', commentId);

  if (error) return res.status(500).json({ error: sanitizeError(error) });

  // SC-204: notify the comment author only when a reaction is ADDED (a toggle-off
  // must not notify). Routes to the parent post.
  if (added) {
    notifyEngagement(comment.author_id, userId, {
      type: 'reaction',
      title: 'New reaction',
      body: (n) => `${n} reacted ${emoji} to your comment`,
      data: { post_id: comment.post_id, actor_id: userId },
    });
  }
  return res.json({ reactions });
}

// ─── REPORT ─────────────────────────────────────────────────────────────────
// N-R7-462: report check + insert run one at a time per (reporter, target).
const reportsInFlight = new Map<string, Promise<unknown>>();
function oneReportAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (reportsInFlight.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  reportsInFlight.set(key, run);
  run.finally(() => { if (reportsInFlight.get(key) === run) reportsInFlight.delete(key); }).catch(() => undefined);
  return run;
}

export async function reportContent(req: Request, res: Response) {
  const userId = req.userId!;
  // The app sends { target_type, target_id, reason }; older callers may send
  // { comment_id | post_id }. Normalize both onto the unified content_reports
  // shape that the admin moderation queue reads/resolves. (Previously this
  // wrote to comment_reports, which no admin code ever reads — so filed
  // reports never surfaced. Bridged here.)
  const { target_type, target_id, comment_id, post_id, user_id, message_id, reason } = req.body || {};

  if (!reason) return res.status(400).json({ error: 'Reason is required' });
  // B03-F8: the reason is stored as text — an object or an essay was accepted.
  if (typeof reason !== 'string' || !reason.trim()) return res.status(400).json({ error: 'Reason is required' });
  if (reason.length > 500) return res.status(400).json({ error: 'Keep the reason under 500 characters.' });

  // SC-209: 'message' is now reportable alongside post/comment/user.
  // 27 Sep 2026 (migration 108): so are wall posts and wall comments.
  // N-RWG2-9 (launch test plan, migration 158): and teams — an offensive team
  // name or logo had no way to reach a moderator.
  // Phase 5 store rules (12 Dec 2026): and a tournament — an offensive tournament name or description (Apple 1.2).
  let resolvedType: 'post' | 'comment' | 'user' | 'message' | 'profile_post' | 'profile_comment' | 'team' | 'tournament' | null = null;
  let resolvedId: string | null = null;
  if (target_type && target_id) {
    if (!['post', 'comment', 'user', 'message', 'profile_post', 'profile_comment', 'team', 'tournament'].includes(target_type)) {
      return res.status(400).json({ error: 'target_type must be post, comment, user, message, profile_post, profile_comment, team or tournament' });
    }
    // N-RWG2-9: an id the table can't hold was a 500 at the lookup.
    if ((target_type === 'team' || target_type === 'tournament') && !isUuid(target_id)) return res.status(404).json({ error: 'Reported content not found' });
    resolvedType = target_type;
    resolvedId = target_id;
  } else if (comment_id) {
    resolvedType = 'comment'; resolvedId = comment_id;
  } else if (post_id) {
    resolvedType = 'post'; resolvedId = post_id;
  } else if (message_id) {
    resolvedType = 'message'; resolvedId = message_id;
  } else if (user_id) {
    resolvedType = 'user'; resolvedId = user_id;
  }
  if (!resolvedType || !resolvedId) {
    return res.status(400).json({ error: 'A target (post_id, comment_id, message_id, or user_id) is required' });
  }

  // SC-208: verify the target EXISTS (no orphan reports) and get its owner so we
  // can reject self-reports. 'user' targets are their own owner.
  let exists = false;
  let ownerId: string | null = null;
  if (resolvedType === 'post') {
    const t = await postForWrite(resolvedId);
    if (t?.deleted) return res.status(410).json(postGone(t)); // #1 / #3: already gone
    // E-149 (Round 6): a scheduled post not yet out is "not found" to everyone
    // but its author here too (B03-F13) — a report confirmed it existed.
    exists = !!t && !hiddenFrom(t, userId); ownerId = t?.author_id ?? null;
  } else if (resolvedType === 'comment') {
    const { data: t } = await supabase.from('post_comments').select('author_id, post_id, deleted_at, deleted_reason').eq('id', resolvedId).maybeSingle();
    // #2: a deleted comment can't be reported (its existing reports stay).
    const crow = t as { deleted_at?: string | null; deleted_reason?: string | null } | null;
    if (crow?.deleted_at) return res.status(410).json(commentGone(crow));
    // #1: a comment on a deleted post is out of sight like the post.
    const cpost = (t as { post_id?: string } | null)?.post_id;
    const cpostRow = cpost ? await postForWrite(cpost) : null;
    if (cpostRow?.deleted) return res.status(410).json(postGone(cpostRow));
    // E-149: nor a comment under a scheduled post that isn't out yet.
    exists = !!t && !(cpostRow && hiddenFrom(cpostRow, userId)); ownerId = (t as { author_id?: string } | null)?.author_id ?? null;
  } else if (resolvedType === 'profile_post') {
    // A wall post: gone (deleted or removed) can't be reported; its reports stay.
    const t = await profilePostForWrite(resolvedId);
    if (t?.deleted) return res.status(410).json(postGone(t));
    exists = !!t; ownerId = t?.author_id ?? null;
  } else if (resolvedType === 'profile_comment') {
    const t = await profileCommentForWrite(resolvedId);
    if (t?.deleted) return res.status(410).json(commentGone(t));
    const wall = t ? await profilePostForWrite(t.post_id) : null;
    if (wall?.deleted) return res.status(410).json(postGone(wall));
    exists = !!t; ownerId = t?.author_id ?? null;
  } else if (resolvedType === 'message') {
    const { data: t } = await supabase.from('messages').select('sender_id, chat_id').eq('id', resolvedId).maybeSingle();
    // E-151 (Round 6): only someone who is or was in that chat saw the message,
    // so only they can report it — anyone holding an id put a private chat's
    // text in front of the moderators. A member who has left still can (the
    // row stays, 098), and a block never stops a report (SC-241 audit).
    const chatId = (t as { chat_id?: string } | null)?.chat_id;
    let wasInChat = false;
    if (chatId) {
      const { data: seat } = await supabase.from('chat_participants').select('id').eq('chat_id', chatId).eq('user_id', userId).limit(1);
      wasInChat = (seat ?? []).length > 0;
    }
    exists = !!t && wasInChat; ownerId = (t as { sender_id?: string } | null)?.sender_id ?? null;
  } else if (resolvedType === 'team') {
    // N-RWG2-9: a gone team (disbanded, or removed already) can't be reported;
    // a tournament entry's hidden team isn't a team anyone sees. Its captain
    // can't report their own team.
    const { data: t } = await supabase.from('teams').select('id, kind, deleted_at, deleted_reason').eq('id', resolvedId).maybeSingle();
    const team = t as { id: string; kind?: string | null; deleted_at?: string | null; deleted_reason?: string | null } | null;
    if (team?.deleted_at) return res.status(410).json(teamGone(team));
    exists = !!team && team.kind !== 'entry';
    if (exists && (await getTeamRole(resolvedId, userId)) === 'captain') ownerId = userId;
  } else if (resolvedType === 'tournament') {
    // Phase 5 store rules: the admin queue already shows a tournament row (migration 167 allows the type). Its
    // organisers (creator or co-organiser) can't report their own tournament.
    const { data: t } = await supabase.from('tournaments').select('id').eq('id', resolvedId).maybeSingle();
    exists = !!t;
    if (exists && (await isTournamentOrganiser(resolvedId, userId))) ownerId = userId;
  } else {
    const { data: t } = await supabase.from('users').select('id').eq('id', resolvedId).maybeSingle();
    exists = !!t; ownerId = (t as { id?: string } | null)?.id ?? null;
  }
  if (!exists) return res.status(404).json({ error: 'Reported content not found' });
  // SC-208: no self-report (a user reporting themselves, or their own content).
  if (ownerId && ownerId === userId) {
    return res.status(400).json({ error: 'You can’t report your own content.' });
  }

  // SC-208: dedup — same reporter + same target while their report is still OPEN
  // = one report (no duplicate rows in the moderation queue); return it instead.
  // Decided 29 Sep 2026: once that report has been handled (dismissed, removed,
  // restored), a fresh report opens a new row — a restored post can be flagged
  // again. It used to match handled reports too, so a re-report never reached
  // the queue.
  // N-R7-462 (RW-D3-212): two reports by the same person on the same target
  // arriving together (a double tap, 1 ms apart) both passed the open-report
  // check before either row existed → two OPEN rows. The check and the insert
  // now run one at a time per (reporter, target), so the second sees the first.
  const out = await oneReportAtATime(`${userId}|${resolvedType}|${resolvedId}`, async () => {
    const { data: existingReport } = await supabase
      .from('content_reports')
      .select('*')
      .eq('reporter_id', userId)
      .eq('target_type', resolvedType)
      .eq('target_id', resolvedId)
      .eq('resolved', false)
      .limit(1)
      .maybeSingle();
    if (existingReport) return { status: 200, body: { data: existingReport, alreadyReported: true } };

    const { data, error } = await supabase
      .from('content_reports')
      .insert({
        target_type: resolvedType,
        target_id: resolvedId,
        reporter_id: userId,
        reason,
      })
      .select()
      .single();

    if (error) return { status: 500, body: { error: sanitizeError(error) } };
    return { status: 201, body: { data } };
  });
  return res.status(out.status).json(out.body);
}

// ─── MY POST COUNT THIS MONTH ───────────────────────────────────────────────
export async function getMyPostCount(req: Request, res: Response) {
  const userId = req.userId!;

  // SC-90: IST calendar month (was server-local/UTC) — mirrors create_post_capped.
  const startOfMonth = istMonthStartIso();

  // SC-357: count BOTH post types. SC-356 made the 5/month cap combined inside
  // create_post_capped, but this display still counted community posts only — so
  // the composer could promise "2 posts remaining" and the server would then
  // reject the next one. The number the user reads must be the number enforced.
  const [{ count: communityCount }, { count: profileCount }] = await Promise.all([
    supabase.from('community_posts').select('id', { count: 'exact', head: true })
      .eq('author_id', userId).gte('created_at', startOfMonth).is('deleted_at', null), // #1
    supabase.from('profile_posts').select('id', { count: 'exact', head: true })
      .eq('author_id', userId).gte('created_at', startOfMonth).is('deleted_at', null), // #4
  ]);

  /**
   * SC-434 · there is no limit any more, so it does not report one.
   *
   * This answered `{ count, limit: 5, remaining }` — and kept answering it after
   * migration 090 removed the cap, so a caller asking "how many posts do I have
   * left" was told `remaining: 0` while the server happily accepted the ninth.
   * Found on prod during the live verification.
   *
   * `limit` and `remaining` are kept as keys, explicitly null, rather than
   * dropped: an older app build still reads them, and a MISSING key would read as
   * `undefined` and could render "undefined posts remaining". Null is the honest
   * answer to "what is the limit" and renders as nothing.
   */
  const used = (communityCount ?? 0) + (profileCount ?? 0);
  return res.json({ count: used, limit: null, remaining: null });
}

// ─── CHECK IF USER LIKED ────────────────────────────────────────────────────
export async function checkLiked(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;

  const { data } = await supabase
    .from('post_likes')
    .select('id')
    .eq('post_id', id)
    .eq('user_id', userId)
    .maybeSingle();

  return res.json({ liked: !!data });
}

// ─── MENTION SEARCH ─────────────────────────────────────────────────────────
export async function searchMentions(req: Request, res: Response) {
  const { q } = req.query;
  // SC-104: `q` is interpolated into a PostgREST `.or()` filter, so raw commas,
  // parens or wildcards in the input let a caller break out of the ilike pattern
  // (filter injection). Strip PostgREST filter metacharacters + wildcards and
  // cap the length before use; if nothing usable remains, return an empty list.
  const safe = String(q ?? '').replace(/[,()%*\\]/g, '').trim().slice(0, 50);
  if (!safe) return res.json({ data: [], candidates: [] });

  // SC-104: also exclude soft-deleted users (SC-77) and block-filter either
  // direction (SC-82) so the mention picker never surfaces deleted or blocking
  // users — mirrors the players `search` path.
  const blocked = await blockedUserIds(req.userId);
  let mentionQ = excludeDeleted(supabase
    .from('users')
    .select('id, name, username, profile_picture_url, discoverability, tag_privacy')
    .or(`username.ilike.%${safe}%,name.ilike.%${safe}%`));
  if (await hideTestFor(req.userId)) mentionQ = excludeTest(mentionQ); // B03 (V245, D3)
  // Audit #29: read more than shown, then honour "who can find you" and "who can
  // tag you" (nobody → never; followers → only to people who follow them).
  // N-R7-439 (SIDE-A12-1): the 50 rows above come back in no order, so typing a
  // full handle ('@p3b14_u1') could list five longer look-alikes and never the
  // person themselves. Read the exact handle on its own (`_` is a LIKE wildcard,
  // so it is escaped) and rank: exact handle, handle starts with, name starts
  // with, then the rest.
  const handle = safe.replace(/^@/, '');
  let exactQ = excludeDeleted(supabase
    .from('users')
    .select('id, name, username, profile_picture_url, discoverability, tag_privacy')
    .ilike('username', handle.replace(/_/g, '\\_')));
  if (await hideTestFor(req.userId)) exactQ = excludeTest(exactQ);
  const [{ data: raw, error }, { data: exactRaw }] = await Promise.all([
    excludeIds(mentionQ, 'id', blocked).limit(50),
    handle ? excludeIds(exactQ, 'id', blocked).limit(5) : Promise.resolve({ data: [] as unknown[] }),
  ]);

  if (error) return res.status(500).json({ error: sanitizeError(error) });
  type Cand = { id: string; name: string; username: string; profile_picture_url: string | null; discoverability?: string | null; tag_privacy?: string | null };
  const lower = handle.toLowerCase();
  const rank = (u: Cand) => {
    const un = (u.username ?? '').toLowerCase();
    const nm = (u.name ?? '').toLowerCase();
    return un === lower ? 0 : un.startsWith(lower) ? 1 : nm.startsWith(lower) ? 2 : 3;
  };
  const seenIds = new Set<string>();
  const rows = ([...((exactRaw ?? []) as Cand[]), ...((raw ?? []) as Cand[])])
    .filter((u) => !seenIds.has(u.id) && !!seenIds.add(u.id))
    .map((u, i) => ({ u, i }))
    .sort((a, b) => rank(a.u) - rank(b.u) || a.i - b.i)
    .map(({ u }) => u);
  const restricted = rows.filter((u) => u.id !== req.userId && (u.discoverability === 'followers' || u.tag_privacy === 'followers')).map((u) => u.id);
  const iFollow = new Set<string>();
  if (restricted.length && req.userId) {
    const { data: fr } = await supabase.from('follow_relationships').select('following_id').eq('follower_id', req.userId).in('following_id', restricted);
    for (const f of (fr ?? []) as Array<{ following_id: string }>) iFollow.add(f.following_id);
  }
  const allowed = (setting: string | null | undefined, id: string) => {
    const v = setting ?? 'everyone';
    return v === 'everyone' || (v === 'followers' && iFollow.has(id));
  };
  // Phase 5 security S-9: PD-5 (A-5) — an under-18 account waiting for approval isn't findable here either.
  const limited = await limitedAmong(rows.filter((u) => u.id !== req.userId).map((u) => u.id));
  const data = rows
    .filter((u) => u.id === req.userId || (allowed(u.discoverability, u.id) && allowed(u.tag_privacy, u.id) && !limited.has(u.id)))
    .slice(0, 10)
    .map(({ discoverability: _d, tag_privacy: _t, ...u }) => u);
  // Frontend uses { id, name, username, avatar_url } shape; map name → name
  const candidates = (data || []).map((u: any) => ({
    id: u.id,
    name: u.name,
    username: u.username,
    avatar_url: u.profile_picture_url,
  }));
  return res.json({ data: data || [], candidates });
}

// ─── VOTE ON POLL ───────────────────────────────────────────────────────────
export async function votePoll(req: Request, res: Response) {
  const userId = req.userId!;
  const { id } = req.params;
  // SC-347: accept an ARRAY of picks (multi-choice) OR the legacy single option_id.
  // The array is the voter's ENTIRE selection — empty clears their vote.
  const { option_id, option_ids } = req.body as { option_id?: string; option_ids?: string[] };
  let picks: string[];
  if (Array.isArray(option_ids)) {
    picks = option_ids.filter((x) => typeof x === 'string');
  } else if (typeof option_id === 'string') {
    picks = [option_id];
  } else {
    return res.status(400).json({ error: 'option_id or option_ids is required' });
  }

  // 1. Fetch post; verify it's a poll
  const { data: post, error: fetchErr } = await supabase
    .from('community_posts')
    .select('id, poll_options, post_type, is_closed, author_id, allow_multiple, deleted_at, deleted_reason')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) return res.status(500).json({ error: sanitizeError(fetchErr) });
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (isDeletedPost(post)) return res.status(410).json(postGone(post)); // #1 / #3
  // SC-96: block gate — can't vote on a blocked-either-direction user's poll.
  if (await isBlockedBetween(userId, post.author_id)) {
    // N-R6-9 (Round 6): plain words; the code stays 'BLOCKED'.
    return res.status(403).json({ error: 'You can’t vote in this poll.', code: 'BLOCKED' });
  }
  if (!post.poll_options) return res.status(400).json({ error: 'Not a poll post' });
  // SC-43: a closed poll is final — no more votes.
  if (post.is_closed) return res.status(409).json({ error: 'This poll is closed' });

  const allowMultiple = !!post.allow_multiple;
  // SC-347: a single-choice poll rejects more than one pick.
  if (!allowMultiple && picks.length > 1) {
    return res.status(400).json({ error: 'This poll allows a single choice.', code: 'SINGLE_CHOICE_ONE' });
  }

  const options = post.poll_options as Array<{ id: string; text: string; vote_count: number }>;
  const optionIds = new Set(options.map((o) => o.id));
  const dedup = Array.from(new Set(picks)); // de-dupe rapid double-taps of the same option
  if (dedup.some((oid) => !optionIds.has(oid))) {
    return res.status(400).json({ error: 'Invalid option_id' });
  }

  // 2. SC-347/SC-61: replace this voter's whole selection AND recompute the
  // denormalized poll_options[].vote_count + poll_voter_count atomically under a
  // row lock (apply_poll_vote_set, migration 073). Single vs multi is already
  // enforced above; the RPC just applies the set the caller sends.
  const { data: updated, error: voteErr } = await supabase
    .rpc('apply_poll_vote_set', {
      p_post_id: id,
      p_user_id: userId,
      p_option_ids: dedup,
    })
    .single();

  if (voteErr) return res.status(500).json({ error: sanitizeError(voteErr) });

  return res.json({
    post: {
      ...(updated as object),
      my_vote_option_ids: dedup,
      my_vote_option_id: dedup[0] ?? null, // legacy single field
    },
  });
}
