/**
 * PD-5 · parent approval endpoints (see utils/parentalConsent.ts for the rules).
 *
 *   GET  /parental/me                               the child's own state
 *   POST /parental/request          { parent_phone } the child asks a parent (by mobile)
 *   GET  /parental/children                          the parent: requests made to their number
 *   POST /parental/children/:childId/approve        { adult: true, guardian: true, consent_version, reauth_code }
 *   POST /parental/children/:childId/withdraw     approved → withdrawn (locked); pending → declined (SEC-W-6)
 *   POST /parental/adult                             re-audit round 8 N3: "I'm 18 now" — the person's own act lifts the
 *                                                    limits once they turned 18 on SportClan (never the calendar alone)
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { canonicalisePhone, phoneVariants } from '../utils/phone';
import { reauthRefusal } from '../utils/reauth';
import { isUuid } from '../utils/uuid';
import { notifyUser, notifyUnlessBlocked } from '../utils/notify';
import { deleteAccountCore } from './account.controller';
import { NUMBER_HOLD_MS } from '../utils/deletedNumber';
import { revokeSessionsNow } from '../utils/sessionRevocation';
import {
  CONSENT_VERSION_RE, consentState, enforced, forgetConsent, isMinorDob, noTable, ADULT_CONFIRMED,
} from '../utils/parentalConsent';

const NOT_READY = { error: 'Parent approval isn’t switched on yet. Please try again later.', code: 'PARENT_APPROVAL_NOT_READY' };
/** The approval method written to the log (A-4): an OTP to the parent's own number, on their own account. */
export const APPROVAL_METHOD = 'otp_reauth';

/** +91 98•••••210 — enough for the child to recognise the number they typed. */
export function maskPhone(p: string | null | undefined): string | null {
  if (!p) return null;
  const ten = p.replace(/^\+91/, '');
  return `+91 ${ten.slice(0, 2)}•••••${ten.slice(-3)}`;
}

type ConsentRow = {
  child_id: string; parent_phone: string; parent_id: string | null; status: 'pending' | 'approved' | 'withdrawn' | 'declined';
  requested_at: string | null; approved_at: string | null; withdrawn_at: string | null; consent_version: string | null;
  /** SEC-W-6 (migration 188) */ declined_at?: string | null;
};

/**
 * Phase 5 security SEC-W-5 (S-18, Dipak 12 Dec 2026): a child could approve themselves with a second account on a
 * number they control. The approving account must have a date of birth on file showing 18 or over, and be older than
 * the child's first request — or at least APPROVER_MIN_DAYS days old. Its age is logged with the approval.
 */
export const APPROVER_MIN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

async function logEvent(e: {
  child_id: string; parent_id: string | null; parent_phone: string; action: 'requested' | 'approved' | 'withdrawn' | 'declined' | typeof ADULT_CONFIRMED;
  method?: string | null; consent_version?: string | null; adult_confirmed?: boolean | null; guardian_confirmed?: boolean | null;
  /** SEC-W-5 (migration 188): the approving account's creation and age in whole days, at the approval */
  approver_account_created_at?: string | null; approver_account_age_days?: number | null;
}) {
  return supabase.from('parental_consent_events').insert({
    method: null, consent_version: null, adult_confirmed: null, guardian_confirmed: null, ...e, created_at: new Date().toISOString(),
  });
}

export async function getMyParentalState(req: Request, res: Response) {
  const userId = req.userId!;
  forgetConsent(userId);
  const s = await consentState(userId);
  const { data: row, error } = await supabase.from('parental_consents')
    .select('*').eq('child_id', userId).maybeSingle();
  if (error && !noTable(error)) return res.status(500).json({ error: 'Could not load parent approval.' });
  const r = (row ?? null) as Pick<ConsentRow, 'parent_phone' | 'status' | 'requested_at' | 'approved_at' | 'withdrawn_at' | 'declined_at'> | null;
  return res.json({
    enforced: enforced(),
    minor: s.minor,
    status: s.status,
    limited: enforced() && s.limited,
    adult_pending: enforced() && !!s.adultPending, // round 8 N3: "I'm 18 now" is theirs to say
    parent_phone: maskPhone(r?.parent_phone),
    requested_at: r?.requested_at ?? null,
    approved_at: r?.approved_at ?? null,
    withdrawn_at: r?.withdrawn_at ?? null,
    declined_at: r?.declined_at ?? null, // SEC-W-6
  });
}

