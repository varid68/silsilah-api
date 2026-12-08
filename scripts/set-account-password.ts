import 'dotenv/config';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { PrismaClient } from '@prisma/client';

/** Asks for a value without showing what is typed. */
function askHidden(question: string) {
  process.stdout.write(question);
  const silentOutput = new Writable({ write: (_chunk, _encoding, done) => done() });
  const reader = createInterface({ input: process.stdin, output: silentOutput, terminal: true });

  return new Promise<string>(resolve => {
    reader.question('', answer => {
      reader.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main() {
  const username = process.argv[2];
  const origin = process.env.CONTACT_SUPABASE_URL?.trim();
  const adminKey = process.env.CONTACT_SUPABASE_ADMIN_KEY?.trim();
  const dbUrl = process.env.CONTACT_ADMIN_DATABASE_URL?.trim();
  if (!username) throw new Error('Sebutkan akunnya, misalnya: keluarga-2');
  if (!origin || !adminKey || !dbUrl) {
    throw new Error('Isi CONTACT_SUPABASE_URL, CONTACT_SUPABASE_ADMIN_KEY, dan CONTACT_ADMIN_DATABASE_URL.');
  }
  if (new URL(origin).protocol !== 'https:') throw new Error('Gunakan URL Supabase HTTPS.');
  if (!process.stdin.isTTY) throw new Error('Jalankan di terminal pribadi; jangan kirim kata sandi ke log atau CI.');

  const db = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    const [account] = await db.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM silsilah_auth.contact_account WHERE username = ${username}`;
    if (!account) throw new Error(`Akun ${username} tidak ada.`);

    const password = await askHidden(`Kata sandi baru untuk ${username}: `);
    // The login screen and API accept at most 128 characters.
    if (password.length < 8 || password.length > 128) throw new Error('Gunakan 8 sampai 128 karakter.');
    const repeated = await askHidden('Ulangi kata sandi baru: ');
    if (password !== repeated) throw new Error('Kedua isian tidak sama. Tidak ada yang diubah.');

    const response = await fetch(new URL(`/auth/v1/admin/users/${account.user_id}`, origin), {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Content-Type': 'application/json',
        apikey: adminKey,
        ...(adminKey.startsWith('eyJ') ? { Authorization: `Bearer ${adminKey}` } : {}),
      },
      body: JSON.stringify({ password }),
    });
    if (!response.ok) throw new Error(`Supabase menolak kata sandi ini (HTTP ${response.status}).`);

    // A new password alone does not sign out phones that are already signed in.
    const signedOut = await db.$executeRaw`
      DELETE FROM silsilah_auth.contact_session WHERE user_id = ${account.user_id}::uuid`;
    console.log(`Kata sandi ${username} sudah diganti. Sesi yang diakhiri: ${signedOut}.`);
  } finally {
    await db.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error && !('clientVersion' in error) ? error.message : 'Gagal. Periksa koneksi admin.');
  process.exitCode = 1;
});
