/**
 * Q38 (Dipak, 21 Nov 2026: A) · N-R6-E131: a match's chat holds exactly the people in the match,
 * like a tournament's chat (tournamentChat.ts, D7): its creator (admin), its umpire and scorer, and
 * every player in its line-up (members). Nobody adds, removes, promotes, leaves or deletes it by hand;
 * people come and go with the match. Two players who blocked each other both stay in (as in
 * tournament chats). Membership is recomputed, not patched: every trigger runs one idempotent sync.
 */
import { joinChat, leaveChat } from './chatMembership';
import { consentedParticipants } from './matchConsent';
import { planChatSync, type ChatAudience } from './tournamentChat';
import { supabase } from './supabase';
import { pagedRead } from './selectAll';

export const MATCH_CHAT = {
  error: 'This is a match’s chat. Its members follow the match: the organiser, the officials and the players.',
  code: 'MATCH_CHAT',
} as const;
export const MATCH_LEAVE = {
  error: 'You can’t leave a match’s chat while you’re in the match. Mute it instead.',
  code: 'MATCH_CHAT',
} as const;

/** SEC-W-9: a CASUAL match's chat can be left (and the sync won't put the leaver back); a tournament fixture's can't. */
export async function casualMatchOfChat(chatId: string): Promise<boolean> {
  const { data } = await supabase.from('matches').select('id, tournament_id').eq('chat_id', chatId).limit(1);
  const m = (data ?? [])[0] as { id?: string; tournament_id?: string | null } | undefined;
  return !!m?.id && !m.tournament_id;
}

/** The match whose chat this is, or null. */
export async function matchOfChat(chatId: string): Promise<string | null> {
  const { data } = await supabase.from('matches').select('id').eq('chat_id', chatId).limit(1);
  return ((data ?? [])[0] as { id?: string } | undefined)?.id ?? null;
}

/** Who belongs in the match's chat; null if a read failed (a sync never removes on a failed read). */
export async function matchChatAudience(matchId: string): Promise<(ChatAudience & { chatId: string | null; /** SEC-W-9: may the sync ADD them */ consented: Set<string> }) | null> {
  const [mRes, pRes] = await Promise.all([
    supabase.from('matches').select('id, chat_id, created_by, umpire_id, scorer_id, tournament_id, team_a_id, team_b_id').eq('id', matchId).maybeSingle(),
    pagedRead(() => supabase.from('match_participants').select('user_id, team_side').eq('match_id', matchId)),
  ]);
  if (mRes.error || pRes.error || !mRes.data) return null;
  const m = mRes.data as { id: string; chat_id?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null; tournament_id?: string | null; team_a_id?: string | null; team_b_id?: string | null };
  const organisers = new Set<string>(m.created_by ? [m.created_by] : []);
  const players = new Set<string>();
  for (const u of [m.umpire_id, m.scorer_id]) if (u) players.add(u);
  for (const r of (pRes.data ?? []) as Array<{ user_id: string | null }>) if (r.user_id) players.add(r.user_id);
  // A deleted account isn't in anyone's chat.
  const all = [...new Set([...organisers, ...players])];
  if (all.length > 0) {
    const { data: gone, error } = await supabase.from('users').select('id').in('id', all).not('deleted_at', 'is', null);
    if (error) return null;
    for (const g of (gone ?? []) as Array<{ id: string }>) { organisers.delete(g.id); players.delete(g.id); }
  }
  // Phase 5 security SEC-W-9 (S-22, Dipak 12 Dec 2026): someone the creator put in a CASUAL match's line-up joins its
  // chat only once they accept the match ("In": match_availability 'available'), as audit #6 counts consent — or join
  // / open the chat themselves (addToMatchChat). A tournament fixture's line-up entered the tournament: all of it.
  const consented = new Set<string>([...organisers]);
  for (const u of [m.umpire_id, m.scorer_id]) if (u) consented.add(u);
  const parts = ((pRes.data ?? []) as Array<{ user_id: string | null; team_side: string | null }>).filter((p): p is { user_id: string; team_side: string } => !!p.user_id).map((p) => ({ user_id: p.user_id, team_side: p.team_side ?? '' }));
  for (const p of m.tournament_id ? parts : await consentedParticipants(m, parts)) consented.add(p.user_id);
  return { organisers, players, chatId: m.chat_id ?? null, consented };
}

/** SEC-W-9: the person chose this match's chat themselves (joined the match, had their request approved, opened its
 *  chat): in, even if they left it before. */
export async function addToMatchChat(matchId: string, userId: string): Promise<void> {
  try {
    const { data } = await supabase.from('matches').select('chat_id').eq('id', matchId).maybeSingle();
    const chatId = (data as { chat_id?: string | null } | null)?.chat_id;
    if (chatId) await joinChat(chatId, [{ user_id: userId, role: 'member' }], { byAdmin: true });
  } catch { /* best effort: the next sync or opening the chat brings them in */ }
}

/** Make the match's chat (if it has one) equal its people. Best-effort; never throws. */
export async function syncMatchChatMembers(matchId: string): Promise<{ added: number; removed: number } | null> {
  try {
    const audience = await matchChatAudience(matchId);
    if (!audience || !audience.chatId) return null;
    const chatId = audience.chatId;
    const { data: current, error } = await pagedRead(() => supabase
      .from('chat_participants').select('user_id, role').is('left_at', null).eq('chat_id', chatId));
    if (error) return null;
    const plan = planChatSync(audience, (current ?? []) as Array<{ user_id: string; role: string }>);
    // SEC-W-9: the sync adds only people who said yes to the match (a line-up member who hasn't stays out until they
    // accept), and never someone who LEFT the chat themselves (they come back only by opening it). Current members
    // in the match stay. byAdmin: someone once removed by hand comes back while they are in it.
    const add = plan.add.filter((a) => audience.consented.has(a.user_id));
    if (add.length > 0) await joinChat(chatId, add, { byAdmin: true, skipSelfLeft: true });
    if (plan.promote.length > 0) await supabase.from('chat_participants').update({ role: 'admin' }).eq('chat_id', chatId).in('user_id', plan.promote);
    if (plan.demote.length > 0) await supabase.from('chat_participants').update({ role: 'member' }).eq('chat_id', chatId).in('user_id', plan.demote);
    if (plan.remove.length > 0) await leaveChat(chatId, plan.remove); // 098: a soft leave
    return { added: add.length, removed: plan.remove.length };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[match-chat] sync failed', matchId, e instanceof Error ? e.message : e);
    return null;
  }
}