/** Re-audit round 8 N3: POST /parental/adult — the person, 18 or over by their date and limited only because they turned
 *  18 on SportClan, lifts the limits themself. Logged (the consent log is the evidence). Idempotent; under 18 → 400. */
export async function confirmAdult(req: Request, res: Response) {
  const userId = req.userId!;
  forgetConsent(userId);
  const s = await consentState(userId);
  if (s.minor) return res.status(400).json({ error: 'You’re not 18 yet by the date of birth on your profile.', code: 'NOT_ADULT_YET' });
  if (!s.adultPending) return res.json({ ok: true, limited: false });
  const { data: row } = await supabase.from('parental_consents').select('parent_phone').eq('child_id', userId).maybeSingle();
  // re-audit round 9 N1: bound to the date of birth it is made on (a keyed fingerprint in `method`, the state's own read)
  if (!s.adultStepPrint) return res.status(500).json({ error: 'That didn’t save. Try again.' });
  const ev = await logEvent({ child_id: userId, parent_id: null, parent_phone: (row as { parent_phone?: string } | null)?.parent_phone ?? '', action: ADULT_CONFIRMED, adult_confirmed: true, method: s.adultStepPrint });
  if (ev.error) return noTable(ev.error) ? res.status(503).json(NOT_READY) : res.status(500).json({ error: 'That didn’t save. Try again.' });
  forgetConsent(userId);
  return res.json({ ok: true, limited: false });
}

export async function requestParentApproval(req: Request, res: Response) {
  const userId = req.userId!;
  const parentPhone = canonicalisePhone((req.body ?? {}).parent_phone);
  if (!parentPhone) return res.status(400).json({ error: 'Enter your parent’s 10-digit mobile number.', code: 'INVALID_PHONE' });
  const { data: me } = await supabase.from('users').select('id, name, phone, dob').eq('id', userId).maybeSingle();
  if (!me) return res.status(404).json({ error: 'User not found' });
  const m = me as { name?: string | null; phone?: string | null; dob?: string | null };
  if (!isMinorDob(m.dob)) return res.status(400).json({ error: 'Parent approval is only for under-18 accounts.', code: 'NOT_A_MINOR' });
  if (canonicalisePhone(m.phone) === parentPhone) {
    return res.status(400).json({ error: 'Enter your parent’s number, not your own.', code: 'OWN_PHONE' });
  }
  const { data: cur, error: curErr } = await supabase.from('parental_consents').select('status, parent_phone').eq('child_id', userId).maybeSingle();
  if (curErr) return noTable(curErr) ? res.status(503).json(NOT_READY) : res.status(500).json({ error: 'Could not save the request.' });
  const c = cur as Pick<ConsentRow, 'status' | 'parent_phone'> | null;
  if (c?.status === 'approved') return res.status(409).json({ error: 'Your parent has already approved your account.', code: 'ALREADY_APPROVED' });
  // A-6: after a withdrawal only the same parent can approve again; the child can't move the request elsewhere.
  if (c?.status === 'withdrawn') return res.status(409).json({ error: 'Your parent withdrew their approval. Only they can approve again.', code: 'CONSENT_WITHDRAWN' });
  // SEC-W-6: after a decline the child names another number (asking the same one again isn't sent)
  if (c?.status === 'declined' && c.parent_phone === parentPhone) {
    return res.status(409).json({ error: 'That number declined your request. Ask another parent or guardian.', code: 'PARENT_DECLINED' });
  }
  const now = new Date().toISOString();
  const ev = await logEvent({ child_id: userId, parent_id: null, parent_phone: parentPhone, action: 'requested' });
  if (ev.error) return noTable(ev.error) ? res.status(503).json(NOT_READY) : res.status(500).json({ error: 'Could not save the request.' });
  const write = c
    ? supabase.from('parental_consents').update({ parent_phone: parentPhone, parent_id: null, status: 'pending', requested_at: now, ...(c.status === 'declined' ? { declined_at: null } : {}), updated_at: now }).eq('child_id', userId)
    : supabase.from('parental_consents').insert({ child_id: userId, parent_phone: parentPhone, status: 'pending', requested_at: now, updated_at: now });
  const { error } = await write;
  if (error) return res.status(500).json({ error: 'Could not save the request.' });
  forgetConsent(userId);
  // A-3: an in-app note to the parent if that number already has an account (no SMS from us).
  const { data: parent } = await supabase.from('users').select('id').in('phone', phoneVariants(parentPhone)).is('deleted_at', null).limit(1).maybeSingle();
  const pid = (parent as { id?: string } | null)?.id;
  // Phase 5 security S-8: once per number (asking again doesn't re-send it), and never across a block — any account
  // with an under-18 date of birth could send this note, with its own name in it, to any number's owner, over and over.
  const newNumber = c?.parent_phone !== parentPhone;
  if (pid && pid !== userId && newNumber) {
    await notifyUnlessBlocked(userId, { userId: pid, type: 'parent_approval_request', title: 'A child asks for your approval',
      body: `${m.name ?? 'A child'} asked you to approve their SportClan account.`, data: { screen: 'ParentApprovals' } });
  }
  return res.json({ ok: true, status: 'pending', parent_phone: maskPhone(parentPhone) });
}

