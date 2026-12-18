/**
 * Phase 5 backups (12 Dec 2026) · the rules the backup scripts (scripts/backup/) follow, kept here so they are
 * type-checked and unit-tested with the server. Nothing in the server calls these.
 *
 *   scripts/backup/daily-backup.ts      pg_dump of the public schema → BACKUP_DIR, checked, old ones pruned
 *   scripts/backup/restore-practice.ts  restore a dump into a THROW-AWAY local PostgreSQL and check its schema
 *
 * See scripts/backup/README.md for the procedure (test-plan/phase5-early/EARLY_LOG.md item 4).
 */

export const BACKUP_PREFIX = 'sportclan-public-';
export const BACKUP_RE = /^sportclan-public-(\d{4}-\d{2}-\d{2})\.dump$/;

/** The file name for a backup taken on this day (India's date). */
export function backupFileName(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  return `${BACKUP_PREFIX}${ist}.dump`;
}

/**
 * Which files to remove so the newest `keep` backups stay. Only our own `.dump` files (and their `.sha256`) count;
 * anything else in the folder is never touched. keep < 1 is treated as 1 (never prune the last backup).
 */
export function filesToPrune(files: string[], keep: number): string[] {
  const k = Number.isInteger(keep) && keep >= 1 ? keep : 1;
  const dumps = files.filter((f) => BACKUP_RE.test(f)).sort(); // the date in the name sorts by time
  const old = dumps.slice(0, Math.max(0, dumps.length - k));
  return old.flatMap((f) => (files.includes(`${f}.sha256`) ? [f, `${f}.sha256`] : [f]));
}

/** BACKUP_KEEP: a whole number ≥ 1; default 30. */
export function keepCount(raw: string | undefined): number {
  const n = Number((raw ?? '').trim());
  return Number.isInteger(n) && n >= 1 ? n : 30;
}

/** BACKUP_EXCLUDE_DATA: table names whose rows are left out (schema kept). Plain identifiers only. */
export function excludeDataTables(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((t) => {
    if (!/^[a-z_][a-z0-9_]*$/i.test(t)) throw new Error(`BACKUP_EXCLUDE_DATA: "${t}" is not a table name`);
    return t;
  });
}

/** The pg_dump arguments (the URL is passed through the environment, never on the command line). */
export function dumpArgs(outFile: string, excludeData: string[] = []): string[] {
  return [
    '--format=custom', '--compress=6', '--schema=public', '--no-owner', '--no-privileges',
    ...excludeData.map((t) => `--exclude-table-data=public.${t}`),
    `--file=${outFile}`,
  ];
}

/**
 * libpq's environment for a postgres URL, so the password never sits on a command line (ps shows those).
 * `?host=/tmp` (a socket folder) and `?sslmode=require` are honoured.
 */
export function pgEnv(url: string): Record<string, string> {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('BACKUP_DATABASE_URL is not a postgres URL'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('BACKUP_DATABASE_URL is not a postgres URL');
  const q = new URLSearchParams(u.search);
  const env: Record<string, string> = {};
  const host = q.get('host') || u.hostname;
  if (host) env.PGHOST = host;
  if (u.port || q.get('port')) env.PGPORT = u.port || q.get('port')!;
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  env.PGDATABASE = decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres';
  if (q.get('sslmode')) env.PGSSLMODE = q.get('sslmode')!;
  return env;
}

/** Where a postgres URL points, for the log line (never the password). */
export function describeUrl(url: string): string {
  const e = pgEnv(url);
  return `${e.PGHOST ?? '(default host)'}${e.PGPORT ? `:${e.PGPORT}` : ''}/${e.PGDATABASE} as ${e.PGUSER ?? '(default user)'}`;
}

/** True when the URL is this machine (the practice-restore comparison only ever reads a local database). */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname || new URLSearchParams(u.search).get('host') || '';
    return host === '' || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.startsWith('/');
  } catch {
    return false;
  }
}

/** The schema facts a restore must match (one row a fact: kind | name). Schema only — never row counts. */
export const SCHEMA_FINGERPRINT_SQL = `
select 'table|' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p')
union all select 'column|' || c.table_name || '.' || c.column_name || ':' || c.data_type from information_schema.columns c where c.table_schema = 'public'
union all select 'index|' || i.indexname from pg_indexes i where i.schemaname = 'public'
union all select 'constraint|' || r.relname || '.' || k.conname from pg_constraint k join pg_class r on r.oid = k.conrelid join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'public'
union all select 'function|' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
union all select 'trigger|' || c.relname || '.' || t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and not t.tgisinternal
union all select 'policy|' || p.tablename || '.' || p.policyname from pg_policies p where p.schemaname = 'public'
union all select 'sequence|' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'S'
union all select 'view|' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('v','m')
order by 1;`;

export interface SchemaDiff { missing: string[]; extra: string[]; counts: Record<string, number> }

/** What the restore lacks / has over the source, and how many of each kind the source has. */
export function diffFingerprints(source: string[], restored: string[]): SchemaDiff {
  const a = new Set(source.filter(Boolean));
  const b = new Set(restored.filter(Boolean));
  const counts: Record<string, number> = {};
  for (const x of a) { const k = x.split('|')[0]!; counts[k] = (counts[k] ?? 0) + 1; }
  return { missing: [...a].filter((x) => !b.has(x)).sort(), extra: [...b].filter((x) => !a.has(x)).sort(), counts };
}

/** The tables a dump's table of contents (`pg_restore --list`) names. */
export function tocTables(list: string): string[] {
  const out: string[] = [];
  for (const line of list.split('\n')) {
    const m = /^\d+;\s+\d+\s+\d+\s+TABLE\s+public\s+(\S+)\s/.exec(line);
    if (m) out.push(m[1]!);
  }
  return out.sort();
}

/**
 * The extensions' schema for the throw-away server: Supabase keeps them in `extensions` (a dump then names
 * `extensions.`), a plain PostgreSQL (the local DB) in `public`.
 */
export function extensionSchemaFor(schemaSql: string): 'extensions' | 'public' {
  return /\bextensions\./.test(schemaSql) ? 'extensions' : 'public';
}

/** What Supabase provides that a public-schema dump depends on, for a throw-away server. */
export function supabaseStubSql(extSchema: 'extensions' | 'public'): string {
  return `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT NULL::uuid $f$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT 'service_role'::text $f$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT '{}'::jsonb $f$;
CREATE SCHEMA IF NOT EXISTS ${extSchema};
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA ${extSchema};
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA ${extSchema};
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA ${extSchema};
`;
}
