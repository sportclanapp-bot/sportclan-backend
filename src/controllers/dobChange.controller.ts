/**
 * Phase 5 security, SEC-W-3 root fix (Dipak's decision, 14 Dec 2026): after a person's first 7 days, a date-of-birth
 * change is a REQUEST that an admin approves (utils/dobChange). One waiting request a person; a new one replaces it.
 *
 *   GET    /users/me/dob-request                 → { free_until, editable, pending }
 *   POST   /users/me/dob-request   { dob }       → the waiting request
 *   DELETE /users/me/dob-request                 → the waiting request withdrawn
 *   GET    /admin/dob-requests?status=pending    → the requests (admin)
 *   POST   /admin/dob-requests/:id/:action       → approve | decline  { note?, override?, reason? } (admin)
 *
 * AD-DOB-COOLDOWN (Dipak, 15 Dec 2026): one approved change per 30 days (utils/dobChange). GET says when the next can
 * be approved without an override (next_change_from); AD-DOB-N2 (round 9): a request inside the window reaches the
 * admin list marked "needs an override" (the person is told it waits for an admin, with their last change's date); an
 * admin approves it only with override + a reason (kept on the request, in the admin log, counted in the row's history).
 * Round 9 N3: an admin never decides their own request.
 *
 * An approval re-checks the orders and entries it touches (dobRevalidate — no date read), writes the date (compare-
 * and-set on the date the request was made against), re-checks once more, and only then tells the person (round 8 N6).
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isUuid } from '../utils/uuid';
import { dobProblem } from '../utils/profileRules';
import { dobChangeIsFree, dobFreeUntil, dobCooldownUntil, dobIndiaDay, plainDay, DOB_COOLDOWN_DAYS } from '../utils/dobChange';
import { logAdminAction } from '../utils/tournamentAuth';
import { enforced, forgetConsent, isMinorDob, noTable } from '../utils/parentalConsent';
import { notifyUsers } from '../utils/notify';
import { parsePagination } from '../utils/pagination';
import { revalidateAfterDobChange } from '../utils/dobRevalidate';
import { selectAllIn } from '../utils/selectAll';
import { adminWhitelist } from '../middleware/admin.middleware';

type Me = { dob: string | null; created_at: string | null };
const ymd = (d: unknown): string | null => (typeof d === 'string' && d ? d.slice(0, 10) : null);

/** re-audit round 7 N4: free to change it on Edit profile now — inside the first 7 days and not a minor the parent-
 *  approval rules lock (their profile save is refused: DOB_LOCKED_MINOR, which points here — a request is their way) */
const freeNow = (m: Me): boolean => dobChangeIsFree(m) && !(enforced() && isMinorDob(m.dob));

async function me(userId: string): Promise<Me | null> {
  const { data, error } = await supabase.from('users').select('dob, created_at').eq('id', userId).maybeSingle();
  if (error) throw new Error('dobChange: read failed');
  return (data as Me | null) ?? null;
}
/** AD-DOB-COOLDOWN: when the person's last APPROVED change was decided (other than `except`), or null. Fails closed.
 *  Re-audit round 9 N6: Postgres sorts `decided_at DESC` NULLS FIRST — an approved row with no decision time (none is
 *  written by any path; a hand-edited row) came back first and read as "no approval": no window. The latest DATED
 *  approval is read (nulls last), and an approved row with no decision time counts from when it was asked for (the
 *  approval can't be earlier) — a missing date never opens the window. */
