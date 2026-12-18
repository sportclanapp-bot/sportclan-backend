/**
 * P2C-17 (Dipak, 1 Dec 2026: A) · entry fees paid by UPI, outside SportClan. The organiser puts their UPI ID in the
 * tournament (settings.upi); a captain pays from their own UPI app and says "I've paid" (an optional reference);
 * the organisers confirm it (the fee is marked paid, as before) or say it wasn't received (the claim is cleared and
 * the captain told). No money passes through SportClan.
 *   GET  /tournaments/:id/my-fee                         — the caller's teams' entries here: fee, paid, claim; the UPI ID
 *   POST /tournaments/:id/entries/:entryId/paid { ref }   — a captain / co-captain says it's paid
 *   POST /tournaments/:id/entries/:entryId/paid/confirm   — an organiser confirms
 *   POST /tournaments/:id/entries/:entryId/paid/reject { note } — an organiser: not received
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isTournamentOrganiserStrict, tournamentOrganiserIds } from '../utils/tournamentAuth';
import { notifyUsers } from '../utils/notify';
import { settingsOf } from '../utils/tournamentSettings';
import { isUuid } from '../utils/uuid';
import { allRows, selectAll, selectAllIn, pagedRead } from '../utils/selectAll';

/** The teams the user captains / co-captains. N-j (Dipak, 16 Dec 2026): a failed read THROWS — it is never an empty list
 *  (that read as "no team here": the fee card vanished silently and "I've paid" said NOT_CAPTAIN). */
async function managerTeams(userId: string): Promise<string[]> {
  // no quantity caps: every team the user manages, past the 1,000-row page
  const data = await allRows<{ team_id: string }>(() => supabase.from('team_members').select('team_id').eq('user_id', userId).in('role', ['captain', 'vice_captain']), 'team_id');
  return data.map((r) => r.team_id);
}
/** N-j: what a read failure says — the card shows it with a Retry, never nothing. */
const FEE_READ_FAILED = { error: 'Couldn’t load the entry fee. Try again.', code: 'FEE_READ_FAILED' };
async function entryOf(tid: string, entryId: string) {
  const { data } = await supabase.from('tournament_entries').select('id, team_id, status, fee_paid_at, fee_claimed_at, fee_claim_ref, team:teams!team_id(name)').eq('id', entryId).eq('tournament_id', tid).maybeSingle();
  return data as { id: string; team_id: string; status: string; fee_paid_at: string | null; fee_claimed_at: string | null; fee_claim_ref: string | null; team: { name?: string } | null } | null;
}
async function captainsOf(teamId: string): Promise<string[]> {
  const { data } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId).in('role', ['captain', 'vice_captain']));
  return ((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id);
}

export async function myFee(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const tid = String(req.params.id);
  if (!isUuid(tid)) return res.status(404).json({ error: 'Tournament not found' });
  const { data: t, error: tErr } = await supabase.from('tournaments').select('id, name, entry_fee, settings').eq('id', tid).maybeSingle();
  if (tErr) return res.status(503).json(FEE_READ_FAILED); // N-j: a failed read is not "not found"
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  // N-j: the managed-teams read failing says "unavailable" (as the entries read below does), never an empty card
  let teams: string[];
  try { teams = await managerTeams(userId); } catch { return res.json({ entries: [], fee: Number(t.entry_fee ?? 0), upi: null, unavailable: true }); }
  // the teams go in chunks (a manager of hundreds of teams overflows one URL), all pages read
  let data: Array<{ id: string; team_id: string; status: string; fee_paid_at: string | null; fee_claimed_at: string | null; fee_claim_ref: string | null; team: { name?: string } | null }> = [];
  let error: unknown = null;
  if (teams.length) {
    try {
      data = await selectAllIn(teams, (c, f, to) => supabase.from('tournament_entries').select('id, team_id, status, fee_paid_at, fee_claimed_at, fee_claim_ref, team:teams!team_id(name)').eq('tournament_id', tid).in('team_id', c).in('status', ['pending', 'approved', 'waitlisted']).order('id').range(f, to)) as typeof data;
    } catch (e) { error = e; }
  }
  if (error) return res.json({ entries: [], fee: Number(t.entry_fee ?? 0), upi: null, unavailable: true });
  const upi = settingsOf(t as { settings?: unknown }).upi ?? null;
  return res.json({
    fee: Number(t.entry_fee ?? 0), upi,
    entries: ((data ?? []) as Array<Record<string, any>>).map((e) => ({ entry_id: e.id, team_id: e.team_id, team_name: e.team?.name ?? 'Your team', status: e.status, paid: !!e.fee_paid_at, claimed_at: e.fee_claimed_at ?? null, claim_ref: e.fee_claim_ref ?? null })),
  });
}

/** P2C-17 · the organisers' list of entries whose captains say they paid (not yet confirmed). Its own read, so the
 *  entries list works on a database that doesn't have the claim columns yet. */
