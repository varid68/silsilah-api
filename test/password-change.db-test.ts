import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const migration = readFileSync(resolve(
  __dirname, '../prisma/migrations/20261210040000_end_sessions_on_password_change/migration.sql',
), 'utf8');

describe('A password change ends the sessions of that account', () => {
  let admin: PrismaClient;
  const changed = randomUUID();
  const untouched = randomUUID();

  const sessions = async (userId: string) => {
    const [row] = await admin.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM silsilah_auth.contact_session WHERE user_id = ${userId}::uuid`;
    return row.count;
  };

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    // The part of Supabase's table that the trigger watches.
    await admin.$executeRaw`CREATE SCHEMA auth`;
    await admin.$executeRaw`CREATE TABLE auth.users (id uuid PRIMARY KEY, encrypted_password text, note text)`;
    await admin.$executeRawUnsafe(migration);

    for (const [name, userId] of [['changed', changed], ['untouched', untouched]]) {
      await admin.$executeRaw`INSERT INTO auth.users VALUES (${userId}::uuid, 'old-hash', '')`;
      await admin.$executeRaw`
        INSERT INTO silsilah_auth.contact_account (username, user_id, email)
        VALUES (${`password-${name}`}, ${userId}::uuid, ${`password-${name}@example.test`})`;
      await admin.$executeRaw`
        INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
        VALUES (${randomUUID()}, ${userId}::uuid, now() + interval '1 day')`;
    }
  });

  afterAll(async () => {
    await admin.$executeRaw`DELETE FROM silsilah_auth.contact_account WHERE username LIKE 'password-%'`;
    await admin.$executeRaw`DROP SCHEMA auth CASCADE`;
    await admin.$executeRaw`DROP FUNCTION silsilah_auth.end_sessions_on_password_change()`;
    await admin.$disconnect();
  });

  test('only when the password really changes, and only for that account', async () => {
    await admin.$executeRaw`UPDATE auth.users SET note = 'signed in' WHERE id = ${changed}::uuid`;
    await admin.$executeRaw`UPDATE auth.users SET encrypted_password = 'old-hash' WHERE id = ${changed}::uuid`;
    expect(await sessions(changed)).toBe(1);

    await admin.$executeRaw`UPDATE auth.users SET encrypted_password = 'new-hash' WHERE id = ${changed}::uuid`;
    expect(await sessions(changed)).toBe(0);
    expect(await sessions(untouched)).toBe(1);
  });
});
