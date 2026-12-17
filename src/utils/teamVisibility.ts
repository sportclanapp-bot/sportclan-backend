/**
 * Hard-delete list #6 (27 Sep 2026) · a disbanded team is marked, not removed
 * (migration 106).
 *
 * The captain disbanding (DELETE /teams/:id) and the last member leaving used
 * to delete the team, its members and every expense record. The team row now
 * stays with deleted_at / deleted_by / deleted_reason ('captain_disband' |
 * 'last_member_left'); its members (now former members) and its expenses stay.
 * Former members can still read the expense history. Everything else about
 * the team answers "This team was disbanded" — no joining, inviting, invite
 * code, editing, or expense changes — and it is in no list, search or picker.
 */
import { Request, Response, NextFunction } from 'express';
import { supabase } from './supabase';
import { mustRead } from './mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { selectAllIn } from './selectAll';

export const TEAM_DISBANDED = { error: 'This team was disbanded', code: 'TEAM_DISBANDED' } as const;

/**
 * N-RWG2-9 (launch test plan): a team a moderator removed (an offensive name or
 * logo, through a report — migration 158). The same soft mark as a disband, with
 * deleted_reason 'moderator', and it says so. A moderator can restore it.
 */
export const TEAM_REMOVED = { error: 'This team was removed by a moderator', code: 'TEAM_REMOVED' } as const;

export type TeamDisbandReason = 'captain_disband' | 'last_member_left' | 'moderator';

/** N-RWG2-9: what a gone team answers — removed by a moderator, or disbanded. */
export function teamGone(row: { deleted_reason?: string | null } | null | undefined) {
  return row?.deleted_reason === 'moderator' ? TEAM_REMOVED : TEAM_DISBANDED;
}

/**
 * Only teams that are not disbanded. Applied to every list, search and picker.
 * Badminton gap 2: nor a singles / doubles entry's hidden team (kind 'entry').
 */
export function liveTeams<Q>(q: Q): Q {
  const live = (q as unknown as { is: (c: string, v: null) => Q }).is('deleted_at', null);
  return (live as unknown as { eq: (c: string, v: string) => Q }).eq('kind', 'club');
}

/** Badminton gap 2: the roster of a singles / doubles entry changes through the tournament, not the team routes. */
export const ENTRY_TEAM = { error: 'This is a tournament entry, not a team. Change it from the tournament.', code: 'ENTRY_TEAM' } as const;

export async function refuseEntryTeam(req: Request, res: Response, next: NextFunction) {
  const id = req.params.id;
  if (id) {
    const data = await mustRead(supabase.from('teams').select('kind').eq('id', id).maybeSingle(), 'the team');
    if ((data as { kind?: string } | null)?.kind === 'entry') return res.status(409).json(ENTRY_TEAM);
  }
  return next();
}

/** Is this team disbanded? null when it doesn't exist. */
export async function isTeamDisbanded(id: string): Promise<boolean | null> {
  const data = await mustRead(supabase.from('teams').select('deleted_at').eq('id', id).maybeSingle(), 'the team');
  if (!data) return null;
  return !!(data as { deleted_at?: string | null }).deleted_at;
}

/** The disbanded ones among these team ids. */
export async function disbandedTeamIds(ids: string[]): Promise<Set<string>> {
  const clean = [...new Set(ids.filter(Boolean))];
  if (clean.length === 0) return new Set();
  // 17 Dec 2026 (no quantity caps): a user's every captained team can be thousands — the ids in chunks, each read paged.
  // A failed read answers "none disbanded", as the one read did.
  const data = await selectAllIn<{ id: string }>(clean, (ids, from, to) => supabase.from('teams').select('id').in('id', ids)
    .not('deleted_at', 'is', null).order('id', { ascending: true }).range(from, to)).catch(() => [] as Array<{ id: string }>);
  return new Set(data.map((r) => r.id));
}

/**
 * Mark a team disbanded — who, when, and how. Its members and expenses are
 * left exactly as they are. False when it was already disbanded or missing.
 */
export async function softDisbandTeam(id: string, by: string, reason: TeamDisbandReason): Promise<boolean> {
  const { data, error } = await supabase
    .from('teams')
    .update({ deleted_at: new Date().toISOString(), deleted_by: by, deleted_reason: reason })
    .eq('id', id)
    .is('deleted_at', null)
    .select('id');
  if (error) throw error;
  return !!data && data.length > 0;
}

/**
 * Route guard for /teams/:id/… — a disbanded team answers 410 "This team was
 * disbanded". Mounted on every team route except the team page itself (which
 * says whether you were a member), the three expense READS (former members
 * keep the history), and withdrawing your own pending join request.
 */
export async function refuseDisbandedTeam(req: Request, res: Response, next: NextFunction) {
  const id = req.params.id;
  if (id) {
    const { data } = await supabase.from('teams').select('deleted_at, deleted_reason').eq('id', id).maybeSingle();
    const row = data as { deleted_at?: string | null; deleted_reason?: string | null } | null;
    if (row?.deleted_at) return res.status(410).json(teamGone(row));
  }
  return next();
}

/**
 * Q39 (Dipak, 21 Nov 2026: A) · N-R6-E020: a team whose last member left after it had played is
 * CLOSED (teams.closed_at, migration 166): nobody can join it or ask to; its page and history stay.
 */
export const TEAM_CLOSED = {
  error: 'This team is closed: its last member left. Its page and match history stay, but nobody can join it.',
  code: 'TEAM_CLOSED',
} as const;
export async function teamIsClosed(id: string): Promise<boolean> {
  const { data, error } = await supabase.from('teams').select('closed_at').eq('id', id).maybeSingle();
  if (error) return false; // before migration 166: no team is closed
  return !!(data as { closed_at?: string | null } | null)?.closed_at;
}
export async function refuseClosedTeam(req: Request, res: Response, next: NextFunction) {
  const id = req.params.id;
  if (id && (await teamIsClosed(id))) return res.status(409).json(TEAM_CLOSED);
  return next();
}

/**
 * N-RWG2-9: undo a moderator's removal. Only a moderator's — a captain's
 * disband was their choice. False when the team isn't one a moderator removed.
 */
export async function restoreRemovedTeam(id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('teams')
    .update({ deleted_at: null, deleted_by: null, deleted_reason: null })
    .eq('id', id)
    .eq('deleted_reason', 'moderator')
    .select('id');
  if (error) throw error;
  return !!data && data.length > 0;
}

/**
 * N-RWG2-9: a team with matches or tournament entries is never marked gone (the
 * disband guard — no match or tournament may point at a gone team). Null when it
 * can go, else the reason.
 */
export async function teamHistoryRefusal(id: string): Promise<{ error: string; code: string } | null> {
  const [{ count: matchCount }, { count: entryCount }] = await Promise.all([
    supabase.from('matches').select('id', { count: 'exact', head: true }).or(`team_a_id.eq.${id},team_b_id.eq.${id}`),
    supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('team_id', id),
  ]);
  if ((matchCount ?? 0) > 0 || (entryCount ?? 0) > 0) {
    return { error: 'This team has matches or tournament entries, so it can’t be removed. Rename it instead.', code: 'TEAM_HAS_HISTORY' };
  }
  return null;
}