/** The parent's own canonical number, or null (an email-only account can't be a parent here). */
async function myPhone(userId: string): Promise<{ phone: string | null; dob: string | null; created_at: string | null }> {
  const { data } = await supabase.from('users').select('phone, dob, created_at').eq('id', userId).maybeSingle();
  const u = (data ?? {}) as { phone?: string | null; dob?: string | null; created_at?: string | null };
  return { phone: canonicalisePhone(u.phone), dob: u.dob ?? null, created_at: u.created_at ?? null };
}

export async function listMyChildren(req: Request, res: Response) {
  const { phone } = await myPhone(req.userId!);
  if (!phone) return res.json({ children: [] });
  const { data: rows, error } = await supabase.from('parental_consents')
    .select('child_id, status, requested_at, approved_at, withdrawn_at').eq('parent_phone', phone).order('requested_at', { ascending: false });
  if (error) return noTable(error) ? res.json({ children: [] }) : res.status(500).json({ error: 'Could not load the requests.' });
  const list = (rows ?? []) as Array<Pick<ConsentRow, 'child_id' | 'status' | 'requested_at' | 'approved_at' | 'withdrawn_at'>>;
  const ids = list.map((r) => r.child_id).filter((id) => id !== req.userId);
  const { data: users } = ids.length
    ? await supabase.from('users').select('id, name, username, profile_picture_url, deleted_at').in('id', ids)
    : { data: [] };
  type U = { id: string; name: string; username: string; profile_picture_url?: string | null; deleted_at?: string | null };
  // W-4: a child closed by a withdrawal stays on the list (scrubbed: "Deleted User") with the date it's fully deleted;
  // an account closed any other way drops off.
  const rowsById = new Map(list.map((r) => [r.child_id, r]));
  const byId = new Map(((users ?? []) as U[]).filter((u) => !u.deleted_at || rowsById.get(u.id)?.status === 'withdrawn').map((u) => [u.id, u]));
  return res.json({
    children: list.filter((r) => byId.has(r.child_id)).map((r) => ({
      child_id: r.child_id, name: byId.get(r.child_id)!.name, username: byId.get(r.child_id)!.username,
      profile_picture_url: byId.get(r.child_id)!.profile_picture_url ?? null,
      status: r.status, requested_at: r.requested_at, approved_at: r.approved_at, withdrawn_at: r.withdrawn_at,
      purge_on: byId.get(r.child_id)!.deleted_at ? new Date(Date.parse(byId.get(r.child_id)!.deleted_at!) + NUMBER_HOLD_MS).toISOString() : null,
    })),
  });
}

/** The row for this child, if it was made to the caller's number. */
async function rowForParent(req: Request, res: Response): Promise<{ row: ConsentRow; phone: string; dob: string | null; created_at: string | null } | null> {
  const childId = req.params.childId;
  if (!isUuid(childId)) { res.status(400).json({ error: 'Invalid id', code: 'INVALID_ID' }); return null; }
  if (childId === req.userId) { res.status(403).json({ error: 'You can’t approve your own account.', code: 'NOT_YOUR_CHILD' }); return null; }
  const { phone, dob, created_at } = await myPhone(req.userId!);
  const { data, error } = await supabase.from('parental_consents').select('*').eq('child_id', childId).maybeSingle();
  if (error) { if (noTable(error)) res.status(503).json(NOT_READY); else res.status(500).json({ error: 'Could not load the request.' }); return null; }
  const row = data as ConsentRow | null;
  // The same answer for "no such request" and "made to another number": don't confirm who asked whom.
  if (!row || !phone || row.parent_phone !== phone) { res.status(404).json({ error: 'No request from this child to your number.', code: 'NO_REQUEST' }); return null; }
  return { row, phone, dob, created_at };
}

