/**
 * Phase 5 security SEC-W-9 (S-22, Dipak 12 Dec 2026): "Who can message you" (users.message_privacy) — the DM rule
 * (messages.controller dmSendGate / getOrCreateDM) for the other ways a person's words reach someone: a gift's note
 * and a play invite's message. 'everyone' → yes; 'followers' → only someone who follows them; 'nobody' → no. A block
 * either way is checked by each caller before this (the gift / invite itself is refused then).
 */
import { supabase } from './supabase';

export async function mayMessage(senderId: string, recipientId: string): Promise<boolean> {
  if (senderId === recipientId) return true;
  const { data: target } = await supabase.from('users').select('message_privacy').eq('id', recipientId).maybeSingle();
  const privacy = (target as { message_privacy?: string | null } | null)?.message_privacy ?? 'everyone';
  if (privacy === 'nobody') return false;
  if (privacy === 'followers') {
    const { data: follows } = await supabase.from('follow_relationships').select('id').eq('follower_id', senderId).eq('following_id', recipientId).limit(1).maybeSingle();
    return !!follows;
  }
  return true;
}

/** What the app says when the gift / invite went but its words didn't. */
export const MESSAGE_WITHHELD = 'Sent — without your message: they only take messages from people they allow.';
