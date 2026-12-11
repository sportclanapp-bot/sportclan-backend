/**
 * Board group · an entry's typed federation details (boardFederation.ts):
 *   GET /tournaments/:id/federation          every entry (approved and withdrawn, for the sheets) with its details
 *   PUT /tournaments/:id/federation/:teamId  { fed_id? } — the organiser or an arbiter, any entry; a player (a team:
 *                                            its captain or co-captain) their own entry's, until the draw is made
 *                                            { fed_rating? } (chess) — CH-5: with typed ratings in use, one outside
 *                                            the tournament's rating band is refused
 * BG-10 B · CH-5 B (Dipak, 4 Dec 2026). The SportClan rating is returned beside the typed one, each under its own name.
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { allRows, selectAllIn } from '../utils/selectAll';
import { getSport, normSportSlug } from '../utils/sportCache';
import { writeSettings } from '../utils/settingsKeys';
import { isTournamentOrganiser, isPairingsArbiter } from '../utils/tournamentAuth';
import { cleanFedEntry, federationOf, fedEntryRefusal, fedFields, type FederationMap } from '../utils/boardFederation';
import { categoryProblem, settingsOf, usesFedRatings } from '../utils/tournamentSettings';

type TRow = { id: string; sport_id: string | null; settings: unknown; fixtures_generated?: boolean | null; entry_kind?: string | null };

async function loadTournament(id: string): Promise<TRow | null> {
  const { data } = await supabase.from('tournaments').select('id, sport_id, settings, fixtures_generated, entry_kind').eq('id', id).maybeSingle();
  return (data as TRow | null) ?? null;
}

/** The organiser or an arbiter of the tournament (an event's arbiters are its tournament's). */
export async function canRunBoards(tournamentId: string, userId: string): Promise<boolean> {
  return (await isTournamentOrganiser(tournamentId, userId)) || isPairingsArbiter(tournamentId, userId);
}

/** The tournament's entries (approved and withdrawn) with their names, in entry order. */
export async function boardEntries(tournamentId: string): Promise<Array<{ team_id: string; name: string; withdrawn: boolean; seed: number | null; entered_at: string | null }>> {
  const rows = ((await allRows(() => supabase.from('tournament_entries').select('id, team_id, status, seed, entered_at')
    .eq('tournament_id', tournamentId).in('status', ['approved', 'withdrawn']))) ?? []) as Array<{ team_id: string; status: string; seed?: number | null; entered_at?: string | null }>;
  const teams = (await selectAllIn(rows.map((r) => r.team_id), (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to))) as Array<{ id: string; name: string | null }>;
  const nm = new Map(teams.map((t) => [t.id, t.name ?? 'Player']));
  return rows
    .map((r) => ({ team_id: r.team_id, name: nm.get(r.team_id) ?? 'Player', withdrawn: r.status === 'withdrawn', seed: r.seed ?? null, entered_at: r.entered_at ?? null }))
    .sort((a, b) => Number(a.withdrawn) - Number(b.withdrawn) || (a.seed ?? Infinity) - (b.seed ?? Infinity) || String(a.entered_at ?? '').localeCompare(String(b.entered_at ?? '')) || a.name.localeCompare(b.name));
}

/**
 * CH-5 (A stays): each entry's SportClan rating in the sport — its players' (a pair / team: the average of those who
 * have played; a profile saved for preferences alone holds the 1200 default and isn't a rating, as BD-7's draw).
 */
