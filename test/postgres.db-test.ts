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
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

const source = JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'));
function data(input = source) {
  const normalized = normalizeSource(input);
  normalized.graph.dataset.checksum = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return normalized;
}
describe('Real PostgreSQL import + read-only Prisma + Nest HTTP', () => {
  let admin: PrismaClient;
  let app: INestApplication;
  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    await persistImport(admin, data());
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });
  afterAll(async () => { await app?.close(); await admin?.$disconnect(); });
  test('migration and import persist 246 distinct people', async () => {
    expect(await admin.person.count({ where: { active: true } })).toBe(246);
    const { body } = await request(app.getHttpServer()).get('/api/v1/family').expect(200);
    expect(body.generationCounts).toEqual({ 1: 2, 2: 9, 3: 56, 4: 124 });
  });
  test('identical import is a no-op; force re-import is also duplicate-safe', async () => {
    expect((await persistImport(admin, data())).status).toBe('unchanged');
    expect((await persistImport(admin, data(), true)).status).toBe('imported');
    expect(await admin.person.count()).toBe(246);
  });
  test('re-import never changes the domisili of people that already exist, whatever the source says', async () => {
    const [first, second, third] = data().graph.people;
    const ids = [first.id, second.id, third.id];
    await admin.person.update({ where: { id: first.id }, data: { domicileCity: 'Kota Bandung' } });
    await admin.person.update({ where: { id: second.id }, data: { domicileCity: null } });
    await admin.person.update({ where: { id: third.id }, data: { domicileCity: 'Kota Malang' } });
    try {
      const fresh = data();
      for (const person of fresh.graph.people) {
        if (person.id === first.id) person.domicileCity = 'Kota Surabaya';
        if (person.id === third.id) delete person.domicileCity;
        if (person.id === second.id) person.domicileCity = 'Kota Semarang';
      }
      await persistImport(admin, fresh, true);
      const rows = await admin.person.findMany({
        where: { id: { in: ids } }, select: { id: true, domicileCity: true },
      });
      const cities = new Map(rows.map(row => [row.id, row.domicileCity]));
      expect(ids.map(id => cities.get(id))).toEqual(['Kota Bandung', null, 'Kota Malang']);
    } finally {
      await persistImport(admin, data(), true);
    }
  });
  test('a person created by an import starts without a city, even when the source has one', async () => {
    const [first] = data().graph.people;
    const fresh = data();
    const added = { ...fresh.graph.people.find(p => p.id === first.id)!, id: 'asrori-person-baru-uji', domicileCity: 'Kota Kediri' };
    fresh.graph.people.push(added);
    fresh.provenance[added.id] = fresh.provenance[first.id];
    try {
      await persistImport(admin, fresh, true);
      const row = await admin.person.findUnique({
        where: { id: added.id }, select: { domicileCity: true },
      });
      expect(row).toEqual({ domicileCity: null });
    } finally {
      await persistImport(admin, data(), true);
      await admin.person.deleteMany({ where: { id: added.id } });
    }
  });
  test('GET /cities sends the cities of active members only, with the read-only role', async () => {
    const [first, second, third] = data().graph.people;
    await admin.person.update({ where: { id: first.id }, data: { domicileCity: 'Jepara' } });
    await admin.person.update({ where: { id: second.id }, data: { domicileCity: '  ' } });
    await admin.person.update({ where: { id: third.id }, data: { domicileCity: 'Kudus', active: false } });
    try {
      const { body } = await request(app.getHttpServer()).get('/api/v1/cities').expect(200);
      expect(body).toEqual([{ personId: first.id, city: 'Jepara' }]);
    } finally {
      await admin.person.updateMany({ where: { id: { in: [first.id, second.id, third.id] } }, data: { domicileCity: null, active: true } });
    }
  });
  test('API searches two Zaenuris without merging and focuses Inafah correctly', async () => {
    const search = await request(app.getHttpServer()).get('/api/v1/members?q=Zaenuri').expect(200);
    expect(search.body.total).toBe(2);
    const inafah = data().graph.people.find(p => p.name === 'Inafah')!;
    const result = await request(app.getHttpServer()).get(`/api/v1/tree/${inafah.id}`).expect(200);
    expect(result.body.children.map((p: { name: string }) => p.name)).toEqual(['Farida Khasna', 'Farid Tanwir']);
    expect(result.body.partners[0].branchId).toBe('asrori-branch-2');
    expect(result.body.descendantCounts).toEqual({ 1: 2 });
  });
  test('focus API exposes relative generations and separate source spouse groups', async () => {
    const root = await request(app.getHttpServer()).get('/api/v1/tree/asrori-person-root-husband').expect(200);
    expect(root.body.descendantCounts).toEqual({ 1: 9, 2: 56, 3: 124 });
    expect(root.body.descendantCount).toBe(189);
    const muhith = await request(app.getHttpServer()).get('/api/v1/tree/asrori-person-f4-anchor').expect(200);
    expect(muhith.body.groups.map((g: { children: unknown[] }) => g.children.length)).toEqual([7, 2]);
    expect(muhith.body.groups[0].partners.map((p: { name: string }) => p.name))
      .toEqual(['Abdul Muhith (Alm)', 'Chulailah (Almh)']);
    expect(muhith.body.groups[1].partners.map((p: { name: string }) => p.name))
      .toEqual(['Abdul Muhith (Alm)', "Munti'ah"]);
    const muhajir = data().graph.people.find(p => p.name === 'Muhajir')!;
    const unknown = await request(app.getHttpServer()).get(`/api/v1/tree/${muhajir.id}`).expect(200);
    expect(unknown.body.groups.map((g: { children: unknown[] }) => g.children.length)).toEqual([0, 0, 4]);
    expect(unknown.body.groups[2].partners).toHaveLength(1);
  });
  test('runtime credentials cannot write genealogy or change which accounts are enabled', async () => {
    const runtime = new PrismaClient();
    try {
      await expect(runtime.$executeRawUnsafe('UPDATE "Person" SET name = name WHERE false')).rejects.toThrow();
      await expect(runtime.$executeRaw`UPDATE silsilah_auth.contact_account SET enabled = true WHERE false`).rejects.toThrow();
    } finally { await runtime.$disconnect(); }
  });
  test('member phone respects opt-in changes without leaking into tree or member payloads', async () => {
    const personId = data().graph.people.find(p => p.role === 'MEMBER')!.id;
    const phoneNumber = '+12025550142';
    const path = `/api/v1/members/${encodeURIComponent(personId)}`;
    const token = 'a'.repeat(64);
    const bearer = `Bearer ${token}`;
    const userId = '00000000-0000-4000-8000-000000000001';
    await admin.$executeRaw`INSERT INTO silsilah_auth.contact_account (username, user_id, email)
      VALUES ('keluarga-1', ${userId}::uuid, 'family@example.com')`;
    await admin.$executeRaw`INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
      VALUES (${createHash('sha256').update(token).digest('hex')}, ${userId}::uuid, now() + interval '1 day')`;
    const getPhone = () => request(app.getHttpServer()).get(`${path}/phone`).set('Authorization', bearer);
    await admin.personPrivateContact.create({ data: { personId, phoneNumber } });
    await getPhone().expect('Cache-Control', 'private, no-store').expect(200, { phoneNumber: null });
    await admin.personPrivateContact.update({ where: { personId }, data: { phoneShared: true } });
    await getPhone().expect(200, { phoneNumber });
    for (const endpoint of [path, '/api/v1/tree', '/api/v1/members']) {
      const response = await request(app.getHttpServer()).get(endpoint).expect(200);
      expect(response.text).not.toContain('phoneNumber');
      expect(response.text).not.toContain(phoneNumber);
    }
    const runtime = new PrismaClient();
    try {
      await expect(runtime.personPrivateContact.findMany()).rejects.toThrow();
    } finally {
      await runtime.$disconnect();
    }
    await admin.person.update({ where: { id: personId }, data: { active: false } });
    await getPhone().expect(200, { phoneNumber: null });
    await admin.person.update({ where: { id: personId }, data: { active: true } });
    await admin.personPrivateContact.update({ where: { personId }, data: { phoneShared: false } });
    await getPhone().expect(200, { phoneNumber: null });
    await admin.$executeRaw`UPDATE silsilah_auth.contact_account SET enabled = false WHERE user_id = ${userId}::uuid`;
    await getPhone().expect(401);
    await admin.$executeRaw`UPDATE silsilah_auth.contact_account SET enabled = true WHERE user_id = ${userId}::uuid`;
    await admin.$executeRaw`UPDATE silsilah_auth.contact_session SET expires_at = now() - interval '1 minute' WHERE user_id = ${userId}::uuid`;
    await getPhone().expect(401);
    await request(app.getHttpServer()).post('/api/v1/auth/session').set('Authorization', bearer).expect(401);
  });
  test('issues a hashed, sliding session for a provisioned Supabase identity and revokes it on logout', async () => {
    const userId = '00000000-0000-4000-8000-000000000002';
    await admin.$executeRaw`INSERT INTO silsilah_auth.contact_account (username, user_id, email)
      VALUES ('keluarga-2', ${userId}::uuid, 'family-two@example.com')`;
    jest.replaceProperty(process, 'env', { ...process.env,
      CONTACT_SUPABASE_URL: 'https://auth.example.com', CONTACT_SUPABASE_PUBLISHABLE_KEY: 'test-publishable-key',
    });
    const upstream = jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ user: { id: userId }, access_token: 'not-returned-by-api' }));
    try {
      const login = (username: string) => request(app.getHttpServer()).post('/api/v1/auth/login')
        .send({ username, password: 'example-password' });
      await login('unknown-user').expect(401);
      expect(upstream).not.toHaveBeenCalled();
      await login('keluarga-2').expect(401);
      const { body } = await login(' KELUARGA-2 ').expect('Cache-Control', 'private, no-store').expect(200);
      expect(body).toEqual({
        token: expect.stringMatching(/^[0-9a-f]{64}$/), expiresAt: expect.any(String), username: 'keluarga-2',
      });
      const [row] = await admin.$queryRaw<{ token_hash: string }[]>`SELECT token_hash FROM silsilah_auth.contact_session WHERE user_id = ${userId}::uuid`;
      expect(row.token_hash).toBe(createHash('sha256').update(body.token).digest('hex'));
      const bearer = `Bearer ${body.token}`;
      await admin.$executeRaw`UPDATE silsilah_auth.contact_session SET expires_at = now() + interval '1 day' WHERE user_id = ${userId}::uuid`;
      const before = await request(app.getHttpServer()).get('/api/v1/auth/session').set('Authorization', bearer).expect(200);
      const refreshed = await request(app.getHttpServer()).post('/api/v1/auth/session').set('Authorization', bearer).expect(200);
      expect(Date.parse(refreshed.body.expiresAt) - Date.parse(before.body.expiresAt)).toBeGreaterThan(28 * 86400_000);
      expect([before.body.username, refreshed.body.username]).toEqual(['keluarga-2', 'keluarga-2']);
      await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', bearer).expect(204);
      await request(app.getHttpServer()).get('/api/v1/auth/session').set('Authorization', bearer).expect(401);
    } finally {
      jest.restoreAllMocks();
    }
  });
  test('a corrected source preserves identity, archives removed rows, and retains manual additions', async () => {
    const inafah = data().graph.people.find(p => p.name === 'Inafah')!;
    const missing = data().graph.people.find(p => p.name === 'Farid Tanwir')!;
    await admin.person.create({ data: {
      id: 'manual-person', datasetId: 'asrori', name: 'Manual record', searchName: 'manual record',
      generation: 5, role: 'MEMBER', sourcePath: '/manual', source: {}, annotations: [],
    } });
    const changed = structuredClone(source);
    changed.families[1].children[1].name = 'Inafah (koreksi sumber)';
    changed.families[1].children[1].children.pop();
    await persistImport(admin, data(changed));
    expect((await admin.person.findUniqueOrThrow({ where: { id: inafah.id } })).name).toBe('Inafah (koreksi sumber)');
    expect((await admin.person.findUniqueOrThrow({ where: { id: missing.id } })).active).toBe(false);
    expect((await admin.person.findUniqueOrThrow({ where: { id: 'manual-person' } })).active).toBe(true);
    await persistImport(admin, data());
    expect(await admin.person.count({ where: { active: true } })).toBe(247);
  });
});