export async function approveChild(req: Request, res: Response) {
  const parentId = req.userId!;
  const { adult, guardian, consent_version: version } = (req.body ?? {}) as Record<string, unknown>;
  if (adult !== true || guardian !== true) {
    return res.status(400).json({ error: 'Confirm that you are 18 or over and this child’s parent or legal guardian.', code: 'CONFIRM_BOTH' });
  }
  if (typeof version !== 'string' || !CONSENT_VERSION_RE.test(version)) return res.status(400).json({ error: 'consent_version is required.', code: 'CONSENT_VERSION' });
  const got = await rowForParent(req, res);
  if (!got) return undefined;
  // SEC-W-5: a date of birth on file showing 18 or over (no date of birth no longer passes)
  if (!got.dob) return res.status(403).json({ error: 'Add your date of birth to your profile first — a parent or guardian must be 18 or over.', code: 'PARENT_DOB_NEEDED' });
  if (isMinorDob(got.dob)) return res.status(403).json({ error: 'A parent or guardian must be 18 or over.', code: 'NOT_ADULT' });
  if (got.row.status === 'approved') return res.status(409).json({ error: 'You have already approved this account.', code: 'ALREADY_APPROVED' });
  // W-4: after a withdrawal the account is closed (deleted) — there's nothing left to approve.
  if ((await childDeletion(got.row.child_id)).deletedAt) return res.status(410).json({ error: 'This account was closed.', code: 'CHILD_ACCOUNT_CLOSED' });
  // SEC-W-5: older than the child's first request, or at least 30 days old (a new second account can't approve)
  const nowMs = Date.now();
  const createdMs = got.created_at ? Date.parse(got.created_at) : NaN;
  const { data: firstAsk } = await supabase.from('parental_consent_events').select('created_at').eq('child_id', got.row.child_id).eq('action', 'requested').order('created_at', { ascending: true }).limit(1).maybeSingle();
  const askedMs = Date.parse(String((firstAsk as { created_at?: string } | null)?.created_at ?? got.row.requested_at ?? ''));
  const oldEnough = Number.isFinite(createdMs) && ((Number.isFinite(askedMs) && createdMs < askedMs) || nowMs - createdMs >= APPROVER_MIN_DAYS * DAY_MS);
  if (!oldEnough) {
    const from = Number.isFinite(createdMs) ? new Date(createdMs + APPROVER_MIN_DAYS * DAY_MS).toISOString().slice(0, 10) : null;
    return res.status(403).json({
      error: `Your SportClan account is newer than this request. A parent’s account must be older than the child’s request, or at least ${APPROVER_MIN_DAYS} days old${from ? ` — you can approve from ${from}` : ''}.`,
      code: 'PARENT_ACCOUNT_TOO_NEW', ...(from ? { approve_from: from } : {}),
    });
  }
  const accountAgeDays = Math.floor((nowMs - createdMs) / DAY_MS);
  // A-4: an OTP to the parent's own number — a password is not enough for this.
  if ((req.body ?? {}).current_password) return res.status(400).json({ error: 'Use the code we text to your number.', code: 'PARENT_OTP_REQUIRED' });
  const re = await reauthRefusal(req, parentId);
  if (re) return res.status(re.status).json(re.body);
  const now = new Date().toISOString();
  const ev = await logEvent({ child_id: got.row.child_id, parent_id: parentId, parent_phone: got.phone, action: 'approved',
    method: APPROVAL_METHOD, consent_version: version, adult_confirmed: true, guardian_confirmed: true,
    approver_account_created_at: new Date(createdMs).toISOString(), approver_account_age_days: accountAgeDays }); // SEC-W-5
  if (ev.error) return res.status(500).json({ error: 'Could not save the approval.' });
  const { error } = await supabase.from('parental_consents').update({
    status: 'approved', parent_id: parentId, approved_at: now, withdrawn_at: null, method: APPROVAL_METHOD, consent_version: version, updated_at: now,
  }).eq('child_id', got.row.child_id);
  if (error) return res.status(500).json({ error: 'Could not save the approval.' });
  forgetConsent(got.row.child_id);
  await notifyUser({ userId: got.row.child_id, type: 'parent_approval_approved', title: 'Your parent approved your account',
    body: 'You can now use all of SportClan.', data: { screen: 'ParentApproval' } });
  return res.json({ ok: true, status: 'approved', approved_at: now });
}

