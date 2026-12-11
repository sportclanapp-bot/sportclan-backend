/**
 * Board group · a chess / carrom entry's federation details, typed by hand (none is looked up or checked against a
 * federation's list):
 *   BG-10 B (Dipak, 4 Dec 2026) · an optional federation ID (FIDE ID, AICF / ICF number): a plain string, trimmed,
 *            1–FED_ID_MAX characters, no control characters — no ID-format check (option C was not chosen).
 * Stored in the tournament's settings as `federation: { [entry team id]: FedEntry }` (server-owned: written only by
 * PUT /tournaments/:id/federation/:teamId, kept as stored by an edit) — no migration, nothing to degrade.
 */
/** As tournamentSettings.sportKeyOf (kept local: tournamentSettings reads this file). */
const sportKeyOf = (s: string | null | undefined): string => String(s ?? '').toLowerCase().replace(/[-_\s]/g, '');

export const FEDERATION_SPORTS: ReadonlySet<string> = new Set(['chess', 'carrom']);
/** BG-10: the longest ID (FIDE IDs are up to 9 digits today; state / national numbers carry letters and slashes). */
export const FED_ID_MAX = 20;

export type FedEntry = {
  /** BG-10: the typed federation ID. */
  id?: string;
};
export type FederationMap = Record<string, FedEntry>;
type Refusal = { error: string; code: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const cleared = (v: unknown) => v === null || (typeof v === 'string' && v.trim() === '');

export function fedEntryRefusal(sport: string | null | undefined, body: Record<string, unknown> | null | undefined): Refusal | null {
  if (!FEDERATION_SPORTS.has(sportKeyOf(sport))) return { error: 'A federation ID is for chess and carrom.', code: 'NOT_BOARD_SPORT' };
  const b = body ?? {};
  if ('fed_id' in b && !cleared(b.fed_id)) {
    const v = b.fed_id;
    if (typeof v !== 'string' || CONTROL.test(v)) return { error: 'A federation ID is letters, digits and signs on one line.', code: 'BAD_FED_ID' };
    if (v.trim().length > FED_ID_MAX) return { error: `A federation ID is up to ${FED_ID_MAX} characters.`, code: 'BAD_FED_ID' };
  }
  return null;
}

/** The entry's details after an edit (checked by fedEntryRefusal first): a key left out keeps what is stored; null / '' clears it. Null = nothing left. */
export function cleanFedEntry(body: Record<string, unknown> | null | undefined, current: FedEntry | null | undefined): FedEntry | null {
  const b = body ?? {};
  const out: FedEntry = { ...(current ?? {}) };
  if ('fed_id' in b) { if (cleared(b.fed_id)) delete out.id; else out.id = String(b.fed_id).trim(); }
  return Object.keys(out).length ? out : null;
}

/** One stored entry, its junk left out. */
function readEntry(x: unknown): FedEntry | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const out: FedEntry = {};
  if (typeof o.id === 'string' && o.id) out.id = o.id;
  return Object.keys(out).length ? out : null;
}

/** The stored map (settings.federation), every entry read safely. */
export function federationOf(settings: unknown): FederationMap {
  const s = settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as Record<string, unknown>).federation : null;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return {};
  const out: FederationMap = {};
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) { const e = readEntry(v); if (e) out[k] = e; }
  return out;
}

/** What the API returns beside an entry (null when nothing is typed). */
export function fedFields(e: FedEntry | null | undefined): { fed_id: string | null } {
  return { fed_id: e?.id ?? null };
}
