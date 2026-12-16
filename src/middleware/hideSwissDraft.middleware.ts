import type { NextFunction, Request, Response } from 'express';

/**
 * CH-020 (a) (Dipak, 16 Dec 2026) · a checked Swiss's round waiting on the Pairings desk is kept in the tournament's
 * settings (`settings.swiss.draft`: the round, its pairs and bye). The settings go out with every tournament payload
 * (the tournament page, lists, search, a parent's events…), so its pairs went to anyone who read the tournament —
 * round 1 included now that it waits too. Nobody's app reads the pairs from there: the desk has its own read
 * (GET /tournaments/:id/swiss, for the organisers and the arbiters, which shapes its own `draft`). So every JSON
 * response keeps only the round number of a draft (`{ round }`: "Pairings desk · round 2 to check"), wherever a
 * `swiss` object sits in it. Copy-on-write: a payload with no draft goes out as it came; objects shared with a
 * cache are never changed in place.
 */
const MAX_DEPTH = 12;

function scrubSwiss(sw: unknown): unknown {
  if (!sw || typeof sw !== 'object' || Array.isArray(sw)) return sw;
  const d = (sw as { draft?: unknown }).draft;
  if (!d || typeof d !== 'object') return sw;
  const keys = Object.keys(d);
  if (keys.length === 1 && keys[0] === 'round') return sw;
  return { ...(sw as Record<string, unknown>), draft: { round: (d as { round?: unknown }).round ?? null } };
}

export function hideSwissDraftPairs(v: unknown, depth = 0): unknown {
  if (v === null || typeof v !== 'object' || depth > MAX_DEPTH) return v;
  if (v instanceof Date || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v;
  if (Array.isArray(v)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < v.length; i++) {
      const x = hideSwissDraftPairs(v[i], depth + 1);
      if (x !== v[i]) { out ??= v.slice(); out[i] = x; }
    }
    return out ?? v;
  }
  let out: Record<string, unknown> | null = null;
  for (const k of Object.keys(v)) {
    const cur = (v as Record<string, unknown>)[k];
    const x = k === 'swiss' ? hideSwissDraftPairs(scrubSwiss(cur), depth + 1) : hideSwissDraftPairs(cur, depth + 1);
    if (x !== cur) { out ??= { ...(v as Record<string, unknown>) }; out[k] = x; }
  }
  return out ?? v;
}

export function hideSwissDraft(_req: Request, res: Response, next: NextFunction) {
  const json = res.json.bind(res);
  res.json = ((body: unknown) => json(hideSwissDraftPairs(body))) as Response['json'];
  next();
}
