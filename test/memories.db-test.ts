import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PhotoStorageService } from '../src/photo-storage.service';
import { setupApp } from '../src/setup';

// Like keluarga-1 and keluarga-2: only the manager may delete photos and name faces.
const tokens = { uploader: 'a'.repeat(64), manager: 'b'.repeat(64) };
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
        INSERT INTO silsilah_auth.contact_account (username, user_id, email, can_manage)
        VALUES (${`memori-${name}`}, ${userId}::uuid, ${`${name}@example.test`}, ${name === 'manager'})`;
      await admin.$executeRaw`
        INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
        VALUES (${createHash('sha256').update(token).digest('hex')}, ${userId}::uuid, now() + interval '1 day')`;
    }

    // A family member that faces can be named after.
    await admin.dataset.create({
      data: { id: 'memori-test', title: 'Memori', notes: '', checksum: '', rootUnionId: '', source: {} },
    });
    await admin.person.create({
      data: {
        id: 'memori-member', datasetId: 'memori-test', name: 'Anggota Uji', searchName: 'anggota uji',
        generation: 1, role: 'MEMBER', sourcePath: '', annotations: [], source: {},
      },
    });


    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PhotoStorageService).useValue({
        uploadUrl: async (key: string) => `https://storage.example.test/upload/${key}`,
        readUrl: async (key: string) => `https://storage.example.test/${key}`,
        size: async (key: string) => storedFiles.get(key),
        remove: async (keys: string[]) => keys.forEach(key => storedFiles.delete(key)),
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
    await complete(tokens.manager, body.id).expect(404);
    await complete(tokens.uploader, body.id).expect(204);

    const { photos, nextCursor } = await list(tokens.uploader);
    expect(nextCursor).toBeNull();
    expect(photos).toEqual([expect.objectContaining({
      id: body.id,
      width: 2048,
      height: 1536,
      url: `https://storage.example.test/photos/${body.id}.jpg`,
      thumbnailUrl: `https://storage.example.test/thumbnails/${body.id}.jpg`,
    })]);
  });

  /** What the face worker writes for one face, in a new group unless one is given. */
  async function addFace(photoId: string, groupId?: string) {
    const faceId = randomUUID();
    let group = groupId;
    if (!group) {
      const [created] = await admin.$queryRaw<{ id: string }[]>`
        INSERT INTO silsilah_memory.face_group DEFAULT VALUES RETURNING id`;
      group = created.id;
    }
    await admin.$executeRaw`
      INSERT INTO silsilah_memory.face
        (id, photo_id, group_id, box_x, box_y, box_width, box_height, detection_score, model, embedding)
      VALUES (${faceId}::uuid, ${photoId}::uuid, ${group}::uuid, 0.1, 0.1, 0.2, 0.2, 0.9, 'test', ARRAY[1]::real[])`;
    storedFiles.set(`faces/${faceId}.jpg`, 1);
    return { faceId, groupId: group };
  }

  const rowCount = async (table: 'photo' | 'face' | 'face_group', id: string) => {
    const [{ count }] = await admin.$queryRawUnsafe<{ count: bigint }[]>(
      `SELECT count(*) FROM silsilah_memory.${table} WHERE id = $1::uuid`, id);
    return Number(count);
  };

  test('only a managing account can delete, and it deletes the files and rows for good', async () => {
    const [id, kept] = [await upload(tokens.uploader), await upload(tokens.uploader)];
    await complete(tokens.uploader, id).expect(204);
    await complete(tokens.uploader, kept).expect(204);
    const alone = await addFace(id);
    const shared = await addFace(id);
    const elsewhere = await addFace(kept, shared.groupId);

    expect((await list(tokens.uploader)).canManage).toBe(false);
    expect((await list(tokens.manager)).canManage).toBe(true);
    await server().delete(`/api/v1/memories/photos/${id}`).set(as(tokens.uploader)).expect(403);
    expect(storedFiles.has(`photos/${id}.jpg`)).toBe(true);
    await server().delete(`/api/v1/memories/photos/${id}`).set(as(tokens.manager)).expect(204);
    await server().delete(`/api/v1/memories/photos/${id}`).set(as(tokens.manager)).expect(404);

    for (const key of [`photos/${id}.jpg`, `thumbnails/${id}.jpg`, `faces/${alone.faceId}.jpg`, `faces/${shared.faceId}.jpg`]) {
      expect(storedFiles.has(key)).toBe(false);
    }
    expect(await rowCount('photo', id)).toBe(0);
    expect(await rowCount('face', alone.faceId)).toBe(0);
    expect(await rowCount('face_group', alone.groupId)).toBe(0);
    // The person also seen in another photo stays.
    expect(await rowCount('face_group', shared.groupId)).toBe(1);
    expect(storedFiles.has(`faces/${elsewhere.faceId}.jpg`)).toBe(true);
    expect(storedFiles.has(`photos/${kept}.jpg`)).toBe(true);

    await server().delete(`/api/v1/memories/photos/${kept}`).set(as(tokens.manager)).expect(204);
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

    const { groupId: first } = await addFace(beach);
    const { groupId: second } = await addFace(wedding);
    const member = { id: 'memori-member' };

    const faces = async () =>
      (await server().get('/api/v1/memories/faces').set(as(tokens.manager)).expect(200)).body.faces;
    const name = (faceId: string, memberId: string | null) =>
      server().post(`/api/v1/memories/faces/${faceId}/name`).set(as(tokens.manager)).send({ memberId });
    const photoIds = async (faceId: string) =>
      (await list(tokens.manager, `?faceId=${faceId}`)).photos.map((photo: { id: string }) => photo.id).sort();

    expect(await faces()).toHaveLength(2);
    expect(await photoIds(first)).toEqual([beach]);

    // Naming two looks after one member shows them as one person.
    await name(first, member.id).expect(200, { id: first });
    await name(second, member.id).expect(200, { id: first });
    expect(await faces()).toEqual([expect.objectContaining({ id: first, memberId: member.id, photoCount: 2 })]);
    expect(await photoIds(first)).toEqual([beach, wedding].sort());

    await name(first, null).expect(200, { id: first });
    expect((await faces()).map((face: { memberId: string | null }) => face.memberId)).toEqual([null, null]);

    await server().post(`/api/v1/memories/faces/${first}/name`).set(as(tokens.uploader))
      .send({ memberId: member.id }).expect(403);
    expect((await server().get('/api/v1/memories/faces').set(as(tokens.uploader)).expect(200)).body.canManage)
      .toBe(false);

    await name(first, 'no-such-member').expect(404);
    await name(randomUUID(), member.id).expect(404);
    await server().post(`/api/v1/memories/faces/${first}/name`).set(as(tokens.manager)).send({}).expect(400);
    await server().get('/api/v1/memories/faces').expect(401);
  });

  test('lists who is in a photo, left to right, under the person they belong to', async () => {
    const [crowd, other] = [await upload(tokens.uploader), await upload(tokens.uploader)];
    await complete(tokens.uploader, crowd).expect(204);
    await complete(tokens.uploader, other).expect(204);
    const photoFaces = async (id: string) =>
      (await server().get(`/api/v1/memories/photos/${id}/faces`).set(as(tokens.uploader)).expect(200)).body;

    expect(await photoFaces(crowd)).toEqual({ searching: true, faces: [] });

    const elsewhere = await addFace(other);
    const left = await addFace(crowd);
    const right = await addFace(crowd);
    await admin.$executeRaw`UPDATE silsilah_memory.face SET box_x = 0.7 WHERE id = ${right.faceId}::uuid`;
    await admin.$executeRaw`UPDATE silsilah_memory.photo SET faces_processed_at = now() WHERE id = ${crowd}::uuid`;
    // The same person found in two groups, then named: both belong to the older one.
    await admin.$executeRaw`
      UPDATE silsilah_memory.face_group SET member_id = 'memori-member'
      WHERE id IN (${elsewhere.groupId}::uuid, ${right.groupId}::uuid)`;

    const { searching, faces } = await photoFaces(crowd);
    expect(searching).toBe(false);
    expect(faces.map((face: { id: string }) => face.id)).toEqual([left.faceId, right.faceId]);
    expect(faces[0]).toEqual(expect.objectContaining({
      faceId: left.groupId,
      memberId: null,
      avatarUrl: `https://storage.example.test/faces/${left.faceId}.jpg`,
    }));
    expect(faces[1]).toEqual(expect.objectContaining({ faceId: elsewhere.groupId, memberId: 'memori-member' }));
    expect(faces[1].box.x).toBeCloseTo(0.7);

    // One person on their own, found by any of their groups.
    const person = async (id: string) =>
      (await server().get(`/api/v1/memories/faces?id=${id}`).set(as(tokens.uploader)).expect(200)).body.faces;
    expect(await person(right.groupId)).toEqual([
      expect.objectContaining({ id: elsewhere.groupId, memberId: 'memori-member', photoCount: 2 }),
    ]);
    expect(await person(left.groupId)).toEqual([expect.objectContaining({ id: left.groupId, photoCount: 1 })]);
    expect(await person(randomUUID())).toEqual([]);

    await server().get(`/api/v1/memories/photos/${randomUUID()}/faces`).set(as(tokens.uploader)).expect(404);
    await server().get(`/api/v1/memories/photos/${crowd}/faces`).expect(401);
  });

  test('rejects requests without a session and files that are too large', async () => {
    await server().get('/api/v1/memories/photos').expect(401);
    await server().get('/api/v1/memories/photos').set(as('c'.repeat(64))).expect(401);
    await server().post('/api/v1/memories/photos').set(as(tokens.uploader))
      .send({ ...newPhoto, size: 5_000_001 }).expect(400);
  });

  test('the runtime role can neither rewrite who uploaded nor change accounts', async () => {
    const runtime = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    try {
      await expect(runtime.$executeRaw`UPDATE silsilah_memory.photo SET uploaded_by = ${randomUUID()}::uuid`)
        .rejects.toThrow('permission denied');
      await expect(runtime.$executeRaw`UPDATE silsilah_auth.contact_account SET can_manage = true`)
        .rejects.toThrow('permission denied');
    } finally {
      await runtime.$disconnect();
    }
  });
});
