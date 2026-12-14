/**
 * Phase 5 security, SEC-W-3 root fix (Dipak's decision, 14 Dec 2026). Six audit rounds closed one "pairs N+ combined"
 * leak after another, each a check re-run on a birth date someone moved between a setting and a re-check. The root
 * fix: a date of birth is the person's own to change freely only in their first 7 days (a typo fix at sign-up); after
 * that a change is a REQUEST an admin approves (the control stays in the app, relabelled "Request change" — never
 * removed). Adding a date to a profile that has none isn't a change, and stays free. Every age check of an order,
 * line-up or entry decides on the dates as they were when it was set (see SEC-W-3h); an APPROVED change re-checks what
 * it touches (dobRevalidate).
 */
export const DOB_FREE_DAYS = 7;
const DAY = 86_400_000;

/** When the person's own free changes end (their sign-up + 7 days), or null when the sign-up time is unknown. */
export function dobFreeUntil(createdAt: unknown): Date | null {
  if (typeof createdAt !== 'string' || !createdAt) return null;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) ? new Date(t + DOB_FREE_DAYS * DAY) : null;
}

const ymd = (d: unknown): string | null => (typeof d === 'string' && d ? d.slice(0, 10) : null);

/** The person may change their own date of birth right now (no request): no date yet, or inside their first 7 days.
 *  An unknown sign-up time is treated as past the 7 days (fails closed). */
export function dobChangeIsFree(cur: { dob?: unknown; created_at?: unknown }, now: Date = new Date()): boolean {
  if (!ymd(cur.dob)) return true;
  const until = dobFreeUntil(cur.created_at);
  return !!until && now.getTime() < until.getTime();
}

/** A profile save's refusal for a date-of-birth change that needs a request now, or null (no change, or free). */
export function dobEditRefusal(cur: { dob?: unknown; created_at?: unknown }, next: unknown, now: Date = new Date()) {
  if (ymd(cur.dob) === ymd(next)) return null;
  if (dobChangeIsFree(cur, now)) return null;
  return {
    error: `Your date of birth can be changed only by request now (more than ${DOB_FREE_DAYS} days after you joined). Use Request change — an admin checks it.`,
    code: 'DOB_CHANGE_BY_REQUEST',
  };
}
