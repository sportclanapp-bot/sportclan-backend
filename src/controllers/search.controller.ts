import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { limitedAmong } from '../utils/parentalConsent'; // PD-5
import { deletedMemberCounts, liveCount } from '../utils/teamMemberCount';
import { clientHas } from '../utils/tournamentEvents';
import { excludeDeleted, excludeDeletedEmbed } from '../utils/activeUser';
import { blockedUserIds, excludeIds } from '../utils/blocks';
import { escapeLike, orIlikeContains } from '../utils/likeSearch'; // SC-237
import { hideTestFor, excludeTest, excludeTestEmbed } from '../utils/testContent'; // B03

/** B03 (V245, D3): drop test rows from a search for a real viewer. */
const noTest = <Q>(q: Q, hide: boolean): Q => (hide ? excludeTest(q) : q);
import { parsePagination, Pagination } from '../utils/pagination'; // SC-303
import { OFFICIATING_TYPES } from '../constants/accountTypes';
import { resolveSportId } from '../utils/sportId';

// ─── UNIFIED SEARCH ─────────────────────────────────────────────────────────
export async function search(req: Request, res: Response) {
  const { q, tab, sport_id } = req.query;
  // SC-303: real offset pagination — every branch was `.limit()` with no offset,
  // so results past the first page (players/teams/tournaments/posts easily exceed
  // it) were unreachable. `has_more` (length-based) drives the FE's onEndReached.
  const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });

  // B02-F3: a repeated ?q= arrives as an array (a 500 at .trim()), and a
  // sport_id that is neither a uuid nor a known slug was a 500 at the uuid column.
  for (const [name, v] of [['q', q], ['tab', tab], ['sport_id', sport_id]] as const) {
    if (v !== undefined && typeof v !== 'string') return res.status(400).json({ error: `${name} must be given once` });
  }
  if (!q || (q as string).trim().length === 0) {
    return res.json({ data: [], has_more: false });
  }
  const sportId = sport_id ? await resolveSportId(sport_id as string) : undefined;
  if (sport_id && !sportId) return res.status(400).json({ error: 'Unknown sport' });

  // V014 (visual review): people type handles the way the app shows them —
  // "@qadev_b" — and got nothing back, while "qadev_b" found the user. A
  // leading @ is not part of any name or username, so it is dropped.
  const query = (q as string).trim().replace(/^@+/, '').trim();
  if (query.length === 0) return res.json({ data: [], has_more: false });
  const activeTab = (tab as string) || 'players';
  const callerId = req.userId;
  const hide = await hideTestFor(callerId); // B03

  switch (activeTab) {
    case 'players':
      return searchPlayers(res, query, sportId, p, callerId, hide);
    case 'teams':
      return searchTeams(res, query, sportId, p, hide);
    case 'tournaments':
      return searchTournaments(res, query, sportId, p, hide, clientHas(req, 'events'));
    case 'umpires':
      return searchUmpires(res, query, sportId, p, callerId, hide);
    case 'coaches':
      return searchByAccountType(res, query, 'coach', p, callerId, hide);
    case 'posts':
      return searchPosts(res, query, sportId, p, callerId, hide);
    case 'businesses':
      return searchBusinesses(res, query, p, callerId, hide);
    case 'associations':
      return searchByAccountType(res, query, 'association', p, callerId, hide);
    case 'clubs':
      return searchByAccountType(res, query, 'club', p, callerId, hide);
    case 'leagues':
      return searchByAccountType(res, query, 'leagues', p, callerId, hide);
    case 'other':
      return searchByAccountType(res, query, 'other', p, callerId, hide);
    default:
      return res.status(400).json({ error: 'Invalid tab' });
  }
}

async function searchPlayers(res: Response, q: string, sportId: string | undefined, p: Pagination, callerId?: string, hide = false) {
  const blocked = await blockedUserIds(callerId); // SC-82
  // SC-238: apply the sport filter (was accepted but ignored). Filter DB-side via
  // an INNER join on user_sports (scalable — no .in()-at-scale pre-fetch, which
  // caps at 1000 rows and overflows the URL). The `!inner` join drops users who
  // don't have the sport; the .eq restricts the join to that sport.
  const sel = `
      id, name, username, profile_picture_url, discoverability,
      city:cities!city_id(id, name),
      sports:user_sports${sportId ? '!inner' : ''}(sport_id, sport:sports(id, name, emoji))
    `;
  let base = supabase
    .from('users')
    .select(sel)
    // SC-237: injection-safe OR-of-ilike (double-quoted value → commas/parens are
    // literal, LIKE metachars escaped → literal % / _ matching).
    .or(orIlikeContains(['username', 'name'], q));
  if (sportId) base = base.eq('sports.sport_id', sportId);
  const { data, error } = await excludeIds(excludeDeleted(noTest(base, hide)), 'id', blocked) // SC-77 deleted + SC-82 blocked + B03 test
    // SC-434: a "Premium first" order used to sit here, selling boosted ranking.
    // Search results are now ordered by name alone — what somebody paid is not a
    // reason to find them sooner.
    .order('name', { ascending: true })
    .order('id', { ascending: true }) // SC-303: unique tiebreaker → stable offset paging (no overlap/gaps)
    .range(p.from, p.to);

  if (error) return res.status(500).json({ error: error.message });
  // The dynamic select() string loses supabase's row-type inference, so cast to
  // the shape applyDiscoverability expects (id + optional discoverability).
  const rows = (data || []) as unknown as Array<{ id: string; discoverability?: string }>;
  // has_more from the RAW page (a full page ⇒ maybe more); the discoverability
  // post-filter may return fewer, but more raw rows can still remain to scan.
  return res.json({ data: await applyDiscoverability(rows, callerId), has_more: rows.length === p.limit });
}

