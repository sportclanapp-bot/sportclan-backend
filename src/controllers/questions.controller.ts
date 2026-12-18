/**
 * P2C-7 (Dipak, 1 Dec 2026) · "Question this result": either team's captain (or vice-captain) can question a finished
 * tournament result within 24 hours of its end, with a reason. The organisers are told and decide: the result stands,
 * it's corrected (P2C-6: the match reopens for correction), or the match is replayed (voided with the reason, and a
 * fresh copy of the fixture put in its place — the existing replace flow). Both teams hear the decision. Each
 * question is a row of tournament_changes (kind 'result_question'; organisers and the two teams see it).
 *
 *   POST /matches/:id/question { reason }                 · GET /matches/:id/question
 *   POST /matches/:id/question/decide { decision, note }  · GET /tournaments/:id/questions (organisers)
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { ReadFailed } from '../utils/mustRead';
import { isTournamentOrganiser, tournamentOrganiserIds } from '../utils/tournamentAuth';
import { notifyUsers } from '../utils/notify';
import { invokeController } from '../utils/invokeController';
import { startCorrection, voidMatch } from './matches.controller';
import { replaceVoidedMatch } from './matchReplace.controller';
import { allRows, pagedRead } from '../utils/selectAll';
import { sideTexts } from '../utils/matchNames';
import { plural } from '../utils/plural';

export const QUESTION_HOURS = 24;
export const DECISIONS = ['stands', 'correct', 'replay'] as const;
type Decision = typeof DECISIONS[number];

/** P2C-7 · may this match still be questioned (finished, not voided, within 24 h of its end)? */
export function questionWindowOpen(m: { status?: string | null; voided_at?: string | null; completed_at?: string | null; updated_at?: string | null }, now = Date.now()): boolean {
  if (m.status !== 'completed' || m.voided_at) return false;
  const end = Date.parse(String(m.completed_at ?? m.updated_at ?? ''));
  return Number.isFinite(end) && now - end <= QUESTION_HOURS * 3600_000;
}

