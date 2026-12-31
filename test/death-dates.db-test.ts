import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { normalizeSource } from '@silsilah/family/import';
import { persistImport } from '../scripts/persist-import';
import { saveDeathDates } from '../scripts/death-dates';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

const source = JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'));

describe('Death dates with the real runtime database role', () => {
  let admin: PrismaClient;
  let app: INestApplication;
  let deceasedId: string;
  let otherId: string;

  const saved = () => admin.$queryRaw<Array<{ person_id: string; day: number; month: number; year: number | null }>>`
    SELECT person_id, day, month, year FROM silsilah_haul.death_date ORDER BY person_id`;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    const normalized = normalizeSource(source);
    normalized.graph.dataset.checksum = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    await persistImport(admin, normalized);
    [deceasedId, otherId] = normalized.graph.people.map(person => person.id);
    await admin.$executeRaw`DELETE FROM silsilah_haul.death_date`;
  });

  afterAll(async () => {
    if (admin) await admin.$executeRaw`DELETE FROM silsilah_haul.notice`;
    if (admin) await admin.$executeRaw`DELETE FROM silsilah_haul.milestone_notice`;
    if (admin) await admin.$executeRaw`DELETE FROM silsilah_haul.death_date`;
    await app?.close();
    await admin?.$disconnect();
  });

  test('the table only accepts a real Hijri day, month and year', async () => {
    const insert = (day: number, month: number, year: number | null) => admin.$executeRaw`
      INSERT INTO silsilah_haul.death_date (person_id, day, month, year)
      VALUES (${deceasedId}, ${day}::smallint, ${month}::smallint, ${year}::smallint)`;

    await expect(insert(31, 7, 1440)).rejects.toThrow();
    await expect(insert(10, 13, 1440)).rejects.toThrow();
    await expect(insert(10, 7, 144)).rejects.toThrow();
    await expect(admin.$executeRaw`
      INSERT INTO silsilah_haul.death_date (person_id, day, month)
      VALUES ('nobody', 10::smallint, 7::smallint)`).rejects.toThrow();
    expect(await saved()).toEqual([]);
  });

  test('saving adds a date, replaces it, and keeps one without a year', async () => {
    await saveDeathDates(admin, [{ personId: deceasedId, name: 'x', day: 29, month: 3, year: 1443 }]);
    await saveDeathDates(admin, [
      { personId: deceasedId, name: 'x', day: 10, month: 7, year: 1440 },
      { personId: otherId, name: 'y', day: 27, month: 7, year: null },
    ]);

    expect(await saved()).toEqual([
      { person_id: deceasedId, day: 10, month: 7, year: 1440 },
      { person_id: otherId, day: 27, month: 7, year: null },
    ].sort((a, b) => (a.person_id < b.person_id ? -1 : 1)));
  });

  test('GET /haul sends the dates, and the family graph no longer carries them', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();

    const { body } = await request(app.getHttpServer()).get('/api/v1/haul').expect(200);
    expect(body).toEqual([
      { personId: deceasedId, day: 10, month: 7, year: 1440, gregorianDate: '2019-03-17' },
      { personId: otherId, day: 27, month: 7, year: null, gregorianDate: null },
    ].sort((a, b) => (a.personId < b.personId ? -1 : 1)));

    const tree = await request(app.getHttpServer()).get('/api/v1/tree').expect(200);
    expect(tree.body.people.some((person: { deathDate?: unknown }) => 'deathDate' in person)).toBe(false);
  });

  test('a date follows the member it belongs to when that member is inactive', async () => {
    await admin.$executeRaw`UPDATE "Person" SET active = false WHERE id = ${otherId}`;
    try {
      const { body } = await request(app.getHttpServer()).get('/api/v1/haul').expect(200);
      expect(body.map((item: { personId: string }) => item.personId)).toEqual([deceasedId]);
    } finally {
      await admin.$executeRaw`UPDATE "Person" SET active = true WHERE id = ${otherId}`;
    }
  });

  describe('the face worker role, which sends the haul reminders', () => {
    const asWorker = <T>(run: (tx: PrismaClient) => Promise<T>) =>
      admin.$transaction(async tx => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE silsilah_face_worker');
        return run(tx as PrismaClient);
      });

    test('reads the date, name and gender of each deceased member through the view', async () => {
      const rows = await asWorker(tx => tx.$queryRaw<Array<{ person_id: string; name: string; day: number; month: number; gender: string; year: number | null }>>`
        SELECT person_id, name, day, month, gender, year FROM silsilah_haul.person_haul ORDER BY person_id`);

      expect(rows.map(row => row.person_id).sort()).toEqual([deceasedId, otherId].sort());
      expect(rows.find(row => row.person_id === deceasedId)).toMatchObject({ day: 10, month: 7, year: 1440 });
      expect(rows.every(row => row.name.length > 0)).toBe(true);
      expect(rows.every(row => ['male', 'female'].includes(row.gender))).toBe(true);
    });

    test('reads the name of the father through the view', async () => {
      const { graph } = normalizeSource(source);
      const men = new Map(graph.people.filter(person => person.gender === 'male').map(person => [person.id, person.name]));
      const fathersByUnion = new Map(graph.unions.map(union => [union.id, union.partnerIds.find(id => men.has(id))]));
      const link = graph.childLinks.find(item => fathersByUnion.get(item.unionId) && item.childId !== deceasedId && item.childId !== otherId)!;
      await saveDeathDates(admin, [{ personId: link.childId, name: 'z', day: 1, month: 1, year: null }]);
      try {
        const rows = await asWorker(tx => tx.$queryRaw<Array<{ father_name: string }>>`
          SELECT father_name FROM silsilah_haul.person_haul WHERE person_id = ${link.childId}`);
        expect(rows).toEqual([{ father_name: men.get(fathersByUnion.get(link.unionId)!) }]);
      } finally {
        await admin.$executeRaw`DELETE FROM silsilah_haul.death_date WHERE person_id = ${link.childId}`;
      }
    });

    test('leaves out members who are no longer active', async () => {
      await admin.$executeRaw`UPDATE "Person" SET active = false WHERE id = ${otherId}`;
      try {
        const rows = await asWorker(tx => tx.$queryRaw<Array<{ person_id: string }>>`
          SELECT person_id FROM silsilah_haul.person_haul`);
        expect(rows.map(row => row.person_id)).toEqual([deceasedId]);
      } finally {
        await admin.$executeRaw`UPDATE "Person" SET active = true WHERE id = ${otherId}`;
      }
    });

    test('records a 40th or 100th day reminder once, and no other day count', async () => {
      const record = (dayCount: number) => asWorker(tx => tx.$executeRaw`
        INSERT INTO silsilah_haul.milestone_notice (person_id, day_count, days_before)
        VALUES (${deceasedId}, ${dayCount}::smallint, 7) ON CONFLICT DO NOTHING`);

      expect(await record(40)).toBe(1);
      expect(await record(40)).toBe(0);
      expect(await record(100)).toBe(1);
      await expect(record(1000)).rejects.toThrow();
    });

    test('records a reminder once, but cannot read the people table or the dates', async () => {
      const record = () => asWorker(tx => tx.$executeRaw`
        INSERT INTO silsilah_haul.notice (person_id, hijri_year, days_before)
        VALUES (${deceasedId}, 1448, 7) ON CONFLICT DO NOTHING`);

      expect(await record()).toBe(1);
      expect(await record()).toBe(0);
      await expect(asWorker(tx => tx.$queryRaw`SELECT id FROM "Person" LIMIT 1`)).rejects.toThrow();
      await expect(asWorker(tx => tx.$queryRaw`SELECT 1 FROM silsilah_haul.death_date LIMIT 1`)).rejects.toThrow();
    });
  });
});
