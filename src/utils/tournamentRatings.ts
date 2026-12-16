/**
 * BG-F1 (board group, 16 Dec 2026) · the rating a tournament reads for a player.
 *
 * A chess tournament is played at one speed (bullet / blitz / rapid / classical, from its clock), and each ranked
 * chess game moves the player's rating AT THAT SPEED (BUILD 3.71, user_chess_ratings) beside the overall chess
 * rating (user_sport_profiles). CH-005 says a band, and the rating shown with an entry, is the speed's own — a
 * rapid U-1400 event judges the rapid rating. Everything a tournament reads a SportClan rating for goes through
 * here: the rating bands (every entry path, the entry check, the draw's re-check, category prizes), the rating
 * shown beside an entry, seeding by rating and the rating tie-breaks (ARO / TPR).
 *
 *   - chess: the rating at the tournament's speed, when the player has played a ranked game at it
 *     (matches_played > 0 — a row with no games, as a voided game leaves, holds the 1200 start, not a rating);
 *   - no games at that speed (or another sport): the overall rating in the sport, as before (auto-decision
 *     AD-BGF1: a strong player new to the speed is still judged by what the app knows of them, and a newcomer
 *     with no rating at all is unrated, exactly as before);
 *   - `playedOnly`: the overall rating counts only after a game in the sport (a profile saved for preferences
 *     alone holds the 1200 default — the seeding / display rule, BD-7 review SF-1); the bands keep reading any
 *     overall rating, as they always did.
 *
 * The speed is the clock of the stage the tournament opens with (a knockout's first round; otherwise the group /
 * league / Swiss rounds) — the rules its fixtures are drawn with (fixtureRulesFor → stageRules), so the same speed
 * their ranked games move.
 */
import { supabase } from './supabase';
import { selectAllIn } from './selectAll';
import { getSport, normSportSlug } from './sportCache';
import { chessSpeedOf, stageRules } from './matchRules';
import type { TimeControl } from './chessTcRatings';

export type RatingTournament = { id?: string | null; sport_id?: string | null; match_rules?: unknown; format?: string | null };
/** A player's (or an entry's) rating for the tournament, and the speed it is at (null: the overall rating). */
export type TournamentRating = { rating: number; speed: TimeControl | null };

const SPEEDS: ReadonlySet<string> = new Set(['bullet', 'blitz', 'rapid', 'classical']);

/** The speed a chess tournament is played at (its opening stage's clock); null for another sport. */
export async function tournamentSpeed(t: RatingTournament): Promise<TimeControl | null> {
  if (!t.sport_id || normSportSlug((await getSport(t.sport_id))?.slug) !== 'chess') return null;
  let rules = t.match_rules;
  let format = t.format;
  if (!('match_rules' in t)) { // a caller that didn't read the clock: read it here (no id: the overall rating, as before)
    if (!t.id) return null;
    const { data } = await supabase.from('tournaments').select('match_rules, format').eq('id', t.id).maybeSingle();
    rules = (data as { match_rules?: unknown } | null)?.match_rules ?? null;
    format = format ?? (data as { format?: string | null } | null)?.format ?? null;
  }
  const speed = chessSpeedOf(stageRules('chess', rules ?? null, String(format ?? '').toLowerCase() === 'knockout' ? 'knockout' : 'group')).toLowerCase();
  return SPEEDS.has(speed) ? (speed as TimeControl) : null;
}

/** Each player's rating for this tournament (see above); a player with none is left out (unrated). */
export async function playerRatingsFor(t: RatingTournament, userIds: readonly string[], opts: { playedOnly: boolean }): Promise<Map<string, TournamentRating>> {
  const out = new Map<string, TournamentRating>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length || !t.sport_id) return out;
  const speed = await tournamentSpeed(t);
  if (speed) {
    const rows = (await selectAllIn(ids, (c, f, to) => supabase.from('user_chess_ratings').select('user_id, rating, matches_played').eq('time_control', speed).in('user_id', c).order('user_id').range(f, to))) as Array<{ user_id: string; rating: number | null; matches_played: number | null }>;
    for (const r of rows) if (r.rating != null && Number(r.matches_played ?? 0) > 0) out.set(r.user_id, { rating: Number(r.rating), speed });
  }
  const rest = ids.filter((u) => !out.has(u));
  if (rest.length) {
    const profs = (await selectAllIn(rest, (c, f, to) => supabase.from('user_sport_profiles').select('user_id, rating, matches_played').eq('sport_id', t.sport_id as string).in('user_id', c).order('user_id').range(f, to))) as Array<{ user_id: string; rating: number | null; matches_played: number | null }>;
    for (const p of profs) if (p.rating != null && (!opts.playedOnly || Number(p.matches_played ?? 0) > 0)) out.set(p.user_id, { rating: Number(p.rating), speed: null });
  }
  return out;
}

/**
 * Each entry's rating for this tournament: its players' (a pair / team: the average of those who have one; not
 * rounded). `speed` is the tournament's speed only when every rating counted is at it (else null: some overall).
 */
export async function entryRatingsFor(t: RatingTournament, teamIds: readonly string[], opts: { playedOnly: boolean }): Promise<Map<string, TournamentRating>> {
  const out = new Map<string, TournamentRating>();
  if (!teamIds.length || !t.sport_id) return out;
  const mem = (await selectAllIn([...new Set(teamIds)], (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to))) as Array<{ team_id: string; user_id: string | null }>;
  const byUser = await playerRatingsFor(t, mem.map((m) => m.user_id).filter((x): x is string => !!x), opts);
  for (const id of teamIds) {
    const rs = [...new Set(mem.filter((m) => m.team_id === id && m.user_id).map((m) => m.user_id as string))].map((u) => byUser.get(u)).filter((x): x is TournamentRating => !!x);
    if (!rs.length) continue;
    const speed = rs.every((r) => r.speed != null) ? rs[0]!.speed : null;
    out.set(id, { rating: rs.reduce((a, r) => a + r.rating, 0) / rs.length, speed });
  }
  return out;
}

/**
 * What a rating band names beside a player's rating (categoryProblem's `ratingAt`): the speed ("rapid"), or, in a
 * chess tournament, that it is the overall rating because the player has no games at the speed. Undefined for
 * another sport (the words stay as they were).
 */
export function ratingAtWords(speed: TimeControl | null, r: TournamentRating | undefined): string | undefined {
  if (!speed) return undefined;
  if (!r) return undefined;
  return r.speed ? r.speed : `overall; no ${speed} games yet`;
}
