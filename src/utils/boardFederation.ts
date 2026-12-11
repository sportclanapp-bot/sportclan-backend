/**
 * Board group · a chess / carrom entry's federation details, typed by hand (none is looked up or checked against a
 * federation's list):
 *   BG-10 B (Dipak, 4 Dec 2026) · an optional federation ID (FIDE ID, AICF / ICF number): a plain string, trimmed,
 *            1–FED_ID_MAX characters, no control characters — no ID-format check (option C was not chosen).
 *   CH-5 B  (Dipak, 4 Dec 2026) · chess: an optional typed FIDE / national rating, a whole number 1–FED_RATING_MAX,
 *            beside the app's own rating (which stays labelled as SportClan's). Never recalculated: nothing but the
 *            federation endpoint writes it. Used for seeding and rating bands when settings.ratingSource is
 *            'federation', and by the average rating of opponents / TPR.
 *   CH-4 B  · for the TRF16 rating report: an optional FIDE title (chess) and a 3-letter federation code (FIDE's,
 *            e.g. IND, SRI) per entry.
 * Stored in the tournament's settings as `federation: { [entry team id]: FedEntry }` (server-owned: written only by
 * PUT /tournaments/:id/federation/:teamId, kept as stored by an edit) — no migration, nothing to degrade.
 */
/** As tournamentSettings.sportKeyOf (kept local: tournamentSettings reads this file). */
const sportKeyOf = (s: string | null | undefined): string => String(s ?? '').toLowerCase().replace(/[-_\s]/g, '');

export const FEDERATION_SPORTS: ReadonlySet<string> = new Set(['chess', 'carrom']);
/** BG-10: the longest ID (FIDE IDs are up to 9 digits today; state / national numbers carry letters and slashes). */
export const FED_ID_MAX = 20;
/** CH-5: the highest typed rating accepted (a typo guard: the best players are rated about 2850). */
export const FED_RATING_MAX = 4000;
/** CH-4: the titles a TRF16 line carries (columns 11-13). */
export const FIDE_TITLES: readonly string[] = ['GM', 'IM', 'WGM', 'FM', 'WIM', 'CM', 'WFM', 'WCM'];

export type FedEntry = {
  /** BG-10: the typed federation ID. */
  id?: string;
  /** CH-5: the typed rating (chess). */
  rating?: number;
  /** CH-4: a FIDE title (chess). */
  title?: string;
  /** CH-4: the player's federation, FIDE's 3-letter code. */
  country?: string;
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
  if ('fed_rating' in b && !cleared(b.fed_rating)) {
    if (sportKeyOf(sport) !== 'chess') return { error: 'A typed rating is for chess.', code: 'BAD_FED_RATING' };
    const v = b.fed_rating;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > FED_RATING_MAX) return { error: `A rating is a whole number from 1 to ${FED_RATING_MAX}.`, code: 'BAD_FED_RATING' };
  }
  if ('fed_title' in b && !cleared(b.fed_title)) {
    if (sportKeyOf(sport) !== 'chess') return { error: 'A title is for chess.', code: 'BAD_FED_TITLE' };
    if (typeof b.fed_title !== 'string' || !FIDE_TITLES.includes(b.fed_title.trim().toUpperCase())) return { error: `A title is one of ${FIDE_TITLES.join(', ')}.`, code: 'BAD_FED_TITLE' };
  }
  if ('fed_country' in b && !cleared(b.fed_country) && (typeof b.fed_country !== 'string' || !/^[A-Za-z]{3}$/.test(b.fed_country.trim()))) {
    return { error: 'A federation is its 3-letter code (like IND).', code: 'BAD_FED_COUNTRY' };
  }
  return null;
}

/** The entry's details after an edit (checked by fedEntryRefusal first): a key left out keeps what is stored; null / '' clears it. Null = nothing left. */
export function cleanFedEntry(body: Record<string, unknown> | null | undefined, current: FedEntry | null | undefined): FedEntry | null {
  const b = body ?? {};
  const out: FedEntry = { ...(current ?? {}) };
  if ('fed_id' in b) { if (cleared(b.fed_id)) delete out.id; else out.id = String(b.fed_id).trim(); }
  if ('fed_rating' in b) { if (cleared(b.fed_rating)) delete out.rating; else out.rating = Number(b.fed_rating); }
  if ('fed_title' in b) { if (cleared(b.fed_title)) delete out.title; else out.title = String(b.fed_title).trim().toUpperCase(); }
  if ('fed_country' in b) { if (cleared(b.fed_country)) delete out.country; else out.country = String(b.fed_country).trim().toUpperCase(); }
  return Object.keys(out).length ? out : null;
}

/** One stored entry, its junk left out. */
function readEntry(x: unknown): FedEntry | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const out: FedEntry = {};
  if (typeof o.id === 'string' && o.id) out.id = o.id;
  if (typeof o.rating === 'number' && Number.isInteger(o.rating) && o.rating > 0) out.rating = o.rating;
  if (typeof o.title === 'string' && FIDE_TITLES.includes(o.title)) out.title = o.title;
  if (typeof o.country === 'string' && /^[A-Z]{3}$/.test(o.country)) out.country = o.country;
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
export function fedFields(e: FedEntry | null | undefined): { fed_id: string | null; fed_rating: number | null; fed_title: string | null; fed_country: string | null } {
  return { fed_id: e?.id ?? null, fed_rating: e?.rating ?? null, fed_title: e?.title ?? null, fed_country: e?.country ?? null };
}

/** CH-5: an entry's typed rating, or null. */
export function fedRatingOf(map: FederationMap, teamId: string): number | null {
  return map[teamId]?.rating ?? null;
}

const fedInUse = (t: { settings?: unknown } | null | undefined): boolean => {
  const s = t?.settings;
  return !!s && typeof s === 'object' && (s as Record<string, unknown>).ratingSource === 'federation';
};

/** CH-5 B · the draw's seeding by rating: each entry's typed rating (null = unrated), or null when the tournament uses the SportClan ratings. */
export function typedDrawRatings(t: { settings?: unknown } | null | undefined, teamIds: readonly string[]): Map<string, number | null> | null {
  if (!fedInUse(t)) return null;
  const map = federationOf(t?.settings);
  return new Map(teamIds.map((id) => [id, fedRatingOf(map, id)]));
}

/** CH-5 B · the draw's band check: the entry's typed rating (null = unrated), or undefined when the tournament uses the SportClan ratings. */
export function typedBandRating(t: { settings?: unknown } | null | undefined, teamId: string): number | null | undefined {
  return fedInUse(t) ? fedRatingOf(federationOf(t?.settings), teamId) : undefined;
}
