/**
 * Stage 9 · T13 (Oct 2026) · a full event's waitlist, every sport.
 * Entries made when the event is full wait as 'waitlisted' in the order they
 * came (entered_at; migration 130). When a place frees — an entry withdraws or
 * is refused, or the organiser makes the draw bigger — the first ones move up:
 * straight in for an open event, else to the organiser's approval. Each is
 * told. Never after the draw (the fixtures are made).
 */
import { supabase } from './supabase';
import { mustCount } from './mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { notifyUsers } from './notify';
import { settingsOf } from './tournamentSettings';
import { isEntryCapError } from './entryCap';
import { tellOrganisers, teamsWords } from './organiserNotices';
import { selectAllIn } from './selectAll';

const PAGE = 500;

/**
 * Move waiting entries up into the free places; returns the entry ids moved. Best-effort.
 * E64-009: `actorId` — who freed the place (a withdrawal, a refusal, a bigger draw); the
 * other organisers are told who moved up (to approve it), not them.
 */
export async function promoteWaitlist(tournamentId: string, actorId: string | null = null): Promise<string[]> {
  const { data: t } = await supabase.from('tournaments').select('id, name, max_teams, fixtures_generated, status, settings')
    .eq('id', tournamentId).maybeSingle();
  if (!t || (t as { fixtures_generated?: boolean }).fixtures_generated) return [];
  const status = (t as { status?: string }).status;
  if (status === 'completed' || status === 'cancelled') return [];
  const max = (t as { max_teams?: number | null }).max_teams ?? null;
  let free = Infinity;
  if (max != null) {
    const count = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId).in('status', ['pending', 'approved']), 'the entries');
    free = max - (count ?? 0);
  }
  if (free <= 0) return [];
  const landing = settingsOf(t as { settings?: unknown }).entry === 'open' ? 'approved' : 'pending';
  const moved: Array<{ id: string; team_id: string }> = [];
  // The first in line, a page at a time (no top on how many wait).
  while (free > 0) {
    const take = Number.isFinite(free) ? Math.min(PAGE, free) : PAGE;
    const { data: next } = await supabase.from('tournament_entries').select('id, team_id')
      .eq('tournament_id', tournamentId).eq('status', 'waitlisted')
      .order('entered_at', { ascending: true }).order('id', { ascending: true }).range(0, take - 1);
    const rows = (next ?? []) as Array<{ id: string; team_id: string }>;
    if (rows.length === 0) break;
    for (const r of rows) {
      // Only if still waiting (two promotions at once can't move it twice).
      const { data: up, error: upErr } = await supabase.from('tournament_entries').update({ status: landing })
        .eq('id', r.id).eq('status', 'waitlisted').select('id').maybeSingle();
      if (isEntryCapError(upErr)) { free = 0; break; } // F120: the place was taken meanwhile
      if (up) { moved.push(r); free -= 1; }
      if (free <= 0) break;
    }
    if (rows.length < take) break;
  }
  if (moved.length) {
    // E64-009 (side fix): every member of every team that moved up, a chunk / page at a time (was one unpaged read).
    const members = await selectAllIn(moved.map((m) => m.team_id), (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to));
    const people = [...new Set(((members ?? []) as Array<{ user_id: string | null }>).map((m) => m.user_id).filter((x): x is string => !!x))];
    const name = (t as { name?: string }).name ?? 'the tournament';
    void notifyUsers(people, {
      type: 'waitlist_in',
      title: landing === 'approved' ? `You’re in · ${name}` : `Off the waitlist · ${name}`,
      body: landing === 'approved' ? 'A place opened and your entry moved up from the waitlist.' : 'A place opened: your entry moved up from the waitlist and waits for the organiser’s approval.',
      data: { tournamentId },
    });
    // E64-009: the organisers hear it too — an entry waiting for approval needs one of them.
    const teams = await selectAllIn(moved.map((m) => m.team_id), (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to));
    const nameOf = new Map(((teams ?? []) as Array<{ id: string; name?: string | null }>).map((x) => [x.id, x.name ?? null]));
    const who = teamsWords(moved.map((m) => nameOf.get(m.team_id)));
    const one = moved.length === 1;
    await tellOrganisers(tournamentId, actorId, {
      type: 'entry_requested',
      title: landing === 'approved' ? `Off the waitlist · ${name}` : `Waiting for approval · ${name}`,
      body: landing === 'approved'
        ? `${who} moved off the waitlist and ${one ? 'is' : 'are'} in.`
        : `${who} moved off the waitlist — approve ${one ? 'it' : 'them'} on Entries.`,
      data: one ? { tournamentId, teamId: moved[0]!.team_id, entryId: moved[0]!.id } : { tournamentId },
    });
  }
  return moved.map((m) => m.id);
}
