/** Q51 (Dipak, 21 Nov 2026): the "Honours" line on a team's page and a player's profile (utils/honours). */
import type { Request, Response } from 'express';
import { honoursOfTeams, honoursOfUser } from '../utils/honours';
import { targetUserHidden } from '../utils/blocks';
import { supabase } from '../utils/supabase';
import { captureError } from '../utils/sentry';
import { allRows, inParallel, selectAllIn } from '../utils/selectAll';
import { settingsOf } from '../utils/tournamentSettings';
import { loadLeaders } from './features.controller';
import { computedAwards } from './awards.controller';

// GET /teams/:id/honours — a closed or disbanded team keeps its history, so its honours too.
export async function getTeamHonours(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const { data: team } = await supabase.from('teams').select('id').eq('id', id).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });
    return res.json({ honours: await honoursOfTeams([id]) });
  } catch (err) {
    captureError(err as Error, { where: 'getTeamHonours' });
    return res.status(500).json({ error: 'Could not load the honours.' });
  }
}

// GET /users/:id/honours — hidden like the profile when deleted or blocked either way.
export async function getUserHonours(req: Request, res: Response) {
  const viewer = req.userId;
  if (!viewer) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (await targetUserHidden(id, viewer)) return res.status(404).json({ error: 'User not found' });
    // E64-028: + the player's individual awards (a separate list; an older app reads `honours` only).
    const [honours, awards] = await Promise.all([honoursOfUser(id), awardHonoursOfUser(id).catch((err) => { captureError(err as Error, { where: 'awardHonoursOfUser' }); return [] as AwardHonour[]; })]);
    return res.json({ honours, awards });
  } catch (err) {
    captureError(err as Error, { where: 'getUserHonours' });
    return res.status(500).json({ error: 'Could not load the honours.' });
  }
}

// ─── E64-028 (E2E cricket 64, 29 Nov 2026) · a player's individual awards ─────────────────────────
// Aniket Pawar was Player of the tournament (computed) and Man of the Series (the organiser's award,
// linked to his account), but his profile's HONOURS listed only "Champion". GET /users/:id/honours now
// also answers `awards`: the organiser's awards linked to the player, and the computed ones he won, from
// completed tournaments, newest first. A separate list, so an older app (which reads `honours` and its
// two places) sees nothing new.

export type AwardHonour = {
  tournament_id: string;
  tournament_name: string;
  title: string;
  /** "154 runs" for a computed award; null for an organiser's. */
  value: string | null;
  computed: boolean;
  date: string | null;
};

type TAward = { id: string; name: string | null; event_label?: string | null; end_date: string | null; start_date: string | null; updated_at: string | null; settings?: unknown; is_parent?: boolean | null; status?: string | null };
const TA_COLS = 'id, name, event_label, end_date, start_date, updated_at, settings, is_parent, status';
const tName = (t: TAward) => (t.event_label ? `${t.name ?? 'Tournament'} · ${t.event_label}` : t.name ?? 'Tournament');
const tDate = (t: TAward) => t.end_date ?? t.start_date ?? t.updated_at ?? null;

/** The organiser's awards in these completed tournaments that name this player (pure). */
export function pickedAwardsOf(userId: string, ts: TAward[]): AwardHonour[] {
  const out: AwardHonour[] = [];
  for (const t of ts) {
    for (const a of settingsOf(t as { settings?: unknown }).awards ?? []) {
      if (a.user_id === userId && a.title) out.push({ tournament_id: t.id, tournament_name: tName(t), title: a.title, value: null, computed: false, date: tDate(t) });
    }
  }
  return out;
}

export async function awardHonoursOfUser(userId: string): Promise<AwardHonour[]> {
  // The organiser's awards: tournaments whose awards list names this account.
  const picked = await allRows<TAward>(() => supabase.from('tournaments').select(TA_COLS)
    .eq('status', 'completed').contains('settings', { awards: [{ user_id: userId }] }).order('id'));
  // The computed ones: the completed tournaments the player played in (a squad, else a member of an approved team).
  const [squads, members] = await Promise.all([
    allRows<{ tournament_id: string }>(() => supabase.from('tournament_squads').select('id, tournament_id').eq('user_id', userId).is('removed_at', null).order('id')),
    allRows<{ team_id: string }>(() => supabase.from('team_members').select('id, team_id').eq('user_id', userId).order('id')),
  ]);
  const teamIds = [...new Set(members.map((m) => m.team_id))];
  const entries = teamIds.length
    ? await selectAllIn(teamIds, (c, f, to) => supabase.from('tournament_entries').select('id, tournament_id').in('team_id', c).eq('status', 'approved').order('id').range(f, to))
    : [];
  const played = [...new Set([...squads.map((s) => s.tournament_id), ...((entries ?? []) as Array<{ tournament_id: string }>).map((e) => e.tournament_id)])];
  const done = played.length
    ? ((await selectAllIn(played, (c, f, to) => supabase.from('tournaments').select(TA_COLS).in('id', c).eq('status', 'completed').order('id').range(f, to))) ?? []) as TAward[]
    : [];
  const computed: AwardHonour[] = [];
  await inParallel(done.filter((t) => !t.is_parent), async (t) => {
    const L = await loadLeaders(t.id);
    if (!L) return;
    for (const a of computedAwards(L.slug, L.boards, null, [], L.teamMap)) {
      if (a.winners.some((w) => w.user_id === userId)) computed.push({ tournament_id: t.id, tournament_name: tName(t), title: a.title, value: a.value, computed: true, date: tDate(t) });
    }
  });
  return [...computed, ...pickedAwardsOf(userId, picked)].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')
    || (a.computed === b.computed ? 0 : a.computed ? -1 : 1) || a.tournament_name.localeCompare(b.tournament_name) || a.title.localeCompare(b.title));
}
