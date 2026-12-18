// Tournament authorization helpers (co-organisers + narrow admin override).
//
// The organiser set of a tournament = created_by ∪ tournament_organisers rows.
// OPERATIONAL actions (generate/reschedule/approve/direct-add/add-official/score/
// complete-or-cancel a MATCH) are allowed for any organiser — isTournamentOrganiser.
// CARVE-OUTS (manage co-organisers, cancel/force-complete/reassign the TOURNAMENT)
// are creator-only, OR an admin (attributed via admin_actions). A co-organiser
// canNOT do the carve-outs — they can't nuke the cup or lock the creator out.
import { supabase } from './supabase';
import { isAdminUser } from '../middleware/admin.middleware';
import { familyLookupIds } from './tournamentEvents';
import { pagedRead } from './selectAll';

/** Creator OR a co-organiser row. NO admin (admins only get the narrow carve-outs). */
export async function isTournamentOrganiser(
  tournamentId: string | null | undefined,
  userId: string | null | undefined,
): Promise<boolean> {
  if (!tournamentId || !userId) return false;
  const { data: t } = await supabase
    .from('tournaments').select('created_by, parent_id').eq('id', tournamentId).maybeSingle();
  if (t?.created_by === userId) return true;
  // Badminton gap 1: an event's organisers are its tournament's (kept on the parent).
  const ids = t?.parent_id ? [tournamentId, t.parent_id as string] : [tournamentId];
  const { data: co } = await supabase
    .from('tournament_organisers').select('user_id')
    .in('tournament_id', ids).eq('user_id', userId).limit(1);
  return (co ?? []).length > 0;
}

/**
 * A5 (board audit, 17 Dec 2026; N-j) · the same answer as isTournamentOrganiser, but a failed read THROWS instead of
 * reading as "not an organiser" — for the screens that hide a card on a refusal (the organiser's fee card vanished
 * silently when its auth read failed: 403 = "not an organiser, show nothing").
 */
export async function isTournamentOrganiserStrict(
  tournamentId: string | null | undefined,
  userId: string | null | undefined,
): Promise<boolean> {
  if (!tournamentId || !userId) return false;
  const { data: t, error: tErr } = await supabase
    .from('tournaments').select('created_by, parent_id').eq('id', tournamentId).maybeSingle();
  if (tErr) throw tErr;
  if (t?.created_by === userId) return true;
  const ids = t?.parent_id ? [tournamentId, t.parent_id as string] : [tournamentId];
  const { data: co, error: coErr } = await supabase
    .from('tournament_organisers').select('user_id')
    .in('tournament_id', ids).eq('user_id', userId).limit(1);
  if (coErr) throw coErr;
  return (co ?? []).length > 0;
}

export async function userIsAdmin(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  // Audit #26: the ONE admin answer (ADMIN_USER_IDS and users.is_admin), the
  // same as the admin routes — a whitelisted admin was refused here.
  return isAdminUser(userId);
}

// Carve-out authorization: creator OR admin. Returns whether it's an ADMIN
// override so the caller can write the audit row (only admin-authorized writes
// are logged — a creator/co-org doing the same action is NOT logged).
export async function authorizeCarveout(
  tournamentCreatedBy: string | null | undefined,
  userId: string,
): Promise<{ ok: boolean; viaAdmin: boolean }> {
  if (tournamentCreatedBy && tournamentCreatedBy === userId) return { ok: true, viaAdmin: false };
  if (await userIsAdmin(userId)) return { ok: true, viaAdmin: true };
  return { ok: false, viaAdmin: false };
}

// Attribution for an admin override. Best-effort — never block the mutation on
// the audit insert (but the mutation only proceeds because is_admin authorized it).
export async function logAdminAction(
  adminUserId: string,
  action: string,
  targetType: string,
  targetId: string,
  summary: string | null,
): Promise<void> {
  try {
    await supabase.from('admin_actions').insert({
      admin_user_id: adminUserId, action, target_type: targetType, target_id: targetId, summary,
    });
  } catch {
    // best-effort audit; do not fail the caller
  }
}

