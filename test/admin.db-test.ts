import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import type { FamilyGraph } from '@silsilah/family';
import request from 'supertest';
import { persistImport } from '../scripts/persist-import';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

const datasetId = 'admin-test';
const adminKey = 'k'.repeat(64);
const id = (key: string) => `${datasetId}-person-${key}`;
const anchor = id('f1-anchor');
const spouse = id('f1-partner');
const firstChild = id('f1-c-label-A');
const secondChild = id('f1-c-label-B');
const union = `${datasetId}-union-f1`;

const source = {
  title: 'Admin', notes: '', root_couple: { husband: 'Kakek Uji', wife: 'Nenek Uji' },
  families: [{
    id: 1, parents: { name: 'Raka Uji', gender: 'male', spouse: 'Sinta Uji' },
    children: [{ name: 'Arka Uji', label: 'A' }, { name: 'Alya Uji', label: 'B' }],
  }],
};

describe('Admin routes', () => {
  let admin: PrismaClient;
  let app: INestApplication;
  const environmentBefore = { ...process.env };

  const server = () => request(app.getHttpServer());
  const withKey = (test: request.Test) => test.set('x-admin-key', adminKey);
  const change = (personId: string, body: object) =>
    withKey(server().patch(`/api/v1/admin/people/${personId}`)).send(body);
  const family = async (): Promise<FamilyGraph> =>
    (await withKey(server().get('/api/v1/admin/family')).expect(200)).body.graph;
  const nameOf = async (personId: string) =>
    (await family()).people.find(person => person.id === personId)?.name;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    process.env.DATASET_ID = datasetId;
    process.env.API_READ_TOKEN = 'f'.repeat(64);
    process.env.ADMIN_KEY = adminKey;
    process.env.ADMIN_DATABASE_URL = process.env.DIRECT_URL;
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    await persistImport(admin, normalizeSource(source, datasetId));

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    const where = { datasetId };
    await admin.childLink.deleteMany({ where });
    await admin.unionPartner.deleteMany({ where });
    await admin.familyUnion.deleteMany({ where });
    await admin.branch.deleteMany({ where });
    await admin.person.deleteMany({ where });
    await admin.dataset.deleteMany({ where: { id: datasetId } });
    await app?.close();
    await admin.$disconnect();
    process.env = environmentBefore;
  });

  test('need the admin key, not the family key', async () => {
    await server().get('/api/v1/admin/family').expect(401);
    await server().get('/api/v1/admin/family').set('x-family-key', 'f'.repeat(64)).expect(401);
    await server().get('/api/v1/admin/family').set('x-admin-key', 'x'.repeat(64)).expect(401);
    await withKey(server().get('/api/v1/admin/family')).expect(200);
  });

  test('change the name, city and phone of a member', async () => {
    await change(anchor, {
      name: ' Raka Baru ', domicileCity: 'Kudus', phoneNumber: '0800-0000-0001', phoneShared: true,
    }).expect(204);

    expect(await nameOf(anchor)).toBe('Raka Baru');
    const contact = await withKey(server().get(`/api/v1/admin/people/${anchor}/contact`)).expect(200);
    expect(contact.body).toEqual({ phoneNumber: '0800-0000-0001', phoneShared: true });

    await change(anchor, { phoneNumber: '' }).expect(204);
    expect(await admin.personPrivateContact.findUnique({ where: { personId: anchor } })).toBeNull();
    await change(anchor, { phoneShared: true }).expect(422);
    await change(anchor, { name: null }).expect(400);
  });

  test('move the last update date of the family with every change, not with a refused one', async () => {
    const updatedAt = async () => (await family()).dataset.importedAt!;
    const before = await updatedAt();

    await change(anchor, { phoneShared: true }).expect(422);
    expect(await updatedAt()).toBe(before);

    await change(anchor, { domicileCity: 'Demak' }).expect(204);
    expect(Date.parse(await updatedAt())).toBeGreaterThan(Date.parse(before));
  });

  test('mark a member as deceased, with a Hijri date, and take it back', async () => {
    const deathDates = () => admin.$queryRaw`
      SELECT day, month, year FROM silsilah_haul.death_date WHERE person_id = ${spouse}`;

    await change(spouse, { deathDate: { day: 7, month: 8, year: 1440 } }).expect(422);
    await change(spouse, { deceased: true, deathDate: { day: 7, month: 8, year: null } }).expect(204);
    expect(await nameOf(spouse)).toBe('Sinta Uji (W)');
    expect(await deathDates()).toEqual([{ day: 7, month: 8, year: null }]);

    await change(spouse, { name: 'Sinta Lestari' }).expect(204);
    expect(await nameOf(spouse)).toBe('Sinta Lestari (W)');

    await change(spouse, { deceased: false }).expect(204);
    expect(await nameOf(spouse)).toBe('Sinta Lestari');
    expect(await deathDates()).toEqual([]);
  });

  test('add a child to a couple and reorder the children', async () => {
    const newChild = { name: 'Anya Uji', gender: 'female' };
    const addChild = (body: object) =>
      withKey(server().post(`/api/v1/admin/people/${anchor}/children`)).send(body);

    await addChild(newChild).expect(422);
    const added = (await addChild({ ...newChild, unionId: union }).expect(201)).body.id;

    const person = (await family()).people.find(item => item.id === added);
    expect(person).toMatchObject({ generation: 3, sourceLabel: 'C', gender: 'female' });

    const order = (childIds: string[]) =>
      withKey(server().put(`/api/v1/admin/unions/${union}/child-order`)).send({ childIds });
    await order([added, secondChild]).expect(422);
    await order([added, secondChild, firstChild]).expect(204);

    const graph = await family();
    const links = graph.childLinks.filter(link => link.unionId === union);
    expect(links.map(link => link.childId)).toEqual([added, secondChild, firstChild]);
    expect(graph.people.find(item => item.id === firstChild)?.sourceLabel).toBe('C');
  });

  test('add a spouse and a child to an unmarried member, then remove them from the bottom up', async () => {
    const partner = (await withKey(server().post(`/api/v1/admin/people/${firstChild}/partners`))
      .send({ name: 'Menantu Uji', gender: 'female' }).expect(201)).body.id;
    const ownUnion = (await family()).unions.find(item => item.partnerIds.includes(firstChild))!;
    const grandchild = (await withKey(server().post(`/api/v1/admin/people/${firstChild}/children`))
      .send({ name: 'Cucu Uji', gender: 'male', unionId: ownUnion.id }).expect(201)).body.id;
    const remove = (personId: string) => withKey(server().delete(`/api/v1/admin/people/${personId}`));

    await remove(anchor).expect(422);
    await remove(firstChild).expect(422);
    await remove(partner).expect(422);
    await remove(grandchild).expect(204);
    await remove(firstChild).expect(422);
    await remove(partner).expect(204);
    await remove(firstChild).expect(204);

    const graph = await family();
    expect(graph.people.map(item => item.id)).not.toContain(firstChild);
    expect(graph.unions.map(item => item.id)).not.toContain(ownUnion.id);
    expect((await admin.person.findUnique({ where: { id: firstChild } }))?.active).toBe(false);
  });

  test('list the feedback of the family and change its status', async () => {
    const [{ id: correctionId }] = await admin.$queryRaw<{ id: string }[]>`
      INSERT INTO silsilah_feedback.correction (person_id, person_name, topic, message, sender_name)
      VALUES (${anchor}, 'Raka Uji', 'domisili', 'Pindah.', 'Arka') RETURNING id`;

    await withKey(server().patch(`/api/v1/admin/feedback/corrections/${correctionId}`))
      .send({ status: 'selesai' }).expect(204);
    const feedback = (await withKey(server().get('/api/v1/admin/feedback')).expect(200)).body;

    expect(feedback.corrections).toContainEqual(expect.objectContaining({ id: correctionId, status: 'selesai' }));
    await withKey(server().patch('/api/v1/admin/feedback/new-members/00000000-0000-0000-0000-000000000000'))
      .send({ status: 'ditolak' }).expect(404);
    await admin.$executeRaw`DELETE FROM silsilah_feedback.correction WHERE id = ${correctionId}::uuid`;
  });

  test('add and change an event', async () => {
    const added = (await withKey(server().post('/api/v1/admin/events'))
      .send({ name: 'Acara Admin', year: 2027 }).expect(201)).body;
    await withKey(server().patch(`/api/v1/admin/events/${added.id}`))
      .send({ name: 'Acara Admin', year: 2028 }).expect(204);

    const { events } = (await withKey(server().get('/api/v1/admin/events')).expect(200)).body;
    expect(events).toContainEqual({ id: added.id, name: 'Acara Admin', year: 2028, photoCount: 0 });
    await admin.$executeRaw`DELETE FROM silsilah_memory.event WHERE id = ${added.id}::uuid`;
  });
});
