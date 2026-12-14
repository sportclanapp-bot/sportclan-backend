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

/**
 * AD-DOB-COOLDOWN (Dipak, 15 Dec 2026 — confirmed): at most ONE approved date-of-birth change per 30 days per person.
 * Counted in India's calendar days: after a change approved on day D, the next can be asked for (and approved) from day
 * D + 30. A request inside the window is refused with that date in plain words; an admin may still approve one with an
 * override and a reason, which is kept on the request (and in the admin log). Every approval clears tie orders and
 * re-asks co-entrants, so this caps that churn (and the admins' load); it closes no leak by itself (none is left after
 * round 8 — an approval reads nobody's date and gives no verdict on the person's own).
 */
export const DOB_COOLDOWN_DAYS = 30;
const indiaDay = (t: number): string => new Date(t + 330 * 60_000).toISOString().slice(0, 10);
/** The first India day another change can be approved after one approved at `approvedAt` (ISO), 'YYYY-MM-DD'. */
export function dobNextChangeFrom(approvedAt: string | null | undefined): string | null {
  const t = typeof approvedAt === 'string' ? Date.parse(approvedAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const d = new Date(`${indiaDay(t)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + DOB_COOLDOWN_DAYS);
  return d.toISOString().slice(0, 10);
}
/** Inside the cool-down now: the next-change day, else null. */
export function dobCooldownUntil(approvedAt: string | null | undefined, now: Date = new Date()): string | null {
  const next = dobNextChangeFrom(approvedAt);
  return next && indiaDay(now.getTime()) < next ? next : null;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2027-01-14' → '14 Jan 2027' (plain words in the answers). */
export function plainDay(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}
/** The India day of an instant, 'YYYY-MM-DD'. */
export const dobIndiaDay = (iso: string): string => indiaDay(Date.parse(iso));
