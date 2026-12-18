/**
 * Audit D3 (Dipak, 2 Dec 2026, checking AD-7): while an organiser corrects a finished match (P2C-6), it must NOT show
 * as LIVE to anyone else, nor send live / score notices to followers; only the organisers see it "being corrected".
 * D3 v2: the match row stays finished while the correction is open (its result, score, records, table and bracket
 * unchanged); its organisers may still write to it, and are shown it reopened. The balls are edited in place, so
 * everyone else reads them as they stood (the snapshot in tournament_changes.before) until the corrected result is in.
 */
import { supabase } from './supabase';
import { selectAllIn, pagedRead } from './selectAll';
import { isTournamentOrganiser } from './tournamentAuth';
import { isAdminUser } from '../middleware/admin.middleware';

type Open = { match_id: string; tournament_id: string; was: Record<string, unknown> | null };

/** The open corrections of these matches (match → its tournament and the match as it stood). */
export async function openCorrectionsFor(ids: string[]): Promise<Map<string, Open>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  try {
    const rows = await selectAllIn<Open>(uniq, (c, f, to) => supabase.from('tournament_changes')
      .select('match_id, tournament_id, was:before->match').eq('kind', 'result_correction').is('closed_at', null)
      .in('match_id', c).order('id').range(f, to) as never);
    return new Map(rows.map((r) => [r.match_id, r]));
  } catch { return new Map(); } // no history table yet: nothing is being corrected
}

/** Whether this match is being corrected now (the scorer's notices check it). `strict`: a failed read says yes (the
 *  score rebuild then doesn't publish — D3 review nit: a read failure leaked the corrected score). */
export async function isBeingCorrected(matchId: string, strict = false): Promise<boolean> {
  if (!strict) return (await openCorrectionsFor([matchId])).has(matchId);
  const { data, error } = await supabase.from('tournament_changes').select('id').eq('kind', 'result_correction').eq('match_id', matchId).is('closed_at', null).limit(1);
  return !!error || !!data?.length;
}

/** Whether the viewer sees a correction as it is (an organiser of the match's tournament). */
export async function seesCorrection(tournamentId: string, viewerId: string | null | undefined, cache: Map<string, boolean> = new Map()): Promise<boolean> {
  if (!viewerId) return false;
  // D3 review: an admin can open / cancel a correction too, so sees it as it is
  if (!cache.has(tournamentId)) cache.set(tournamentId, (await isTournamentOrganiser(tournamentId, viewerId).catch(() => false)) || (await isAdminUser(viewerId).catch(() => false)));
  return cache.get(tournamentId)!;
}

/** D3 v2: who may write to a finished match while its correction is open — its tournament's organisers (and admins). */
export async function correctionEditor(match: { id: string; tournament_id?: string | null; status?: string | null }, userId: string | null | undefined): Promise<boolean> {
  if (!userId || !match.tournament_id || match.status !== 'completed') return false;
  if (!(await isBeingCorrected(match.id))) return false;
  return seesCorrection(match.tournament_id, userId);
}

/**
 * PB-135 (pickleball R1-2, 6 Dec 2026): whether the open correction's match was scored on the pad — its snapshot holds
 * balls (only the first is read). Then every ball undone leaves a 0–0 match to score again; a typed result (no balls)
 * keeps its stored score. A failed read says no (the old score stands: the point is refused, nothing stored wrongly).
 */
export async function correctionHadBalls(matchId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('tournament_changes').select('first:before->events->0')
      .eq('kind', 'result_correction').eq('match_id', matchId).is('closed_at', null).limit(1).maybeSingle();
    if (error) return false;
    return (data as { first?: unknown } | null)?.first != null;
  } catch { return false; }
}

/** The balls as they stood, for a viewer who isn't an organiser, while the match is being corrected (else null). */
export async function correctionEventsFor(matchId: string, viewerId: string | null | undefined): Promise<Array<Record<string, any>> | null> {
  try {
    const { data } = await supabase.from('tournament_changes').select('tournament_id, events:before->events')
      .eq('kind', 'result_correction').eq('match_id', matchId).is('closed_at', null).limit(1).maybeSingle();
    const row = data as { tournament_id: string; events: Array<Record<string, any>> | null } | null;
    if (!row) return null;
    if (await seesCorrection(row.tournament_id, viewerId, new Map())) return null;
    return [...(row.events ?? [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  } catch { return null; }
}

/**
 * Audit D3 v2 (review S6): event rows read for stats (profiles, cards, ban counts): a finished match being corrected
 * counts its balls as they stood until the corrected result is in. One small read of the open corrections first (there
 * are few), so a read with none open costs one query more.
 */
export async function eventsAsStood<T extends Record<string, any>>(rows: T[], matchIds: string[], keep: (e: Record<string, any>) => boolean): Promise<T[]> {
  if (!matchIds.length) return rows;
  let openIds: string[];
  try {
    const { data } = await pagedRead(() => supabase.from('tournament_changes').select('match_id').eq('kind', 'result_correction').is('closed_at', null));
    const wanted = new Set(matchIds);
    openIds = [...new Set(((data ?? []) as Array<{ match_id: string | null }>).map((r) => r.match_id).filter((m): m is string => !!m && wanted.has(m)))];
  } catch { return rows; }
  if (!openIds.length) return rows;
  const { data: snaps } = await supabase.from('tournament_changes').select('match_id, events:before->events').eq('kind', 'result_correction').is('closed_at', null).in('match_id', openIds);
  const got = (snaps ?? []) as Array<{ match_id: string; events: Array<Record<string, any>> | null }>;
  const open = new Set(got.map((g) => g.match_id));
  return [...rows.filter((r) => !open.has(String(r.match_id))), ...got.flatMap((g) => (g.events ?? []).filter(keep) as T[])];
}
