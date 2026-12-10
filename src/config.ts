import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Env ${name} belum diisi (lihat .env.example)`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL'),
  adminDatabaseUrl: process.env.ADMIN_DATABASE_URL,
  jwtSecret: required('JWT_SECRET'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
  demoMode: process.env.DEMO_MODE === 'true',
};
