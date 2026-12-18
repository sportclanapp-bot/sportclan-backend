import { mayMessage, MESSAGE_WITHHELD } from '../utils/messagePrivacy'; // SEC-W-9
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { sanitizeError } from '../utils/response';
import { normalizeClientKey } from '../utils/idempotency';
import { notifyUsers } from '../utils/notify';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination'; // SC-306
import { isBlockedBetween } from '../utils/blocks';
import { isUuid } from '../utils/uuid';
import { awardBadgesSafe } from './badges.controller';

// SC-316: re-evaluate the sender's Gift Giver badge after a genuine send.
// Best-effort (awardBadgesSafe already swallows) — never blocks the gift.
function awardGiftBadge(senderId: string): Promise<void> {
  return awardBadgesSafe(senderId);
}

/** Phase 3 B10-F14: the app caps a gift message at 140; the server now does too. */
export const GIFT_MESSAGE_MAX = 140;

// ─── Change #7 CRITICAL: ALL 10 PRD gifts ──────────────────────────────────────
const GIFT_CATALOGUE = [
  { id: 'gold_trophy',   emoji: '\u{1F3C6}', name: 'Gold Trophy',   cost: 15 },
  { id: 'silver_trophy', emoji: '\u{1F948}', name: 'Silver Trophy', cost: 10 },
  { id: 'gold_medal',    emoji: '\u{1F947}', name: 'Gold Medal',    cost: 12 },
  { id: 'silver_medal',  emoji: '\u{1F396}\uFE0F', name: 'Silver Medal',  cost: 8 },
  { id: 'best_player',   emoji: '\u2B50',    name: 'Best Player',   cost: 10 },
  { id: 'flowers',       emoji: '\u{1F490}', name: 'Flowers',       cost: 5 },
  { id: 'star_player',   emoji: '\u{1F31F}', name: 'Star Player',   cost: 12 },
  { id: 'appreciation',  emoji: '\u{1F44F}', name: 'Appreciation',  cost: 5 },
  { id: 'fire',          emoji: '\u{1F525}', name: 'Fire',          cost: 5 },
  { id: 'crown',         emoji: '\u{1F451}', name: 'Crown',         cost: 8 },
];

// GET /gifts/catalogue
export async function getCatalogue(_req: Request, res: Response) {
  return res.json({ gifts: GIFT_CATALOGUE });
}

/** SC-206: notify the gift RECEIVER — fired ONLY after the money transaction has
 *  already succeeded, and NOT awaited, so a notification failure can never roll
 *  back or block the gift (SC-112). notifyUsers filters self/blocked/deleted/prefs.
 *  Routes to the sender's profile (sender_id). */
function notifyGiftReceived(
  receiverId: string,
  senderId: string,
  senderName: string,
  gift: { id: string; name: string; emoji: string },
): void {
  void notifyUsers(
    [receiverId],
    {
      type: 'gift',
      title: 'You received a gift',
      body: `${senderName} sent you ${gift.name} ${gift.emoji}`,
      data: { gift_id: gift.id, sender_id: senderId, gift_name: gift.name },
    },
    { actorId: senderId },
  ).catch((err) =>
    // eslint-disable-next-line no-console
    console.error('[notify] gift failed', err),
  );
}

// POST /gifts/send  { receiverId, giftId, message? }
/**
 * N-R3C2-5 (launch test plan): a gift the balance can't cover was refused with the
 * bare words "Insufficient coins" (the app showed them as they were). Plain words,
 * a code the app can act on, and the old fields kept (`required`, `current`).
 */
export function notEnoughCoins(gift: { name: string; cost: number }, current?: number) {
  const have = typeof current === 'number' ? ` You have ${current}.` : '';
  return {
    error: `Not enough coins: ${gift.name} costs ${gift.cost}.${have}`,
    code: 'INSUFFICIENT_COINS',
    required: gift.cost,
    ...(typeof current === 'number' ? { current } : {}),
  };
}

