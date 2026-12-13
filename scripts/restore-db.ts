import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';

/**
 * Recovery script for logical JSON snapshots created by scripts/backup-db.ts.
 *
 * Usage:
 *   Verify only (dry-run):
 *     npx tsx scripts/restore-db.ts .backups/latest-phase1-backup.json
 *
 *   Execute full transactional restore (destructive - replaces current rows):
 *     npx tsx scripts/restore-db.ts .backups/latest-phase1-backup.json --confirm-restore
 */
async function main() {
  const args = process.argv.slice(2);
  const inputPath = args.find((a) => !a.startsWith('--')) || '.backups/latest-phase1-backup.json';
  const confirmRestore = args.includes('--confirm-restore');

  const backupBaseDir = path.resolve(process.cwd(), '.backups');
  const resolvedPath = path.resolve(process.cwd(), inputPath);
  if (!resolvedPath.startsWith(backupBaseDir + path.sep)) {
    throw new Error('Backup file must reside inside .backups/');
  }

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Backup file not found: ${resolvedPath}`);
  }

  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const parsed = JSON.parse(raw) as {
    version: string;
    checkpoint: string;
    createdAt: string;
    tableCount: number;
    rowCounts: Record<string, number>;
    tables: Record<string, Array<Record<string, unknown>>>;
  };

  const validTablesRes = await db.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  const validTables = new Set(
    (validTablesRes.rows as Array<{ table_name: string }>).map((r) => r.table_name)
  );

  const backupTables = Object.keys(parsed.tables).filter(
    (t) => /^[a-z0-9_]+$/.test(t) && validTables.has(t)
  );

  if (!confirmRestore) {
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          checkpoint: parsed.checkpoint,
          createdAt: parsed.createdAt,
          sha256,
          matchedTables: backupTables.length,
          totalRows: Object.values(parsed.rowCounts).reduce((a, b) => a + b, 0),
          hint: 'Pass --confirm-restore to execute transactional restore.',
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  // Transactional restore with FK constraints deferred
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
    for (const tableName of backupTables) {
      await tx.execute(sql.raw(`TRUNCATE TABLE "public"."${tableName}" RESTART IDENTITY CASCADE`));
    }
    for (const tableName of backupTables) {
      const rows = parsed.tables[tableName] ?? [];
      for (const row of rows) {
        const cols = Object.keys(row).filter((c) => /^[a-z0-9_]+$/.test(c));
        if (cols.length === 0) continue;
        const colList = cols.map((c) => `"${c}"`).join(', ');
        const values = cols.map((c) => {
          const val = row[c];
          if (val === null || val === undefined) return sql`NULL`;
          if (typeof val === 'object') return sql`${JSON.stringify(val)}::jsonb`;
          return sql`${val}`;
        });
        await tx.execute(
          sql`INSERT INTO ${sql.raw(`"public"."${tableName}" (${colList})`)} VALUES (${sql.join(values, sql`, `)})`
        );
      }
      // Reset serial sequence if table has an integer id column
      await tx.execute(
        sql.raw(`
          DO $$
          DECLARE seq_name text;
          BEGIN
            seq_name := pg_get_serial_sequence('"public"."${tableName}"', 'id');
            IF seq_name IS NOT NULL THEN
              EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(id) FROM "public"."${tableName}"), 1), (SELECT COUNT(*) > 0 FROM "public"."${tableName}"))', seq_name);
            END IF;
          END $$;
        `)
      );
    }
  });

  console.log(`Restore completed successfully from ${path.basename(resolvedPath)} (${sha256})`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Database restore failed:', err);
  process.exit(1);
});
