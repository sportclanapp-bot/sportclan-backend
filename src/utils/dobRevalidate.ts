/**
 * SEC-W-3 root fix (Dipak's decision, 14 Dec 2026): what an APPROVED date-of-birth change re-checks. Every age check of
 * an order, line-up or entry decides on the dates as they were when it was set (SEC-W-3h, the confirmations'
 * fingerprints); a change approved later re-validates what it touches by the existing "needs setting again" branch —
 * told only to whoever must act, never which person or rule failed. SEC-W-3j (re-audit round 7 B2; AD-DOB-ROOT-b): that
 * branch is taken UNCONDITIONALLY — no one's date is read, so whether anyone is told carries no private age:
 *  - tie orders not yet played pairing them in a "pairs N+ combined" match (revalidateTieOrders);
 *  - their own confirmations in events (lapseFitRecords): the next check of an entry they are in asks them again.
 */
import { revalidateTieOrders } from '../controllers/tieLineup.controller';
import { lapseFitRecords } from './eligibilityLock';

export async function revalidateAfterDobChange(userId: string, /** re-audit round 8 N6: a second pass after the write — what the first pass (from this time) marked isn't told twice */ markedSince?: string): Promise<void> {
  await lapseFitRecords(userId);
  await revalidateTieOrders(userId, markedSince);
}
