/**
 * npm run db:reset  -> HAPUS semua data, pasang ulang schema.sql, set password kerjain_app, lalu seed.sql
 * npm run db:seed   -> jalankan seed.sql saja (database harus baru di-reset)
 * Memakai ADMIN_DATABASE_URL (pemilik tabel). Cocok juga untuk RDS tiap Learner Lab dinyalakan ulang.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

async function main() {
  const mode = process.argv[2];
  const url = process.env.ADMIN_DATABASE_URL;
  if (!url) throw new Error('ADMIN_DATABASE_URL belum diisi di .env');
  const db = new Client({ connectionString: url });
  await db.connect();
  const run = async (file: string) => {
    await db.query(readFileSync(join(__dirname, '..', 'db', file), 'utf8'));
    console.log(`ok  db/${file}`);
  };
  try {
    if (mode === 'reset') {
      await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO public;');
      console.log('ok  schema public dikosongkan');
      await run('schema.sql');
      const pw = process.env.APP_DB_PASSWORD;
      if (!pw) throw new Error('APP_DB_PASSWORD belum diisi di .env');
      await db.query(`ALTER ROLE kerjain_app LOGIN PASSWORD ${db.escapeLiteral(pw)}`);
      console.log('ok  password role kerjain_app di-set');
      await run('seed.sql');
    } else if (mode === 'seed') {
      await run('seed.sql');
    } else {
      throw new Error('Pakai: tsx scripts/db.ts reset|seed');
    }
  } finally {
    await db.end();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
