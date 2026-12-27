import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { MemoriesController } from '../src/memories.controller';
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
    await admin.person.create({
      data: {
        id: 'memori-member-2', datasetId: 'memori-test', name: 'Anggota Dua', searchName: 'anggota dua',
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

  test('uploads can be switched off while uploads already started still finish', async () => {
    const started = await upload(tokens.uploader);
    process.env.UPLOADS_ENABLED = 'false';
    try {
      await server().post('/api/v1/memories/photos').set(as(tokens.manager)).send(newPhoto).expect(503);
      await complete(tokens.uploader, started).expect(204);
      expect((await list(tokens.uploader)).uploadEnabled).toBe(false);
    } finally {
      delete process.env.UPLOADS_ENABLED;
    }
    expect((await list(tokens.uploader)).uploadEnabled).toBe(true);
    await server().delete(`/api/v1/memories/photos/${started}`).set(as(tokens.manager)).expect(204);
  });

  describe('the Telegram message about a new upload', () => {
    const telegramBefore = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
    let fetchMock: jest.SpiedFunction<typeof fetch>;
    const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text as string);

    beforeEach(async () => {
      // Photos of the tests before this one must not count as an upload session in progress.
      await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
      process.env.TELEGRAM_BOT_TOKEN = '123456:test-token';
      process.env.TELEGRAM_CHAT_ID = '-1001234567890';
      fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
      if (telegramBefore.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = telegramBefore.token;
      if (telegramBefore.chat === undefined) delete process.env.TELEGRAM_CHAT_ID;
      else process.env.TELEGRAM_CHAT_ID = telegramBefore.chat;
    });

    test('names who uploaded once the photo is complete, and nothing else', async () => {
      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);

      expect(sent()).toEqual(['Foto baru diunggah\n\nOleh: memori-uploader']);
    });

    test('names the member chosen on the phone, when that member exists', async () => {
      await complete(tokens.uploader, await upload(tokens.uploader)).set('x-member-id', 'memori-member').expect(204);
      await complete(tokens.manager, await upload(tokens.manager)).set('x-member-id', 'no-such-member').expect(204);

      expect(sent()).toEqual([
        'Foto baru diunggah\n\nOleh: Anggota Uji (memori-uploader)',
        'Foto baru diunggah\n\nOleh: memori-manager',
      ]);
    });

    test('tells once for a series of photos, as the app sends up to ten in a row', async () => {
      for (let photo = 0; photo < 3; photo += 1) {
        await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);
      }

      expect(sent()).toHaveLength(1);
    });

    test('tells again once the earlier photos are older than a session', async () => {
      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);
      await admin.$executeRaw`UPDATE silsilah_memory.photo SET uploaded_at = now() - interval '11 minutes'`;

      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);

      expect(sent()).toHaveLength(2);
    });

    test('counts the sessions of each account apart', async () => {
      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);
      await complete(tokens.manager, await upload(tokens.manager)).expect(204);

      expect(sent()).toEqual([
        'Foto baru diunggah\n\nOleh: memori-uploader',
        'Foto baru diunggah\n\nOleh: memori-manager',
      ]);
    });

    test('is not sent again when the app repeats a request that already finished', async () => {
      const id = await upload(tokens.uploader);
      await complete(tokens.uploader, id).expect(204);
      await admin.$executeRaw`UPDATE silsilah_memory.photo SET uploaded_at = now() - interval '11 minutes'`;

      await complete(tokens.uploader, id).expect(204);

      expect(sent()).toHaveLength(1);
    });

    test('is not sent for an upload that is incomplete or not the sender’s', async () => {
      const unfinished = (await server().post('/api/v1/memories/photos').set(as(tokens.uploader)).send(newPhoto).expect(201)).body.id;
      await complete(tokens.uploader, unfinished).expect(409);
      await complete(tokens.manager, await upload(tokens.uploader)).expect(404);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('a failing Telegram does not stop the photo from being saved', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));

      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);

      expect((await list(tokens.uploader)).photos).toHaveLength(1);
    });

    test('nothing is sent without the Telegram settings', async () => {
      delete process.env.TELEGRAM_BOT_TOKEN;

      await complete(tokens.uploader, await upload(tokens.uploader)).expect(204);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('the Telegram message about a deleted photo', () => {
    const telegramBefore = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
    let fetchMock: jest.SpiedFunction<typeof fetch>;
    const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text as string);
    const remove = (token: string, id: string) =>
      server().delete(`/api/v1/memories/photos/${id}`).set(as(token));

    beforeEach(() => {
      // Photos deleted by the tests before this one must not count as a series in progress.
      app.get(MemoriesController)['deletesReported'].clear();
      process.env.TELEGRAM_BOT_TOKEN = '123456:test-token';
      process.env.TELEGRAM_CHAT_ID = '-1001234567890';
      fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
      if (telegramBefore.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = telegramBefore.token;
      if (telegramBefore.chat === undefined) delete process.env.TELEGRAM_CHAT_ID;
      else process.env.TELEGRAM_CHAT_ID = telegramBefore.chat;
    });

    test('tells once for a series, and again ten minutes later', async () => {
      const [first, second, later] = [
        await upload(tokens.uploader), await upload(tokens.uploader), await upload(tokens.uploader),
      ];
      await remove(tokens.manager, first).expect(204);
      await remove(tokens.manager, second).expect(204);
      expect(sent()).toEqual(['Foto dihapus\n\nOleh: memori-manager']);

      const elevenMinutesLater = Date.now() + 11 * 60_000;
      jest.spyOn(Date, 'now').mockReturnValue(elevenMinutesLater);
      await remove(tokens.manager, later).expect(204);
      expect(sent()).toHaveLength(2);
    });

    test('names the member chosen on the phone, and tells about each person apart', async () => {
      const [first, second] = [await upload(tokens.uploader), await upload(tokens.uploader)];
      await remove(tokens.manager, first).set('x-member-id', 'memori-member').expect(204);
      await remove(tokens.manager, second).set('x-member-id', 'memori-member-2').expect(204);

      expect(sent()).toEqual([
        'Foto dihapus\n\nOleh: Anggota Uji (memori-manager)',
        'Foto dihapus\n\nOleh: Anggota Dua (memori-manager)',
      ]);
    });

    test('is not sent when nothing was deleted', async () => {
      await remove(tokens.uploader, await upload(tokens.uploader)).expect(403);
      await remove(tokens.manager, randomUUID()).expect(404);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('a failing Telegram does not stop the photo from being deleted', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const id = await upload(tokens.uploader);

      await remove(tokens.manager, id).expect(204);

      expect(storedFiles.has(`photos/${id}.jpg`)).toBe(false);
    });
  });

  describe('the Telegram message about a face name', () => {
    const telegramBefore = { token: process.env.TELEGRAM_BOT_TOKEN, chat: process.env.TELEGRAM_CHAT_ID };
    let fetchMock: jest.SpiedFunction<typeof fetch>;
    let faceGroup: string;
    let otherGroup: string;
    const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).text as string);
    const name = (token: string, groupId: string, memberId: string | null) =>
      server().post(`/api/v1/memories/faces/${groupId}/name`).set(as(token)).send({ memberId });

    beforeEach(async () => {
      await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
      await admin.$executeRaw`DELETE FROM silsilah_memory.face_group`;
      const photo = await upload(tokens.uploader);
      await complete(tokens.uploader, photo).expect(204);
      faceGroup = (await addFace(photo)).groupId;
      otherGroup = (await addFace(photo)).groupId;
      process.env.TELEGRAM_BOT_TOKEN = '123456:test-token';
      process.env.TELEGRAM_CHAT_ID = '-1001234567890';
      // Set after the upload above, which sends its own message.
      fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await admin.$executeRaw`DELETE FROM silsilah_memory.photo`;
      await admin.$executeRaw`DELETE FROM silsilah_memory.face_group`;
      if (telegramBefore.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = telegramBefore.token;
      if (telegramBefore.chat === undefined) delete process.env.TELEGRAM_CHAT_ID;
      else process.env.TELEGRAM_CHAT_ID = telegramBefore.chat;
    });

    test('tells which member a face was named after, and by whom', async () => {
      await name(tokens.manager, faceGroup, 'memori-member').expect(200, { id: faceGroup });

      expect(sent()).toEqual(['Wajah diberi nama\n\nAnggota: Anggota Uji\nOleh: memori-manager']);
    });

    test('tells which name was removed', async () => {
      await name(tokens.manager, faceGroup, 'memori-member').expect(200);
      await name(tokens.manager, faceGroup, null).expect(200, { id: faceGroup });

      expect(sent()[1]).toBe('Nama wajah dihapus\n\nAnggota: Anggota Uji\nOleh: memori-manager');
    });

    test('names the member chosen on the phone, for a new and a removed name', async () => {
      await name(tokens.manager, faceGroup, 'memori-member').set('x-member-id', 'memori-member-2').expect(200);
      await name(tokens.manager, faceGroup, null).set('x-member-id', 'memori-member-2').expect(200);

      expect(sent()).toEqual([
        'Wajah diberi nama\n\nAnggota: Anggota Uji\nOleh: Anggota Dua (memori-manager)',
        'Nama wajah dihapus\n\nAnggota: Anggota Uji\nOleh: Anggota Dua (memori-manager)',
      ]);
    });

    test('mentions the earlier name when a face is named again', async () => {
      await name(tokens.manager, faceGroup, 'memori-member').expect(200);
      await name(tokens.manager, faceGroup, 'memori-member-2').expect(200);

      expect(sent()[1]).toBe('Wajah diberi nama\n\nAnggota: Anggota Dua\nSebelumnya: Anggota Uji\nOleh: memori-manager');
    });

    test('is not sent when nothing changed', async () => {
      await name(tokens.manager, faceGroup, 'memori-member').expect(200);
      await name(tokens.manager, faceGroup, 'memori-member').expect(200);
      await name(tokens.manager, otherGroup, null).expect(200);

      expect(sent()).toHaveLength(1);
    });

    test('is not sent for a request that is refused', async () => {
      await name(tokens.uploader, faceGroup, 'memori-member').expect(403);
      await name(tokens.manager, faceGroup, 'no-such-member').expect(404);
      await name(tokens.manager, randomUUID(), 'memori-member').expect(404);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('a failing Telegram does not stop the name from being saved', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));

      await name(tokens.manager, faceGroup, 'memori-member').expect(200);

      const { faces } = (await server().get('/api/v1/memories/faces').set(as(tokens.manager)).expect(200)).body;
      expect(faces[0].memberId).toBe('memori-member');
    });
  });

  test('keeps when a photo was taken, unless that date cannot be right', async () => {
    const takenAt = async (value?: string) => {
      const { body } = await server().post('/api/v1/memories/photos').set(as(tokens.uploader))
        .send({ ...newPhoto, takenAt: value }).expect(201);
      const [row] = await admin.$queryRaw<{ taken_at: Date | null }[]>`
        SELECT taken_at FROM silsilah_memory.photo WHERE id = ${body.id}::uuid`;
      return row.taken_at?.toISOString() ?? null;
    };

    expect(await takenAt('2025-04-03T10:00:00.000+0700')).toBe('2025-04-03T03:00:00.000Z');
    expect(await takenAt()).toBeNull();
    expect(await takenAt('1800-01-01T00:00:00.000Z')).toBeNull();
    expect(await takenAt('2999-01-01T00:00:00.000Z')).toBeNull();
    await server().post('/api/v1/memories/photos').set(as(tokens.uploader))
      .send({ ...newPhoto, takenAt: 'kemarin' }).expect(400);
  });

  test('lists the date a photo was taken, or null when it is unknown', async () => {
    const { body } = await server().post('/api/v1/memories/photos').set(as(tokens.uploader))
      .send({ ...newPhoto, takenAt: '2025-04-03T10:00:00.000+0700' }).expect(201);
    storedFiles.set(`photos/${body.id}.jpg`, newPhoto.size);
    storedFiles.set(`thumbnails/${body.id}.jpg`, newPhoto.thumbnailSize);
    await complete(tokens.uploader, body.id).expect(204);
    const undated = await upload(tokens.uploader);
    await complete(tokens.uploader, undated).expect(204);

    const { photos } = await list(tokens.uploader);
    const takenAt = (id: string) => photos.find((photo: { id: string }) => photo.id === id).takenAt;

    expect(takenAt(body.id)).toBe('2025-04-03T03:00:00.000Z');
    expect(takenAt(undated)).toBeNull();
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

  const addEvent = async (name: string, year: number, description: string | null = null) => {
    const [row] = await admin.$queryRaw<{ id: string }[]>`
      INSERT INTO silsilah_memory.event (name, year, description)
      VALUES (${name}, ${year}, ${description}) RETURNING id`;
    return row.id;
  };
  const setEvent = (token: string, photoIds: string[], eventId: string | null) =>
    server().post('/api/v1/memories/photos/event').set(as(token)).send({ photoIds, eventId });
  const uploaded = async () => {
    const id = await upload(tokens.uploader);
    await complete(tokens.uploader, id).expect(204);
    return id;
  };
  const eventOf = async (id: string) =>
    (await list(tokens.uploader)).photos.find((photo: { id: string }) => photo.id === id)?.eventId;

  test('lists events newest year first with their photo count and newest photo as cover', async () => {
    const older = await addEvent('Halal bihalal', 2024, 'Di rumah keluarga.');
    const newer = await addEvent('Acara keluarga', 2025);
    const empty = await addEvent('Reuni', 2025);
    const [first, second, removed] = [await uploaded(), await uploaded(), await uploaded()];
    const unfinished = await upload(tokens.uploader);
    await setEvent(tokens.manager, [first, second, removed], newer).expect(204);
    await server().delete(`/api/v1/memories/photos/${removed}`).set(as(tokens.manager)).expect(204);
    await admin.$executeRaw`UPDATE silsilah_memory.photo SET event_id = ${newer}::uuid WHERE id = ${unfinished}::uuid`;

    const { body } = await server().get('/api/v1/memories/events').set(as(tokens.uploader)).expect(200);
    const ours = body.events.filter((event: { id: string }) => [older, newer, empty].includes(event.id));

    expect(body.canManage).toBe(false);
    // Same year: by name. An unfinished or deleted photo is not counted.
    expect(ours.map((event: { id: string }) => event.id)).toEqual([newer, empty, older]);
    expect(ours[0]).toMatchObject({
      name: 'Acara keluarga', year: 2025, photoCount: 2,
      coverThumbnailUrl: `https://storage.example.test/thumbnails/${second}.jpg`,
    });
    expect(ours[1]).toMatchObject({ photoCount: 0, coverThumbnailUrl: null });
    // The description is free text, and null for an event without one.
    expect(ours[0].description).toBeNull();
    expect(ours[2].description).toBe('Di rumah keluarga.');
    await server().get('/api/v1/memories/events').expect(401);
  });

  test('only a managing account puts photos in an event, moves them, or takes them out', async () => {
    const [from, to] = [await addEvent('Dari', 2023), await addEvent('Ke', 2024)];
    const [one, two, other] = [await uploaded(), await uploaded(), await uploaded()];

    await setEvent(tokens.uploader, [one], from).expect(403);
    expect(await eventOf(one)).toBeNull();

    await setEvent(tokens.manager, [one, two], from).expect(204);
    expect((await list(tokens.uploader, `?eventId=${from}`)).photos.map((photo: { id: string }) => photo.id).sort())
      .toEqual([one, two].sort());

    // A photo is in one event only: putting it in another moves it.
    await setEvent(tokens.manager, [two], to).expect(204);
    expect(await eventOf(two)).toBe(to);
    expect((await list(tokens.uploader, `?eventId=${from}`)).photos.map((photo: { id: string }) => photo.id))
      .toEqual([one]);

    await setEvent(tokens.manager, [one, two], null).expect(204);
    expect(await eventOf(one)).toBeNull();
    expect((await list(tokens.uploader, `?eventId=${to}`)).photos).toHaveLength(0);
    expect(await eventOf(other)).toBeNull();
  });

  test('a change with an unknown photo, deleted photo or event changes nothing', async () => {
    const event = await addEvent('Tidak berubah', 2022);
    const [kept, deleted] = [await uploaded(), await uploaded()];
    await server().delete(`/api/v1/memories/photos/${deleted}`).set(as(tokens.manager)).expect(204);
    const unfinished = await upload(tokens.uploader);

    for (const ids of [[kept, randomUUID()], [kept, deleted], [kept, unfinished]]) {
      await setEvent(tokens.manager, ids, event).expect(404);
    }
    await setEvent(tokens.manager, [kept], randomUUID()).expect(404);
    expect(await eventOf(kept)).toBeNull();
  });

  test('rejects a change without photos, with too many, with repeats or without an event field', async () => {
    const photo = await uploaded();
    const event = await addEvent('Salah isi', 2021);
    const many = Array.from({ length: 101 }, () => randomUUID());
    const bodies = [
      { photoIds: [], eventId: event },
      { photoIds: many, eventId: event },
      { photoIds: [photo, photo], eventId: event },
      { photoIds: ['bukan-uuid'], eventId: event },
      { photoIds: [photo], eventId: 'bukan-uuid' },
      { photoIds: [photo] },
    ];
    for (const body of bodies) {
      await server().post('/api/v1/memories/photos/event').set(as(tokens.manager)).send(body).expect(400);
    }
    await server().get('/api/v1/memories/photos?eventId=bukan-uuid').set(as(tokens.uploader)).expect(400);
    expect(await eventOf(photo)).toBeNull();
  });

  test('an event description is either missing or between 1 and 2000 characters', async () => {
    await expect(addEvent('Kosong', 2019, '')).rejects.toThrow();
    await expect(addEvent('Terlalu panjang', 2019, 'a'.repeat(2001))).rejects.toThrow();
    await addEvent('Pas', 2019, 'a'.repeat(2000));
  });

  test('deleting an event only takes its photos out of it', async () => {
    const event = await addEvent('Dihapus', 2020);
    const photo = await uploaded();
    await setEvent(tokens.manager, [photo], event).expect(204);
    await admin.$executeRaw`DELETE FROM silsilah_memory.event WHERE id = ${event}::uuid`;

    expect(await eventOf(photo)).toBeNull();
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

    // A guest learns how many photos there are, and nothing else.
    const count = (memberId: string) =>
      server().get(`/api/v1/memories/members/${memberId}/photo-count`).expect(200);
    expect((await count(member.id)).body).toEqual({ photoCount: 2 });
    expect((await count('no-such-member')).body).toEqual({ photoCount: 0 });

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
      // Events are added by an admin; the app only fills them with photos.
      await expect(runtime.$executeRaw`INSERT INTO silsilah_memory.event (name, year) VALUES ('Baru', 2026)`)
        .rejects.toThrow('permission denied');
      await expect(runtime.$executeRaw`UPDATE silsilah_memory.event SET name = 'Lain'`)
        .rejects.toThrow('permission denied');
    } finally {
      await runtime.$disconnect();
    }
  });
});