// SC-A1 — respect the "who can find me" setting on the people-directory
// surfaces (Players / Discover). 'nobody' is hidden; 'followers' shows only to
// the caller's own followers. Strips the field from the response.
async function applyDiscoverability<T extends { id: string; discoverability?: string }>(
  rows: T[],
  callerId?: string,
): Promise<Omit<T, 'discoverability'>[]> {
  const restricted = rows.filter((r) => r.discoverability === 'followers').map((r) => r.id);
  let followed = new Set<string>();
  if (callerId && restricted.length > 0) {
    const { data } = await supabase
      .from('follow_relationships')
      .select('following_id')
      .eq('follower_id', callerId)
      .in('following_id', restricted);
    followed = new Set((data || []).map((f) => f.following_id));
  }
  // PD-5 (A-5): an under-18 account waiting for a parent's approval can't be found by others.
  const limited = await limitedAmong(rows.map((r) => r.id).filter((id) => id !== callerId));
  return rows
    .filter((r) => {
      const d = r.discoverability ?? 'everyone';
      if (r.id === callerId) return true; // always find yourself
      if (limited.has(r.id)) return false;
      if (d === 'nobody') return false;
      if (d === 'followers') return followed.has(r.id);
      return true;
    })
    .map(({ discoverability, ...rest }) => rest);
}

async function searchTeams(res: Response, q: string, sportId: string | undefined, p: Pagination, hide = false) {
  let query = supabase
    .from('teams')
    .select(`
      id, name, short_name, logo_url, sport_id,
      sport:sports!sport_id(id, name, emoji),
      city:cities!city_id(id, name),
      members:team_members(count)
    `)
    .ilike('name', `%${escapeLike(q)}%`)
    .is('deleted_at', null) // hard-delete list #6: a disbanded team is not found
    .eq('kind', 'club') // badminton gap 2: nor a singles / doubles entry's hidden team
    // N-R4-2 (launch test plan): a private team was found by name, and its page refuses anyone
    // outside it (SC-107) — as in Discover (N-RWG1-14), search finds public teams; a member finds
    // their private team under "My teams".
    .eq('is_public', true)
    .is('closed_at', null) // Q39: a closed team is not found
    .order('id', { ascending: true }) // SC-303: unique tiebreaker → stable offset paging (no overlap/gaps)
    .range(p.from, p.to);

  if (sportId) query = query.eq('sport_id', sportId);
  const { data, error } = await noTest(query, hide);
  if (error) return res.status(500).json({ error: error.message });
  // B05 (V027): the roster size, so same-named teams can be told apart.
  // N-R7-S147: a deleted account is not counted.
  const gone = await deletedMemberCounts((data || []).map((t: any) => t.id));
  const rows = (data || []).map(({ members, ...t }: any) => ({
    ...t,
    member_count: Array.isArray(members) ? liveCount(members[0]?.count, t.id, gone) : null,
  }));
  return res.json({ data: rows, has_more: rows.length === p.limit });
}

async function searchTournaments(res: Response, q: string, sportId: string | undefined, p: Pagination, hide = false, grouped = false) {
  let query = supabase
    .from('tournaments')
    .select(`
      id, name, banner_url, sport_id, status, start_date, end_date,
      sport:sports!sport_id(id, name, emoji),
      city:cities!city_id(id, name)
    `)
    .ilike('name', `%${escapeLike(q)}%`)
    .order('start_date', { ascending: false })
    .order('id', { ascending: true }) // SC-303: unique tiebreaker → stable offset paging (no overlap/gaps)
    .range(p.from, p.to);

  if (sportId) query = query.eq('sport_id', sportId);
  // Badminton gap 1: a tournament made of events is found once by an app that
  // knows events; older apps find each event, never the parent.
  query = grouped ? query.is('parent_id', null) : query.eq('is_parent', false);
  const { data, error } = await noTest(query, hide);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ data: data || [], has_more: (data || []).length === p.limit });
}

async function searchUmpires(res: Response, q: string, sportId: string | undefined, p: Pagination, callerId?: string, hide = false) {
  // SC-434: every umpire, not only the ones who had paid.
  return searchByAccountTypes(res, q, [...OFFICIATING_TYPES], p, callerId, hide, { orderByName: false });
}

