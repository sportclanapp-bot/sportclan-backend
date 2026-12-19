/**
 * Phase 5 security SEC-W-8 (S-21) and SEC-W-4 (S-11), Dipak 12 Dec 2026 — "features are kept; they become accept /
 * request steps". What an organiser or a captain used to do to someone else's account without their say is now an
 * invitation (tournament_invites, migration 188) that the person accepts or declines in the app:
 *   entry      an organiser enters a team they don't run (direct add, late entry, bulk-teams) → its captain /
 *              co-captain accepts; bulk-teams naming a captain with no such team → the team is made only when that
 *              captain says yes (never in a stranger's name)
 *   official   an organiser names a tournament official → the person accepts the role
 *   organiser  the creator names a co-organiser → the person accepts
 *   squad      a captain / organiser puts an account from outside the team's roster in its tournament squad → the
 *              player accepts
 *   eligibility SEC-W-3b (audit B1): someone else's check met this player's PRIVATE birth date in an age-limited
 *              event → the player checks it themselves (their refusal goes to them alone); accepted = confirmed
 * Never across a block (the inviter and the person, either way). The notice type is 'tournament_invite' (data:
 * inviteId, tournamentId, kind, screen 'TournamentInvites'), as pair invites have theirs.
 */
import { createHash } from 'crypto';
import { supabase } from './supabase';
import { pagedRead } from './selectAll';
import { isBlockedBetween } from './blocks';
import { notifyUsers } from './notify';

export type InviteKind = 'entry' | 'official' | 'organiser' | 'squad' | /** SEC-W-3b: confirm you fit an age-limited event (your birth date is private) */ 'eligibility';
export type Invite = {
  id: string; kind: InviteKind; tournament_id: string; user_id: string; team_id: string | null; team_name: string | null;
  short_name: string | null; role: string | null; jersey_number: number | null; position: string | null;
  options: Record<string, unknown> | null; invited_by: string | null; status: string; created_at: string; decided_at: string | null;
};
export const INVITE_COLS = 'id, kind, tournament_id, user_id, team_id, team_name, short_name, role, jersey_number, position, options, invited_by, status, created_at, decided_at';

export type NewInvite = {
  kind: InviteKind; tournamentId: string; userId: string; invitedBy: string;
  teamId?: string | null; teamName?: string | null; shortName?: string | null; role?: string | null;
  jerseyNumber?: number | null; position?: string | null; options?: Record<string, unknown> | null;
  /** who is told (default: the invitee); an entry invite tells the team's captain and co-captains */
  notify?: string[];
  /** the notice's words */
  title: string; body: string;
};
export type InviteResult = { status: number; body: Record<string, unknown> };

/** The team's captain (or, with none, a co-captain) — who an entry invite is addressed to — and all its managers. */
export async function teamManagers(teamId: string): Promise<{ captain: string | null; all: string[] }> {
  const { data } = await pagedRead(() => supabase.from('team_members').select('user_id, role').eq('team_id', teamId).in('role', ['captain', 'vice_captain'])); // 00c sweep: every manager
  const rows = (data ?? []) as Array<{ user_id: string; role: string }>;
  const cap = rows.find((r) => r.role === 'captain') ?? rows[0];
  return { captain: cap?.user_id ?? null, all: rows.map((r) => r.user_id) };
}

/** A JSON text with its keys sorted (jsonb keeps its own key order), to tell one version of an invitation from another. */
const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null));
/**
 * Re-audit round 3 G3 (F-1b): the version of an invitation the person was shown — who asks and what accepting does
 * (a one-way fingerprint). The list gives it; an accept that sends another one (or none, for a request changed since
 * it was sent: `options.rev`) is refused with INVITE_CHANGED, so a confirm completes exactly what was shown.
 */
export const inviteSeen = (inv: Pick<Invite, 'id' | 'invited_by' | 'options' | 'team_id' | 'team_name' | 'role'>): string =>
  createHash('sha256').update(canon([inv.id, inv.invited_by, inv.team_id, inv.team_name, inv.role, inv.options ?? null])).digest('hex').slice(0, 24);
/** F-1b: changed in place since it was sent (a newer ask replaced what it does). */
export const inviteChanged = (inv: Pick<Invite, 'options'>): boolean => Number((inv.options as { rev?: unknown } | null)?.rev ?? 0) > 0;

/** Make (or find the waiting) invitation and tell the person. A block either way → 403 BLOCKED, nothing made. */
export async function createInvite(n: NewInvite): Promise<InviteResult> {
  const askees = [...new Set([n.userId, ...(n.notify ?? [])])].filter((u) => u !== n.invitedBy);
  for (const u of askees) {
    if (await isBlockedBetween(n.invitedBy, u)) return { status: 403, body: { error: 'You can’t invite this person.', code: 'BLOCKED' } };
  }
  let q = supabase.from('tournament_invites').select(INVITE_COLS).eq('kind', n.kind).eq('tournament_id', n.tournamentId).eq('user_id', n.userId).eq('status', 'pending');
  q = n.teamId ? q.eq('team_id', n.teamId) : q.is('team_id', null);
  q = n.role ? q.eq('role', n.role) : q;
  const { data: waiting } = await q.limit(1).maybeSingle();
  if (waiting) return { status: 200, body: { invited: true, already: true, invite: waiting } };
  const { data: invite, error } = await supabase.from('tournament_invites').insert({
    kind: n.kind, tournament_id: n.tournamentId, user_id: n.userId, team_id: n.teamId ?? null, team_name: n.teamName ?? null,
    short_name: n.shortName ?? null, role: n.role ?? null, jersey_number: n.jerseyNumber ?? null, position: n.position ?? null,
    options: n.options ?? null, invited_by: n.invitedBy, status: 'pending',
  }).select(INVITE_COLS).single();
  if (error || !invite) return { status: 500, body: { error: 'The invitation wasn’t sent. Try again.', code: 'INVITE_NOT_SAVED' } };
  const to = n.notify?.length ? n.notify : [n.userId];
  try {
    await notifyUsers(to, { type: 'tournament_invite', title: n.title, body: n.body,
      data: { inviteId: (invite as Invite).id, tournamentId: n.tournamentId, kind: n.kind, screen: 'TournamentInvites' } }, { actorId: n.invitedBy });
  } catch { /* best effort */ }
  return { status: 200, body: { invited: true, invite } };
}

/** The tournament's name, for the notices. */
export async function tournamentName(id: string): Promise<string> {
  const { data } = await supabase.from('tournaments').select('name').eq('id', id).maybeSingle();
  return (data as { name?: string | null } | null)?.name ?? 'a tournament';
}
export async function personName(id: string): Promise<string> {
  const { data } = await supabase.from('users').select('name').eq('id', id).maybeSingle();
  return (data as { name?: string | null } | null)?.name ?? 'Someone';
}
