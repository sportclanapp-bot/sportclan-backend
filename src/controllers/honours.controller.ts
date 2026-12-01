/** Q51 (Dipak, 21 Nov 2026): the "Honours" line on a team's page and a player's profile (utils/honours). */
import type { Request, Response } from 'express';
import { honoursOfTeams, honoursOfUser } from '../utils/honours';
import { targetUserHidden } from '../utils/blocks';
import { supabase } from '../utils/supabase';
import { captureError } from '../utils/sentry';
import { allRows, inParallel, selectAllIn } from '../utils/selectAll';
import { settingsOf } from '../utils/tournamentSettings';
import { writeSettings } from '../utils/settingsKeys';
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

/**
 * E64 decisions D-29.4 (L3 G7 F-028-1): a completed tournament's computed award winners, worked out once.
 * Stored on the tournament when it completes (`settings.computed_awards`: jsonb, no migration; a key the
 * organiser's settings edits can't send — they're refused as unknown and merged over the stored ones, so it
 * stays), and read from there by every profile. Only the winners who are people are kept (a fair-play award
 * names a team).
 */
export type StoredAward = { title: string; value: string | null; user_ids: string[] };
export type StoredAwards = { at: string; list: StoredAward[] };

/** The computed awards of one tournament, from its leader boards (null: no such tournament). */
export async function computeAwardsOf(tournamentId: string): Promise<StoredAward[] | null> {
  const L = await loadLeaders(tournamentId);
  if (!L) return null;
  return computedAwards(L.slug, L.boards, null, [], L.teamMap)
    .map((a) => ({ title: a.title, value: a.value, user_ids: [...new Set(a.winners.map((w) => w.user_id).filter((x): x is string => !!x))] }))
    .filter((a) => a.user_ids.length > 0);
}

/** A completed tournament that was stored before D-29.4 has nothing stored: worked out once per process (it doesn't change). */
const onceComputed = new Map<string, { at: number; p: Promise<StoredAward[] | null> }>();
/** L3 DC-6: how many tournaments' copies are kept in memory (the oldest leaves first; not a limit on any list), and for how long. */
export const COMPUTED_AWARDS_KEPT = 2000;
const COMPUTED_AWARDS_TTL_MS = 6 * 3600_000;
/** Tests: forget what this process worked out. */
export function forgetComputedAwards(): void { onceComputed.clear(); }

/**
 * Called where a tournament completes (crowned, or completed by hand): store its computed awards once.
 * Not for a tournament made of events (each event has its own) or one that isn't completed.
 */
export async function storeComputedAwards(tournamentId: string): Promise<StoredAwards | null> {
  const { data } = await supabase.from('tournaments').select('id, is_parent, status').eq('id', tournamentId).maybeSingle();
  const t = data as { id: string; is_parent?: boolean | null; status?: string | null } | null;
  if (!t || t.is_parent || t.status !== 'completed') return null;
  // E64 final L3 FC-S3: stamped BEFORE the leader boards are read, so of two runs at once (two result corrections a
  // second apart) the one that read the later results has the later stamp — and a run never stores over a newer one.
  const at = new Date().toISOString();
  const list = await computeAwardsOf(tournamentId);
  if (!list) return null;
  const stored: StoredAwards = { at, list };
  // The settings as they are now (read just before the write), with the awards beside them. E64 final 45 (L3
  // DC-7, FC-S1): the write lands only on the settings it was built from (their revision), else it reads again.
  const w = await writeSettings(tournamentId, (cur) => {
    const have = (cur as { computed_awards?: Partial<StoredAwards> }).computed_awards?.at;
    return typeof have === 'string' && have > at ? null : { ...cur, computed_awards: stored };
  });
  if (!w.ok) return null; // a newer run stored its list: kept
  // L3 DC-1 / DC-6: a copy this process worked out before is dropped (the stored list is read from now on).
  onceComputed.delete(tournamentId);
  return stored;
}

/** The stored computed awards of a completed tournament, else worked out once (cached by id). */
function computedOf(t: TAward): Promise<StoredAward[] | null> {
  const s = (settingsOf(t as { settings?: unknown }) as { computed_awards?: Partial<StoredAwards> }).computed_awards;
  if (s && Array.isArray(s.list)) return Promise.resolve(s.list);
  const hit = onceComputed.get(t.id);
  if (hit && Date.now() - hit.at < COMPUTED_AWARDS_TTL_MS) return hit.p;
  const p = computeAwardsOf(t.id);
  const entry = { at: Date.now(), p };
  onceComputed.delete(t.id);
  onceComputed.set(t.id, entry);
  if (onceComputed.size > COMPUTED_AWARDS_KEPT) onceComputed.delete(onceComputed.keys().next().value as string);
  p.catch(() => { if (onceComputed.get(t.id) === entry) onceComputed.delete(t.id); }); // a failed one is tried again next time
  return p;
}

/** The organiser's awards naming this account, in completed tournaments. */
async function pickedOfUser(userId: string): Promise<AwardHonour[]> {
  // L3 DC-3: the awards list itself (`settings->awards @> …`), which migration 179's GIN index on completed
  // tournaments answers; without the index the same read still works (a scan, as before).
  const picked = await allRows<TAward>(() => supabase.from('tournaments').select(TA_COLS)
    .eq('status', 'completed').filter('settings->awards', 'cs', JSON.stringify([{ user_id: userId }])));
  return pickedAwardsOf(userId, picked);
}

/** The computed awards this player won: in the completed tournaments he played in (a squad, else a member of an approved team). */
async function computedOfUser(userId: string): Promise<AwardHonour[]> {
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
    // E64 decisions D-29.5 (F-028-2): one tournament that fails is left out (logged), not every award.
    let list: StoredAward[] | null;
    try { list = await computedOf(t); } catch (err) {
      console.warn('[awards] a tournament\'s computed awards could not be read; left out:', t.id, (err as Error)?.message); // eslint-disable-line no-console
      captureError(err as Error, { where: 'awardHonoursOfUser', tournamentId: t.id });
      return;
    }
    for (const a of list ?? []) {
      if (a.user_ids.includes(userId)) computed.push({ tournament_id: t.id, tournament_name: tName(t), title: a.title, value: a.value, computed: true, date: tDate(t) });
    }
  });
  return computed;
}

export async function awardHonoursOfUser(userId: string): Promise<AwardHonour[]> {
  // D-29.5: the organiser's awards and the computed ones are read apart — one failing doesn't drop the other.
  const keep = (where: string) => (err: unknown) => { captureError(err as Error, { where }); return [] as AwardHonour[]; };
  const [computed, picked] = await Promise.all([computedOfUser(userId).catch(keep('awardHonoursOfUser.computed')), pickedOfUser(userId).catch(keep('awardHonoursOfUser.picked'))]);
  return [...computed, ...picked].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')
    || (a.computed === b.computed ? 0 : a.computed ? -1 : 1) || a.tournament_name.localeCompare(b.tournament_name) || a.title.localeCompare(b.title));
}
