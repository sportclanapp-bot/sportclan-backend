/**
 * Stage 8 · F8 (Oct 2026) · what a table's ladder needs beyond its matches:
 * fair-play points from the cards (read only when the tie-break order uses
 * them) and the draw of lots the organiser recorded for each group ('' for a
 * one-table tournament). `extraFor(groupLabel)` hands rankTeams its part.
 */
import { eventsAsStood } from './correctionMask'; // audit D3 v2
import { supabase } from './supabase';
import { mustRead, ReadFailed } from './mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { allRows, selectAllIn } from './selectAll';
import { fairPlayPoints, type CardEvent } from './fairPlay';
import { settingsOf, tiebreakToken, pointsAdjustMap, usesFedRatings } from './tournamentSettings';
import { federationOf } from './boardFederation';
import { fideExtraFor, type RankExtra, type FideExtra } from './standings';
import { getSport, normSportSlug } from './sportCache';
import { entryRatingsFor, type RatingTournament } from './tournamentRatings'; // BG-F1

export const usesFairPlay = (rules: unknown): boolean =>
  Array.isArray(rules) && rules.some((r) => tiebreakToken(r) === 'fair_play');

/** Stage 12 · CH1: the order uses the average rating of opponents (CH-3 B: or the performance rating). */
export const usesRatings = (rules: unknown): boolean =>
  Array.isArray(rules) && rules.some((r) => tiebreakToken(r) === 'aro' || tiebreakToken(r) === 'tpr');

export async function rankExtrasFor(
  t: { settings?: unknown; tiebreaker_rules?: unknown; sport_id?: unknown; format?: unknown },
  matches: Array<{ id: string; team_a_id?: string | null; team_b_id?: string | null }>,
  /** N-R7-338 (SIDE-C1b-1): with the tournament's id, its entries' seeds place teams level on everything. */
  tournamentId?: string | null,
): Promise<(group?: string | null) => RankExtra> {
  let fairPlay: Map<string, number> | undefined;
  if (usesFairPlay(t.tiebreaker_rules) && matches.length) {
    const evs = await eventsAsStood(await selectAllIn(matches.map((m) => m.id), (c, f, to) => supabase.from('match_events').select('id, match_id, payload').eq('event_type', 'card').in('match_id', c).order('id').range(f, to)), matches.map((m) => m.id), (e) => e.event_type === 'card'); // audit D3 v2
    fairPlay = fairPlayPoints((evs ?? []) as CardEvent[], new Map(matches.map((m) => [m.id, { A: m.team_a_id ?? null, B: m.team_b_id ?? null }])));
  }
  // Stage 12 · CH1: each entry's rating in the sport (a team's: its members' average) for
  // the average rating of opponents. The app's own rating, as it is now; no rating = unrated.
  let ratings: Map<string, number> | undefined;
  if (usesRatings(t.tiebreaker_rules) && usesFedRatings(t as { settings?: unknown }) && matches.length) {
    // CH-5 B: the typed federation ratings, as typed (never recalculated); none typed = unrated.
    ratings = new Map();
    for (const [id, e] of Object.entries(federationOf((t as { settings?: unknown }).settings))) if (e.rating != null) ratings.set(id, e.rating);
  } else if (usesRatings(t.tiebreaker_rules) && typeof t.sport_id === 'string' && matches.length) {
    // BG-F1: chess reads the rating at the tournament's speed (else the overall one), as its bands and seeding do
    const teamIds = [...new Set(matches.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x))];
    ratings = new Map([...(await entryRatingsFor({ ...(t as RatingTournament), id: (t as RatingTournament).id ?? tournamentId ?? null }, teamIds, { playedOnly: false }))].map(([id, r]) => [id, r.rating]));
  }
  // N-R7-338 (SIDE-C1b-1): the seeds, the last word before the team id (a box nobody has played in yet reads in seed order).
  let seeds: Map<string, number> | undefined;
  let withdrawn: string[] = []; // BG-S1: FIDE 16.1.1, a Swiss's rounds after a withdrawal
  if (tournamentId) {
    try {
      const rows = await allRows<{ team_id: string; seed: number | null; entered_at?: string | null; status?: string | null }>(() => supabase
        .from('tournament_entries').select('id, team_id, seed, entered_at, status').eq('tournament_id', tournamentId));
      withdrawn = (rows ?? []).filter((r) => r?.team_id && r.status === 'withdrawn').map((r) => r.team_id);
      const m = new Map<string, number>();
      for (const r of rows ?? []) if (r?.team_id && r.seed != null && Number.isFinite(Number(r.seed))) m.set(r.team_id, Number(r.seed));
      // N-R7-348 (SIDE-C2b-1): unseeded entries follow the seeded ones in entry order
      // (P01 entered before P02), not in team-id order; no entry time → team id, as before.
      const unseeded = (rows ?? []).filter((r) => r?.team_id && !m.has(r.team_id) && r.entered_at)
        .sort((a, b) => String(a.entered_at).localeCompare(String(b.entered_at)) || (a.team_id < b.team_id ? -1 : a.team_id > b.team_id ? 1 : 0));
      unseeded.forEach((r, i) => { if (!m.has(r.team_id)) m.set(r.team_id, 1e9 + i); });
      if (m.size) seeds = m;
    } catch (e) {
      // Board audit round 2 (class sweep): a failed read is never "no seeds, nobody withdrew" (a crown, a seeding or
      // FIDE's unplayed rounds decided on the wrong rows) — it fails closed.
      throw new ReadFailed('the entries (seeds, withdrawals)', e as { message?: string });
    }
  }
  // BG-S1..S4 / S6: how FIDE C.07 reads the chess event's unplayed games (a Swiss, or pre-set pairings).
  let fide: FideExtra | null = null;
  if (matches.length) {
    let format = typeof t.format === 'string' ? t.format : null; let sportId = typeof t.sport_id === 'string' ? t.sport_id : null;
    if ((!format || !sportId) && tournamentId) {
      const data = await mustRead(supabase.from('tournaments').select('format, sport_id').eq('id', tournamentId).maybeSingle(), 'the event\u2019s format');
      format = format ?? ((data as { format?: string } | null)?.format ?? null); sportId = sportId ?? ((data as { sport_id?: string } | null)?.sport_id ?? null);
    }
    const slug = sportId ? normSportSlug((await getSport(sportId))?.slug) : null;
    fide = fideExtraFor({ sportSlug: slug, format, swissRounds: settingsOf(t as { settings?: unknown }).swiss?.rounds ?? null, withdrawn });
  }
  const lots = settingsOf(t as { settings?: unknown }).lots ?? {};
  const adjust = pointsAdjustMap((t as { settings?: unknown }).settings); // P2C-12
  return (group) => ({ ...(fide ? { fide } : {}), ...(adjust.size ? { adjust } : {}), ...(fairPlay ? { fairPlay } : {}), ...(ratings ? { ratings } : {}), ...(seeds ? { seeds } : {}), ...(lots[group ?? ''] ? { lots: lots[group ?? ''] } : {}) });
}
