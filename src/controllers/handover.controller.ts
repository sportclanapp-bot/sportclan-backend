/**
 * P2C-9 (Dipak, 1 Dec 2026: A) · handing a tournament over, with an accept step.
 *   GET    /tournaments/:id/handover              — the pending one (the owner, the person asked, organisers)
 *   POST   /tournaments/:id/handover { user_id }  — the owner asks someone to take it over
 *   POST   /tournaments/:id/handover/answer { answer: 'accept' | 'decline' } — the person asked
 *   DELETE /tournaments/:id/handover              — the owner takes the offer back
 * On accept the person owns the tournament (and its events) and the old owner stays on as a co-organiser. A pending
 * handover is a tournament_changes row (kind 'handover', open until answered; organisers see it in the history).
 * A stranded tournament (an owner who's gone) still goes through support → an admin's reassign.
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { rootTournamentId } from '../utils/tournamentEvents';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { notifyUsers } from '../utils/notify';
import { isUuid } from '../utils/uuid';

type Pending = { id: string; actor_id: string; after: { to: string } ; created_at: string };
async function pendingOf(root: string): Promise<Pending | null> {
  const { data, error } = await supabase.from('tournament_changes').select('id, actor_id, after, created_at')
    .eq('tournament_id', root).eq('kind', 'handover').is('closed_at', null).order('created_at', { ascending: false }).limit(1);
  return error ? null : (((data ?? []) as Pending[])[0] ?? null);
}
async function nameOf(id: string | null | undefined): Promise<string> {
  if (!id) return 'Someone';
  const { data } = await supabase.from('users').select('name').eq('id', id).maybeSingle();
  return (data as { name?: string } | null)?.name ?? 'Someone';
}

export async function getHandover(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const root = await rootTournamentId(String(req.params.id));
  const p = await pendingOf(root);
  if (!p) return res.json({ handover: null });
  if (p.after?.to !== userId && !(await isTournamentOrganiser(root, userId))) return res.json({ handover: null });
  return res.json({ handover: { to_id: p.after.to, to_name: await nameOf(p.after.to), by_id: p.actor_id, by_name: await nameOf(p.actor_id), at: p.created_at } });
}

export async function startHandover(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const root = await rootTournamentId(String(req.params.id));
    const to = req.body?.user_id;
    if (!isUuid(to)) return res.status(400).json({ error: 'Pick the person to hand it over to.', code: 'USER_REQUIRED' });
    const { data: t } = await supabase.from('tournaments').select('id, name, created_by, status').eq('id', root).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (t.created_by !== userId) return res.status(403).json({ error: 'Only the tournament’s owner can hand it over.', code: 'NOT_OWNER' });
    if (to === userId) return res.status(400).json({ error: 'You own it already — pick someone else.', code: 'SAME_USER' });
    const { data: target } = await supabase.from('users').select('id').eq('id', to).is('deleted_at', null).maybeSingle();
    if (!target) return res.status(404).json({ error: 'User not found.' });
    if (await pendingOf(root)) return res.status(409).json({ error: 'A handover is already waiting for an answer. Cancel it first.', code: 'HANDOVER_PENDING' });
    const { error } = await supabase.from('tournament_changes').insert({ tournament_id: root, kind: 'handover', actor_id: userId, public: false, after: { to } });
    if (error) return res.status(503).json({ error: 'Handing over isn’t available yet.', code: 'HANDOVER_UNAVAILABLE' });
    await notifyUsers([to], { type: 'tournament_handover', title: 'Take over a tournament?', body: `${await nameOf(userId)} wants to hand “${t.name ?? 'a tournament'}” over to you. Open it to accept or decline.`, data: { tournamentId: root } }, { actorId: userId });
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function answerHandover(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const root = await rootTournamentId(String(req.params.id));
    const answer = req.body?.answer;
    if (answer !== 'accept' && answer !== 'decline') return res.status(400).json({ error: 'Accept or decline.', code: 'BAD_ANSWER' });
    const p = await pendingOf(root);
    if (!p) return res.status(404).json({ error: 'No handover is waiting.', code: 'NO_HANDOVER' });
    if (p.after?.to !== userId) return res.status(403).json({ error: 'This handover is for someone else.', code: 'NOT_YOURS' });
    const { data: t } = await supabase.from('tournaments').select('id, name, created_by').eq('id', root).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const now = new Date().toISOString();
    if (answer === 'accept') {
      // the owner who offered it is still the owner (no one else took it meanwhile)
      if (t.created_by !== p.actor_id) {
        await supabase.from('tournament_changes').update({ closed_at: now, outcome: 'lapsed' }).eq('id', p.id);
        return res.status(409).json({ error: 'The tournament has another owner now, so this handover lapsed.', code: 'HANDOVER_LAPSED' });
      }
      await supabase.from('tournaments').update({ created_by: userId, updated_at: now }).eq('id', root);
      await supabase.from('tournaments').update({ created_by: userId }).eq('parent_id', root); // its events
      await supabase.from('tournament_organisers').delete().eq('tournament_id', root).eq('user_id', userId); // now the owner
      const { data: had } = await supabase.from('tournament_organisers').select('id').eq('tournament_id', root).eq('user_id', p.actor_id).maybeSingle();
      if (!had) await supabase.from('tournament_organisers').insert({ tournament_id: root, user_id: p.actor_id, added_by: userId });
    }
    await supabase.from('tournament_changes').update({ closed_at: now, outcome: answer === 'accept' ? 'accepted' : 'declined', after: { ...(p.after ?? {}), to_name: await nameOf(userId) } }).eq('id', p.id);
    await notifyUsers([p.actor_id], {
      type: 'tournament_handover', title: answer === 'accept' ? 'Tournament handed over' : 'Handover declined',
      body: answer === 'accept' ? `${await nameOf(userId)} now runs “${t.name ?? 'the tournament'}”. You stay on as a co-organiser.` : `${await nameOf(userId)} declined to take over “${t.name ?? 'the tournament'}”.`,
      data: { tournamentId: root },
    }, { actorId: userId });
    return res.json({ ok: true, answer });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function cancelHandover(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const root = await rootTournamentId(String(req.params.id));
  const p = await pendingOf(root);
  if (!p) return res.status(404).json({ error: 'No handover is waiting.', code: 'NO_HANDOVER' });
  if (p.actor_id !== userId) return res.status(403).json({ error: 'Only the owner who offered it can take it back.' });
  await supabase.from('tournament_changes').update({ closed_at: new Date().toISOString(), outcome: 'cancelled' }).eq('id', p.id);
  return res.json({ ok: true });
}
