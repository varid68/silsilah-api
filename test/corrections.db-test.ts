import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

const token = 'c'.repeat(64);
const correction = {
  memberId: 'correction-member', topic: 'domisili',
  message: '  Sekarang tinggal di Yogyakarta.  ', senderName: ' Budi ',
};

describe('Corrections with the real runtime database role', () => {
  let admin: PrismaClient;
  let app: INestApplication;
  const datasetBefore = process.env.DATASET_ID;

  const post = (body: object) => request(app.getHttpServer()).post('/api/v1/corrections').send(body);
  const send = (body: object) => post(body).set('Authorization', `Bearer ${token}`);
  const saved = () => admin.$queryRaw<Record<string, unknown>[]>`
    SELECT status, person_id, person_name, topic, message, sender_name, sender_phone
    FROM silsilah_feedback.correction ORDER BY created_at`;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    process.env.DATASET_ID = 'correction-test';
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    const userId = randomUUID();
    await admin.$executeRaw`
      INSERT INTO silsilah_auth.contact_account (username, user_id, email)
      VALUES ('correction-sender', ${userId}::uuid, 'correction@example.test')`;
    await admin.$executeRaw`
      INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
      VALUES (${createHash('sha256').update(token).digest('hex')}, ${userId}::uuid, now() + interval '1 day')`;
    await admin.dataset.create({
      data: { id: 'correction-test', title: 'Koreksi', notes: '', checksum: '', rootUnionId: '', source: {} },
    });
    await admin.person.create({
      data: {
        id: 'correction-member', datasetId: 'correction-test', name: 'Anggota Uji', searchName: 'anggota uji',
        generation: 1, role: 'MEMBER', sourcePath: '', annotations: [], source: {},
      },
    });

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });

  beforeEach(() => admin.$executeRaw`DELETE FROM silsilah_feedback.correction`);

  afterAll(async () => {
    process.env.DATASET_ID = datasetBefore;
    await admin.$executeRaw`DELETE FROM silsilah_feedback.correction`;
    await admin.$executeRaw`DELETE FROM silsilah_auth.contact_account WHERE username = 'correction-sender'`;
    await admin.person.deleteMany({ where: { datasetId: 'correction-test' } });
    await admin.dataset.deleteMany({ where: { id: 'correction-test' } });
    await app?.close();
    await admin.$disconnect();
  });

  test('needs a signed-in session', async () => {
    await post(correction).expect(401);
    await post(correction).set('Authorization', `Bearer ${'d'.repeat(64)}`).expect(401);

    expect(await saved()).toEqual([]);
  });

  test('is saved as new, with the name of the member', async () => {
    await send(correction).expect(204);

    expect(await saved()).toEqual([{
      status: 'baru', person_id: 'correction-member', person_name: 'Anggota Uji', topic: 'domisili',
      message: 'Sekarang tinggal di Yogyakarta.', sender_name: 'Budi', sender_phone: null,
    }]);
  });

  test('refuses wrong input and unknown members', async () => {
    await send({ ...correction, topic: 'password' }).expect(400);
    await send({ ...correction, message: '   ' }).expect(400);
    await send({ ...correction, message: 'a'.repeat(501) }).expect(400);
    await send({ ...correction, senderName: '' }).expect(400);
    await send({ ...correction, senderPhone: 'abc' }).expect(400);
    await send({ ...correction, status: 'selesai' }).expect(400);
    await send({ ...correction, memberId: 'tidak-ada' }).expect(404);

    expect(await saved()).toEqual([]);
  });

  test('stops after thirty in an hour', async () => {
    await admin.$executeRaw`
      INSERT INTO silsilah_feedback.correction (person_id, person_name, topic, message, sender_name)
      SELECT 'correction-member', 'Anggota Uji', 'lainnya', 'isi', 'Budi' FROM generate_series(1, 29)`;

    await send({ ...correction, senderPhone: '0812 3456 7890' }).expect(204);
    await send(correction).expect(429);

    expect(await saved()).toHaveLength(30);
  });
});
