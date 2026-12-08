import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const usernames = ['keluarga-1', 'keluarga-2'] as const;

async function main() {
  const origin = process.env.CONTACT_SUPABASE_URL?.trim();
  const adminKey = process.env.CONTACT_SUPABASE_ADMIN_KEY?.trim();
  const dbUrl = process.env.CONTACT_ADMIN_DATABASE_URL?.trim();
  const email1 = process.env.CONTACT_ACCOUNT_1_EMAIL?.trim().toLowerCase();
  const email2 = process.env.CONTACT_ACCOUNT_2_EMAIL?.trim().toLowerCase();
  if (!origin || !adminKey || !dbUrl || !email1 || !email2) {
    throw new Error('Isi CONTACT_SUPABASE_URL, CONTACT_SUPABASE_ADMIN_KEY, CONTACT_ADMIN_DATABASE_URL, CONTACT_ACCOUNT_1_EMAIL, dan CONTACT_ACCOUNT_2_EMAIL.');
  }
  if (new URL(origin).protocol !== 'https:') throw new Error('Gunakan URL Supabase HTTPS.');
  if (email1 === email2 || ![email1, email2].every(email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('Isi dua alamat email yang valid dan berbeda.');
  }
  if (!process.stdout.isTTY) throw new Error('Jalankan di terminal pribadi; jangan kirim kata sandi ke log atau CI.');

  const db = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  const headers = { 'Content-Type': 'application/json', apikey: adminKey,
    ...(adminKey.startsWith('eyJ') ? { Authorization: `Bearer ${adminKey}` } : {}) };
  try {
    for (const [username, email] of [[usernames[0], email1], [usernames[1], email2]] as const) {
      const [existing] = await db.$queryRaw<{ username: string }[]>`
        SELECT username FROM silsilah_auth.contact_account WHERE username = ${username}`;
      if (existing) {
        console.log(`${username}: sudah terdaftar, tidak diubah.`);
        continue;
      }

      const password = randomBytes(24).toString('base64url');
      const response = await fetch(new URL('/auth/v1/admin/users', origin), {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ email, password, email_confirm: true }),
      });
      if (!response.ok) throw new Error(`Gagal membuat ${username} di Supabase (HTTP ${response.status}). Cek dashboard.`);
      const { id } = await response.json() as { id?: string };
      if (!id || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error(`Cek akun ${username} di dashboard Supabase.`);
      try {
        // Only the second account may delete photos and name faces.
        const canManage = username === usernames[1];
        await db.$executeRaw`INSERT INTO silsilah_auth.contact_account (username, user_id, email, can_manage)
          VALUES (${username}, ${id}::uuid, ${email}, ${canManage})`;
      } catch {
        throw new Error(`Akun Auth ${username} dibuat tetapi belum terdaftar di database. Periksa dan hapus akun tersebut sebelum mengulang.`);
      }
      console.log(`${username}: ${password}`);
    }
  } finally {
    await db.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error && !('clientVersion' in error) ? error.message : 'Provisioning gagal. Periksa koneksi admin dan migrasi.');
  process.exitCode = 1;
});
