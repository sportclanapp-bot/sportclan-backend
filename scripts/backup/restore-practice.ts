/**
 * Phase 5 · practice restore (test-plan/phase5-early/EARLY_LOG.md item 4; procedure: README.md here).
 *
 *   npx ts-node scripts/backup/restore-practice.ts <file.dump> [--compare <LOCAL postgres url>] [--keep]
 *
 * Makes its OWN throw-away PostgreSQL in a temp folder on a free local port — there is no option to restore anywhere
 * else — adds what Supabase provides (roles, auth.uid()/role()/jwt() stubs, extensions), restores the dump, and checks
 * the SCHEMA (never row counts): every table in the dump's table of contents is there, and with --compare, every
 * table / column / index / constraint / function / trigger / policy / sequence / view of that (local-only) database.
 * Then stops and removes the temp server, unless --keep (it prints how to connect and how to stop it).
 * Exit 0 = the restore is complete and matches.
 */
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, existsSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { SCHEMA_FINGERPRINT_SQL, diffFingerprints, extensionSchemaFor, isLocalUrl, pgEnv, supabaseStubSql, tocTables } from '../../src/utils/backup';

const PG_BIN = process.env.PG_BIN || '/opt/homebrew/opt/postgresql@16/bin';
const bin = (n: string) => join(PG_BIN, n);
const run = (cmd: string, args: string[], env: Record<string, string> = {}, input?: string) =>
  spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env }, input, maxBuffer: 256 * 1024 * 1024 });

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

function fingerprint(env: Record<string, string>): string[] {
  const r = run(bin('psql'), ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', SCHEMA_FINGERPRINT_SQL], env);
  if (r.status !== 0) throw new Error(`schema read failed: ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout.split('\n').filter(Boolean);
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--compare');
  const ci = args.indexOf('--compare');
  const compare = ci >= 0 ? args[ci + 1] : undefined;
  const keep = args.includes('--keep');
  if (!file || !existsSync(file)) throw new Error('usage: restore-practice.ts <file.dump> [--compare <local postgres url>] [--keep]');
  if (compare && !isLocalUrl(compare)) throw new Error('--compare reads a LOCAL database only (localhost or a socket folder)');
  if (!existsSync(bin('initdb'))) throw new Error(`PG_BIN ${PG_BIN} has no initdb (the PostgreSQL 16 server tools)`);

  const list = run(bin('pg_restore'), ['--list', file]);
  if (list.status !== 0) throw new Error(`not a readable dump: ${list.stderr.trim().slice(0, 300)}`);
  const wantTables = tocTables(list.stdout);
  const schemaSql = run(bin('pg_restore'), ['--schema-only', '-f', '-', file]).stdout;
  const extSchema = extensionSchemaFor(schemaSql);

  const root = mkdtempSync(join(tmpdir(), 'sc-restore-practice-'));
  const data = join(root, 'data');
  const port = await freePort();
  const env = { PGHOST: root, PGPORT: String(port), PGUSER: 'postgres', PGDATABASE: 'restore_practice' };
  let started = false;
  const stop = () => {
    if (started) run(bin('pg_ctl'), ['-D', data, '-m', 'fast', 'stop']);
    if (!keep) rmSync(root, { recursive: true, force: true });
  };
  try {
    console.log(`[restore] throw-away server: ${root} port ${port}`);
    let r = run(bin('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync']);
    if (r.status !== 0) throw new Error(`initdb failed: ${r.stderr.trim().slice(0, 300)}`);
    // Listens on its own socket folder only (no TCP): nothing outside this machine can reach it.
    r = run(bin('pg_ctl'), ['-D', data, '-l', join(root, 'pg.log'), '-o', `-p ${port} -k ${root} -c listen_addresses=''`, '-w', 'start']);
    if (r.status !== 0) throw new Error(`the throw-away server didn't start: ${r.stderr.trim().slice(0, 300)}`);
    started = true;
    r = run(bin('createdb'), ['restore_practice'], env);
    if (r.status !== 0) throw new Error(`createdb failed: ${r.stderr.trim()}`);
    r = run(bin('psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1'], env, supabaseStubSql(extSchema));
    if (r.status !== 0) throw new Error(`stubs failed: ${r.stderr.trim().slice(0, 300)}`);
    if (extSchema === 'extensions') run(bin('psql'), ['-X', '-q', '-c', 'ALTER DATABASE restore_practice SET search_path = public, extensions'], env);
    const t0 = Date.now();
    r = run(bin('pg_restore'), ['--no-owner', '--no-privileges', '--dbname=restore_practice', file], env);
    // "schema public already exists" is expected (a fresh server has one); anything else is a real problem.
    const errors = (r.stderr || '').split('\n').filter((l) => /error:/i.test(l) && !/schema "public" already exists/.test(l));
    console.log(`[restore] pg_restore finished in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${errors.length} error(s)`);
    for (const e of errors.slice(0, 20)) console.log(`  ${e}`);

    const got = fingerprint(env);
    const gotTables = got.filter((x) => x.startsWith('table|')).map((x) => x.slice(6)).sort();
    const lostTables = wantTables.filter((t) => !gotTables.includes(t));
    console.log(`[restore] tables: ${gotTables.length} restored of ${wantTables.length} in the dump${lostTables.length ? ` — MISSING: ${lostTables.join(', ')}` : ''}`);
    let bad = errors.length > 0 || lostTables.length > 0;
    if (compare) {
      const src = fingerprint(pgEnv(compare));
      const d = diffFingerprints(src, got);
      console.log(`[restore] schema vs ${compare.replace(/:[^:@/]*@/, ':***@')}: ${Object.entries(d.counts).map(([k, n]) => `${k} ${n}`).join(', ')}`);
      if (d.missing.length) { bad = true; console.log(`[restore] MISSING in the restore (${d.missing.length}):`); for (const m of d.missing.slice(0, 40)) console.log(`  - ${m}`); }
      if (d.extra.length) console.log(`[restore] only in the restore (${d.extra.length}): ${d.extra.slice(0, 10).join(', ')}`);
      if (!d.missing.length) console.log('[restore] schema matches the source');
    }
    if (keep) console.log(`[restore] kept: psql -h ${root} -p ${port} -U postgres restore_practice   (stop: ${bin('pg_ctl')} -D ${data} stop)`);
    console.log(bad ? '[restore] PRACTICE RESTORE FAILED' : '[restore] PRACTICE RESTORE OK');
    if (!keep) stop();
    process.exit(bad ? 1 : 0);
  } catch (e) {
    stop();
    throw e;
  }
}

main().catch((e) => { console.error(`[restore] FAILED: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
export {};