export async function sendGift(req: Request, res: Response) {
  const senderId = req.userId!;
  const { receiverId, giftId, message, idempotency_key } = req.body || {};

  if (!receiverId || !giftId) return res.status(400).json({ error: 'receiverId and giftId required' });
  if (senderId === receiverId) return res.status(400).json({ error: 'Cannot send gift to yourself' });
  if (!isUuid(receiverId)) return res.status(404).json({ error: 'This account no longer exists.' });
  // Phase 3 B10-F14: the message was passed to the RPC unchecked — a 300-char
  // one was silently cut to 260 by the column, and a number or object went
  // straight to the database. Text only, trimmed, capped; blank means none.
  if (message != null && typeof message !== 'string') {
    return res.status(400).json({ error: 'The message must be text.' });
  }
  let note = typeof message === 'string' && message.trim() ? message.trim() : null;
  if (note && note.length > GIFT_MESSAGE_MAX) {
    return res.status(400).json({ error: `Keep the message under ${GIFT_MESSAGE_MAX} characters.` });
  }
  // Phase 5 security SEC-W-9 (S-22): the note follows the receiver's "Who can message you"; the gift itself still goes.
  const withheld = !!note && isUuid(receiverId) && !(await mayMessage(senderId, receiverId));
  if (withheld) note = null;
  const told = withheld ? { message_withheld: true, notice: MESSAGE_WITHHELD } : {};

  // SC-207: block gate — a blocked user must not be able to reach the blocker via
  // a gift (the last user→user channel missing this; mirrors the DM gate). Checked
  // BEFORE any coin deduction so a blocked send never charges the sender.
  if (await isBlockedBetween(senderId, receiverId)) {
    return res.status(403).json({ error: 'You can’t send a gift to this user.' });
  }

  const gift = GIFT_CATALOGUE.find((g) => g.id === giftId);
  if (!gift) return res.status(400).json({ error: 'Invalid gift' });

  // Check sender's premium status
  const { data: sender } = await supabase
    .from('users')
    .select('coin_balance, name, username')
    .eq('id', senderId)
    .single();

  if (!sender) return res.status(404).json({ error: 'Sender not found' });
  // SC-434: sending a gift needed Premium. It now needs only coins, which is the
  // point of coins.
  const clientKey = normalizeClientKey(idempotency_key);
  if (sender.coin_balance < gift.cost) {
    // N-R7-S165 (RW-G4-135): a retry of a send that already went through (the reply
    // was lost) finds the balance AFTER its own deduct, so it was refused 'Not enough
    // coins' instead of answering 'already sent'. A keyed send whose gift row exists
    // goes on to send_gift, which answers 'duplicate' without charging again.
    const prior = clientKey
      ? (await supabase.from('gift_transactions').select('id').eq('sender_id', senderId).eq('client_key', clientKey).maybeSingle()).data
      : null;
    if (!prior) return res.status(400).json(notEnoughCoins(gift, sender.coin_balance));
  }

  // Check receiver exists — and is a live account (Phase 3 B10-F16): a stale
  // profile link or gift-history row could charge the sender for a gift a
  // deleted account will never see. Checked before any coins move.
  const { data: receiver } = await supabase.from('users').select('id').eq('id', receiverId).is('deleted_at', null).maybeSingle();
  if (!receiver) return res.status(404).json({ error: 'This account no longer exists.' });

  const senderName = ((sender as { name?: string; username?: string }).name
    || (sender as { username?: string }).username || 'Someone') as string;

  // SC-114: atomic, retry-idempotent send via the send_gift RPC (migration 052).
  // idempotency_key (a client UUID per tap) dedups retries → the original result,
  // no 2nd deduct; a no-key send uses a short ~1.5s backstop window. Dedup + deduct
  // + gift + ledger all run in ONE transaction. Falls back to the pre-052 sequential
  // path if the RPC isn't deployed yet (safe pre-migration deploy).
  const rpc = await supabase.rpc('send_gift', {
    p_sender: senderId,
    p_receiver: receiverId,
    p_gift_id: giftId,
    p_emoji: gift.emoji,
    p_name: gift.name,
    p_cost: gift.cost,
    p_message: note,
    // SC-179: coerce a non-UUID key to null so a malformed key can't 500 send_gift.
    p_client_key: clientKey,
  });
  if (rpc.error && rpc.error.code === 'PGRST202') {
    // ── Pre-migration fallback (current behaviour): deduct → insert (+refund) → ledger.
    const { data: newBalance, error: deductErr } = await supabase
      .rpc('deduct_coins_if_sufficient', { target_user_id: senderId, amount: gift.cost });
    if (deductErr) return res.status(500).json({ error: 'Could not deduct coins' });
    if (newBalance === null || newBalance === undefined) {
      return res.status(400).json(notEnoughCoins(gift));
    }
    const { data: giftTx, error } = await supabase
      .from('gift_transactions')
      .insert({
        sender_id: senderId,
        receiver_id: receiverId,
        gift_id: giftId,
        gift_emoji: gift.emoji,
        gift_name: gift.name,
        coin_cost: gift.cost,
        message: note,
      })
      .select()
      .single();
    if (error) {
      await supabase.rpc('increment_coins', { target_user_id: senderId, amount: gift.cost });
      return res.status(500).json({ error: sanitizeError(error) });
    }
    await supabase.from('transactions').insert([
      { user_id: senderId, type: 'gift_sent', coins: -gift.cost, description: `Sent ${gift.name} ${gift.emoji}`, reference_id: giftTx.id, status: 'completed' },
      { user_id: receiverId, type: 'gift_received', coins: 0, description: `Received ${gift.name} ${gift.emoji}`, reference_id: giftTx.id, status: 'completed' },
    ]);
    // SC-206: gift committed → notify receiver (fire-and-forget, post-transaction).
    notifyGiftReceived(receiverId, senderId, senderName, gift);
    void awardGiftBadge(senderId); // SC-316: sender's gift count moved → Gift Giver
    return res.json({ success: true, giftTransaction: giftTx, remainingBalance: newBalance, ...told });
  }
  if (rpc.error) return res.status(500).json({ error: sanitizeError(rpc.error) });
  const out = (rpc.data ?? {}) as { status?: string; gift?: any; new_balance?: number };
  if (out.status === 'insufficient') {
    return res.status(400).json(notEnoughCoins(gift));
  }
  // 'sent' or 'duplicate' — duplicate = an idempotent retry (no double charge).
  // SC-206: notify the receiver ONLY on a genuine 'sent' — a 'duplicate' retry
  // must NOT re-notify. Fired after the RPC's money transaction has committed.
  if (out.status === 'sent') {
    notifyGiftReceived(receiverId, senderId, senderName, gift);
    void awardGiftBadge(senderId); // SC-316: sender's gift count moved → Gift Giver
  }
  return res.json({
    ...told,
    success: true,
    giftTransaction: out.gift,
    remainingBalance: out.new_balance,
    alreadySent: out.status === 'duplicate',
  });
}

