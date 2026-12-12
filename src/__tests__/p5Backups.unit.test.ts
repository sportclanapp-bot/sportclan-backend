/**
 * Phase 5 backups (12 Dec 2026) · the daily backup and the practice restore (scripts/backup/, rules in utils/backup.ts).
 * Decisions: test-plan/phase5-early/EARLY_LOG.md item 4. The end-to-end part makes its OWN two throw-away PostgreSQL
 * servers in a temp folder (a source with a small schema, and the practice restore's) — it never touches the shared
 * local DB or anything remote — and is skipped where the PostgreSQL 16 tools aren't installed.
 */
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  backupFileName, filesToPrune, keepCount, excludeDataTables, dumpArgs, pgEnv, describeUrl, isLocalUrl, diffFingerprints,
  tocTables, extensionSchemaFor, supabaseStubSql,
} from '../utils/backup';

describe('backups · the rules', () => {
  test('one file a day, by India’s date', () => {
    expect(backupFileName(new Date('2026-12-12T20:00:00Z'))).toBe('sportclan-public-2026-12-13.dump'); // 01:30 IST
    expect(backupFileName(new Date('2026-12-12T18:00:00Z'))).toBe('sportclan-public-2026-12-12.dump');
  });
  test('pruning keeps the newest N of OUR files only, with their checksums; never the last one', () => {
    const files = ['sportclan-public-2026-12-01.dump', 'sportclan-public-2026-12-01.dump.sha256', 'sportclan-public-2026-12-03.dump',
      'sportclan-public-2026-12-02.dump', 'sportclan-public-2026-12-02.dump.sha256', 'notes.txt', 'other-2026-11-01.dump', 'sportclan-public-2026-12-04.dump.part'];
    expect(filesToPrune(files, 2)).toEqual(['sportclan-public-2026-12-01.dump', 'sportclan-public-2026-12-01.dump.sha256']);
    expect(filesToPrune(files, 1)).toEqual(['sportclan-public-2026-12-01.dump', 'sportclan-public-2026-12-01.dump.sha256', 'sportclan-public-2026-12-02.dump', 'sportclan-public-2026-12-02.dump.sha256']);
    expect(filesToPrune(files, 0)).toEqual(filesToPrune(files, 1));
    expect(filesToPrune(files, 30)).toEqual([]);
    expect(keepCount(undefined)).toBe(30);
    expect(keepCount('7')).toBe(7);
    expect(keepCount('0')).toBe(30);
    expect(keepCount('x')).toBe(30);
  });
  test('the dump: public schema, custom format, no owners / grants; rows left out only for named tables', () => {
    expect(dumpArgs('/b/f.dump')).toEqual(['--format=custom', '--compress=6', '--schema=public', '--no-owner', '--no-privileges', '--file=/b/f.dump']);
    expect(dumpArgs('/b/f.dump', ['notifications'])).toContain('--exclude-table-data=public.notifications');
    expect(excludeDataTables(' a, b_2 ,')).toEqual(['a', 'b_2']);
    expect(() => excludeDataTables('a;drop')).toThrow('not a table name');
  });
  test('the URL reaches pg_dump through the environment (never the command line); the log never shows the password', () => {
    expect(pgEnv('postgresql://postgres.abc:s%40cret@aws-0.pooler.supabase.com:5432/postgres?sslmode=require')).toEqual({
      PGHOST: 'aws-0.pooler.supabase.com', PGPORT: '5432', PGUSER: 'postgres.abc', PGPASSWORD: 's@cret', PGDATABASE: 'postgres', PGSSLMODE: 'require',
    });
    expect(describeUrl('postgresql://u:secret@h:5432/db')).toBe('h:5432/db as u');
    expect(describeUrl('postgresql://u:secret@h:5432/db')).not.toContain('secret');
    expect(dumpArgs('/f').join(' ')).not.toMatch(/postgres(ql)?:\/\//);
    expect(() => pgEnv('https://x')).toThrow('not a postgres URL');
  });
  test('the practice restore compares only with a database on this machine', () => {
    expect(isLocalUrl('postgresql://postgres@localhost:54329/sportclan')).toBe(true);
    expect(isLocalUrl('postgresql://postgres@127.0.0.1/x')).toBe(true);
    expect(isLocalUrl('postgresql://u:p@db.hunxdndtcymiuvkmygnt.supabase.co:5432/postgres')).toBe(false);
    expect(isLocalUrl('not a url')).toBe(false);
  });
  test('schema diff, table of contents, extensions schema, Supabase stubs', () => {
    expect(diffFingerprints(['table|a', 'index|i', 'table|b'], ['table|a', 'trigger|t'])).toEqual({ missing: ['index|i', 'table|b'], extra: ['trigger|t'], counts: { table: 2, index: 1 } });
    expect(tocTables('3456; 1259 16390 TABLE public users postgres\n3457; 0 16390 TABLE DATA public users postgres\n12; 1259 1 TABLE public matches postgres\n')).toEqual(['matches', 'users']);
    expect(extensionSchemaFor('CREATE INDEX x ON public.t USING gin (name extensions.gin_trgm_ops);')).toBe('extensions');
    expect(extensionSchemaFor('CREATE INDEX x ON public.t USING gin (name public.gin_trgm_ops);')).toBe('public');
    const stub = supabaseStubSql('extensions');
    for (const s of ['CREATE ROLE anon', 'CREATE ROLE authenticated', 'CREATE ROLE service_role', 'auth.uid()', 'auth.role()', 'auth.jwt()', 'CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions']) expect(stub).toContain(s);
  });
});

const PG_BIN = process.env.PG_BIN || '/opt/homebrew/opt/postgresql@16/bin';
const e2e = existsSync(join(PG_BIN, 'initdb')) ? describe : describe.skip;
e2e('backups · end to end on throw-away servers', () => {
  const root = mkdtempSync(join(tmpdir(), 'sc-backup-test-'));
  const data = join(root, 'src');
  const port = 40000 + Math.floor(Math.random() * 20000);
  const url = `postgresql://postgres@localhost:${port}/app`;
  const sh = (cmd: string, args: string[], env: Record<string, string> = {}) => spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env } });
  const ts = (script: string, args: string[], env: Record<string, string>) =>
    sh(join(__dirname, '../../node_modules/.bin/ts-node'), [join(__dirname, '../../scripts/backup', script), ...args], env);
  const psql = (sql: string) => sh(join(PG_BIN, 'psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', 'localhost', '-p', String(port), '-U', 'postgres', '-d', 'app', '-c', sql]);

  beforeAll(() => {
    expect(sh(join(PG_BIN, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync']).status).toBe(0);
    expect(sh(join(PG_BIN, 'pg_ctl'), ['-D', data, '-l', join(root, 'pg.log'), '-o', `-p ${port} -k ${root} -c listen_addresses=localhost`, '-w', 'start']).status).toBe(0);
    expect(sh(join(PG_BIN, 'createdb'), ['-h', 'localhost', '-p', String(port), '-U', 'postgres', 'app']).status).toBe(0);
    // A Supabase-shaped source: roles, an auth.uid() stub, an extension, RLS + a policy, a trigger, a function.
    const r = psql(`${supabaseStubSql('public')}
      CREATE TABLE public.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
      CREATE TABLE public.posts (id bigserial PRIMARY KEY, author uuid REFERENCES public.users(id), body text);
      CREATE INDEX posts_body_trgm ON public.posts USING gin (body public.gin_trgm_ops);
      ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own_posts ON public.posts TO authenticated USING (author = auth.uid());
      CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER posts_touch BEFORE UPDATE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.touch();
      INSERT INTO public.users (name) VALUES ('a'), ('b');
      INSERT INTO public.posts (author, body) SELECT id, 'hello' FROM public.users;`);
    expect(r.stderr.replace(/NOTICE:[^\n]*\n?/g, '')).toBe('');
    expect(r.status).toBe(0);
  }, 60_000);
  afterAll(() => {
    sh(join(PG_BIN, 'pg_ctl'), ['-D', data, '-m', 'fast', 'stop']);
    rmSync(root, { recursive: true, force: true });
  });

  test('backup → checked file + checksum, old ones pruned; practice restore matches the source schema', () => {
    const dir = join(root, 'backups');
    const b0 = ts('daily-backup.ts', [], { BACKUP_DATABASE_URL: url, BACKUP_DIR: dir, BACKUP_KEEP: '2', PG_BIN });
    expect(b0.status).toBe(0);
    writeFileSync(join(dir, 'sportclan-public-2020-01-01.dump'), 'old');
    writeFileSync(join(dir, 'sportclan-public-2020-01-02.dump'), 'old');
    writeFileSync(join(dir, 'keep-me.txt'), 'x');
    const b = ts('daily-backup.ts', [], { BACKUP_DATABASE_URL: url, BACKUP_DIR: dir, BACKUP_KEEP: '2', PG_BIN });
    expect(b.stderr).toBe('');
    expect(b.stdout).toMatch(/\[backup\] OK sportclan-public-\d{4}-\d{2}-\d{2}\.dump: .* 2 tables, .*pruned 1 file\(s\)/);
    const name = backupFileName();
    expect(readdirSync(dir).sort()).toEqual(['keep-me.txt', 'sportclan-public-2020-01-02.dump', name, `${name}.sha256`].sort());
    const r = ts('restore-practice.ts', [join(dir, name), '--compare', url], { PG_BIN });
    expect(r.stdout).toContain('[restore] pg_restore finished');
    expect(r.stdout).toMatch(/0 error\(s\)/);
    expect(r.stdout).toContain('[restore] tables: 2 restored of 2 in the dump');
    expect(r.stdout).toMatch(/policy 1.*table 2.*trigger 1/);
    expect(r.stdout).toContain('[restore] schema matches the source');
    expect(r.stdout).toContain('PRACTICE RESTORE OK');
    expect(r.status).toBe(0);
  }, 120_000);

  test('a missing object fails the practice; a bad URL fails the backup with no file left; a remote compare is refused', () => {
    const dir = join(root, 'backups');
    const name = backupFileName();
    psql('CREATE TABLE public.added_after_backup (x int);');
    const r = ts('restore-practice.ts', [join(dir, name), '--compare', url], { PG_BIN });
    expect(r.stdout).toContain('table|added_after_backup');
    expect(r.stdout).toContain('PRACTICE RESTORE FAILED');
    expect(r.status).toBe(1);
    const bad = ts('daily-backup.ts', [], { BACKUP_DATABASE_URL: `postgresql://postgres@localhost:${port}/nope`, BACKUP_DIR: join(root, 'b2'), PG_BIN });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/\[backup\] FAILED: pg_dump failed/);
    expect(readdirSync(join(root, 'b2'))).toEqual([]);
    // An error during the restore fails the practice even without --compare (all tables can still be there):
    // a policy for a role the throw-away server doesn't have.
    psql('DROP TABLE public.added_after_backup; CREATE ROLE editor_p5 NOLOGIN; CREATE POLICY editors ON public.posts TO editor_p5 USING (true);');
    const b3 = ts('daily-backup.ts', [], { BACKUP_DATABASE_URL: url, BACKUP_DIR: join(root, 'b3'), PG_BIN });
    expect(b3.status).toBe(0);
    const er = ts('restore-practice.ts', [join(root, 'b3', name)], { PG_BIN });
    expect(er.stdout).toContain('[restore] tables: 2 restored of 2 in the dump');
    expect(er.stdout).toMatch(/role "editor_p5" does not exist/);
    expect(er.stdout).toContain('PRACTICE RESTORE FAILED');
    expect(er.status).toBe(1);
    const remote = ts('restore-practice.ts', [join(dir, name), '--compare', 'postgresql://u:p@db.example.supabase.co:5432/postgres'], { PG_BIN });
    expect(remote.stderr).toContain('--compare reads a LOCAL database only');
    expect(remote.status).toBe(1);
  }, 120_000);
});