/** The child's deletion state: deleted_at (set by the deletion pipeline) and the 30-day purge date. */
async function childDeletion(childId: string): Promise<{ deletedAt: string | null; purgeOn: string | null }> {
  const { data } = await supabase.from('users').select('deleted_at').eq('id', childId).maybeSingle();
  const at = (data as { deleted_at?: string | null } | null)?.deleted_at ?? null;
  return { deletedAt: at, purgeOn: at ? new Date(Date.parse(at) + NUMBER_HOLD_MS).toISOString() : null };
}

/**
 * W-4 (Dipak, 12 Dec 2026): a parent's withdrawal STARTS the normal account deletion — the same pipeline as Delete
 * account (deleteAccountCore: personal data scrubbed now, signed out everywhere, the row purged 30 days later). The
 * parent is told the date it is fully deleted (`purge_on`). A withdrawal whose deletion didn't run can be sent again.
 */
export async function withdrawChild(req: Request, res: Response) {
  const parentId = req.userId!;
  const got = await rowForParent(req, res);
  if (!got) return undefined;
  const del = await childDeletion(got.row.child_id);
  if (del.deletedAt) {
    return res.status(409).json({ error: 'This account is already closed.', code: 'NOTHING_TO_WITHDRAW', purge_on: del.purgeOn });
  }
  // A declined REQUEST (never approved) isn't a withdrawal: the number the child typed may not be their parent's, and a
  // stranger must not be able to close a child's account (W-4).
  // Phase 5 security SEC-W-6 (S-19, Dipak 12 Dec 2026): whoever holds the typed number could lock a child for good
  // while the request was only PENDING. Now "withdraw" on a pending request is a decline: logged, the child is told,
  // stays signed in (still limited) and can name another number. Only withdrawing an APPROVED account locks it.
  // (Integration: W-4 dropped the pending row; SEC-W-6's 'declined' status (SQL 188) replaces that, same outcome for the child.)
  if (got.row.status === 'pending') {
    const now = new Date().toISOString();
    const dv = await logEvent({ child_id: got.row.child_id, parent_id: parentId, parent_phone: got.phone, action: 'declined', method: 'parent_account' });
    if (dv.error) return res.status(500).json({ error: 'Could not save the answer.' });
    const { error: dErr } = await supabase.from('parental_consents').update({ status: 'declined', parent_id: parentId, declined_at: now, updated_at: now })
      .eq('child_id', got.row.child_id).eq('status', 'pending');
    if (dErr) return res.status(500).json({ error: 'Could not save the answer.' });
    forgetConsent(got.row.child_id);
    await notifyUser({ userId: got.row.child_id, type: 'parent_approval_declined', title: 'Parent approval declined',
      body: 'The number you asked declined. You can ask another parent or guardian in Settings → Parent approval.', data: { screen: 'ParentApproval' } });
    return res.json({ ok: true, status: 'declined', declined_at: now });
  }
  const retry = got.row.status === 'withdrawn';
  if (got.row.status !== 'approved' && !retry) {
    return res.status(409).json({ error: 'There is no approval to withdraw.', code: 'NOTHING_TO_WITHDRAW' });
  }
  const now = new Date().toISOString();
  if (!retry) {
    const ev = await logEvent({ child_id: got.row.child_id, parent_id: parentId, parent_phone: got.phone, action: 'withdrawn', method: 'parent_account' });
    if (ev.error) return res.status(500).json({ error: 'Could not save the withdrawal.' });
    const { error } = await supabase.from('parental_consents').update({ status: 'withdrawn', parent_id: parentId, withdrawn_at: now, updated_at: now })
      .eq('child_id', got.row.child_id);
    if (error) return res.status(500).json({ error: 'Could not save the withdrawal.' });
  }
  forgetConsent(got.row.child_id);
  // A-6 + W-4: the normal deletion — the child is signed out everywhere and the account closed.
  const done = await deleteAccountCore(got.row.child_id);
  if (!done.ok) {
    return res.status(500).json({ error: 'Approval withdrawn, but the account couldn’t be closed. Try again.', code: 'DELETION_FAILED' });
  }
  return res.json({ ok: true, status: 'withdrawn', withdrawn_at: retry ? got.row.withdrawn_at : now, deleted_at: done.deletedAt, purge_on: done.purgeOn });
}
