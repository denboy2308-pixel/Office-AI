import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';

async function runBackup() {
  const backupDir = path.resolve(process.cwd(), '.backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const tablesRes = await db.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name ASC
  `);

  const tableNames = (tablesRes.rows as Array<{ table_name: string }>)
    .map((r) => r.table_name)
    .filter((name) => /^[a-z0-9_]+$/.test(name));

  const tables: Record<string, unknown[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const tableName of tableNames) {
    const query = sql.raw(`SELECT * FROM "public"."${tableName}"`);
    const res = await db.execute(query);
    tables[tableName] = res.rows as unknown[];
    rowCounts[tableName] = res.rows.length;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const payload = {
    version: '1.0',
    checkpoint: 'phase-1-pre-hardening',
    createdAt: new Date().toISOString(),
    tableCount: tableNames.length,
    rowCounts,
    tables,
  };

  const jsonContent = JSON.stringify(payload, null, 2);
  const sha256 = crypto.createHash('sha256').update(jsonContent).digest('hex');

  const outFile = path.join(backupDir, `phase1-pre-hardening-${timestamp}.json`);
  const latestLink = path.join(backupDir, 'latest-phase1-backup.json');
  const metaFile = path.join(backupDir, 'latest-phase1-backup.sha256');

  fs.writeFileSync(outFile, jsonContent, { mode: 0o600 });
  fs.writeFileSync(latestLink, jsonContent, { mode: 0o600 });
  fs.writeFileSync(metaFile, `${sha256}  ${path.basename(outFile)}\n`, { mode: 0o600 });

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        backupFile: path.relative(process.cwd(), outFile),
        tableCount: tableNames.length,
        totalRows: Object.values(rowCounts).reduce((a, b) => a + b, 0),
        sha256,
      },
      null,
      2
    )
  );
  process.exit(0);
}

runBackup().catch((err) => {
  console.error('Database backup failed:', err);
  process.exit(1);
});
