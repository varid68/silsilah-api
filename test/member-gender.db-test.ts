import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import { persistImport } from '../scripts/persist-import';
import { parseCsv } from '../scripts/death-dates';
import { buildMemberGenderList, readMemberGenders, saveMemberGenders } from '../scripts/member-gender';
import { FamilyService } from '../src/family.service';
import type { PrismaService } from '../src/prisma.service';

const source = JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'));

describe('The member list to fill in the gender', () => {
  let admin: PrismaClient;
  let reader: PrismaClient;

  const importSource = (force = false) => {
    const normalized = normalizeSource(source);
    normalized.graph.dataset.checksum = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    return persistImport(admin, normalized, force);
  };

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    reader = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await importSource();
  });

  afterAll(async () => {
    await admin?.person.updateMany({ data: { gender: null } });
    await admin?.$disconnect();
    await reader?.$disconnect();
  });

  test('lists every active member, the deceased too, with an empty column to fill in', async () => {
    const { csv, count } = await buildMemberGenderList(admin, 'asrori');
    const [header, ...rows] = parseCsv(csv).filter(row => row.length > 1);
    const active = await admin.person.findMany({ where: { active: true }, select: { id: true, annotations: true } });
    const deceased = active.filter(person => person.annotations.some(mark => mark.trim().toUpperCase() === 'W'));

    expect(header).toEqual(['person_id', 'nama', 'cabang', 'generasi', 'keterangan', 'jenis_kelamin']);
    expect(rows).toHaveLength(count);
    expect(new Set(rows.map(row => row[0]))).toEqual(new Set(active.map(person => person.id)));
    expect(rows.every(row => row[5] === '')).toBe(true);
    expect(rows.filter(row => row[4].split('; ').includes('Wafat'))).toHaveLength(deceased.length);
    expect(rows.some(row => row[4].startsWith('Pasangan dari '))).toBe(true);
  });

  test('saves a filled-in list, keeps it through a new import, and lists it again', async () => {
    const [first, second, third] = await admin.person.findMany({ where: { active: true }, orderBy: { id: 'asc' }, take: 3 });
    const csv = `person_id,jenis_kelamin\n${first.id},male\n${second.id},female\n${third.id},`;
    const { rows, errors } = readMemberGenders(csv, [first, second, third]);
    expect(errors).toEqual([]);

    await saveMemberGenders(admin, rows);
    await importSource(true);

    const stored = await reader.person.findMany({
      where: { id: { in: [first.id, second.id, third.id] } }, orderBy: { id: 'asc' }, select: { gender: true },
    });
    expect(stored.map(person => person.gender)).toEqual(['male', 'female', null]);

    const [, ...listed] = parseCsv((await buildMemberGenderList(admin, 'asrori')).csv);
    const genderOf = new Map(listed.map(row => [row[0], row[5]]));
    expect([first, second, third].map(person => genderOf.get(person.id))).toEqual(['male', 'female', '']);

    await expect(reader.person.update({ where: { id: first.id }, data: { gender: 'female' } })).rejects.toThrow();
  });

  test('the family tree the app downloads carries the gender, or null when it is unknown', async () => {
    const [first, second] = await admin.person.findMany({ where: { active: true }, orderBy: { id: 'asc' }, take: 2 });
    await admin.person.update({ where: { id: first.id }, data: { gender: 'female' } });
    await admin.person.update({ where: { id: second.id }, data: { gender: null } });

    const { people } = await new FamilyService(reader as PrismaService).graph();

    const genderOf = new Map(people.map(person => [person.id, person.gender]));
    expect(genderOf.get(first.id)).toBe('female');
    expect(genderOf.get(second.id)).toBeNull();
  });
});
