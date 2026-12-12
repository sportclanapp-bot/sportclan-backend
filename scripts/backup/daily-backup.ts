/**
 * Phase 5 · the daily database backup (test-plan/phase5-early/EARLY_LOG.md item 4; procedure: README.md here).
 *
 *   BACKUP_DATABASE_URL=postgresql://… BACKUP_DIR=~/SportClan/backups npx ts-node scripts/backup/daily-backup.ts
 *
 * Env:  BACKUP_DATABASE_URL  required — the database to back up (live: Dipak's OK first, W-13)
 *       BACKUP_DIR           required — the folder for the files
 *       BACKUP_KEEP          the newest N kept (default 30)
 *       BACKUP_EXCLUDE_DATA  tables whose rows are left out, comma-separated (the schema is kept) — for local tests
 *       PG_BIN               the PostgreSQL 16 client tools (default /opt/homebrew/opt/postgresql@16/bin)
 *       ALERT_WEBHOOK_URL    a failure is posted here too (item 3)
 * Exit code 0 = a checked backup was written; anything else = no good backup today.
 */
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { backupFileName, describeUrl, dumpArgs, excludeDataTables, filesToPrune, keepCount, pgEnv, tocTables } from '../../src/utils/backup';

const PG_BIN = process.env.PG_BIN || '/opt/homebrew/opt/postgresql@16/bin';

async function alert(text: string) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  const line = `🚨 SportClan backup · ${text}`;
  try { await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line, content: line }) }); } catch { /* the exit code still says it */ }
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function main() {
  if (!existsSync(PG_BIN)) throw new Error(`PG_BIN ${PG_BIN} not found (the PostgreSQL 16 client tools)`);
  const url = process.env.BACKUP_DATABASE_URL;
  const dir = process.env.BACKUP_DIR;
  if (!url) throw new Error('BACKUP_DATABASE_URL is not set');
  if (!dir) throw new Error('BACKUP_DIR is not set');
  const exclude = excludeDataTables(process.env.BACKUP_EXCLUDE_DATA);
  mkdirSync(dir, { recursive: true });
  const name = backupFileName();
  const final = join(dir, name);
  const part = `${final}.part`;
  console.log(`[backup] ${describeUrl(url)} → ${final}${exclude.length ? ` (rows left out: ${exclude.join(', ')})` : ''}`);
  const t0 = Date.now();
  // The URL goes in through the environment: never on the command line (ps would show the password).
  const dump = spawnSync(join(PG_BIN, 'pg_dump'), dumpArgs(part, exclude), {
    env: { ...process.env, ...pgEnv(url) }, stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8',
  });
  if (dump.status !== 0) { rmSync(part, { force: true }); throw new Error(`pg_dump failed: ${(dump.stderr || '').trim().slice(0, 500)}`); }
  // Checked: the file opens and names the tables.
  const list = spawnSync(join(PG_BIN, 'pg_restore'), ['--list', part], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const tables = list.status === 0 ? tocTables(list.stdout) : [];
  if (list.status !== 0 || tables.length === 0) { rmSync(part, { force: true }); throw new Error(`the dump does not read back: ${(list.stderr || '').trim().slice(0, 300)}`); }
  renameSync(part, final);
  const sum = await sha256(final);
  writeFileSync(`${final}.sha256`, `${sum}  ${name}\n`);
  const pruned = filesToPrune(readdirSync(dir), keepCount(process.env.BACKUP_KEEP));
  for (const f of pruned) rmSync(join(dir, f), { force: true });
  const mb = (statSync(final).size / 1024 / 1024).toFixed(1);
  console.log(`[backup] OK ${name}: ${mb} MB, ${tables.length} tables, ${((Date.now() - t0) / 1000).toFixed(0)} s; sha256 ${sum.slice(0, 12)}…; pruned ${pruned.length} file(s)`);
}

main().catch(async (e) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`[backup] FAILED: ${msg}`);
  await alert(`daily backup FAILED: ${msg.slice(0, 300)}`);
  process.exit(1);
});
export {};