// GET /gifts/received — the caller's own received gifts.
// Phase 3 B10-F1: this took `?userId=` in place of the caller, so anyone signed
// in could read anyone's received gifts, private messages included. The app
// never sent it; the parameter is now ignored.
export async function getReceivedGifts(req: Request, res: Response) {
  const userId = req.userId!;
  const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 }); // SC-306

  const { data, error, count } = await supabase
    .from('gift_transactions')
    .select('*, sender:sender_id(id, name, username, profile_picture_url)', { count: 'exact' })
    .eq('receiver_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false }) // stable tiebreaker for offset paging
    .range(p.from, p.to);

  // An offset past the end is an empty last page, not a 500 (Phase 3 B10-F2).
  if (isRangeError(error)) return res.json({ gifts: [], ...pageMeta(count ?? 0, p), has_more: false });
  if (error) return res.status(500).json({ error: sanitizeError(error) });
  return res.json({ gifts: data ?? [], ...pageMeta(count ?? 0, p) });
}

// GET /gifts/sent
export async function getSentGifts(req: Request, res: Response) {
  const userId = req.userId!;
  const p = parsePagination(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 100 }); // SC-306

  const { data, error, count } = await supabase
    .from('gift_transactions')
    .select('*, receiver:receiver_id(id, name, username, profile_picture_url)', { count: 'exact' })
    .eq('sender_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false }) // stable tiebreaker
    .range(p.from, p.to);

  // An offset past the end is an empty last page, not a 500 (Phase 3 B10-F2).
  if (isRangeError(error)) return res.json({ gifts: [], ...pageMeta(count ?? 0, p), has_more: false });
  if (error) return res.status(500).json({ error: sanitizeError(error) });
  return res.json({ gifts: data ?? [], ...pageMeta(count ?? 0, p) });
}
