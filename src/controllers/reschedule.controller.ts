/**
 * P2C-5 (Dipak, 1 Dec 2026: B) · moving many fixtures at once.
 *   POST /tournaments/:id/move-matches { from_date, to_date, first_start, grounds?, reason? }
 *     — every match of that day (India time; on those grounds when given) still to play moves to the new date: the
 *       first one starts at first_start and the rest keep their order, grounds and gaps.
 *   POST /tournaments/:id/postpone { days, reason? }
 *     — every match still to play and the tournament's dates (start, end, entries deadline) move N days later;
 *       settings.postponed keeps it for the banner until the new start.
 * Organisers only; a tournament made of events moves together. Clashes (the same ground taken at the new time) are
 * warned, never refused (E64 decision 14). Everyone in a moved match is told once; the history lists it (P2C-8).
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { mustRead } from '../utils/mustRead';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { familyIds, rootTournamentId } from '../utils/tournamentEvents';
import { selectAllIn, pagedRead, pagedReadIn } from '../utils/selectAll';
import { notifyUsers, matchAudienceIds } from '../utils/notify';
import { groundClashes, teamClashes } from '../utils/groundClash';
import { writeSettings } from '../utils/settingsKeys';
import { logChange } from '../utils/tournamentChanges';
import { isUuid } from '../utils/uuid';
import type { TournamentSettings } from '../utils/tournamentSettings';
import { sportTerms } from '../utils/sportTerms';
import { getSport, normSportSlug } from '../utils/sportCache';
import { freezeAgeDay } from '../utils/eligibilityLock';

const IST_MS = 330 * 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const istDay = (iso: string) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(0, 10);
/** An India-time date + HH:MM as an instant. */
export const istInstant = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+05:30`);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

type M = { id: string; tournament_id: string; status: string; voided_at: string | null; scheduled_at: string | null; ground_label: string | null; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; called_at?: string | null; not_needed?: boolean | null };
const COLS = 'id, tournament_id, status, voided_at, scheduled_at, ground_label, team_a_id, team_b_id, team_a_name, team_b_name, called_at';
const toPlay = (m: M) => m.status === 'scheduled' && !m.voided_at && !!m.scheduled_at;

/** P2C-5 · the plan: each match's new time (pure). Order, grounds and gaps kept; the first at `first`. */
export function planMove(ms: Array<{ id: string; scheduled_at: string }>, first: number): Array<{ id: string; at: string }> {
  if (!ms.length) return [];
  const sorted = [...ms].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || a.id.localeCompare(b.id));
  const shift = first - Date.parse(sorted[0]!.scheduled_at);
  return sorted.map((m) => ({ id: m.id, at: new Date(Date.parse(m.scheduled_at) + shift).toISOString() }));
}

async function family(id: string) {
  const root = await rootTournamentId(id);
  const ids = await familyIds(root);
  const ms = (await selectAllIn(ids, (c, f, to) => supabase.from('matches').select(COLS).in('tournament_id', c).order('id').range(f, to))) as M[];
  return { root, ids, ms };
}
async function tellMoved(moved: M[], actorId: string, title: string, body: string, tournamentId: string): Promise<void> {
  try {
    const people = new Set<string>();
    for (const m of moved) for (const u of await matchAudienceIds(m.id, m.team_a_id, m.team_b_id)) people.add(u);
    if (people.size) await notifyUsers([...people], { type: 'tournament_updated', title, body, data: { tournamentId } }, { actorId });
  } catch { /* best effort */ }
}

/** F-B-7 (badminton BM-103): a day with nothing to move, in the sport's words ("…(and court)." — it said "ground" everywhere). */
export function nothingToMoveWords(sport: string | null | undefined): string {
  return `No match still to play on that day (and ${sportTerms(sport).area.toLowerCase()}).`;
}

export async function moveMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { from_date, to_date, first_start } = req.body ?? {};
    const grounds = Array.isArray(req.body?.grounds) ? (req.body.grounds as unknown[]).filter((g): g is string => typeof g === 'string' && !!g.trim()).map((g) => g.trim().toLowerCase()) : [];
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (!DATE_RE.test(String(from_date)) || !DATE_RE.test(String(to_date))) return res.status(400).json({ error: 'The day to move and the new date, as YYYY-MM-DD.', code: 'BAD_DATE' });
    if (!TIME_RE.test(String(first_start))) return res.status(400).json({ error: 'The first start as HH:MM (24-hour).', code: 'BAD_TIME' });
    const f = await family(id);
    if (!(await isTournamentOrganiser(f.root, userId))) return res.status(403).json({ error: 'Only an organiser can move matches.' });
    const moving = f.ms.filter((m) => toPlay(m) && !m.called_at && istDay(m.scheduled_at!) === from_date && (!grounds.length || grounds.includes(String(m.ground_label ?? '').trim().toLowerCase())));
    if (!moving.length) {
      const { data: root } = await supabase.from('tournaments').select('sport_id').eq('id', f.root).maybeSingle();
      const slug = normSportSlug((await getSport((root as { sport_id?: string } | null)?.sport_id ?? null))?.slug ?? '');
      return res.status(409).json({ error: nothingToMoveWords(slug), code: 'NOTHING_TO_MOVE' });
    }
    const first = istInstant(String(to_date), String(first_start));
    if (!Number.isFinite(first)) return res.status(400).json({ error: 'That date and time don’t exist.', code: 'BAD_DATE' });
    const plan = planMove(moving as Array<{ id: string; scheduled_at: string }>, first);
    for (const p of plan) await supabase.from('matches').update({ scheduled_at: p.at }).eq('id', p.id).eq('status', 'scheduled');
    // clashes at the new times: warned, never refused
    const { data: t, error: lenErr } = await supabase.from('tournaments').select('match_duration_minutes').eq('id', f.root).maybeSingle();
    const len = Number((t as { match_duration_minutes?: number } | null)?.match_duration_minutes ?? 60) || 60;
    const after = (await family(id)).ms;
    const moved = new Set(plan.map((p) => p.id));
    const warnings: string[] = [];
    // Board audit round 2 (class sweep): the moves are saved; a failed read is said, never an empty "no clashes"
    if (lenErr) warnings.push('The clashes at the new times couldn’t be checked just now — look over the day’s fixtures.');
    for (const m of after.filter((x) => moved.has(x.id))) for (const c of groundClashes(m as never, after.filter((x) => !moved.has(x.id)) as never, len)) warnings.push(c.message);
    // F-R1-7: and a team now in two matches at once
    for (const m of after.filter((x) => moved.has(x.id))) for (const c of teamClashes(m as never, after.filter((x) => !moved.has(x.id)) as never, len)) warnings.push(c.message);
    await logChange({ tournament_id: f.root, kind: 'fixtures_moved', actor_id: userId, reason: reason || null, after: { count: plan.length, from: from_date, to: to_date, first_start, grounds: grounds.length ? grounds : null } });
    await tellMoved(moving, userId, 'Matches moved', `${plan.length} match${plan.length === 1 ? '' : 'es'} of ${from_date} now on ${to_date}, the first at ${first_start}${reason ? ` — ${reason}` : ''}.`, f.root);
    return res.json({ moved: plan.length, warnings });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function postponeTournament(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const days = Number(req.body?.days);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (!Number.isInteger(days) || days < 1) return res.status(400).json({ error: 'A whole number of days, 1 or more.', code: 'BAD_DAYS' });
    const f = await family(id);
    if (!(await isTournamentOrganiser(f.root, userId))) return res.status(403).json({ error: 'Only an organiser can postpone the tournament.' });
    // board audit round 2 (class sweep): a failed read is never "not finished, no dates" (matches moved, dates not)
    const ts = await mustRead(supabase.from('tournaments').select('id, status, start_date, end_date, registration_deadline, settings').in('id', f.ids), 'the tournament\u2019s dates');
    const rows = (ts ?? []) as Array<{ id: string; status: string; start_date: string | null; end_date: string | null; registration_deadline: string | null; settings: unknown }>;
    if (rows.some((r) => r.id === f.root && (r.status === 'completed' || r.status === 'cancelled'))) return res.status(409).json({ error: 'The tournament is finished.', code: 'TOURNAMENT_FINISHED' });
    const moving = f.ms.filter((m) => toPlay(m) && !m.called_at);
    if (moving.some((m) => !Number.isFinite(Date.parse(m.scheduled_at!) + days * 864e5))) return res.status(400).json({ error: 'That’s further ahead than the calendar goes.', code: 'BAD_DAYS' });
    // Re-audit round 8 B2 (SEC-W-3m): a postponement moves start_date — like editing it, it first freezes the day ages
    // are counted on (from the start date each event has now) wherever the event is locked and age-limited but the day
    // isn't stamped. Each postponement re-read a confirmed private player's age on a day the organiser chose. A day that
    // can't be frozen stops the postponement before anything moves.
    for (const r of rows) {
      if (!(await freezeAgeDay(r))) return res.status(503).json({ error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' });
    }
    for (const m of moving) await supabase.from('matches').update({ scheduled_at: new Date(Date.parse(m.scheduled_at!) + days * 864e5).toISOString() }).eq('id', m.id).eq('status', 'scheduled');
    const now = new Date().toISOString();
    for (const r of rows) {
      await supabase.from('tournaments').update({
        ...(r.start_date ? { start_date: addDays(r.start_date.slice(0, 10), days) } : {}),
        ...(r.end_date ? { end_date: addDays(r.end_date.slice(0, 10), days) } : {}),
        ...(r.registration_deadline ? { registration_deadline: new Date(Date.parse(r.registration_deadline) + days * 864e5).toISOString() } : {}),
        updated_at: now,
      }).eq('id', r.id);
      await writeSettings(r.id, (cur) => {
        const was = (cur as { postponed?: { days?: number } }).postponed?.days ?? 0;
        return { ...cur, postponed: { days: was + days, reason: reason || null, at: now } } as TournamentSettings;
      }, { columns: { updated_at: now } });
    }
    await logChange({ tournament_id: f.root, kind: 'tournament_postponed', actor_id: userId, reason: reason || null, after: { days, count: moving.length } });
    const root = rows.find((r) => r.id === f.root);
    const newStart = root?.start_date ? addDays(root.start_date.slice(0, 10), days) : null;
    // everyone entered hears once (not just the moved matches' people)
    try {
      const { data: ents } = await pagedRead(() => supabase.from('tournament_entries').select('team_id').in('tournament_id', f.ids).in('status', ['approved', 'pending', 'waitlisted']));
      const teamIds = [...new Set(((ents ?? []) as Array<{ team_id: string }>).map((e) => e.team_id))];
      const { data: mem } = teamIds.length ? await pagedReadIn(teamIds, (c) => supabase.from('team_members').select('user_id').in('team_id', c)) : { data: [] };
      const people = [...new Set(((mem ?? []) as Array<{ user_id: string }>).map((x) => x.user_id))];
      if (people.length) await notifyUsers(people, { type: 'tournament_updated', title: 'Tournament postponed', body: `Postponed by ${days} day${days === 1 ? '' : 's'}${newStart ? ` — it now starts on ${newStart}` : ''}${reason ? ` (${reason})` : ''}. Every match still to play moved with it.`, data: { tournamentId: f.root } }, { actorId: userId });
    } catch { /* best effort */ }
    return res.json({ moved: moving.length, days, start_date: newStart });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
