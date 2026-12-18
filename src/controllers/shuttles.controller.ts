/**
 * BD-10 (badminton, AD-34, 2 Dec 2026) · the shuttles used, for the organiser's shuttle bill: an event's total over its
 * matches (each match's summary keeps its own count, from the pad's "New shuttle" notes), or a tournament with events —
 * every event's, and the sum. Organisers only; badminton only.
 * GET /tournaments/:id/shuttles → { total, matches, events?: [{ id, label, total, matches }] }
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser, userIsAdmin } from '../utils/tournamentAuth';
import { allRows, pagedRead } from '../utils/selectAll';

async function eventTotal(id: string): Promise<{ total: number; matches: number }> {
  const rows = (await allRows(() => supabase.from('matches').select('id, shuttles:score_summary->shuttles').eq('tournament_id', id).is('voided_at', null).order('id'))) as Array<{ shuttles?: { total?: unknown } | null }>;
  let total = 0, matches = 0;
  for (const r of rows) { const n = Number(r.shuttles?.total ?? 0); if (Number.isFinite(n) && n > 0) { total += n; matches++; } }
  return { total, matches };
}

export async function getShuttles(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id, is_parent, sport:sports!sport_id(slug)').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const slug = (Array.isArray((t as { sport?: unknown }).sport) ? ((t as { sport: Array<{ slug?: string }> }).sport[0]?.slug) : (t as { sport?: { slug?: string } | null }).sport?.slug) ?? null;
    if (slug !== 'badminton') return res.status(409).json({ error: 'Shuttles are counted for badminton.', code: 'NOT_BADMINTON' });
    if (!(await isTournamentOrganiser(id, userId)) && !(await userIsAdmin(userId))) return res.status(403).json({ error: 'Only an organiser sees the shuttle count.' });
    if (!(t as { is_parent?: boolean | null }).is_parent) return res.json(await eventTotal(id));
    const { data: evs } = await pagedRead(() => supabase.from('tournaments').select('id, event_label, event_order').eq('parent_id', id).order('event_order', { ascending: true, nullsFirst: false }).order('id')); // the events' own order (as the tournament page)
    const events: Array<{ id: string; label: string; total: number; matches: number }> = [];
    for (const e of (evs ?? []) as Array<{ id: string; event_label: string | null }>) events.push({ id: e.id, label: e.event_label ?? 'Event', ...(await eventTotal(e.id)) });
    return res.json({ total: events.reduce((a, e) => a + e.total, 0), matches: events.reduce((a, e) => a + e.matches, 0), events });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
