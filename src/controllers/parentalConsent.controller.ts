/**
 * PD-5 · parent approval endpoints (see utils/parentalConsent.ts for the rules).
 *
 *   GET  /parental/me                               the child's own state
 *   POST /parental/request          { parent_phone } the child asks a parent (by mobile)
 *   GET  /parental/children                          the parent: requests made to their number
 *   POST /parental/children/:childId/approve        { adult: true, guardian: true, consent_version, reauth_code }
 *   POST /parental/children/:childId/withdraw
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
  CONSENT_VERSION_RE, consentState, enforced, forgetConsent, isMinorDob, noTable,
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
  child_id: string; parent_phone: string; parent_id: string | null; status: 'pending' | 'approved' | 'withdrawn';
  requested_at: string | null; approved_at: string | null; withdrawn_at: string | null; consent_version: string | null;
};

async function logEvent(e: {
  child_id: string; parent_id: string | null; parent_phone: string; action: 'requested' | 'approved' | 'withdrawn';
  method?: string | null; consent_version?: string | null; adult_confirmed?: boolean | null; guardian_confirmed?: boolean | null;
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
    .select('parent_phone, status, requested_at, approved_at, withdrawn_at').eq('child_id', userId).maybeSingle();
  if (error && !noTable(error)) return res.status(500).json({ error: 'Could not load parent approval.' });
  const r = (row ?? null) as Pick<ConsentRow, 'parent_phone' | 'status' | 'requested_at' | 'approved_at' | 'withdrawn_at'> | null;
  return res.json({
    enforced: enforced(),
    minor: s.minor,
    status: s.status,
    limited: enforced() && s.limited,
    parent_phone: maskPhone(r?.parent_phone),
    requested_at: r?.requested_at ?? null,
    approved_at: r?.approved_at ?? null,
    withdrawn_at: r?.withdrawn_at ?? null,
  });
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
  const now = new Date().toISOString();
  const ev = await logEvent({ child_id: userId, parent_id: null, parent_phone: parentPhone, action: 'requested' });
  if (ev.error) return noTable(ev.error) ? res.status(503).json(NOT_READY) : res.status(500).json({ error: 'Could not save the request.' });
  const write = c
    ? supabase.from('parental_consents').update({ parent_phone: parentPhone, parent_id: null, requested_at: now, updated_at: now }).eq('child_id', userId)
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
async function myPhone(userId: string): Promise<{ phone: string | null; dob: string | null }> {
  const { data } = await supabase.from('users').select('phone, dob').eq('id', userId).maybeSingle();
  const u = (data ?? {}) as { phone?: string | null; dob?: string | null };
  return { phone: canonicalisePhone(u.phone), dob: u.dob ?? null };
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
async function rowForParent(req: Request, res: Response): Promise<{ row: ConsentRow; phone: string; dob: string | null } | null> {
  const childId = req.params.childId;
  if (!isUuid(childId)) { res.status(400).json({ error: 'Invalid id', code: 'INVALID_ID' }); return null; }
  if (childId === req.userId) { res.status(403).json({ error: 'You can’t approve your own account.', code: 'NOT_YOUR_CHILD' }); return null; }
  const { phone, dob } = await myPhone(req.userId!);
  const { data, error } = await supabase.from('parental_consents').select('*').eq('child_id', childId).maybeSingle();
  if (error) { if (noTable(error)) res.status(503).json(NOT_READY); else res.status(500).json({ error: 'Could not load the request.' }); return null; }
  const row = data as ConsentRow | null;
  // The same answer for "no such request" and "made to another number": don't confirm who asked whom.
  if (!row || !phone || row.parent_phone !== phone) { res.status(404).json({ error: 'No request from this child to your number.', code: 'NO_REQUEST' }); return null; }
  return { row, phone, dob };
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
  if (got.dob && isMinorDob(got.dob)) return res.status(403).json({ error: 'A parent or guardian must be 18 or over.', code: 'NOT_ADULT' });
  if (got.row.status === 'approved') return res.status(409).json({ error: 'You have already approved this account.', code: 'ALREADY_APPROVED' });
  // W-4: after a withdrawal the account is closed (deleted) — there's nothing left to approve.
  if ((await childDeletion(got.row.child_id)).deletedAt) return res.status(410).json({ error: 'This account was closed.', code: 'CHILD_ACCOUNT_CLOSED' });
  // A-4: an OTP to the parent's own number — a password is not enough for this.
  if ((req.body ?? {}).current_password) return res.status(400).json({ error: 'Use the code we text to your number.', code: 'PARENT_OTP_REQUIRED' });
  const re = await reauthRefusal(req, parentId);
  if (re) return res.status(re.status).json(re.body);
  const now = new Date().toISOString();
  const ev = await logEvent({ child_id: got.row.child_id, parent_id: parentId, parent_phone: got.phone, action: 'approved',
    method: APPROVAL_METHOD, consent_version: version, adult_confirmed: true, guardian_confirmed: true });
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
  // stranger must not be able to close a child's account. The request is dropped (logged); the child can ask again.
  if (got.row.status === 'pending') {
    const ev = await logEvent({ child_id: got.row.child_id, parent_id: parentId, parent_phone: got.phone, action: 'withdrawn', method: 'parent_declined' });
    if (ev.error) return res.status(500).json({ error: 'Could not save the answer.' });
    const { error } = await supabase.from('parental_consents').delete().eq('child_id', got.row.child_id).eq('status', 'pending');
    if (error) return res.status(500).json({ error: 'Could not save the answer.' });
    forgetConsent(got.row.child_id);
    return res.json({ ok: true, status: 'declined' });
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
