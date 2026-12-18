import { selectAll, pagedRead } from '../utils/selectAll';
import { hideTestFor, testUserIdSet } from '../utils/testContent';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { deletedIdSet, suspendedIdSet } from '../utils/activeUser';
import { blockedUserIds } from '../utils/blocks';
import { resolveSportId } from '../utils/sportId';
import { isSportInactive } from '../utils/sports';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination';
import { sanitizeError } from '../utils/response';
import { istMonthStartIso } from '../utils/appTime';

// GET /leaderboard
// Query:
//   sport_id   (required) — UUID or slug ('cricket'); unknown → 400 (SC-6).
//   scope      = 'global' (default) | 'city'
//   period     = 'alltime' (default) | 'monthly' — monthly only counts matches
//                in the current calendar month.
//   limit      — page size (1-50, default 20)
//   offset     — rows to skip (default 0)
//
// For 'alltime' we rank pre-aggregated ELO from user_sport_profiles ENTIRELY in
// the database (order + range), so we only ever pull the requested page — then
// fetch display names for JUST that page. Previously this fetched every ranked
// profile and did `.in('id', <all user_ids>)`; at scale (130k profiles) that
// `.in()` blew past PostgREST's limits, returned no users, and every row fell
// back to name "Player" / null username (SC-4/SC-10).

const USER_FIELDS = 'id, name, username, profile_picture_url, city_id';

type Row = { user_id: string; rating: number; matches_played: number; wins: number };

async function fetchUserMap(ids: string[]): Promise<Map<string, any>> {
  const map = new Map<string, any>();
  if (ids.length === 0) return map;
  // SC-78: never surface a soft-deleted account's name/photo.
  const { data } = await supabase.from('users').select(USER_FIELDS).in('id', ids).is('deleted_at', null);
  for (const u of data || []) map.set(u.id, u);
  return map;
}

function toEntry(p: Row, rank: number, u: any) {
  return {
    rank,
    user_id: p.user_id,
    name: u?.name ?? 'Player',
    username: u?.username ?? null,
    profile_picture_url: u?.profile_picture_url ?? null,
    city_id: u?.city_id ?? null,
    rating: p.rating,
    matches_played: p.matches_played,
    wins: p.wins,
  };
}

// Stable competition tie-break: rating desc, then matches_played desc, then
// wins desc, then user_id asc (SC-5; D21 put matches played first — the tie
// break a player can see and understand). Used for the in-JS monthly path and
// mirrored by the .order() chain on the DB alltime path.
function compareRows(a: Row, b: Row): number {
  return (
    b.rating - a.rating ||
    b.matches_played - a.matches_played ||
    b.wins - a.wins ||
    (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0)
  );
}

