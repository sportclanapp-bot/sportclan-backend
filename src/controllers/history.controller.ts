/**
 * P2C-8 (Dipak, 1 Dec 2026: B) · GET /tournaments/:id/history?offset=&limit= — newest first, a page at a time
 * (no cap on how far back). Organisers see every change; everyone else the result and fixture changes.
 */
import { seesCorrection } from '../utils/correctionMask'; // audit D3
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { changeText } from '../utils/tournamentChanges';

export async function getTournamentHistory(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const limit = Math.max(1, Number(req.query.limit ?? 50) || 50);
    const org = await seesCorrection(id, userId); // the organisers — and admins, who may open / cancel a correction (D3 review nit)
    let qy = supabase.from('tournament_changes').select('id, kind, actor_id, match_id, reason, before, after, public, created_at, closed_at, outcome')
      .eq('tournament_id', id).order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit);
    // audit D3: a result being corrected is the organisers' to see until the corrected one is in
    if (!org) qy = qy.eq('public', true).or('kind.neq.result_correction,closed_at.not.is.null');
    const { data, error } = await qy;
    if (error) return res.json({ history: [], has_more: false, unavailable: true });
    const rows = (data ?? []) as Array<Record<string, any>>;
    const page = rows.slice(0, limit);
    const mids = [...new Set(page.map((r) => r.match_id).filter(Boolean))];
    const tids = [...new Set(page.flatMap((r) => [r.before?.team_id, r.after?.team_id, r.after?.winner_team_id, r.after?.in, r.before?.out]).filter(Boolean))];
    const uids = [...new Set(page.map((r) => r.actor_id).filter(Boolean))];
    const [ms, ts, us] = await Promise.all([
      mids.length ? supabase.from('matches').select('id, team_a_name, team_b_name').in('id', mids) : Promise.resolve({ data: [] }),
      tids.length ? supabase.from('teams').select('id, name').in('id', tids) : Promise.resolve({ data: [] }),
      uids.length ? supabase.from('users').select('id, name').in('id', uids) : Promise.resolve({ data: [] }),
    ]);
    // BD-12 review: a tie-break change reads in the sport's words — its sport read only when the page has one.
    const tbChange = page.some((r) => r.kind === 'settings_changed' && Array.isArray(r.after?.changes) && r.after.changes.some((c: { key?: string }) => c?.key === 'tiebreaker_rules'));
    const sport = tbChange ? (((await supabase.from('tournaments').select('sport:sport_id (slug)').eq('id', id).maybeSingle()).data as { sport?: { slug?: string | null } | null } | null)?.sport?.slug ?? null) : null;
    const mBy = new Map(((ms.data ?? []) as Array<Record<string, any>>).map((m) => [m.id, m]));
    const tBy = new Map(((ts.data ?? []) as Array<{ id: string; name: string | null }>).map((t) => [t.id, t.name ?? 'A team']));
    const uBy = new Map(((us.data ?? []) as Array<{ id: string; name: string | null }>).map((u) => [u.id, u.name ?? 'Someone']));
    const history = page.map((r) => ({
      id: r.id, kind: r.kind, at: r.created_at, public: !!r.public, match_id: r.match_id ?? null,
      by: r.actor_id ? uBy.get(r.actor_id) ?? 'Someone' : null,
      text: changeText(r as never, { match: (mid) => (mid ? mBy.get(mid) ?? null : null), team: (tid) => (tid ? tBy.get(tid) ?? 'A team' : 'A team'), sport }),
    }));
    return res.json({ history, has_more: rows.length > limit, offset, organiser: org });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
