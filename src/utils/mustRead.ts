/**
 * Board audit round 2 (17 Dec 2026) · reads that decide something FAIL CLOSED.
 *
 * Rounds 1 and 2 of the board audit found the same root cause behind A5, R1 and the class sweep: a read's `{ error }` was
 * not looked at, so a failed read gave `data: null` / `count: null`, and the code read that as "nothing is there" — no
 * later round paired, no open correction, no next match played, no unplayed fixture, no lease held — and let the action
 * go ahead with no refusal, question or warning. A read a gate, a question or a warning depends on goes through
 * `mustRead` / `mustCount`: a failed read throws `ReadFailed`, which the route answers 503 READ_FAILED (nothing was
 * changed; try again) — never the "absent" answer.
 */
import type { NextFunction, Request, Response } from 'express';

export class ReadFailed extends Error {
  readonly status = 503;
  readonly code: string = 'READ_FAILED';
  constructor(readonly what: string, cause?: { message?: string } | null) {
    super(`Couldn’t read ${what}${cause?.message ? ` (${cause.message})` : ''}.`);
    this.name = 'ReadFailed';
  }
}

export const READ_FAILED_BODY = { error: 'Couldn’t check that just now, so nothing was changed. Try again.', code: 'READ_FAILED' } as const;

type Res<T> = { data: T; error: { message?: string } | null | unknown };

/** The data of a read, or ReadFailed when it failed (never null for a failure). */
export async function mustRead<T>(q: PromiseLike<Res<T>>, what: string): Promise<T> {
  const { data, error } = await q;
  if (error) throw new ReadFailed(what, error as { message?: string });
  return data;
}

/** The count of a head read, or ReadFailed when it failed (never 0 for a failure). */
export async function mustCount(q: PromiseLike<{ count: number | null; error: unknown }>, what: string): Promise<number> {
  const { count, error } = await q;
  if (error) throw new ReadFailed(what, error as { message?: string });
  return count ?? 0;
}

/** Express (5) error handler: a gate's failed read is a 503 with words, not an HTML 500. Anything else goes on. */
export function readFailedHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (err instanceof ReadFailed && !res.headersSent) { res.status(503).json({ ...READ_FAILED_BODY, code: err.code }); return; }
  next(err);
}
