/**
 * Unpaged-reads sweep (18 Dec 2026, "no quantity caps"): small helpers for the unpagedReads* tests. The fake database
 * answers at most 1000 rows a request (as PostgREST does), so a read that is not paged loses every row past 1000; each
 * test puts the row that decides the answer PAST the 1000th (in the order the fake returns rows without a range).
 */
export const N = 1100; // more than one PostgREST page
export const uid = (prefix: string, n: number) => `${prefix}-${String(n).padStart(5, '0')}`;
/** `count` rows made by `make(i)`; the LAST one (i = count - 1) is the one past the 1000th. */
export const many = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
export const LAST = N - 1;

/** A minimal Express response stand-in that keeps the status and the body. */
export function mockRes() {
  const res: any = { statusCode: 200, body: undefined as any };
  res.status = jest.fn((c: number) => { res.statusCode = c; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  res.send = jest.fn((b: unknown) => { res.body = b; return res; });
  res.setHeader = jest.fn(() => res);
  res.set = jest.fn(() => res);
  res.end = jest.fn(() => res);
  res.once = undefined; // syncAfterSuccess: a bare stand-in
  return res;
}
export const req = (userId: string | undefined, params: Record<string, unknown> = {}, body: Record<string, unknown> = {}, query: Record<string, unknown> = {}) =>
  ({ userId, params, body, query, headers: {}, get: () => undefined, header: () => undefined, ip: '127.0.0.1' }) as any;
