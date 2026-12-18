/**
 * A small in-memory stand-in for the Supabase query builder, for unit tests of
 * flows that read what they wrote (invite → accept → entry). Supports the
 * filters these controllers use; embeds (`a:b(...)`) are not resolved.
 *
 *   const db = fakeDb({ tournaments: [...], users: [...] });
 *   jest.mock('../utils/supabase', () => ({ supabase: db.client }));
 */
type Row = Record<string, any>;
type Filter = (r: Row) => boolean;
/** A column, or an embedded table's ("match.sport_id"), as PostgREST filters them. */
const at = (r: Row, c: string): any => {
  // E64-024: a json key as text ("data->>matchId"), as PostgREST filters it.
  if (c.includes('->>')) { const [col, key] = c.split('->>'); const v = r[col!]?.[key!]; return v == null ? null : String(v); }
  // E64 decisions L3 DC-3: one json key as json ("settings->awards"). A longer path ("settings->swiss->koDrawn")
  // stays unresolved, as before (tests written against that keep their meaning).
  if (c.split('->').length === 2) { const [col, key] = c.split('->'); return r[col!]?.[key!]; }
  if (!c.includes('.')) return r[c];
  // Through a list (an embedded one-to-many): every value along it.
  return c.split('.').reduce((o: any, k) => (Array.isArray(o) ? o.flatMap((x) => { const v = x?.[k]; return Array.isArray(v) ? v : [v]; }) : o?.[k]), r);
};
/** A single json key as json ("settings->k", not "->>"): PostgREST's `->`, which is SQL NULL only for a missing key. */
const jsonKey = (c: string) => !c.includes('->>') && c.split('->').length === 2;
/** Board audit round 2 (opt-in `jsonPaths`): a json path of any length, as PostgREST reads it — `a->b->c` as json
 *  (a missing key on the way is SQL NULL: undefined here), `a->b->>c` as text. */
const deepAt = (r: Row, c: string): any => {
  if (!c.includes('->')) return at(r, c);
  const parts = c.split(/(->>|->)/);
  let v: any = r[parts[0]!];
  for (let i = 1; i < parts.length; i += 2) {
    const op = parts[i]!; const key = parts[i + 1]!;
    v = v != null && typeof v === 'object' ? v[key] : undefined;
    if (op === '->>') return v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return v;
};
const deepJsonKey = (c: string) => c.includes('->') && !c.includes('->>');
const atTop = at;
const jsonKeyTop = jsonKey;
/** eq on a path through a list: any of its values. */
const same = (v: any, want: unknown) => (Array.isArray(v) ? v.includes(want) : v === want);

/** jsonb `@>`: objects by key, arrays by "every element of b is contained in some element of a". */
function jsonContains(a: unknown, b: unknown): boolean {
  if (Array.isArray(b)) return Array.isArray(a) && b.every((x) => a.some((y) => jsonContains(y, x)));
  if (b && typeof b === 'object') {
    if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
    return Object.entries(b as Record<string, unknown>).every(([k, v]) => jsonContains((a as Record<string, unknown>)[k], v));
  }
  return a === b;
}

/** JSON with object keys sorted: two values that jsonb holds equal give the same text. */
const canon = (x: unknown): string => (Array.isArray(x) ? `[${x.map(canon).join(',')}]`
  : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x));

let seq = 0;
export const fakeId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

/**
 * `maxRows` (Oct 2026): answer at most this many rows a request, as PostgREST
 * does (1000) — so a test can show an unpaged read losing rows, and a paged
 * one (`.range()` in a loop: selectAll) getting them all.
 */