export async function getLeaderboard(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const scope = ((req.query.scope as string) || 'global').toLowerCase();
    const period = ((req.query.period as string) || 'alltime').toLowerCase();
    const genderCategory = (req.query.gender_category as string | undefined) || null;

    const rawSport = req.query.sport_id as string | undefined;
    if (!rawSport) return res.status(400).json({ error: 'sport_id is required' });
    // B02-F3: a repeated ?sport_id= is an array — a 500 inside resolveSportId.
    if (typeof rawSport !== 'string') return res.status(400).json({ error: 'sport_id must be given once' });
    // Resolve UUID-or-slug up front; an unknown sport is a client error (400),
    // not a Postgres "invalid uuid" 500 (SC-6).
    const sportId = await resolveSportId(rawSport);
    if (!sportId) return res.status(400).json({ error: 'Unknown sport_id' });
    // SC-335: no leaderboard for an out-of-scope sport (kabaddi/athletics).
    if (await isSportInactive(sportId)) return res.status(404).json({ error: 'Sport not available' });

    const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 20, maxLimit: 50 });

    // City scope: restrict to the requester's city by first resolving the set of
    // user_ids in that city, then filtering profiles by membership. Bounded by
    // one city's population — never the whole user base.
    let cityUserIds: string[] | null = null;
    // B03 (V245, D3): test accounts are not ranked for a real viewer. Filtered
    // in the query (not after it), so the page, the total and every rank
    // number agree — dropping rows afterwards would leave gaps in the ranks.
    const hideTest = await hideTestFor(userId);
    // N-RWG1-13 (launch test plan): someone the viewer blocked (or who blocked
    // them) was still ranked here, and their row opened 'This player doesn't
    // exist'. Their row is left out of the page — everyone else keeps their real
    // rank (as a deleted account's row is dropped, SC-78), as search does (SC-82).
    const blocked = await blockedUserIds(userId);
    // N-R7-S107: the user is always joined, so a soft-deleted account leaves the ALL-TIME
    // ranking in the query (as the monthly one drops it before numbering): no gap in the ranks,
    // a full page, and a total that counts only the players shown.
    // Q19 + Q46: a suspended account is not ranked either, until the suspension is lifted.
    const TU = ', tu:users!user_id!inner(is_test_seed, deleted_at, suspended_at)';
    // A plain `string` (not a literal) so the typed select parser doesn't try to read TU.
    const withTU = (cols: string): string => cols + TU;
    if (scope === 'city') {
      const { data: me } = await supabase.from('users').select('city_id').eq('id', userId).maybeSingle();
      const myCityId = me?.city_id ?? null;
      // F060 (launch test plan): no city set — say so (needs_city), so the app can
      // ask for one instead of "No ranked players yet".
      if (!myCityId) return res.json({ leaderboard: [], me: null, needs_city: true, ...pageMeta(0, p) });
      const { data: cityUsers } = await pagedRead(() => supabase.from('users').select('id').eq('city_id', myCityId));
      cityUserIds = (cityUsers || []).map((u: any) => u.id);
      if (cityUserIds.length === 0) return res.json({ leaderboard: [], me: null, ...pageMeta(0, p) });
    }

    // ---- MONTHLY: players with a rated match this month, ranked by their
    // rating after this month's latest change (kept in JS; the rating_history
    // month window is small relative to all-time profiles). B02-F7: it said
    // "delta", and took whichever row came back last as the rating. ----
    if (period === 'monthly') {
      const now = new Date();
      // SC-91: IST calendar month (was server-local/UTC).
      const startOfMonth = istMonthStartIso(now);
      // Oct 2026 sweep: one read stopped at 1000 rating changes (PostgREST's
      // cap), so a busy month's ranking and total stopped there. Every page.
      let deltas: Array<{ user_id: string; delta: number | null; new_rating: number | null }>;
      try {
        deltas = await selectAll((from, to) => supabase
          .from('rating_history')
          // SC-424: rating_history rows are kept when a match is voided (voiding is
          // not a delete, and unvoid has to be able to put the rating back), so the
          // exclusion has to happen on read — here, via the match row.
          .select('id, user_id, delta, new_rating, match:matches!inner(id, voided_at)')
          .eq('sport_id', sportId)
          .is('match.voided_at', null)
          .gte('created_at', startOfMonth)
          // B02-F7: oldest first, so the last row a player gets is their latest rating.
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to));
      } catch (dErr) {
        return res.status(500).json({ error: (dErr as { message?: string }).message ?? 'Internal server error' });
      }

      const agg = new Map<string, Row>();
      for (const row of deltas || []) {
        const existing = agg.get(row.user_id) ?? { user_id: row.user_id, rating: row.new_rating ?? 0, matches_played: 0, wins: 0 };
        existing.rating = row.new_rating ?? existing.rating;
        existing.matches_played += 1;
        agg.set(row.user_id, existing);
      }
      let ranked = Array.from(agg.values());
      if (cityUserIds) {
        const set = new Set(cityUserIds);
        ranked = ranked.filter((r) => set.has(r.user_id));
      }
      // SC-78: drop soft-deleted accounts from the ranking entirely.
      const delMonthly = await deletedIdSet(ranked.map((r) => r.user_id));
      if (delMonthly.size > 0) ranked = ranked.filter((r) => !delMonthly.has(r.user_id));
      // Q19 + Q46: suspended accounts too, before the ranks are numbered.
      const susMonthly = await suspendedIdSet(ranked.map((r) => r.user_id));
      if (susMonthly.size > 0) ranked = ranked.filter((r) => !susMonthly.has(r.user_id));
      // B03: the monthly ranking is built here in JS, so test ids drop out here
      // too — before the ranks are numbered.
      if (hideTest) {
        const testMonthly = await testUserIdSet(ranked.map((r) => r.user_id));
        if (testMonthly.size > 0) ranked = ranked.filter((r) => !testMonthly.has(r.user_id));
      }
      ranked.sort(compareRows);
      // SC-132: competition rank (ties share) over the full sorted array; the page
      // slice and `me` both read it, so list + me agree at ties. Order unchanged.
      const compRank: number[] = [];
      for (let i = 0; i < ranked.length; i++) {
        compRank[i] = i > 0 && ranked[i].rating === ranked[i - 1].rating ? compRank[i - 1] : i + 1;
      }

      const total = ranked.length;
      const pageRows = ranked.slice(p.offset, p.offset + p.limit);
      const userMap = await fetchUserMap(pageRows.map((r) => r.user_id));
      // B02-F7: rating_history carries no result, so monthly wins aren't known —
      // null says so; a 0 on every row read as "nobody won anything".
      const leaderboard = pageRows
        .map((r, i) => ({ ...toEntry(r, compRank[p.offset + i], userMap.get(r.user_id)), wins: null }))
        .filter((e) => !blocked.has(e.user_id)); // N-RWG1-13

      const myIndex = ranked.findIndex((r) => r.user_id === userId);
      const me = myIndex >= 0
        ? { rank: compRank[myIndex], user_id: userId, rating: ranked[myIndex].rating, matches_played: ranked[myIndex].matches_played, wins: null }
        : null;
      return res.json({ leaderboard, me, ...pageMeta(total, p) });
    }

    // ---- ALL-TIME: rank + page in the database, fetch names for the page only. ----
    const scoped = <T>(q: T): T => {
      let qb: any = (q as any).eq('sport_id', sportId).gt('matches_played', 0);
      if (hideTest) qb = qb.eq('tu.is_test_seed', false); // B03: needs TU in the select
      qb = qb.is('tu.deleted_at', null); // N-R7-S107: deleted accounts are not ranked (needs TU)
      qb = qb.is('tu.suspended_at', null); // Q19 + Q46: nor suspended ones (needs TU)
      if (genderCategory) qb = qb.eq('gender_category', genderCategory);
      if (cityUserIds) qb = qb.in('user_id', cityUserIds);
      return qb as T;
    };

    // Seven sequential round-trips (~2.6 s) before; two now. Round 1: the total,
    // the page and the requester's own row. Round 2: everything that needs them.
    const [{ count: total }, { data: rows, error }, { data: myProfRaw }] = await Promise.all([
      // Total count (head-only; the same exact-count pattern the admin tiles use).
      scoped(supabase.from('user_sport_profiles').select(withTU('user_id'), { count: 'exact', head: true })),
      // The page itself, tie-broken in the DB (SC-5).
      scoped(supabase.from('user_sport_profiles').select(withTU('user_id, rating, matches_played, wins')))
        .order('rating', { ascending: false })
        .order('matches_played', { ascending: false }) // D21: ties by matches played
        .order('wins', { ascending: false })
        .order('user_id', { ascending: true })
        .range(p.from, p.to),
      // Requester's own row, for their competition rank below.
      scoped(supabase.from('user_sport_profiles').select(withTU('rating, matches_played, wins')))
        .eq('user_id', userId)
        .maybeSingle(),
    ]);
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
    const myProf = myProfRaw as unknown as Row | null;

    const pageRows = (rows || []) as unknown as Row[];
    const ids = pageRows.map((r) => r.user_id);
    // SC-132: competition rank (ties share the same number, consistent with the
    // `me` field below). The row ORDER keeps the full tie-break (rating→wins→mp→
    // user_id) so pagination stays deterministic — only the displayed rank NUMBER
    // is competition-style. A rating group's rank = (# profiles rated strictly
    // higher) + 1, which within a page only changes when rating changes: the first
    // row needs one head-count (its group may have begun on a previous page — this
    // is what makes a boundary-spanning tie share the number), and every later
    // rating group begins at its positional index → rank = offset + i + 1.
    const countAbove = (rating: number) =>
      Promise.resolve(scoped(
        supabase.from('user_sport_profiles').select(withTU('user_id'), { count: 'exact', head: true }),
      ).gt('rating', rating)).then(({ count }) => count);
    const [aboveFirst, delAllTime, userMap, myAbove] = await Promise.all([
      pageRows.length > 0 ? countAbove(pageRows[0].rating) : Promise.resolve(null),
      // SC-78 (belt and braces since N-R7-S107 filters them in the query): never show a deleted account.
      deletedIdSet(ids),
      fetchUserMap(ids),
      // Requester's own rank — competition rank by rating (count of stronger
      // profiles + 1), computed with a single cheap head-count. No full scan.
      myProf ? countAbove(myProf.rating) : Promise.resolve(null),
    ]);
    const firstRank = pageRows.length > 0 ? (aboveFirst ?? p.offset) + 1 : p.offset + 1;
    const rankByIndex: number[] = [];
    for (let i = 0; i < pageRows.length; i++) {
      rankByIndex[i] =
        i === 0
          ? firstRank
          : pageRows[i].rating === pageRows[i - 1].rating
            ? rankByIndex[i - 1]
            : p.offset + i + 1;
    }
    const leaderboard = pageRows
      .map((r, i) => ({ r, rank: rankByIndex[i] }))
      .filter((x) => !delAllTime.has(x.r.user_id) && !blocked.has(x.r.user_id)) // N-RWG1-13: nor a blocked one
      .map((x) => toEntry(x.r, x.rank, userMap.get(x.r.user_id)));

    let me: any = null;
    if (myProf) {
      me = {
        rank: (myAbove ?? 0) + 1,
        user_id: userId,
        rating: myProf.rating,
        matches_played: myProf.matches_played,
        wins: myProf.wins,
      };
    }

    return res.json({ leaderboard, me, ...pageMeta(total, p) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
