/**
 * E64-023 · follow a tournament or a team (migration 178).
 *
 * A match had 🔔 Follow; a tournament and a team didn't, so a parent who wanted
 * the Pune cup's results and her son's team's had to follow 63 matches one by
 * one. One row per (target, person); unfollowing stamps `unfollowed_at` (a soft
 * flag — the row stays) and following again clears it.
 *
 *  - Tournament followers hear each match result, the champion and the
 *    organiser's announcements.
 *  - Team followers hear that team's match results (and, through
 *    `teamFollowerIds` / `notifyFollowers`, any later team notice such as a
 *    "next match" one).
 *
 * Before migration 178 is applied the tables aren't there: every read here
 * answers "nobody follows" (the detail pages then leave the follow fields out,
 * so the app hides the button) and a follow answers 503 'not available yet'.
 * Nothing throws.
 */
import { supabase } from './supabase';
import { selectAllIn } from './selectAll';
import { allowedRecipients, notifyUsers, type NotifyArgs } from './notify';
import { familyIds, rootTournamentId } from './tournamentEvents';

export type FollowKind = 'tournament' | 'team';
const TABLE: Record<FollowKind, string> = { tournament: 'tournament_followers', team: 'team_followers' };
const COL: Record<FollowKind, string> = { tournament: 'tournament_id', team: 'team_id' };

/** The error a read of a table that isn't there yet answers (Postgres or PostgREST). */
export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null | undefined;
  if (!e) return false;
  if (e.code === '42P01' || e.code === 'PGRST205') return true;
  return /relation .* does not exist|could not find the table/i.test(e.message ?? '');
}

export interface FollowState { is_following: boolean; follower_count: number }

/** The viewer's follow and how many follow; null when following isn't available yet (no table) or the read failed. */
export async function followState(kind: FollowKind, targetId: string, userId: string): Promise<FollowState | null> {
  try {
    const [count, mine] = await Promise.all([
      supabase.from(TABLE[kind]).select('id', { count: 'exact', head: true }).eq(COL[kind], targetId).is('unfollowed_at', null),
      supabase.from(TABLE[kind]).select('id').eq(COL[kind], targetId).eq('user_id', userId).is('unfollowed_at', null).maybeSingle(),
    ]);
    if (count.error || mine.error) return null;
    return { is_following: !!mine.data, follower_count: count.count ?? 0 };
  } catch {
    return null;
  }
}

/** The follow fields a detail page adds to its object (none when following isn't available yet). */
export async function followFields(kind: FollowKind, targetId: string, userId: string): Promise<Partial<FollowState>> {
  return (await followState(kind, targetId, userId)) ?? {};
}

export type SetFollowResult =
  | { ok: true; state: FollowState }
  | { ok: false; missing: true }
  | { ok: false; missing: false; error: unknown };

/**
 * Follow (`on`) or unfollow. Idempotent both ways. Following again after an
 * unfollow brings the same row back (unfollowed_at cleared) — never a second row.
 */
export async function setFollow(kind: FollowKind, targetId: string, userId: string, on: boolean): Promise<SetFollowResult> {
  const table = TABLE[kind]; const col = COL[kind];
  const fail = (error: unknown): SetFollowResult => (isMissingTable(error) ? { ok: false, missing: true } : { ok: false, missing: false, error });
  try {
    const now = new Date().toISOString();
    const { data: row, error: readErr } = await supabase.from(table).select('id, unfollowed_at').eq(col, targetId).eq('user_id', userId).maybeSingle();
    if (readErr) return fail(readErr);
    const existing = row as { id: string; unfollowed_at: string | null } | null;
    if (on) {
      if (!existing) {
        const { error } = await supabase.from(table).insert({ [col]: targetId, user_id: userId });
        // Unique clash = a second tap got there first: bring that row back instead.
        if (error && (error as { code?: string }).code === '23505') {
          const { error: upErr } = await supabase.from(table).update({ unfollowed_at: null }).eq(col, targetId).eq('user_id', userId);
          if (upErr) return fail(upErr);
        } else if (error) return fail(error);
      } else if (existing.unfollowed_at) {
        const { error } = await supabase.from(table).update({ unfollowed_at: null }).eq('id', existing.id);
        if (error) return fail(error);
      }
    } else if (existing && !existing.unfollowed_at) {
      const { error } = await supabase.from(table).update({ unfollowed_at: now }).eq('id', existing.id);
      if (error) return fail(error);
    }
    const state = await followState(kind, targetId, userId);
    return { ok: true, state: state ?? { is_following: on, follower_count: 0 } };
  } catch (e) {
    return fail(e);
  }
}

