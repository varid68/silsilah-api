import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import { persistImport } from '../scripts/persist-import';
import { parseCsv } from '../scripts/death-dates';
import { buildMemberContactList, readMemberContacts, saveMemberContacts } from '../scripts/member-contacts';

const source = JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'));

describe('The member list to fill in the city and the phone number', () => {
  let admin: PrismaClient;
  let people: Array<{ id: string; name: string }>;

  const list = async () => {
    const { csv, count } = await buildMemberContactList(admin, 'asrori', [3, 4]);
    const [header, ...rows] = parseCsv(csv).filter(row => row.length > 1);
    expect(rows).toHaveLength(count);
    return { header, rows, byId: new Map(rows.map(row => [row[0], row])) };
  };
  const stored = (id: string) => admin.personPrivateContact.findUnique({ where: { personId: id } });
  const sharedView = (id: string) => admin.$queryRaw<Array<{ phoneNumber: string }>>`
    SELECT "phoneNumber" FROM "SharedPersonPhone" WHERE "personId" = ${id}`;

  beforeAll(async () => {
    if (process.env.ALLOW_TEST_DB !== 'true' || !process.env.DIRECT_URL?.includes('/silsilah_test_')) {
      throw new Error('Run npm run test:integration; do not point tests at a real family database.');
    }
    admin = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
    const normalized = normalizeSource(source);
    normalized.graph.dataset.checksum = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    await persistImport(admin, normalized);
    people = await admin.person.findMany({ where: { active: true }, select: { id: true, name: true } });
  });

  afterAll(async () => {
    if (admin) {
      await admin.personPrivateContact.deleteMany();
      await admin.person.updateMany({ data: { domicileCity: null } });
    }
    await admin?.$disconnect();
  });

  test('lists living members of generation 3 and 4 only, with the columns to fill in', async () => {
    const { header, rows, byId } = await list();
    const deceased = await admin.person.findMany({
      where: { active: true, annotations: { has: 'W' } }, select: { id: true },
    });

    expect(header).toEqual(['person_id', 'nama', 'cabang', 'generasi', 'keterangan', 'kota', 'no_hp', 'bagikan_hp']);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map(row => row[3]))).toEqual(new Set(['3', '4']));
    expect(deceased.filter(person => byId.has(person.id))).toEqual([]);
    expect(rows.every(row => row[5] === '' && row[6] === '' && row[7] === '')).toBe(true);
    expect(rows.some(row => row[4].startsWith('Pasangan dari '))).toBe(true);
  });

  test('a filled-in list is saved, and what it leaves empty stays as it is', async () => {
    const { byId } = await list();
    const [first, second] = [...byId.keys()];
    const csv = [
      'person_id,kota,no_hp,bagikan_hp',
      `${first},Jepara,081234567890,ya`,
      `${second},Semarang,,`,
    ].join('\n');
    const { rows, errors } = readMemberContacts(csv, people);
    expect(errors).toEqual([]);

    await saveMemberContacts(admin, rows);

    expect((await admin.person.findUniqueOrThrow({ where: { id: first } })).domicileCity).toBe('Jepara');
    expect(await stored(first)).toMatchObject({ phoneNumber: '081234567890', phoneShared: true });
    expect(await sharedView(first)).toEqual([{ phoneNumber: '081234567890' }]);
    expect((await admin.person.findUniqueOrThrow({ where: { id: second } })).domicileCity).toBe('Semarang');
    expect(await stored(second)).toBeNull();

    await saveMemberContacts(admin, readMemberContacts(`person_id,kota,no_hp,bagikan_hp\n${first},,,`, people).rows);
    expect((await admin.person.findUniqueOrThrow({ where: { id: first } })).domicileCity).toBe('Jepara');
    expect(await stored(first)).toMatchObject({ phoneNumber: '081234567890', phoneShared: true });
  });

  test('a number that is not shared is stored but stays out of the view the API reads', async () => {
    const { byId } = await list();
    const id = [...byId.keys()][2];
    const { rows } = readMemberContacts(`person_id,kota,no_hp,bagikan_hp\n${id},,0812-0000-1111,tidak`, people);

    await saveMemberContacts(admin, rows);

    expect(await stored(id)).toMatchObject({ phoneNumber: '0812-0000-1111', phoneShared: false });
    expect(await sharedView(id)).toEqual([]);
  });

  test('the list holds what is stored, so it can be imported again without changes', async () => {
    const { byId } = await list();
    const [first, , third] = [...byId.keys()];

    expect(byId.get(first)!.slice(5)).toEqual(['Jepara', '081234567890', 'ya']);
    expect(byId.get(third)!.slice(5)).toEqual(['', '0812-0000-1111', 'tidak']);
    const again = readMemberContacts(
      ['person_id,kota,no_hp,bagikan_hp', ...[...byId.values()].map(row => `${row[0]},${row[5]},${row[6]},${row[7]}`)].join('\n'),
      people,
    );
    expect(again.errors).toEqual([]);
    expect(again.rows.map(row => row.personId).sort()).toEqual([first, third, [...byId.keys()][1]].sort());
  });
});