// OFFICIATING a match (score / toss / complete / abandon / set lineup):
//   tournament match → any organiser (creator/co-org) OR the assigned umpire
//   casual match     → creator OR the assigned umpire   (UNCHANGED)
// The assigned umpire may always officiate; the co-organiser extension only adds
// the tournament organiser set. (Structural gates — updateMatch/cancelMatch —
// don't use this: they're handled inline, because updateMatch keeps umpire for
// CASUAL matches only and cancelMatch never allows the umpire.)
//
// Cricket gap 3 (5 Oct 2026): SCORERS too — the scorer the organiser named for
// this fixture (matches.scorer_id), and a tournament official with the scorer
// role, who may score every fixture of that tournament. They score, toss, set
// line-ups, complete and abandon like the umpire; voiding stays with the
// organiser, umpire or an admin ({ scorers: false }).
//
// N-R7-S130 (Step 2 Batch 12, SP-HOC-170): the match's RESERVE UMPIRE too (the assistant seat
// hockey and badminton name on the fixture's officials sheet) — they step in for the umpire, so
// they open the pad, take over scoring and score like the scorer. Voiding stays with the
// organiser / umpire ({ scorers: false }); the other assistant seats still don't score.
export async function canOfficiateMatch(
  match: { id?: string | null; tournament_id?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null },
  userId: string,
  opts: { scorers?: boolean } = {},
): Promise<boolean> {
  if (match.umpire_id && match.umpire_id === userId) return true;
  const scorers = opts.scorers !== false;
  if (scorers && match.scorer_id && match.scorer_id === userId) return true;
  if (match.tournament_id) {
    if (await isTournamentOrganiser(match.tournament_id, userId)) return true;
    if (scorers && (await isTournamentScorer(match.tournament_id, userId))) return true;
  } else if (match.created_by && match.created_by === userId) return true;
  return scorers && isReserveUmpire(match.id, userId);
}

