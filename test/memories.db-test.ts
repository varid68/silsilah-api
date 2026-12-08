import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PhotoStorageService } from '../src/photo-storage.service';
import { setupApp } from '../src/setup';

const tokens = { uploader: 'a'.repeat(64), other: 'b'.repeat(64) };
const newPhoto = { width: 2048, height: 1536, size: 500_000, thumbnailSize: 20_000 };
const storedFiles = new Map<string, number>();

describe('Memori photos with the real runtime database role', () => {
  let admin: PrismaClient;
  let app: INestApplication;

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const server = () => request(app.getHttpServer());

  /** Registers a photo and, like the app, puts both files in storage. */
  async function upload(token: string) {
    const { body } = await server().post('/api/v1/memories/photos').set(as(token)).send(newPhoto).expect(201);
    storedFiles.set(`photos/${body.id}.jpg`, newPhoto.size);
    storedFiles.set(`thumbnails/${body.id}.jpg`, newPhoto.thumbnailSize);
    return body.id as string;
  }

  const complete = (token: string, id: string) =>
    server().post(`/api/v1/memories/photos/${id}/complete`).set(as(token));
  const list = async (token: string, query = '') =>
    (await server().get(`/api/v1/memories/photos${query}`).set(as(token)).expect(200)).body;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    for (const [name, token] of Object.entries(tokens)) {
      const userId = randomUUID();
      await admin.$executeRaw`
        INSERT INTO silsilah_auth.contact_account (username, user_id, email)
        VALUES (${`memori-${name}`}, ${userId}::uuid, ${`${name}@example.test`})`;
      await admin.$executeRaw`
        INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
        VALUES (${createHash('sha256').update(token).digest('hex')}, ${userId}::uuid, now() + interval '1 day')`;
    }

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PhotoStorageService).useValue({
        uploadUrl: async (key: string) => `https://storage.example.test/upload/${key}`,
        readUrl: async (key: string) => `https://storage.example.test/${key}`,
        size: async (key: string) => storedFiles.get(key),
      })
      .compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
    await admin.$executeRaw`DELETE FROM silsilah_memory.face_group`;
    await admin.person.deleteMany({ where: { datasetId: 'memori-test' } });
    await admin.dataset.deleteMany({ where: { id: 'memori-test' } });
    await admin.$executeRaw`DELETE FROM silsilah_auth.contact_account WHERE username LIKE 'memori-%'`;
    await app?.close();
    await admin.$disconnect();
  });

  test('a photo appears only after its files are confirmed', async () => {
    const { body } = await server().post('/api/v1/memories/photos').set(as(tokens.uploader)).send(newPhoto).expect(201);
    expect((await list(tokens.uploader)).photos).toEqual([]);
    await complete(tokens.uploader, body.id).expect(409);

    storedFiles.set(`photos/${body.id}.jpg`, newPhoto.size);
    storedFiles.set(`thumbnails/${body.id}.jpg`, newPhoto.thumbnailSize);
    await complete(tokens.other, body.id).expect(404);
    await complete(tokens.uploader, body.id).expect(204);

    const { photos, nextCursor } = await list(tokens.uploader);
    expect(nextCursor).toBeNull();
    expect(photos).toEqual([expect.objectContaining({
      id: body.id,
      width: 2048,
      height: 1536,
      url: `https://storage.example.test/photos/${body.id}.jpg`,
      thumbnailUrl: `https://storage.example.test/thumbnails/${body.id}.jpg`,
      canDelete: true,
    })]);
  });

  test('only the uploader can remove a photo, and the row is kept', async () => {
    const id = await upload(tokens.uploader);
    await complete(tokens.uploader, id).expect(204);

    const seenByOther = (await list(tokens.other)).photos.find((photo: { id: string }) => photo.id === id);
    expect(seenByOther.canDelete).toBe(false);
    await server().delete(`/api/v1/memories/photos/${id}`).set(as(tokens.other)).expect(404);
    await server().delete(`/api/v1/memories/photos/${id}`).set(as(tokens.uploader)).expect(204);

    expect((await list(tokens.uploader)).photos.map((photo: { id: string }) => photo.id)).not.toContain(id);
    const [{ count }] = await admin.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM silsilah_memory.photo WHERE id = ${id}::uuid AND deleted_at IS NOT NULL`;
    expect(Number(count)).toBe(1);
  });

  test('pages through the gallery newest first without repeating photos', async () => {
    for (let index = 0; index < 61; index += 1) {
      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);
    }
    const first = await list(tokens.uploader);
    const second = await list(tokens.uploader, `?cursor=${first.nextCursor}`);
    const all = [...first.photos, ...second.photos];

    expect(first.photos).toHaveLength(60);
    expect(second.nextCursor).toBeNull();
    expect(new Set(all.map(photo => photo.id)).size).toBe(all.length);
    expect(all.map(photo => photo.createdAt)).toEqual(all.map(photo => photo.createdAt).sort().reverse());
  });

  test('faces are listed per person, named from the family tree, and filter the gallery', async () => {
    const [beach, wedding] = [await upload(tokens.uploader), await upload(tokens.uploader)];
    await complete(tokens.uploader, beach).expect(204);
    await complete(tokens.uploader, wedding).expect(204);

    /** What the face worker writes: one group per look, one face per photo. */
    const addFace = async (photoId: string) => {
      const [group] = await admin.$queryRaw<{ id: string }[]>`
        INSERT INTO silsilah_memory.face_group DEFAULT VALUES RETURNING id`;
      await admin.$executeRaw`
        INSERT INTO silsilah_memory.face
          (id, photo_id, group_id, box_x, box_y, box_width, box_height, detection_score, model, embedding)
        VALUES (${randomUUID()}::uuid, ${photoId}::uuid, ${group.id}::uuid, 0.1, 0.1, 0.2, 0.2, 0.9, 'test', ARRAY[1]::real[])`;
      return group.id;
    };
    const first = await addFace(beach);
    const second = await addFace(wedding);
    await admin.dataset.create({
      data: { id: 'memori-test', title: 'Memori', notes: '', checksum: '', rootUnionId: '', source: {} },
    });
    const member = await admin.person.create({
      data: {
        id: 'memori-member', datasetId: 'memori-test', name: 'Anggota Uji', searchName: 'anggota uji',
        generation: 1, role: 'MEMBER', sourcePath: '', annotations: [], source: {},
      },
    });

    const faces = async () =>
      (await server().get('/api/v1/memories/faces').set(as(tokens.other)).expect(200)).body.faces;
    const name = (faceId: string, memberId: string | null) =>
      server().post(`/api/v1/memories/faces/${faceId}/name`).set(as(tokens.other)).send({ memberId });
    const photoIds = async (faceId: string) =>
      (await list(tokens.other, `?faceId=${faceId}`)).photos.map((photo: { id: string }) => photo.id).sort();

    expect(await faces()).toHaveLength(2);
    expect(await photoIds(first)).toEqual([beach]);

    // Naming two looks after one member shows them as one person.
    await name(first, member.id).expect(200, { id: first });
    await name(second, member.id).expect(200, { id: first });
    expect(await faces()).toEqual([expect.objectContaining({ id: first, memberId: member.id, photoCount: 2 })]);
    expect(await photoIds(first)).toEqual([beach, wedding].sort());

    await name(first, null).expect(200, { id: first });
    expect((await faces()).map((face: { memberId: string | null }) => face.memberId)).toEqual([null, null]);

    await name(first, 'no-such-member').expect(404);
    await name(randomUUID(), member.id).expect(404);
    await server().post(`/api/v1/memories/faces/${first}/name`).set(as(tokens.other)).send({}).expect(400);
    await server().get('/api/v1/memories/faces').expect(401);
  });

  test('rejects requests without a session and files that are too large', async () => {
    await server().get('/api/v1/memories/photos').expect(401);
    await server().get('/api/v1/memories/photos').set(as('c'.repeat(64))).expect(401);
    await server().post('/api/v1/memories/photos').set(as(tokens.uploader))
      .send({ ...newPhoto, size: 5_000_001 }).expect(400);
  });

  test('the runtime role can neither delete rows nor rewrite who uploaded', async () => {
    const runtime = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    try {
      await expect(runtime.$executeRaw`DELETE FROM silsilah_memory.photo`).rejects.toThrow('permission denied');
      await expect(runtime.$executeRaw`UPDATE silsilah_memory.photo SET uploaded_by = ${randomUUID()}::uuid`)
        .rejects.toThrow('permission denied');
    } finally {
      await runtime.$disconnect();
    }
  });
});
