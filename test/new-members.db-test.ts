import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';
import { TelegramService } from '../src/telegram.service';

const token = 'e'.repeat(64);
const birth = {
  kind: 'kelahiran', memberId: 'report-member', name: ' Arka Pratama ', gender: 'male', senderName: ' Budi ',
};
const marriage = {
  kind: 'pernikahan', memberId: 'report-member', name: 'Sinta Lestari', hometown: ' Magelang ', senderName: 'Budi',
};

describe('New member reports with the real runtime database role', () => {
  let admin: PrismaClient;
  let app: INestApplication;
  const datasetBefore = process.env.DATASET_ID;

  const post = (body: object) => request(app.getHttpServer()).post('/api/v1/new-members').send(body);
  const send = (body: object) => post(body).set('Authorization', `Bearer ${token}`);
  const saved = () => admin.$queryRaw<Record<string, unknown>[]>`
    SELECT status, kind, person_id, person_name, name, gender, hometown, sender_name
    FROM silsilah_feedback.new_member ORDER BY created_at`;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    process.env.DATASET_ID = 'report-test';
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    const userId = randomUUID();
    await admin.$executeRaw`
      INSERT INTO silsilah_auth.contact_account (username, user_id, email)
      VALUES ('report-sender', ${userId}::uuid, 'report@example.test')`;
    await admin.$executeRaw`
      INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
      VALUES (${createHash('sha256').update(token).digest('hex')}, ${userId}::uuid, now() + interval '1 day')`;
    await admin.dataset.create({
      data: { id: 'report-test', title: 'Laporan', notes: '', checksum: '', rootUnionId: '', source: {} },
    });
    await admin.person.create({
      data: {
        id: 'report-member', datasetId: 'report-test', name: 'Anggota Uji', searchName: 'anggota uji',
        generation: 1, role: 'MEMBER', sourcePath: '', annotations: [], source: {},
      },
    });

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });

  beforeEach(() => admin.$executeRaw`DELETE FROM silsilah_feedback.new_member`);

  afterAll(async () => {
    process.env.DATASET_ID = datasetBefore;
    await admin.$executeRaw`DELETE FROM silsilah_feedback.new_member`;
    await admin.$executeRaw`DELETE FROM silsilah_auth.contact_account WHERE username = 'report-sender'`;
    await admin.person.deleteMany({ where: { datasetId: 'report-test' } });
    await admin.dataset.deleteMany({ where: { id: 'report-test' } });
    await app?.close();
    await admin.$disconnect();
  });

  const fill = (count: number) => admin.$executeRaw`
    INSERT INTO silsilah_feedback.new_member (kind, person_id, person_name, name, sender_name)
    SELECT 'pernikahan', 'report-member', 'Anggota Uji', 'Nama', 'Budi' FROM generate_series(1, ${count}::int)`;

  test('needs a signed-in session', async () => {
    await post(birth).expect(401);
    await post(birth).set('Authorization', `Bearer ${'d'.repeat(64)}`).expect(401);

    expect(await saved()).toEqual([]);
  });

  test('saves a birth and a marriage as new, with the name of the member', async () => {
    await send(birth).expect(204);
    await send(marriage).expect(204);

    const member = { status: 'baru', person_id: 'report-member', person_name: 'Anggota Uji', sender_name: 'Budi' };
    expect(await saved()).toEqual([
      { ...member, kind: 'kelahiran', name: 'Arka Pratama', gender: 'male', hometown: null },
      { ...member, kind: 'pernikahan', name: 'Sinta Lestari', gender: null, hometown: 'Magelang' },
    ]);
  });

  test('keeps only the answers that belong to the kind of news', async () => {
    await send({ ...birth, hometown: 'Magelang' }).expect(204);
    await send({ ...marriage, gender: 'female', hometown: undefined }).expect(204);

    expect(await saved()).toMatchObject([
      { gender: 'male', hometown: null },
      { gender: null, hometown: null },
    ]);
  });

  test('refuses wrong input and unknown members', async () => {
    await send({ ...birth, kind: 'wafat' }).expect(400);
    await send({ ...birth, gender: undefined }).expect(400);
    await send({ ...birth, gender: 'lainnya' }).expect(400);
    await send({ ...birth, name: '   ' }).expect(400);
    await send({ ...birth, name: 'a'.repeat(81) }).expect(400);
    await send({ ...birth, senderName: '' }).expect(400);
    await send({ ...marriage, hometown: 'a'.repeat(81) }).expect(400);
    await send({ ...birth, status: 'selesai' }).expect(400);
    await send({ ...birth, memberId: 'tidak-ada' }).expect(404);

    expect(await saved()).toEqual([]);
  });

  test('stops after thirty in an hour', async () => {
    await fill(29);

    await send(birth).expect(204);
    await send(birth).expect(429);

    expect(await saved()).toHaveLength(30);
  });

  test('tells the family manager on Telegram, only about saved reports', async () => {
    const notify = jest.spyOn(app.get(TelegramService), 'notify').mockResolvedValue(undefined);

    await send(birth).expect(204);
    await send(marriage).expect(204);
    await send({ ...birth, memberId: 'tidak-ada' }).expect(404);

    expect(notify.mock.calls.map(([text]) => text)).toEqual([
      [
        'Laporan anggota baru', '', 'Kabar: Kelahiran anak', 'Anak dari: Anggota Uji', 'Nama: Arka Pratama',
        'Jenis kelamin: Laki-laki', 'Dari: Budi',
      ].join('\n'),
      [
        'Laporan anggota baru', '', 'Kabar: Pernikahan', 'Menikah dengan: Anggota Uji', 'Nama: Sinta Lestari',
        'Kota asal: Magelang', 'Dari: Budi',
      ].join('\n'),
    ]);
    notify.mockRestore();
  });
});