/** Everyone following any of `targetIds` now (unfollowed left out). Every row, paged; [] before migration 178. */
export async function followerIds(kind: FollowKind, targetIds: Array<string | null | undefined>): Promise<string[]> {
  const ids = [...new Set(targetIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return [];
  try {
    const rows = await selectAllIn<{ user_id: string }>(ids, (c, f, to) => supabase.from(TABLE[kind]).select('id, user_id')
      .in(COL[kind], c).is('unfollowed_at', null).order('id').range(f, to));
    return [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
  } catch {
    return []; // the table isn't there yet, or the read failed: a notice is never worth failing the caller over
  }
}

/**
 * A team's followers (either side of a match: pass both). G5's "next match" notice can use this too.
 * E64 decisions D-29.1 (F-023-1): checked when sending, as following is checked — a private team
 * (is_public = false) is heard only by its current members. A follower who isn't one (the team went
 * private after they followed; a member who left or was removed) is left out; the follow row stays
 * (a public team again is heard again). A follower of a public team is told whether a member or not.
 * Every row of each read, paged (selectAllIn); [] before migration 178 or on a failed read.
 */
export async function teamFollowerIds(teamIds: Array<string | null | undefined>): Promise<string[]> {
  const ids = [...new Set(teamIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return [];
  try {
    const rows = await selectAllIn<{ user_id: string; team_id: string }>(ids, (c, f, to) => supabase.from(TABLE.team).select('id, user_id, team_id')
      .in(COL.team, c).is('unfollowed_at', null).order('id').range(f, to));
    if (rows.length === 0) return [];
    const teams = await selectAllIn<{ id: string; is_public: boolean | null }>(ids, (c, f, to) => supabase.from('teams').select('id, is_public')
      .in('id', c).order('id').range(f, to));
    const closed = new Set(teams.filter((t) => t.is_public === false).map((t) => t.id));
    let member = new Set<string>();
    if (closed.size) {
      const asked = [...new Set(rows.filter((r) => closed.has(r.team_id)).map((r) => r.user_id).filter(Boolean))];
      const mem = asked.length ? await selectAllIn<{ team_id: string; user_id: string }>(asked, (c, f, to) => supabase.from('team_members').select('id, team_id, user_id')
        .in('user_id', c).in('team_id', [...closed]).order('id').range(f, to)) : [];
      member = new Set(mem.map((x) => `${x.team_id}|${x.user_id}`));
    }
    const keep = rows.filter((r) => !closed.has(r.team_id) || member.has(`${r.team_id}|${r.user_id}`));
    return [...new Set(keep.map((r) => r.user_id).filter(Boolean))];
  } catch {
    return []; // the table isn't there yet, or the read failed: a notice is never worth failing the caller over
  }
}

/**
 * The followers of a tournament: of the tournament itself and of the whole
 * tournament it belongs to (an event's result interests whoever follows the cup).
 * `wholeFamily` — for a notice about the whole tournament (an announcement on
 * the tournament made of events) — adds the followers of every event too.
 */
export async function tournamentFollowerIds(tournamentId: string | null | undefined, opts: { wholeFamily?: boolean } = {}): Promise<string[]> {
  if (!tournamentId) return [];
  try {
    const ids = opts.wholeFamily ? await familyIds(tournamentId) : [tournamentId, await rootTournamentId(tournamentId)];
    return await followerIds('tournament', [tournamentId, ...ids]);
  } catch {
    return [];
  }
}

/** The followers of a match's result: the tournament's and both teams'. */
export async function resultFollowerIds(m: { tournament_id?: string | null; team_a_id?: string | null; team_b_id?: string | null }): Promise<string[]> {
  const [t, teams] = await Promise.all([tournamentFollowerIds(m.tournament_id ?? null), teamFollowerIds([m.team_a_id, m.team_b_id])]);
  return [...new Set([...t, ...teams])];
}

/** The people to add to `audience` (in place, once each): who isn't in it already. */
export function addOnce(audience: string[], more: string[]): string[] {
  const have = new Set(audience);
  for (const id of more) if (id && !have.has(id)) { have.add(id); audience.push(id); }
  return audience;
}

const FOLLOWER_CHUNK = 500;

/**
 * Tell followers something — never someone in `already` (an entrant already
 * told it, so nobody hears it twice). A follower's notices are match news, so
 * the Matches switch (and a muted team) silences them, even for a type that is
 * otherwise always sent (the champion, an announcement). Blocks with `actorId`,
 * deleted accounts and the actor are dropped by notifyUsers. Sent in chunks.
 * Returns how many followers were told (before notifyUsers' own filters).
 */
export async function notifyFollowers(
  followers: string[],
  already: Iterable<string>,
  payload: Omit<NotifyArgs, 'userId'>,
  opts: { actorId?: string } = {},
): Promise<number> {
  const skip = new Set(already);
  const ids = [...new Set(followers.filter((id) => id && !skip.has(id)))];
  let told = 0;
  for (let i = 0; i < ids.length; i += FOLLOWER_CHUNK) {
    const slice = ids.slice(i, i + FOLLOWER_CHUNK);
    // The Matches switch: asked as a match result is (that type is in the Matches category).
    const allowed = await allowedRecipients(slice, 'match_result', payload.data);
    if (allowed.length === 0) continue;
    await notifyUsers(allowed, payload, opts);
    told += allowed.length;
  }
  return told;
}