export function fakeDb(seed: Record<string, Row[]> = {}, opts: {
  maxRows?: number;
  /** Board audit (17 Dec 2026): a request that fails — return its error (e.g. `{ message: 'boom' }`), or null to run it. */
  fail?: (table: string, op: 'select' | 'insert' | 'update' | 'delete', q: { cols: string | null; ins: string[]; set?: any }) => { message: string; code?: string } | null;
  /** Board audit (17 Dec 2026): a plain column list in `.select('a, b')` answers those columns only (as PostgREST does). */
  selectCols?: boolean;
  /** Board audit OWN-4: rows with NO `.order()` come back in a different order each request (as Postgres may), so a
   *  paged read without a stable order shows its missed / doubled rows. */
  unordered?: boolean;
  /** Board audit round 2: resolve json paths of any length (`settings->swiss->>paired`, `settings->swiss->koDrawn`), so a
   *  compare-and-set narrowed on one is tested as written (without it such a path reads null / is never matched). */
  jsonPaths?: boolean;
  /** Decision 2 (17 Dec 2026): an ARRAY insert as PostgREST does it — the columns are the union of the rows' keys and a key one row
   *  lacks is sent as null (unless `.insert(rows, { defaultToNull: false })`); a null in a NOT NULL column is refused (23502). */
  postgrestArrays?: boolean;
  /** re-audit round 9 N6 (p5-sec3): sort nulls as Postgres does (ASC nulls last, DESC nulls FIRST) and honour
   *  `nullsFirst` — off by default (older tests keep their meaning) */
  pgNulls?: boolean;
} = {}) {
  let calls = 0;
  const at = (r: Row, c: string): any => (opts.jsonPaths ? deepAt(r, c) : atTop(r, c));
  const jsonKey = (c: string) => (opts.jsonPaths ? deepJsonKey(c) : jsonKeyTop(c));
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) tables[k] = v.map((r) => ({ ...r }));
  const t = (name: string) => (tables[name] ??= []);
  const log: Array<{ table: string; op: string; arg?: unknown }> = [];

  function from(name: string) {
    const filters: Filter[] = [];
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let insOpts: { defaultToNull?: boolean } | null = null;
    let payload: any = null;
    let head = false;
    let wantCount = false;
    let single: 'one' | 'maybe' | null = null;
    let order: Array<[string, boolean, boolean | undefined]> = [];
    let lim: number | null = null;
    let range: [number, number] | null = null;
    let cols: string | null = null;
    const ins: string[] = [];
    const b: any = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (_cols != null) cols = _cols;
        if (opts?.count) wantCount = true;
        if (opts?.head) head = true;
        return b;
      },
      insert(rows: Row | Row[], o?: { defaultToNull?: boolean }) { op = 'insert'; payload = rows; insOpts = o ?? null; log.push({ table: name, op: 'insert', arg: rows }); return b; },
      update(set: Row) { op = 'update'; payload = set; log.push({ table: name, op: 'update', arg: set }); return b; },
      upsert(rows: Row | Row[]) { op = 'insert'; payload = rows; return b; },
      delete() { op = 'delete'; log.push({ table: name, op: 'delete' }); return b; },
      eq(c: string, v: unknown) { filters.push((r) => same(at(r, c), v)); return b; },
      neq(c: string, v: unknown) { filters.push((r) => at(r, c) !== v); return b; },
      in(c: string, vs: unknown[]) { ins.push(c); filters.push((r) => vs.includes(at(r, c))); return b; },
      // E64 final L3 FC-N5: on a json key (`->`), only a missing key is SQL NULL (a key holding JSON null isn't).
      is(c: string, v: null) { filters.push((r) => (jsonKey(c) ? (at(r, c) === undefined ? null : at(r, c) === null ? 'json-null' : at(r, c)) : (at(r, c) ?? null)) === v); return b; },
      not(c: string, o: string, v: unknown) {
        // decision 2 (17 Dec 2026): `not in` as PostgREST writes it — '(a,b)'
        if (o === 'in') { const list = String(v).replace(/^\(|\)$/g, '').split(',').map((x) => x.trim()); filters.push((r) => !list.includes(String(at(r, c)))); return b; }
        filters.push((r) => (o === 'is' ? (at(r, c) ?? null) !== v : at(r, c) !== v)); return b;
      },
      gt(c: string, v: any) { filters.push((r) => at(r, c) > v); return b; },
      gte(c: string, v: any) { filters.push((r) => at(r, c) >= v); return b; },
      lt(c: string, v: any) { filters.push((r) => at(r, c) < v); return b; },
      lte(c: string, v: any) { filters.push((r) => at(r, c) <= v); return b; },
      // 25 Nov 2026: a LIKE pattern, with `\\_` / `\\%` as the literal characters.
      like(c: string, p: string) { const re = new RegExp(`^${p.replace(/\\([_%])/g, (_m, ch) => (ch === '_' ? '\u0001' : '\u0002')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.').replace(/\u0001/g, '_').replace(/\u0002/g, '%')}$`); filters.push((r) => re.test(String(at(r, c) ?? ''))); return b; },
      // E64-028: jsonb containment (PostgREST `cs`), as `@>`: every key / array element of `v` is in the column.
      contains(c: string, v: unknown) { filters.push((r) => jsonContains(at(r, c), v)); return b; },
      // E64 decisions L3 DC-3: `.filter(col, 'cs', json)` — jsonb containment written out (other operators: eq / in).
      filter(c: string, op: string, v: unknown) {
        if (op === 'cs') { const want = typeof v === 'string' ? JSON.parse(v) : v; filters.push((r) => jsonContains(at(r, c), want)); }
        // E64 final 45: a json key as json ("settings->awards") equals a JSON text as jsonb does (by value, key order aside).
        // E64 final L3 FC-N5: a json key (`->`) holding any value (a string, a number, JSON null too) compares as jsonb.
        else if (op === 'eq') filters.push((r) => {
          const x = at(r, c);
          if (jsonKey(c)) { if (x === undefined) return false; try { return canon(x) === canon(JSON.parse(String(v))); } catch { return false; } }
          return x !== null && typeof x === 'object' ? canon(x) === canon(JSON.parse(String(v))) : String(x) === String(v);
        });
        return b;
      },
      ilike(c: string, p: string) { const re = new RegExp(`^${p.replace(/%/g, '.*')}$`, 'i'); filters.push((r) => re.test(String(at(r, c) ?? ''))); return b; },
      // F117 (Round 3): a simple 'a.eq.x,b.eq.y' (any of them) is applied; anything fancier stays a no-op, as before.
      // E64 decisions D-29.6: 'a.in.(x,y)' parts too (split on the commas outside brackets), as PostgREST reads them.
      or(expr?: string) {
        const raw: string[] = []; let depth = 0; let cur = '';
        for (const ch of String(expr ?? '')) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { raw.push(cur); cur = ''; } else cur += ch; }
        raw.push(cur);
        // P2C-28 review: 'a.gt.x' / 'a.lt.x' too (ISO times compare as strings)
        // Voided-live (b), 8 Dec 2026: 'a.not.is.null' (it read as a column "a.not" IS NULL — true for every row).
        const parts = raw.map((x) => x.match(/^([\w.>-]+?)\.(not\.is)\.(null)$/) ?? x.match(/^([\w.>-]+)\.(eq|is|in|gt|lt)\.(.*)$/));
        const hit = (r: Row, m: RegExpMatchArray) => (m[2] === 'not.is' ? (at(r, m[1]!) ?? null) !== null
          : m[2] === 'is' && m[3] === 'null' ? (at(r, m[1]!) ?? null) === null
          : m[2] === 'gt' ? at(r, m[1]!) != null && String(at(r, m[1]!)) > m[3]! : m[2] === 'lt' ? at(r, m[1]!) != null && String(at(r, m[1]!)) < m[3]!
          : m[2] === 'in' ? m[3]!.replace(/^\(|\)$/g, '').split(',').includes(String(at(r, m[1]!))) : String(at(r, m[1]!)) === m[3]);
        if (parts.length && parts.every(Boolean)) filters.push((r) => parts.some((m) => hit(r, m!)));
        return b;
      },
      order(c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) { order.push([c, o?.ascending !== false, o?.nullsFirst]); return b; },
      limit(n: number) { lim = n; return b; },
      range(a: number, z: number) { range = [a, z]; return b; },
      single() { single = 'one'; return b; },
      maybeSingle() { single = 'maybe'; return b; },
      then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
        try { return Promise.resolve(ok(run())); } catch (e) { return bad ? bad(e) : Promise.reject(e); }
      },
    };
    const match = (r: Row) => filters.every((f) => f(r));
    function shape(rows: Row[]) {
      let out = [...rows];
      if (opts.unordered && order.length === 0 && out.length > 1) { const k = (++calls * 7919) % out.length; out = [...out.slice(k), ...out.slice(0, k)].reverse(); }
      for (const [c, asc, nullsFirst] of [...order].reverse()) {
        if (opts.pgNulls) {
          const nf = nullsFirst ?? !asc; // Postgres: DESC → NULLS FIRST, ASC → NULLS LAST
          out.sort((a, z) => {
            const x = a[c] ?? null; const y = z[c] ?? null;
            if (x === null || y === null) return x === y ? 0 : (x === null) === nf ? -1 : 1;
            return (x < y ? -1 : x > y ? 1 : 0) * (asc ? 1 : -1);
          });
        } else out.sort((a, z) => ((a[c] ?? '') < (z[c] ?? '') ? -1 : (a[c] ?? '') > (z[c] ?? '') ? 1 : 0) * (asc ? 1 : -1));
      }
      if (range) out = out.slice(range[0], range[1] + 1);
      if (lim != null) out = out.slice(0, lim);
      if (opts.maxRows != null) out = out.slice(0, opts.maxRows);
      return out;
    }
    function finish(rows: Row[], total = rows.length) {
      const plain = opts.selectCols && op === 'select' && cols != null && !/[*():!]/.test(cols) ? cols.split(',').map((c) => c.trim()).filter(Boolean) : null;
      const copy = rows.map((r) => (plain ? Object.fromEntries(plain.filter((c) => c in r).map((c) => [c, r[c]])) : { ...r }));
      if (single === 'one') return copy.length === 1 ? { data: copy[0], error: null } : { data: null, error: { message: 'not one row' } };
      if (single === 'maybe') return { data: copy[0] ?? null, error: null };
      return { data: head ? null : copy, error: null, ...(wantCount ? { count: total } : {}) };
    }
    function run() {
      // closing-check fix (18 Dec 2026): an update's / insert's payload too (`set`), so a test can fail one write by what it writes
      const failed = opts.fail?.(name, op, { cols, ins, set: op === 'update' || op === 'insert' ? payload : undefined }) ?? null;
      if (failed) return { data: null, error: failed };
      const rows = t(name);
      if (op === 'insert') {
        let given: Row[] = Array.isArray(payload) ? payload : [payload];
        if (opts.postgrestArrays && Array.isArray(payload) && insOpts?.defaultToNull !== false) {
          const keys = [...new Set(given.flatMap((r) => Object.keys(r)))];
          given = given.map((r) => Object.fromEntries(keys.map((k) => [k, k in r ? r[k] : null])));
          const notNull = ['id', 'created_at', ...(name === 'matches' ? ['created_by', 'is_open', 'is_ranked', 'is_test_seed', 'join_policy', 'players_needed', 'score_summary', 'sport_id', 'status', 'updated_at'] : [])]; // matches: its NOT NULL columns (schema)
          for (const r of given) for (const k of notNull) if (k in r && r[k] === null) return { data: null, error: { code: '23502', message: `null value in column "${k}" of relation "${name}" violates not-null constraint` } };
        }
        const list: Row[] = given.map((r: Row) => ({ id: fakeId(), created_at: new Date().toISOString(), ...defaults(name), ...r }));
        if (name === 'tournament_entries') {
          for (const r of list) if (rows.some((x) => x.tournament_id === r.tournament_id && x.team_id === r.team_id)) return { data: null, error: { code: '23505', message: 'duplicate' } };
        }
        if (name === 'tournament_pair_invites') {
          for (const r of list) {
            if (['open', 'pending'].includes(r.status) && rows.some((x) => x.tournament_id === r.tournament_id && x.inviter_id === r.inviter_id && ['open', 'pending'].includes(x.status))) {
              return { data: null, error: { code: '23505', message: 'uq_pair_invites_live' } };
            }
          }
        }
        rows.push(...list);
        return finish(list);
      }
      if (op === 'update') {
        const hit = rows.filter(match);
        for (const r of hit) Object.assign(r, payload);
        return finish(shape(hit));
      }
      if (op === 'delete') {
        const keep = rows.filter((r) => !match(r));
        const gone = rows.filter(match);
        tables[name] = keep;
        return finish(gone);
      }
      const all = rows.filter(match);
      return finish(shape(all), all.length);
    }
    return b;
  }
  // Audit #23–#25: the archive-then-delete function (migration 147).
  async function rpc(fn: string, args: Record<string, any> = {}) {
    if (fn === 'delete_with_reason') {
      const table = String(args.p_table); const ids = new Set((args.p_ids ?? []) as string[]);
      const rows = t(table);
      const gone = rows.filter((r) => ids.has(r.id));
      tables[table] = rows.filter((r) => !ids.has(r.id));
      for (const r of gone) t('deleted_records').push({ table_name: table, row_id: r.id, row: { ...r }, deleted_at: new Date().toISOString(), deleted_by: args.p_by ?? null, deleted_reason: args.p_reason ?? null });
      log.push({ table, op: 'delete', arg: { ids: [...ids], by: args.p_by, reason: args.p_reason } });
      return { data: gone.length, error: null };
    }
    return { data: null, error: null };
  }
  return { client: { from, rpc }, tables, t, log };
}

function defaults(table: string): Row {
  switch (table) {
    case 'teams': return { kind: 'club', deleted_at: null };
    case 'tournaments': return { is_parent: false, parent_id: null, entry_kind: 'team', status: 'upcoming' };
    case 'tournament_entries': return { status: 'pending' };
    case 'tournament_pair_invites': return { status: 'pending', entry_id: null, note: null, responded_at: null };
    default: return {};
  }
}
