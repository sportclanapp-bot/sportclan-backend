/**
 * Phase 4 scale fix 0a (12 Dec 2026): a short code that a unique key guards
 * (teams.join_code, tournaments.entry_code, users.referral_code).
 *
 * The 777-entrant chess run lost an entry: the hidden entry team's join code
 * ('E' + 6 random characters) clashed with an existing team's, the insert was
 * refused on `teams_join_code_key` and the player got a 500 with no entry.
 * A look-up before the insert doesn't close it (two requests can pick the same
 * free code at once), and one path had no look-up at all. Every insert of a
 * code now goes through `insertWithFreshCode`: a clash on THAT code's unique
 * key is tried again with a fresh code (up to CODE_TRIES); anything else —
 * another unique key, any other error — comes back as it was. Out of tries,
 * the caller answers CODE_BUSY (503: try again), never a lost row in silence.
 */
import { randomInt } from 'crypto';

/** No 0/O, 1/I: a code read aloud or typed from a poster. */
export const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** `prefix` + `length` characters from CODE_CHARS (crypto random: a join code lets a stranger in). */
export function randomCode(length: number, prefix = ''): string {
  let s = prefix;
  for (let i = 0; i < length; i++) s += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return s;
}

/** How many codes an insert tries before giving up (each clash is ~1e-4 even at 100k rows). */
export const CODE_TRIES = 8;

/** The answer when every try clashed (a 503: nothing was made, try again). */
export const CODE_BUSY = { error: 'Couldn’t make a unique code just now. Please try again.', code: 'CODE_BUSY' } as const;

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

/**
 * Is this the unique key on `column` refusing a duplicate? PostgREST passes
 * Postgres's words on: message `duplicate key value violates unique constraint
 * "teams_join_code_key"`, details `Key (join_code)=(EAB12CD) already exists.`
 */
export function isCodeClash(error: DbError, column: string): boolean {
  if (!error || error.code !== '23505') return false;
  const text = `${error.message ?? ''} ${error.details ?? ''}`;
  return text.includes(`(${column})`) || text.includes(`_${column}_key`);
}

/**
 * Run `attempt` (which makes its own fresh code(s) each call and inserts) until
 * it isn't refused on `column`'s unique key, at most CODE_TRIES times.
 * `busy` is true when every try clashed.
 */
export async function insertWithFreshCode<R>(
  column: string,
  attempt: (tryNo: number) => PromiseLike<{ data: R | null; error: any }>,
): Promise<{ data: R | null; error: any; busy: boolean }> {
  let last: { data: R | null; error: any } = { data: null, error: null };
  for (let i = 0; i < CODE_TRIES; i++) {
    last = await attempt(i);
    if (!isCodeClash(last.error, column)) return { ...last, busy: false };
  }
  return { data: null, error: last.error, busy: true };
}