async function lastApproved(userId: string, except?: string): Promise<string | null> {
  const base = () => {
    let q = supabase.from('dob_change_requests').select('id, decided_at, created_at').eq('user_id', userId).eq('status', 'approved');
    if (except) q = q.neq('id', except);
    return q;
  };
  const [{ data, error }, { data: undated, error: uErr }] = await Promise.all([
    base().not('decided_at', 'is', null).order('decided_at', { ascending: false, nullsFirst: false }).limit(1),
    base().is('decided_at', null).order('created_at', { ascending: false, nullsFirst: false }).limit(1),
  ]);
  if (error || uErr) throw new Error('dobChange: read failed');
  const dated = ((data ?? []) as Array<{ decided_at: string | null }>)[0]?.decided_at ?? null;
  const asked = ((undated ?? []) as Array<{ created_at: string | null }>)[0]?.created_at ?? null;
  return [dated, asked].filter((x): x is string => !!x && Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}
/** AD-DOB-N2 (round 9): a request inside the 30 days goes to the admins marked "needs an override"; the person is told. */
const waitingWords = (lastAt: string, next: string) => `Waiting for an admin: your last change was on ${plainDay(dobIndiaDay(lastAt))}. A date of birth changes once every ${DOB_COOLDOWN_DAYS} days, so before ${plainDay(next)} an admin has to approve it early.`;
/** The cool-down state of a person now, for their own request: null outside the window. */
async function cooldownNow(userId: string): Promise<{ last_changed_on: string; next_change_from: string; message: string } | null> {
  const lastAt = await lastApproved(userId);
  const until = dobCooldownUntil(lastAt);
  return lastAt && until ? { last_changed_on: dobIndiaDay(lastAt), next_change_from: until, message: waitingWords(lastAt, until) } : null;
}

async function waiting(userId: string) {
  const { data, error } = await supabase.from('dob_change_requests').select('id, requested_dob, created_at, status').eq('user_id', userId).eq('status', 'pending').maybeSingle();
  if (error) throw new Error('dobChange: read failed');
  return (data as { id: string; requested_dob: string; created_at: string; status: string } | null) ?? null;
}

// GET /users/me/dob-request
export async function getMyDobRequest(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const m = await me(userId);
    if (!m) return res.status(404).json({ error: 'User not found' });
    const p = await waiting(userId);
    const cd = await cooldownNow(userId); // AD-DOB-COOLDOWN: the person's own date, to themself
    // AD-DOB-N2: a waiting request inside the 30 days says it needs an admin's override
    const pending = p ? { id: p.id, requested_dob: ymd(p.requested_dob), created_at: p.created_at, needs_override: !!cd, ...(cd ? { last_changed_on: cd.last_changed_on, message: cd.message } : {}) } : null;
    return res.json({ free_until: dobFreeUntil(m.created_at)?.toISOString() ?? null, editable: freeNow(m), pending, next_change_from: cd?.next_change_from ?? null });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /users/me/dob-request  { dob: 'YYYY-MM-DD' }
export async function requestDobChange(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const next = ymd(req.body?.dob);
    if (!next || !/^\d{4}-\d{2}-\d{2}$/.test(next)) return res.status(400).json({ error: 'Pick the date of birth you want.', code: 'INVALID_DOB' });
    const why = dobProblem(next);
    if (why) return res.status(400).json({ error: why, code: 'INVALID_DOB' });
    const m = await me(userId);
    if (!m) return res.status(404).json({ error: 'User not found' });
    if (freeNow(m)) return res.status(409).json({ error: 'You can still change your date of birth yourself — use Edit profile.', code: 'DOB_EDIT_FREE' });
    if (ymd(m.dob) === next) return res.status(400).json({ error: 'That’s the date of birth you have now.', code: 'DOB_SAME' });
    // AD-DOB-COOLDOWN: one approved change per 30 days. Re-audit round 9 N2 (AD-DOB-N2, decided 15 Dec 2026 —
    // reversible, Dipak to confirm): a request inside the window was refused here, so none ever reached the admins and
    // the override (for a genuine urgent correction — e.g. the approved date was itself a typo) could never be used. It
    // now goes to the admin list marked "needs an override"; the person is told it waits for an admin, with the date of
    // their last change. The approval-time gate stays: approving it needs override + a reason, kept and logged.
    const cd = await cooldownNow(userId);
    // one waiting request a person: a new one replaces the old
    await supabase.from('dob_change_requests').update({ status: 'cancelled', decided_at: new Date().toISOString() }).eq('user_id', userId).eq('status', 'pending');
    const { data, error } = await supabase.from('dob_change_requests').insert({ user_id: userId, current_dob: ymd(m.dob), requested_dob: next, status: 'pending' }).select('id, requested_dob, created_at').single();
    if (error || !data) return res.status(500).json({ error: 'The request wasn’t saved. Try again.' });
    const r = data as { id: string; requested_dob: string; created_at: string };
    return res.json({ ok: true, pending: { id: r.id, requested_dob: ymd(r.requested_dob), created_at: r.created_at, needs_override: !!cd, ...(cd ? { last_changed_on: cd.last_changed_on, message: cd.message } : {}) }, ...(cd ? { next_change_from: cd.next_change_from } : {}) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /users/me/dob-request
export async function cancelMyDobRequest(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    await supabase.from('dob_change_requests').update({ status: 'cancelled', decided_at: new Date().toISOString() }).eq('user_id', userId).eq('status', 'pending');
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

const STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;

// GET /admin/dob-requests?status=pending&page=… (admin)
export async function adminListDobRequests(req: Request, res: Response) {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    if (!(STATUSES as readonly string[]).includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
    const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 30, maxLimit: 100 });
    const { data, error, count } = await supabase.from('dob_change_requests')
      .select('id, user_id, current_dob, requested_dob, status, note, created_at, decided_at, override_reason', { count: 'exact' })
      .eq('status', status).order('created_at', { ascending: status === 'pending' }).order('id', { ascending: true }).range(p.from, p.to);
    if (error) return res.status(500).json({ error: 'Could not load the requests.' });
    const rows = (data ?? []) as Array<{ id: string; user_id: string; current_dob: string | null; requested_dob: string; status: string; note: string | null; created_at: string; decided_at: string | null; override_reason?: string | null }>;
    const ids = [...new Set(rows.map((r) => r.user_id))];
    const { data: us } = ids.length ? await supabase.from('users').select('id, name, username, created_at').in('id', ids) : { data: [] };
    const who = new Map(((us ?? []) as Array<{ id: string; name: string | null; username: string | null; created_at: string | null }>).map((u) => [u.id, u]));
    // re-audit round 7 N3: each person's past requests on the row — a tenth correction no longer looks like a first
    const past = await selectAllIn<{ id: string; user_id: string; status: string; created_at: string; decided_at: string | null; override_reason?: string | null }>(ids, (part, f, t) => supabase.from('dob_change_requests')
      .select('id, user_id, status, created_at, decided_at, override_reason').in('user_id', part).order('id').range(f, t));
    const historyOf = (r: { id: string; user_id: string }) => {
      const mine = past.filter((x) => x.user_id === r.user_id && x.id !== r.id);
      const n = (st: string) => mine.filter((x) => x.status === st).length;
      const decided = mine.filter((x) => (x.status === 'approved' || x.status === 'declined') && x.decided_at).map((x) => x.decided_at as string).sort();
      // AD-DOB-COOLDOWN: approvals past the cool-down (an admin's override, with its reason), and when the next change
      // can be approved without one
      // (round 9 N6: an approved row with no decision time counts from when it was asked for — never "no window")
      const approvedAt = mine.filter((x) => x.status === 'approved').map((x) => x.decided_at ?? x.created_at).filter((x) => Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(a) - Date.parse(b));
      return { approved: n('approved'), declined: n('declined'), withdrawn: n('cancelled'), waiting: n('pending'), last_decided_at: decided[decided.length - 1] ?? null,
        overrides: mine.filter((x) => x.status === 'approved' && !!x.override_reason).length, next_change_from: dobCooldownUntil(approvedAt[approvedAt.length - 1] ?? null) };
    };
    // re-audit round 7 N4: an approval that crosses 18 lifts the parent-approval limits (PD-5) — the row says so, with
    // the parent approval's state for anyone under 18 on either date
    const minorIds = rows.filter((r) => isMinorDob(ymd(r.current_dob)) || isMinorDob(ymd(r.requested_dob))).map((r) => r.user_id);
    const consents = new Map<string, string>();
    if (minorIds.length) {
      const { data: cs, error: cErr } = await supabase.from('parental_consents').select('child_id, status').in('child_id', [...new Set(minorIds)]);
      if (cErr && !noTable(cErr)) return res.status(500).json({ error: 'Could not load the requests.' });
      for (const c of (cs ?? []) as Array<{ child_id: string; status: string }>) consents.set(c.child_id, c.status);
    }
    const flagsOf = (r: { user_id: string; current_dob: string | null; requested_dob: string }) => {
      const now = isMinorDob(ymd(r.current_dob)); const after = isMinorDob(ymd(r.requested_dob));
      return { under_18_now: now, under_18_after: after, crosses_18: now !== after, parent_approval: now || after ? (consents.get(r.user_id) ?? 'none') : null };
    };
    // round 9 N3: the admin's own request is marked — another admin decides it
    // AD-DOB-N2 (round 9): a request inside the person's 30 days is marked "needs an override" on the list
    const requests = rows.map((r) => { const history = historyOf(r); return { ...r, current_dob: ymd(r.current_dob), requested_dob: ymd(r.requested_dob), user: who.get(r.user_id) ?? null, history, flags: flagsOf(r), own: r.user_id === req.userId, needs_override: r.status === 'pending' && !!history.next_change_from }; });
    const total = count ?? rows.length;
    // re-audit round 10 N10-3: only a super-admin decides — the app shows the buttons only to them
    return res.json({ requests, total, has_more: p.from + rows.length < total, can_decide: isSuperAdmin(req.userId) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /admin/dob-requests/:id/:action  { note? } (admin)
/**
 * Re-audit round 10 N10-3 (AD-DOB-ROOT / AD-DOB-CONFIRMED: "a SUPER-admin approves or overrides"): any `is_admin`
 * account could decide a request, and any admin can make any account an admin (PATCH /admin/users/:id is_admin) — so
 * round 9's "never your own request" was routed around with a second account. Only the server-whitelisted admins
 * (ADMIN_USER_IDS — set on the server, never by the app) decide date-of-birth requests now.
 */
export const isSuperAdmin = (userId: string | undefined | null): boolean => !!userId && adminWhitelist().includes(userId);

export async function adminDecideDobRequest(req: Request, res: Response) {
  const adminId = req.userId;
  if (!adminId) return res.status(401).json({ error: 'Unauthorized' });
  if (!isSuperAdmin(adminId)) return res.status(403).json({ error: 'Only a super-admin decides date-of-birth requests.', code: 'SUPER_ADMIN_ONLY' });
  try {
    const id = String(req.params.id);
    const action = String(req.params.action);
    if (!isUuid(id)) return res.status(404).json({ error: 'Request not found' });
    if (action !== 'approve' && action !== 'decline') return res.status(400).json({ error: 'Approve or decline.', code: 'BAD_ACTION' });
    const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 300) : null;
    const { data: row } = await supabase.from('dob_change_requests').select('id, user_id, current_dob, requested_dob, status').eq('id', id).maybeSingle();
    const r = row as { id: string; user_id: string; current_dob: string | null; requested_dob: string; status: string } | null;
    if (!r) return res.status(404).json({ error: 'Request not found' });
    // Re-audit round 9 N3: an admin never decides their OWN request (approve, decline or approve again) — "an admin
    // checks it" was void for admins, and with an override the cool-down too. Another admin decides it; they can still
    // withdraw it themself (DELETE /users/me/dob-request).
    if (r.user_id === adminId) return res.status(403).json({ error: 'Another admin decides your own request.', code: 'OWN_DOB_REQUEST' });
    // an approval whose re-check didn't finish: approving it again runs the re-check again (nothing else)
    if (action === 'approve' && r.status === 'approved') {
      await revalidateAfterDobChange(r.user_id);
      return res.json({ ok: true, status: 'approved', rechecked: true });
    }
    const now = new Date().toISOString();
    // AD-DOB-COOLDOWN: one approved change per 30 days. Inside the window the admin approves only with override and a
    // reason (10+ characters) — kept on the request and in the admin log, and counted in the row's history.
    let overrideReason: string | null = null;
    if (action === 'approve') {
      const lastAt = await lastApproved(r.user_id, r.id);
      const until = dobCooldownUntil(lastAt);
      if (lastAt && until) {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
        if (req.body?.override !== true || reason.length < 10) {
          return res.status(409).json({ error: `Their date of birth was changed on ${plainDay(dobIndiaDay(lastAt))}. The next change can be approved from ${plainDay(until)} — to approve this one now, override it and give the reason.`, code: 'DOB_COOLDOWN', next_change_from: until, last_changed_at: lastAt });
        }
        overrideReason = reason;
      }
    }
    // compare-and-set: another admin (or the person withdrawing it) got there first → nothing is done twice
    const { data: hit } = await supabase.from('dob_change_requests').update({ status: action === 'approve' ? 'approved' : 'declined', decided_at: now, decided_by: adminId, note, ...(overrideReason ? { override_reason: overrideReason } : {}) })
      .eq('id', r.id).eq('status', 'pending').select('id');
    if (!((hit ?? []) as unknown[]).length) return res.status(409).json({ error: 'This request was already decided or withdrawn.', code: 'DOB_REQUEST_CLOSED' });
    if (overrideReason) void logAdminAction(adminId, 'dob_cooldown_override', 'user', r.user_id, `approved a date-of-birth change inside the ${DOB_COOLDOWN_DAYS}-day cool-down: ${overrideReason}`);
    if (action === 'decline') {
      try {
        await notifyUsers([r.user_id], { type: 'dob_change', title: 'Date of birth not changed', body: note ? `Your request to change your date of birth wasn’t approved: ${note}` : 'Your request to change your date of birth wasn’t approved.', data: { screen: 'EditProfile' } });
      } catch { /* best effort */ }
      return res.json({ ok: true, status: 'declined' });
    }
    // Re-audit round 8 N6: the re-check runs BEFORE the date is written, and the person hears it last. It reads no
    // date (AD-DOB-ROOT-b), so running it first changes no outcome — and no check by anyone else finds a confirmation
    // still standing on the old date next to the new one (the window E2 rode on; SEC-W-3l binds the records too).
    const firstPass = new Date().toISOString();
    try {
      await revalidateAfterDobChange(r.user_id);
    } catch {
      // nothing changed yet: the request waits again, and approving it again does the whole approval
      await supabase.from('dob_change_requests').update({ status: 'pending', decided_at: null, decided_by: null, note: null, override_reason: null }).eq('id', r.id).eq('status', 'approved');
      return res.status(500).json({ error: 'Re-checking their orders and entries didn’t finish, so the date of birth wasn’t changed. Approve it again.', code: 'RECHECK_UNFINISHED' });
    }
    // the date as it was when the request was made — a change since (another approval) means this one is stale
    let q = supabase.from('users').update({ dob: ymd(r.requested_dob) }).eq('id', r.user_id);
    q = ymd(r.current_dob) ? q.eq('dob', ymd(r.current_dob)) : q.is('dob', null);
    const { data: wrote, error: wErr } = await q.select('id');
    if (wErr || !((wrote ?? []) as unknown[]).length) {
      await supabase.from('dob_change_requests').update({ status: 'cancelled', note: 'The date of birth changed after this request.' }).eq('id', r.id);
      return res.status(409).json({ error: 'The date of birth changed after this request — it was withdrawn.', code: 'DOB_CHANGED' });
    }
    forgetConsent(r.user_id);
    // and once more after the write: an order or a confirmation made between the first pass and the write was made on
    // the old date (orders already marked or cleared are not told twice)
    let unfinished = false;
    try {
      await revalidateAfterDobChange(r.user_id, firstPass);
    } catch { unfinished = true; }
    try {
      await notifyUsers([r.user_id], { type: 'dob_change', title: 'Date of birth changed', body: 'Your request was approved — your profile shows the new date of birth.', data: { screen: 'EditProfile' } });
    } catch { /* best effort */ }
    if (unfinished) return res.status(500).json({ error: 'The date of birth was changed, but re-checking their orders and entries didn’t finish. Approve it again to re-check.', code: 'RECHECK_UNFINISHED' });
    return res.json({ ok: true, status: 'approved' });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