async function searchPosts(res: Response, q: string, sportId: string | undefined, p: Pagination, callerId?: string, hide = false) {
  let query = supabase
    .from('community_posts')
    .select(`
      id, content, created_at, likes_count, comments_count, scheduled_at, author_id,
      author:users!author_id!inner(id, name, username, profile_picture_url, deleted_at),
      sport:sports!sport_id(id, name, emoji)
    `)
    .ilike('content', `%${escapeLike(q)}%`)
    .is('deleted_at', null) // hard-delete list #1: a deleted post is not found
    .order('created_at', { ascending: false })
    .order('id', { ascending: true }) // SC-303: unique tiebreaker → stable offset paging (no overlap/gaps)
    .range(p.from, p.to);
  // B2-a: no deleted-author filter here either — searching for a phrase and not
  // finding the post that contains it, because its author left, is the same bug
  // as the feed's. The PERSON tabs below still exclude deleted accounts.
  query = excludeIds(query, 'author_id', await blockedUserIds(callerId)); // SC-81
  // B03: a test post, or any post by a test account, is hidden from real viewers.
  if (hide) query = excludeTestEmbed(excludeTest(query), 'author');

  if (sportId) query = query.eq('sport_id', sportId);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  // SC-218: search hit content directly — filter out not-yet-published scheduled
  // posts (visible only to their author), mirroring the feed/getPost embargo.
  const now = Date.now();
  const visible = (data || []).filter((p2: any) =>
    !p2.scheduled_at || new Date(p2.scheduled_at).getTime() <= now || p2.author_id === callerId,
  );
  return res.json({ data: visible, has_more: (data || []).length === p.limit });
}

async function searchBusinesses(res: Response, q: string, p: Pagination, callerId?: string, hide = false) {
  return searchByAccountTypes(res, q, ['business'], p, callerId, hide, { orderByName: false });
}

// Generic account-type search — Coaches, Associations, Leagues, Other.
// Uses the user_account_types join table (like the umpire/business paths) so a
// SECONDARY role surfaces too, instead of the legacy singular users.account_type
// column that only ever matched a user's primary type (SC-27). Search is
// intentionally NOT premium-gated — every pro is discoverable here; premium
// only gates the richer Services directory. Premium just ranks first.
async function searchByAccountType(res: Response, q: string, accountType: string, p: Pagination, callerId?: string, hide = false) {
  return searchByAccountTypes(res, q, [accountType], p, callerId, hide, { orderByName: true });
}

/**
 * B02-F1: the account type is filtered IN the query (an inner join on
 * user_account_types) before the page is cut. It used to page through every
 * user by name and filter the page in JS — so page 1 of Clubs for "an" was
 * empty and the first club sat on page 29, while the app said "No matches".
 */
/**
 * E64-026: the cities whose name is exactly this search (any case, spaces trimmed) — "Pune", "pune ".
 * Exact, not "contains": typing "an" must not pull in every Bangalore and Ahmednagar umpire.
 */
export async function cityIdsNamed(q: string): Promise<string[]> {
  const name = q.trim();
  if (name.length < 2) return [];
  const { data, error } = await supabase.from('cities').select('id').ilike('name', escapeLike(name));
  if (error) return [];
  return ((data ?? []) as Array<{ id: string }>).map((c) => c.id).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
}

async function searchByAccountTypes(
  res: Response, q: string, types: string[], p: Pagination, callerId: string | undefined, hide: boolean,
  opts: { orderByName: boolean },
) {
  const [blocked, cityIds] = await Promise.all([blockedUserIds(callerId), cityIdsNamed(q)]); // SC-82
  // E64-026 (E2E cricket 64): "Pune" on the Umpires tab found nobody though all 7 umpires live in Pune —
  // these tabs matched name and username only. A search that IS a city's name also finds that city's people.
  const nameOrCity = orIlikeContains(['username', 'name'], q) + (cityIds.length ? `,city_id.in.(${cityIds.join(',')})` : '');
  let query = supabase
    .from('users')
    .select('id, name, username, profile_picture_url, bio, discoverability, city:cities!city_id(id, name), acct:user_account_types!inner(account_type)')
    .or(nameOrCity);
  query = types.length === 1 ? query.eq('acct.account_type', types[0]) : query.in('acct.account_type', types);
  if (opts.orderByName) query = query.order('name', { ascending: true });
  const { data: users, error } = await excludeIds(noTest(excludeDeleted(query // SC-77 deleted + SC-82 blocked + B03 test
    .order('id', { ascending: true }) // SC-303: unique tiebreaker → stable offset paging
    .range(p.from, p.to)), hide), 'id', blocked);
  if (error) return res.status(500).json({ error: error.message });
  const rows = (users || []).map(({ acct, ...u }: any) => u) as Array<{ id: string; discoverability?: string }>;
  // E-002 (Round 6): "Who can find you" holds on every people tab, not just
  // Players — a coach or umpire set to "No one" was still found by name here.
  // has_more stays on the raw page, as on Players (a filtered page may be short).
  return res.json({ data: await applyDiscoverability(rows, callerId), has_more: rows.length === p.limit });
}

// (searchClubs removed — clubs now route through searchByAccountType('club'),
//  the same user_account_types join path as associations/coaches. The old
//  teams-table proxy returned team-shaped rows, which broke the FE (club result
//  → UserProfile got a team id → blank profile).
