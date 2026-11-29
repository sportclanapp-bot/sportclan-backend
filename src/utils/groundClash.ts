/**
 * E64-014 (E2E 64-team cricket knockout) · two matches on one ground at the same time.
 *
 * The fixture editor saved Kasba Peth Titans v Koregaon Kites onto Baner 2 at 8:00, where Pimpri
 * Pirates v FC Road Flyers already played — silently (the scheduler itself never double-books). A
 * clash is another fixture of the tournament, not voided and not finished, on the same ground
 * (its name, any case) whose slot overlaps this one's: the two start less than a match length apart.
 * The editor asks "Save anyway / Change" first; the server still saves (an older app's save works
 * as before) and returns the clash, with the same words, in its reply.
 *
 * Shared file: byte-identical in the app (src/utils/groundClash.ts) and the backend
 * (src/utils/groundClash.ts). No imports, so it reads the same in both.
 */

export interface ClashFixture {
  id: string;
  scheduled_at?: string | null;
  ground_label?: string | null;
  status?: string | null;
  voided_at?: string | null;
  not_needed?: boolean | null;
  team_a_name?: string | null;
  team_b_name?: string | null;
}

export interface GroundClash {
  /** The fixture being placed, and the one already there. */
  id: string;
  with_id: string;
  ground: string;
  /** The other fixture's start (ISO). */
  at: string;
  /** "Pimpri Pirates v FC Road Flyers" */
  with_names: string;
  /** "Baner 2 already has Pimpri Pirates v FC Road Flyers at 8:00 am" */
  message: string;
}

const PLAYED = ['completed', 'cancelled', 'abandoned'];
const IST_MIN = 330; // tournament slots are shown in India time (IST, +5:30, no DST)

const groundKey = (g: string | null | undefined): string => (typeof g === 'string' ? g.trim().toLowerCase() : '');
const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/** "8:00 am", India time. */
export function clashTime(iso: string): string {
  const d = new Date(ms(iso) + IST_MIN * 60_000);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** Does this fixture take its ground at its time (timed, on a ground, still to be played)? */
function holdsGround(f: ClashFixture): boolean {
  return !!groundKey(f.ground_label) && Number.isFinite(ms(f.scheduled_at)) && !f.voided_at && !f.not_needed
    && !PLAYED.includes(String(f.status ?? 'scheduled'));
}

/**
 * The fixtures `target` (at its new time / ground) would share a ground with. `minutes` is the
 * tournament's match length (its own, else its format's or sport's standard); under 1 counts as 1.
 */
export function groundClashes(target: ClashFixture, others: readonly ClashFixture[], minutes: number): GroundClash[] {
  if (!holdsGround(target)) return [];
  const len = Math.max(1, Number.isFinite(minutes) ? minutes : 60) * 60_000;
  const at = ms(target.scheduled_at);
  const key = groundKey(target.ground_label);
  const out: GroundClash[] = [];
  for (const o of others) {
    if (o.id === target.id || !holdsGround(o) || groundKey(o.ground_label) !== key) continue;
    if (Math.abs(ms(o.scheduled_at) - at) >= len) continue;
    const ground = String(o.ground_label).trim();
    const withNames = `${o.team_a_name || 'TBD'} v ${o.team_b_name || 'TBD'}`;
    out.push({
      id: target.id, with_id: o.id, ground, at: new Date(ms(o.scheduled_at)).toISOString(), with_names: withNames,
      message: `${ground} already has ${withNames} at ${clashTime(String(o.scheduled_at))}`,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