export async function feeClaims(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const tid = String(req.params.id);
  // A5 (board audit; N-j): a failed organiser read is a failed read (503, the card says so with a Retry), never a
  // 403 "not an organiser" — the app hides the card on that.
  let organiser: boolean;
  try { organiser = await isTournamentOrganiserStrict(tid, userId); } catch { return res.status(503).json(FEE_READ_FAILED); }
  if (!organiser) return res.status(403).json({ error: 'Only an organiser sees payments.' });
  // no quantity caps: every claim, 1000 a page (the card counted only the first 1000)
  let data: Array<Record<string, any>>;
  try {
    data = await selectAll<Record<string, any>>((from, to) => supabase.from('tournament_entries').select('id, team_id, fee_claimed_at, fee_claim_ref, team:teams!team_id(name)')
      .eq('tournament_id', tid).not('fee_claimed_at', 'is', null).is('fee_paid_at', null).order('fee_claimed_at', { ascending: true }).order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{ data: Array<Record<string, any>> | null; error: unknown }>);
  } catch { return res.json({ claims: [], unavailable: true }); }
  return res.json({ claims: data.map((e) => ({ entry_id: e.id, team_id: e.team_id, team_name: e.team?.name ?? 'A team', claimed_at: e.fee_claimed_at, ref: e.fee_claim_ref ?? null })) });
}

export async function claimPaid(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const tid = String(req.params.id); const entryId = String(req.params.entryId);
    const ref = typeof req.body?.ref === 'string' ? req.body.ref.trim() : '';
    if (ref.length > 40) return res.status(400).json({ error: 'The reference is up to 40 characters.', code: 'REF_TOO_LONG' });
    const { data: t } = await supabase.from('tournaments').select('id, name, entry_fee').eq('id', tid).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(Number(t.entry_fee ?? 0) > 0)) return res.status(409).json({ error: 'This tournament has no entry fee.', code: 'NO_FEE' });
    const e = await entryOf(tid, entryId);
    if (!e) return res.status(404).json({ error: 'Entry not found' });
    let mine: string[];
    try { mine = await managerTeams(userId); } catch { return res.status(503).json({ error: 'Couldn’t check your teams. Try again.', code: 'FEE_READ_FAILED' }); } // N-j: not NOT_CAPTAIN
    if (!mine.includes(e.team_id)) return res.status(403).json({ error: 'Only the team’s captain or co-captain can say it’s paid.', code: 'NOT_CAPTAIN' });
    if (e.fee_paid_at) return res.status(409).json({ error: 'The organiser has already marked it paid.', code: 'ALREADY_PAID' });
    const { error } = await supabase.from('tournament_entries').update({ fee_claimed_at: new Date().toISOString(), fee_claim_ref: ref || null }).eq('id', entryId);
    if (error) return res.status(503).json({ error: 'Saying it’s paid isn’t available yet.', code: 'FEE_CLAIMS_UNAVAILABLE' });
    try {
      await notifyUsers(await tournamentOrganiserIds(tid), { type: 'entry_fee_claimed', title: 'Entry fee paid?', body: `${e.team?.name ?? 'A team'} says it paid ₹${Number(t.entry_fee)}${ref ? ` (ref ${ref})` : ''} for ${t.name ?? 'the tournament'}. Check and confirm.`, data: { tournamentId: tid, entryId } }, { actorId: userId });
    } catch { /* best effort */ }
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function organiserEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) { res.status(401).json({ error: 'Unauthorized' }); return null; }
  const tid = String(req.params.id); const entryId = String(req.params.entryId);
  let organiser: boolean;
  try { organiser = await isTournamentOrganiserStrict(tid, userId); } catch { res.status(503).json(FEE_READ_FAILED); return null; } // A5: not "not an organiser"
  if (!organiser) { res.status(403).json({ error: 'Only an organiser confirms payments.' }); return null; }
  const e = await entryOf(tid, entryId);
  if (!e) { res.status(404).json({ error: 'Entry not found' }); return null; }
  const { data: t } = await supabase.from('tournaments').select('name, entry_fee').eq('id', tid).maybeSingle();
  return { userId, tid, entryId, e, t: t as { name?: string; entry_fee?: number } | null };
}

export async function confirmPaid(req: Request, res: Response) {
  const x = await organiserEntry(req, res); if (!x) return;
  const { error } = await supabase.from('tournament_entries').update({ fee_paid_at: new Date().toISOString(), fee_marked_by: x.userId }).eq('id', x.entryId);
  if (error) return res.status(503).json({ error: 'Couldn’t mark it paid. Try again.', code: 'FEE_SAVE_FAILED' }); // A5 sibling: never "ok" unsaved
  try { await notifyUsers(await captainsOf(x.e.team_id), { type: 'entry_fee_confirmed', title: 'Entry fee received', body: `The organiser has your ₹${Number(x.t?.entry_fee ?? 0)} for ${x.t?.name ?? 'the tournament'}.`, data: { tournamentId: x.tid } }, { actorId: x.userId }); } catch { /* best effort */ }
  return res.json({ ok: true });
}

export async function rejectPaid(req: Request, res: Response) {
  const x = await organiserEntry(req, res); if (!x) return;
  if (!x.e.fee_claimed_at) return res.status(409).json({ error: 'The team hasn’t said it paid.', code: 'NO_CLAIM' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 120) : '';
  const { error } = await supabase.from('tournament_entries').update({ fee_claimed_at: null, fee_claim_ref: null }).eq('id', x.entryId);
  if (error) return res.status(503).json({ error: 'Couldn’t save that. Try again.', code: 'FEE_SAVE_FAILED' }); // A5 sibling
  try { await notifyUsers(await captainsOf(x.e.team_id), { type: 'entry_fee_not_received', title: 'Entry fee not received', body: `The organiser hasn’t received your payment for ${x.t?.name ?? 'the tournament'}${note ? ` — ${note}` : ''}. Check with them, then say it’s paid again.`, data: { tournamentId: x.tid } }, { actorId: x.userId }); } catch { /* best effort */ }
  return res.json({ ok: true });
}