/** N-R7-S130: the match's reserve umpire (a live match_officials seat). A failed read is a no. */
export async function isReserveUmpire(matchId: string | null | undefined, userId: string): Promise<boolean> {
  if (!matchId || !userId) return false;
  try {
    const { data } = await supabase
      .from('match_officials')
      .select('id')
      .eq('match_id', matchId)
      .eq('user_id', userId)
      .eq('role', 'reserve_umpire')
      .is('removed_at', null)
      .limit(1);
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

/** Cricket gap 3: a tournament official with the scorer role (scores every fixture); N-R7-105: + the referees. */
export async function isTournamentScorer(tournamentId: string, userId: string): Promise<boolean> {
  if (!tournamentId || !userId) return false;
  // Badminton gap 1: a tournament's officials work every one of its events.
  const ids = await familyLookupIds(tournamentId);
  const { data } = await supabase
    .from('tournament_officials')
    .select('id')
    .in('tournament_id', ids)
    .eq('user_id', userId)
    // Stage 12 · CH11: chess's pairings, sector and anti-cheating arbiters enter results too.
    // N-R7-105: and the tournament's referee, chief and deputy referee — they default a player
    // (canDefault), which is done from the pad, so they open it like the scorer.
    .in('role', ['scorer', 'pairings', 'sector', 'fair_play', 'referee', 'chief_referee', 'deputy_referee'])
    .limit(1);
  return (data ?? []).length > 0;
}

/**
 * Stage 9 · T9 · who may default a player or side: the match's umpire, the
 * organiser (a casual match: its creator), or a tournament official who referees
 * or umpires — not a scorer (in tennis only the referee defaults).
 */
export async function canDefault(
  match: { tournament_id?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null },
  userId: string,
  /** Item 14 (25 Nov 2026): canOfficiateMatch without scorers, when the caller has asked it already. */
  officiates: Promise<boolean> | boolean = canOfficiateMatch(match, userId, { scorers: false }),
): Promise<boolean> {
  if (await officiates) return true;
  if (!match.tournament_id) return false;
  const ids = await familyLookupIds(match.tournament_id);
  const { data } = await supabase.from('tournament_officials').select('id')
    .in('tournament_id', ids).eq('user_id', userId).in('role', ['referee', 'umpire', 'chief_referee', 'deputy_referee', 'sector']).limit(1); // TT12: the tournament's referee and deputy · CH11: a sector arbiter
  return (data ?? []).length > 0;
}

/**
 * Q41 (Dipak, 21 Nov 2026: A) · N-R6-E121: who may give a WALKOVER on a fixture: the organiser (a
 * casual match: its creator) or the match's umpire. A tournament's referees who don't score it are
 * not asked any more (canDefault keeps them for a default / disqualification during play).
 */
export async function canGiveWalkover(
  match: { tournament_id?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null },
  userId: string,
): Promise<boolean> {
  return canOfficiateMatch(match, userId, { scorers: false });
}

/** Stage 12 · CH2 · a Swiss takes late entries while it has rounds still to pair (they score nothing — or half — for the rounds missed). */
export function swissTakesLateEntries(t: { format?: string | null; settings?: unknown }): boolean {
  if (t.format !== 'swiss') return false;
  const sw = (t.settings && typeof t.settings === 'object' ? (t.settings as { swiss?: { rounds?: number; paired?: number } }).swiss : null) ?? null;
  return !sw || (sw.paired ?? 0) < (sw.rounds ?? 0);
}

/** The arbiters who run a Swiss's Pairings desk: pairings, chief and deputy. */
export const PAIRINGS_ROLES = ['pairings', 'chief_referee', 'deputy_referee'];

/**
 * E-067 (Round 6): a Pairings-desk arbiter. Officials are kept on the tournament, so a Swiss that is
 * one of its events looks there too (it looked on the event only, and found nobody).
 */
export async function isPairingsArbiter(tournamentId: string, userId: string): Promise<boolean> {
  const ids = await familyLookupIds(tournamentId);
  const { data } = await supabase.from('tournament_officials').select('id').in('tournament_id', ids).eq('user_id', userId)
    .in('role', PAIRINGS_ROLES).limit(1);
  return (data ?? []).length > 0;
}

/**
 * E-062 / E-067 (Round 6): everyone who runs a Swiss's Pairings desk, to be told when a round is
 * ready to check or a player asks for a bye: the creator, every co-organiser (they can decide byes
 * and publish too, but were never told), and the pairings / chief / deputy arbiters — an event's
 * are its tournament's.
 */
export async function swissDeskPeople(tournamentId: string): Promise<string[]> {
  const ids = await familyLookupIds(tournamentId);
  const [organisers, { data: offs }] = await Promise.all([
    tournamentOrganiserIds(tournamentId),
    pagedRead(() => supabase.from('tournament_officials').select('user_id').in('tournament_id', ids).in('role', PAIRINGS_ROLES)),
  ]);
  return [...new Set([...organisers, ...((offs ?? []) as Array<{ user_id: string }>).map((r) => r.user_id)])];
}

/** Round 6: a tournament's organisers — its creator and every co-organiser (an event's are its tournament's). */
export async function tournamentOrganiserIds(tournamentId: string): Promise<string[]> {
  const ids = await familyLookupIds(tournamentId);
  const [{ data: t }, { data: co }] = await Promise.all([
    supabase.from('tournaments').select('created_by').eq('id', tournamentId).maybeSingle(),
    pagedRead(() => supabase.from('tournament_organisers').select('user_id').in('tournament_id', ids)),
  ]);
  const people = new Set<string>();
  const creator = (t as { created_by?: string | null } | null)?.created_by;
  if (creator) people.add(creator);
  for (const r of (co ?? []) as Array<{ user_id: string }>) people.add(r.user_id);
  return [...people];
}
