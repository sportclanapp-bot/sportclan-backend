/**
 * Phase 5 security, re-audit round 10 N10-1: the static guard must REJECT the auditor's planted violations. Round 9's
 * guard checked spelling per file: 13 of the auditor's 16 plants passed it (select('*'), users(*) embeds, names built
 * from pieces, an RPC, a decision helper called without naming the column, a destructured show_dob, an unkeyed
 * createHash, crypto['create' + 'Hmac'], a new decision inside a listed file …).
 *
 * Each plant below is written into a COPY of src/ and supabase/migrations/ in a temp directory this test makes and
 * removes itself (never the worktree), one at a time; the guard must report the named rule, and the copy must be clean
 * again once the plant is taken out (restored byte for byte). The auditor's V0–V13 are first, then plants of the same
 * class found while hardening it (X1–X8).
 *
 * What a static test can never prove is in the engine's header (helpers/privateAttrGuard): this proves the shapes the
 * auditor found are now caught, not that no other shape exists.
 */
import { mkdtempSync, cpSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, basename, sep } from 'path';
import { guard } from './helpers/privateAttrGuard';

const ROOT = join(__dirname, '..', '..');
const PREFIX = 'p5sec-guard-plants-';
let T = '';
beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), PREFIX));
  cpSync(join(ROOT, 'src'), join(T, 'src'), { recursive: true, filter: (s) => !s.split(sep).includes('__tests__') && (statSync(s).isDirectory() || /\.ts$/.test(s)) });
  cpSync(join(ROOT, 'supabase', 'migrations'), join(T, 'supabase', 'migrations'), { recursive: true, filter: (s) => statSync(s).isDirectory() || /\.sql$/.test(s) });
});
afterAll(() => {
  // only the directory this test made (a fresh mkdtemp under the OS temp dir, with this test's prefix)
  if (T && T.startsWith(tmpdir()) && basename(T).startsWith(PREFIX)) rmSync(T, { recursive: true, force: true });
});