export async function sportclanRatings(teamIds: string[], sportId: string | null): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!teamIds.length || !sportId) return out;
  const mem = (await selectAllIn(teamIds, (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to))) as Array<{ team_id: string; user_id: string }>;
  const profs = (await selectAllIn([...new Set(mem.map((m) => m.user_id))], (c, f, to) => supabase.from('user_sport_profiles').select('user_id, rating, matches_played').eq('sport_id', sportId).in('user_id', c).order('user_id').range(f, to))) as Array<{ user_id: string; rating: number | null; matches_played: number | null }>;
  const rOf = new Map(profs.filter((p) => p.rating != null && Number(p.matches_played ?? 0) > 0).map((p) => [p.user_id, Number(p.rating)]));
  for (const id of teamIds) {
    const rs = mem.filter((m) => m.team_id === id).map((m) => rOf.get(m.user_id)).filter((x): x is number => x != null);
    if (rs.length) out.set(id, Math.round(rs.reduce((a, b) => a + b, 0) / rs.length));
  }
  return out;
}

/** GET /tournaments/:id/federation */
export async function getFederation(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const t = await loadTournament(id);
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  const fed = federationOf(t.settings);
  const list = await boardEntries(id);
  const app = await sportclanRatings(list.map((e) => e.team_id), t.sport_id);
  const entries = list.map((e) => ({ team_id: e.team_id, name: e.name, withdrawn: e.withdrawn, ...fedFields(fed[e.team_id]), sportclan_rating: app.get(e.team_id) ?? null }));
  return res.json({ entries, rating_source: usesFedRatings(t) ? 'federation' : 'sportclan', can_edit: await canRunBoards(id, req.userId) });
}

/** PUT /tournaments/:id/federation/:teamId */
export async function setFederation(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const team = String(req.params.teamId);
  const t = await loadTournament(id);
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  const slug = normSportSlug((await getSport(String(t.sport_id)))?.slug);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const bad = fedEntryRefusal(slug, body);
  if (bad) return res.status(400).json(bad);
  const { data: entry } = await supabase.from('tournament_entries').select('id, status').eq('tournament_id', id).eq('team_id', team).in('status', ['pending', 'approved', 'waitlisted', 'withdrawn']).maybeSingle();
  if (!entry) return res.status(404).json({ error: 'That entry isn’t in this tournament.', code: 'NOT_FOUND' });
  if (!(await canRunBoards(id, userId))) {
    // A player: their own entry only (a team's: its captain or co-captain), and only until the draw.
    const { data: mine } = await supabase.from('team_members').select('team_id, role').eq('team_id', team).eq('user_id', userId);
    const kind = t.entry_kind ?? 'team';
    const own = ((mine ?? []) as Array<{ role: string }>).some((m) => kind !== 'team' || m.role === 'captain' || m.role === 'vice_captain');
    if (!own) return res.status(403).json({ error: 'Only the organiser, an arbiter or the player can change this.', code: 'NOT_YOURS' });
    if (t.fixtures_generated) return res.status(403).json({ error: 'The draw is made — ask the organiser or an arbiter to change it.', code: 'DRAW_MADE' });
  }
  // CH-5: with typed ratings in use, a typed rating sits inside the tournament's band (the entry was let in before it was typed).
  const band = settingsOf(t).category;
  const next = cleanFedEntry(body, federationOf(t.settings)[team]);
  if (usesFedRatings(t) && band && (band.maxRating != null || band.minRating != null) && next?.rating != null) {
    const { data: tm } = await supabase.from('teams').select('id, name').eq('id', team).maybeSingle();
    const why = categoryProblem({ maxRating: band.maxRating ?? null, minRating: band.minRating ?? null }, [{ name: (tm as { name?: string } | null)?.name ?? 'This player', gender: null, dob: null, rating: next.rating }], new Date());
    if (why) return res.status(400).json({ error: why, code: 'CATEGORY' });
  }
  let saved: ReturnType<typeof cleanFedEntry> = null;
  const w = await writeSettings(id, (cur) => {
    const map: FederationMap = { ...federationOf(cur) };
    saved = cleanFedEntry(body, map[team]);
    if (saved) map[team] = saved; else delete map[team];
    return { ...cur, v: 1, federation: map };
  }, { columns: { updated_at: new Date().toISOString() } });
  if (!w.ok) return res.status(404).json({ error: 'Tournament not found' });
  return res.json({ ok: true, team_id: team, fed: saved });
}
