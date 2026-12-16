import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import { persistImport } from '../scripts/persist-import';
import { FamilyService } from '../src/family.service';
import type { PrismaService } from '../src/prisma.service';

const source = JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'));

describe('Gender from the family source', () => {
  let admin: PrismaClient;
  let reader: PrismaClient;

  const importSource = (input: unknown) => {
    const normalized = normalizeSource(input);
    normalized.graph.dataset.checksum = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return persistImport(admin, normalized, true);
  };

  // The first branch head and their spouse, as the app downloads them.
  const firstCouple = async () => {
    const { people } = await new FamilyService(reader as PrismaService).graph();
    const genderOf = new Map(people.map(person => [person.id, person.gender]));
    return [genderOf.get('asrori-person-f1-anchor'), genderOf.get('asrori-person-f1-partner')];
  };

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    reader = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await importSource(source);
  });

  afterAll(async () => {
    await admin?.$disconnect();
    await reader?.$disconnect();
  });

  test('is stored and sent with the family tree', async () => {
    const parents = source.families[0].parents;
    const other = parents.gender === 'male' ? 'female' : 'male';

    expect(await firstCouple()).toEqual([parents.gender, other]);
  });

  test('follows the source on a new import, also over a value changed in the database', async () => {
    const corrected = structuredClone(source);
    corrected.families[0].parents.gender = 'male';
    await admin.person.update({ where: { id: 'asrori-person-f1-anchor' }, data: { gender: 'female' } });

    await importSource(corrected);
    expect(await firstCouple()).toEqual(['male', 'female']);

    delete corrected.families[0].parents.gender;
    await importSource(corrected);
    expect(await firstCouple()).toEqual([null, null]);

    await importSource(source);
  });
});