const names = (m: { team_a_name?: string | null; team_b_name?: string | null }) => { const n = sideTexts({ a: m.team_a_name?.trim() || null, b: m.team_b_name?.trim() || null }); return `${n.A} v ${n.B}`; };
async function captainOf(matchTeams: Array<string | null>, userId: string): Promise<string | null> {
  const ids = matchTeams.filter(Boolean) as string[];
  if (!ids.length) return null;
  const { data } = await supabase.from('team_members').select('team_id, role').eq('user_id', userId).in('team_id', ids);
  const row = ((data ?? []) as Array<{ team_id: string; role: string }>).find((r) => r.role === 'captain' || r.role === 'vice_captain');
  return row?.team_id ?? null;
}
async function membersOf(teamIds: Array<string | null>): Promise<string[]> {
  const ids = teamIds.filter(Boolean) as string[];
  if (!ids.length) return [];
  const { data } = await pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', ids));
  return [...new Set(((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id))];
}
async function openQuestion(matchId: string) {
  const { data, error } = await supabase.from('tournament_changes').select('id, tournament_id, actor_id, reason, before, created_at')
    .eq('match_id', matchId).eq('kind', 'result_question').is('closed_at', null).maybeSingle();
  if (error) throw new ReadFailed('the open question', error); // board audit round 2: a failed read is never "none open" (a second one asked)
  return data as { id: string; tournament_id: string; actor_id: string; reason: string; before: { team_id?: string } | null; created_at: string } | null;
}

export async function askQuestion(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3) return res.status(400).json({ error: 'Say what’s wrong with the result (the organisers read it).', code: 'REASON_REQUIRED' });
    if (reason.length > 500) return res.status(400).json({ error: 'Keep it under 500 characters.', code: 'REASON_TOO_LONG' });
    const { data: m } = await supabase.from('matches').select('id, tournament_id, status, voided_at, completed_at, updated_at, team_a_id, team_b_id, team_a_name, team_b_name').eq('id', id).maybeSingle();
    if (!m) return res.status(404).json({ error: 'Match not found' });
    if (!m.tournament_id) return res.status(409).json({ error: 'Only a tournament result can be questioned here.', code: 'NOT_TOURNAMENT' });
    const team = await captainOf([m.team_a_id, m.team_b_id], userId);
    if (!team) return res.status(403).json({ error: 'Only a captain of either team can question the result.', code: 'NOT_CAPTAIN' });
    if (!questionWindowOpen(m)) return res.status(409).json({ error: `A result can be questioned until ${plural(QUESTION_HOURS, 'hour')} after the match.`, code: 'QUESTION_WINDOW_CLOSED' });
    if (await openQuestion(id)) return res.status(409).json({ error: 'This result is already being looked at by the organisers.', code: 'QUESTION_OPEN' });
    const { data: row, error } = await supabase.from('tournament_changes').insert({
      tournament_id: m.tournament_id, match_id: id, kind: 'result_question', actor_id: userId, reason, public: false, before: { team_id: team },
    }).select('id, created_at').single();
    if (error || !row) return res.status(503).json({ error: 'Questioning a result isn’t available yet.', code: 'QUESTIONS_UNAVAILABLE' });
    try {
      const teamName = team === m.team_a_id ? m.team_a_name : m.team_b_name;
      const other = team === m.team_a_id ? m.team_b_id : m.team_a_id;
      await notifyUsers([...new Set([...(await tournamentOrganiserIds(m.tournament_id)), ...(await membersOf([other]))])], {
        type: 'result_questioned', title: 'A result was questioned',
        body: `${names(m)}: ${teamName ?? 'a team'} questions the result — “${reason}”.`, data: { matchId: id, tournamentId: m.tournament_id, screen: 'MatchDetail' },
      }, { actorId: userId });
    } catch { /* best effort */ }
    return res.json({ question: { id: (row as { id: string }).id, reason, team_id: team, at: (row as { created_at: string }).created_at } });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getQuestion(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const { data: m } = await supabase.from('matches').select('id, tournament_id, team_a_id, team_b_id, status, voided_at, completed_at, updated_at').eq('id', id).maybeSingle();
  if (!m?.tournament_id) return res.json({ question: null, can_ask: false });
  const org = await isTournamentOrganiser(m.tournament_id, userId);
  const team = await captainOf([m.team_a_id, m.team_b_id], userId);
  const inMatch = org || !!team || (await membersOf([m.team_a_id, m.team_b_id])).includes(userId);
  const { data: rows } = await supabase.from('tournament_changes').select('id, actor_id, reason, before, after, created_at, closed_at, outcome')
    .eq('match_id', id).eq('kind', 'result_question').order('created_at', { ascending: false }).limit(1);
  const q = ((rows ?? []) as Array<Record<string, any>>)[0] ?? null;
  const open = q && !q.closed_at;
  return res.json({
    question: q && inMatch ? { id: q.id, reason: q.reason, team_id: q.before?.team_id ?? null, at: q.created_at, open: !!open, outcome: q.outcome ?? null, note: q.after?.note ?? null } : null,
    can_ask: !!team && !open && questionWindowOpen(m),
    can_decide: org && !!open,
  });
}

export async function decideQuestion(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const decision = req.body?.decision as Decision;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    if (!DECISIONS.includes(decision)) return res.status(400).json({ error: 'Decide: the result stands, correct it, or replay the match.', code: 'BAD_DECISION' });
    const q = await openQuestion(id);
    if (!q) return res.status(404).json({ error: 'There’s no open question on this result.', code: 'NO_QUESTION' });
    if (!(await isTournamentOrganiser(q.tournament_id, userId))) return res.status(403).json({ error: 'Only an organiser decides.' });
    const why = `Questioned: ${q.reason}${note ? ` · ${note}` : ''}`;
    let extra: Record<string, unknown> = {};
    if (decision === 'correct') {
      const shown = typeof req.body?.later_rounds_key === 'string' ? { later_rounds_key: req.body.later_rounds_key } : {}; // closing check N1: the key shown
      const r = await invokeController<Record<string, unknown>>(startCorrection, { userId, params: { id }, body: { reason: why, later_rounds_ok: req.body?.later_rounds_ok === true, ...shown } }); // CH-020 (b): the warning seen on "Correct it"
      if (r.status !== 200) return res.status(r.status).json(r.body);
    } else if (decision === 'replay') {
      // Dipak, 17 Dec 2026 (decision 1): the replay (a void, then the fresh copy) asks about later Swiss rounds as a correction does
      const ok = req.body?.later_rounds_ok === true; const key = typeof req.body?.later_rounds_key === 'string' ? { later_rounds_key: req.body.later_rounds_key } : {};
      const v = await invokeController<Record<string, unknown>>(voidMatch, { userId, params: { id }, body: { reason: `Replay ordered · ${why}`, later_rounds_ok: ok, ...key } });
      if (v.status !== 200) return res.status(v.status).json(v.body);
      // closing check N1 (18 Dec 2026): the fresh copy takes the same key as the void (the warning shown, asked again if it changed)
      const r = await invokeController<Record<string, any>>(replaceVoidedMatch, { userId, params: { id }, body: { later_rounds_ok: ok, ...key } });
      if (r.status !== 200) return res.status(r.status).json({ ...(r.body as object), voided: true });
      extra = { replay_id: r.body?.match?.id ?? null };
    }
    await supabase.from('tournament_changes').update({ closed_at: new Date().toISOString(), outcome: decision, after: { note: note || null, by: userId, ...extra } }).eq('id', q.id);
    try {
      const { data: m } = await supabase.from('matches').select('team_a_id, team_b_id, team_a_name, team_b_name').eq('id', id).maybeSingle();
      if (m) {
        const words = decision === 'stands' ? 'the result stands' : decision === 'correct' ? 'the result is being corrected' : 'the match will be replayed';
        await notifyUsers(await membersOf([m.team_a_id, m.team_b_id]), {
          type: 'result_question_decided', title: 'Question decided', body: `${names(m)}: ${words}${note ? ` — ${note}` : ''}.`,
          data: { matchId: id, tournamentId: q.tournament_id, screen: 'MatchDetail' },
        }, { actorId: userId });
      }
    } catch { /* best effort */ }
    return res.json({ ok: true, decision, ...extra });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function listQuestions(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const tid = String(req.params.id);
  if (!(await isTournamentOrganiser(tid, userId))) return res.status(403).json({ error: 'Only an organiser sees the questions.' });
  const rows = (await allRows(() => supabase.from('tournament_changes').select('id, match_id, actor_id, reason, before, after, created_at, closed_at, outcome')
    .eq('tournament_id', tid).eq('kind', 'result_question'), 'created_at')) as Array<Record<string, any>>;
  const mids = [...new Set(rows.map((r) => r.match_id).filter(Boolean))];
  const { data: ms } = mids.length ? await supabase.from('matches').select('id, team_a_name, team_b_name, round, group_label').in('id', mids) : { data: [] };
  const byId = new Map(((ms ?? []) as Array<Record<string, any>>).map((m) => [m.id, m]));
  const list = rows.map((r) => ({ id: r.id, match_id: r.match_id, match: byId.has(r.match_id) ? names(byId.get(r.match_id) as Record<string, any>) : 'A match', reason: r.reason, team_id: r.before?.team_id ?? null, at: r.created_at, open: !r.closed_at, outcome: r.outcome ?? null, note: r.after?.note ?? null }))
    .sort((a, b) => Number(b.open) - Number(a.open) || String(b.at).localeCompare(String(a.at)));
  return res.json({ questions: list });
}