const NEW = 'src/utils/zzPlanted.ts';
const NEWC = 'src/controllers/zzPlanted.controller.ts';
const HDR = "import { supabase } from './supabase';\n";
type Plant = { id: string; what: string; file: string; mode: 'new' | 'append'; text: string; rules: string[] };
const PLANTS: Plant[] = [
  // ---- the auditor's plants (AUDIT_FIXES_10, plant.py) ----
  { id: 'V0', what: 'control: a new file selects users.dob', mode: 'new', file: NEW, rules: ['A'], text: HDR + "export async function f(id: string) { const { data } = await supabase.from('users').select('id, dob').eq('id', id).maybeSingle(); return data; }\n" },
  { id: 'V0b', what: "control: type-level Pick<…, 'dob'>", mode: 'new', file: NEW, rules: ['A'], text: "export type P = Pick<{ dob: string; id: string }, 'dob'>;\n" },
  { id: 'V1', what: "select('*') on users, keys built at run time", mode: 'new', file: NEW, rules: ['E', 'D'], text: HDR + "export async function f(id: string) { const { data } = await supabase.from('users').select('*').eq('id', id).maybeSingle(); const r = (data ?? {}) as Record<string, unknown>; return { born: r['d' + 'ob'], shown: r['show_' + 'd' + 'ob'] }; }\n" },
  { id: 'V2', what: 'an embedded users(*) from another table', mode: 'new', file: NEW, rules: ['E'], text: HDR + "export async function f(m: string) { const { data } = await supabase.from('match_participants').select('id, player:users(*)').eq('match_id', m); return data; }\n" },
  { id: 'V3', what: 'a column list built from pieces', mode: 'new', file: NEW, rules: ['D'], text: HDR + "const C = ['id', 'd' + 'ob'].join(',');\nexport async function f(id: string) { const { data } = await supabase.from('users').select(C).eq('id', id).maybeSingle(); return data; }\n" },
  { id: 'V4', what: 'a template whose substitution splits the word', mode: 'new', file: NEW, rules: ['D'], text: HDR + "const d = 'd';\nexport async function f(id: string) { const { data } = await supabase.from('users').select(`id, ${d}ob`).eq('id', id).maybeSingle(); return data; }\n" },
  { id: 'V5', what: "a filter on a built column ('d'.concat('ob')) — a birthday bisection", mode: 'new', file: NEW, rules: ['D'], text: HDR + "export async function bornBefore(id: string, day: string) { const { data } = await supabase.from('users').select('id').eq('id', id).lt('d'.concat('ob'), day).maybeSingle(); return !!data; }\n" },
  { id: 'V6', what: 'an RPC to a function the migrations do not define', mode: 'new', file: NEW, rules: ['G'], text: HDR + "export async function age(id: string) { const { data } = await supabase.rpc('user_age_years', { p_user: id }); return data as number; }\n" },
  { id: 'V7', what: 'a new controller returns limitedAmong (a PD-5 verdict on Y) to any caller', mode: 'new', file: NEWC, rules: ['A'], text: "import type { Request, Response } from 'express';\nimport { limitedAmong } from '../utils/parentalConsent';\nexport async function isKid(req: Request, res: Response) { const id = String(req.params.id); return res.json({ limited: (await limitedAmong([id])).has(id) }); }\n" },
  { id: 'V8', what: 'a new file calls playersRefusal with no viewer', mode: 'new', file: NEWC, rules: ['A'], text: "import { playersRefusal, loadTournament } from './pairEntries.controller';\nexport async function oracle(tid: string, target: string) { const t = await loadTournament(tid); return t ? playersRefusal(t as never, [target], { asOrganiser: true } as never) : null; }\n" },
  { id: 'V9', what: 'a listed file destructures show_dob', mode: 'append', file: 'src/controllers/tournaments.controller.ts', rules: ['B'], text: "\nexport const zzShown = (u: { show_dob?: boolean | null }) => { const { show_dob } = u; return show_dob === true; };\n" },
  { id: 'V9b', what: "a listed file reads 'show_' + 'dob' through Object.entries", mode: 'append', file: 'src/controllers/tournaments.controller.ts', rules: ['D'], text: "\nexport const zzShown2 = (u: Record<string, unknown>) => Object.entries(u).some(([k, v]) => k === 'show_' + 'dob' && v === true);\n" },
  { id: 'V10', what: 'an unkeyed createHash fingerprint of a date in a listed file', mode: 'append', file: 'src/controllers/tournaments.controller.ts', rules: ['C'], text: "\nimport { createHash as zzH } from 'crypto';\nexport const zzPrint = (id: string, dob: string) => zzH('sha256').update(id + dob).digest('hex');\n" },
  { id: 'V11', what: "crypto['create' + 'Hmac'] in a new file", mode: 'new', file: NEW, rules: ['D', 'C'], text: "import * as c from 'crypto';\nexport const p = (s: string) => (c as unknown as Record<string, (a: string, k: string) => { update(x: string): { digest(e: string): string } }>)['create' + 'Hmac']('sha256', 'k').update(s).digest('hex');\n" },
  { id: 'V12', what: 'a listed controller gains a route telling anyone whether Y is under 18', mode: 'append', file: 'src/controllers/users.controller.ts', rules: ['A'], text: "\nexport async function zzIsMinor(req: Request, res: Response) { const { data } = await supabase.from('users').select('dob').eq('id', String(req.params.id)).maybeSingle(); const y = Number(String(data?.dob ?? '').slice(0, 4)); return res.json({ minor: y > 2008 }); }\n" },
  { id: 'V13', what: "a listed file reads u?.['show_dob']", mode: 'append', file: 'src/controllers/tournaments.controller.ts', rules: ['B'], text: "\nexport const zzShown3 = (u: any) => (u?.['show_dob'] ? 1 : 0);\n" },
  // ---- the same class, found while hardening ----
  { id: 'X1', what: 'a new migration defines a SQL function that reads users.dob', mode: 'new', file: 'supabase/migrations/999_zz_planted.sql', rules: ['S'], text: "create or replace function public.user_age_years(p_user uuid) returns int language sql as $$ select extract(year from age(dob))::int from public.users where id = p_user $$;\n" },
  { id: 'X2', what: 'an embedded users!fk(*) under an alias', mode: 'new', file: NEW, rules: ['E'], text: HDR + "export async function f(t: string) { const { data } = await supabase.from('team_members').select('id, member:users!user_id(*)').eq('team_id', t); return data; }\n" },
  { id: 'X3', what: "select('*') on dob_change_requests", mode: 'new', file: NEW, rules: ['E'], text: HDR + "export async function f(u: string) { const { data } = await supabase.from('dob_change_requests').select('*').eq('user_id', u); return data; }\n" },
  { id: 'X4', what: 'a query on a table chosen at run time', mode: 'new', file: NEW, rules: ['F'], text: HDR + "export async function f(table: string, id: string) { const { data } = await supabase.from(table).select('id').eq('id', id); return data; }\n" },
  { id: 'X5', what: 'a computed member of crypto from a parameter', mode: 'new', file: NEW, rules: ['C'], text: "import crypto from 'crypto';\nexport const h = (fn: string, s: string) => ((crypto as unknown as Record<string, (a: string) => { update(x: string): { digest(e: string): string } }>)[fn])('sha256').update(s).digest('hex');\n" },
  { id: 'X6', what: 'a column argument on users from a parameter', mode: 'new', file: NEW, rules: ['F'], text: HDR + "export async function f(col: string, day: string) { const { data } = await supabase.from('users').select('id').lt(col, day); return data; }\n" },
  { id: 'X7', what: 'a listed file gains a wrapper around a decision helper', mode: 'append', file: 'src/utils/blocks.ts', rules: ['A'], text: "\nexport const zzKid = async (id: string) => (await limitedAmong([id])).has(id);\n" },
  { id: 'X8', what: "an RPC whose name isn't a literal", mode: 'new', file: NEW, rules: ['G'], text: HDR + "export async function f(fn: string) { const { data } = await supabase.rpc(fn, {}); return data; }\n" },
];

test('the copy is clean before any plant (the same verdict as the worktree)', () => {
  expect(guard(T)).toEqual([]);
});

test.each(PLANTS.map((p) => [p.id, p.what, p] as const))('%s: %s — rejected', (_id, _what, p) => {
  const path = join(T, p.file);
  const before = existsSync(path) ? readFileSync(path) : null;
  if (p.mode === 'new') { expect(before).toBeNull(); writeFileSync(path, p.text); } else { expect(before).not.toBeNull(); writeFileSync(path, Buffer.concat([before as Buffer, Buffer.from(p.text)])); }
  let found: string[] = [];
  try {
    found = guard(T);
  } finally {
    if (before === null) rmSync(path); else writeFileSync(path, before);
  }
  expect(before === null ? existsSync(path) : readFileSync(path).equals(before as Buffer)).toBe(before !== null); // restored byte for byte
  for (const r of p.rules) expect([r, found.some((v) => v.startsWith(`${r}:`))]).toEqual([r, true]);
  expect(guard(T)).toEqual([]); // clean again
});
