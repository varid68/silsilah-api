import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Person, Prisma } from '@prisma/client';
import { normalizeSearch } from '@silsilah/family';
import { randomUUID } from 'node:crypto';
import { displayName } from '../tree-pdf-layout';
import { NewChildDto, NewPersonDto, PersonChangeDto } from './admin-family.dto';
import { AdminPrismaService } from './admin-prisma.service';

type Transaction = Prisma.TransactionClient;

const datasetId = () => process.env.DATASET_ID ?? 'asrori';
const newId = (kind: string) => `${datasetId()}-${kind}-${randomUUID()}`;
const personNotFound = () => new NotFoundException('Anggota tidak ditemukan.');
const refused = (message: string) => new UnprocessableEntityException(message);

/** The name, with the fields that are read from it. "(W)" marks a deceased member. */
function nameFields(name: string, deceased: boolean) {
  const plain = displayName(name);
  if (!plain) {
    throw refused('Nama tidak boleh kosong.');
  }
  const marked = deceased ? `${plain} (W)` : plain;

  return {
    name: marked,
    searchName: normalizeSearch(marked),
    annotations: [...marked.matchAll(/\(([^)]+)\)/g)].map(match => match[1]),
  };
}

const isDeceased = (person: Person) => /\(W\)/i.test(person.name);

/** A, B, C … is the birth order the app reads to tell an older sibling from a younger one. */
const birthLetter = (position: number) => String.fromCharCode('A'.charCodeAt(0) + position);

/** Changes to the family. Each one is a single transaction, made through `change`. */
@Injectable()
export class AdminFamilyService {
  constructor(private readonly db: AdminPrismaService) {}

  async contact(personId: string) {
    await this.activePerson(this.db, personId);
    const contact = await this.db.personPrivateContact.findUnique({ where: { personId } });

    return {
      phoneNumber: contact?.phoneNumber ?? '',
      phoneShared: contact?.phoneShared ?? false,
    };
  }

  async changePerson(personId: string, change: PersonChangeDto) {
    await this.change(async db => {
      const person = await this.activePerson(db, personId);
      const deceased = change.deceased ?? isDeceased(person);
      const data: Prisma.PersonUpdateInput = {};

      if (change.name !== undefined || change.deceased !== undefined) {
        Object.assign(data, nameFields(change.name ?? person.name, deceased));
      }
      if (change.gender !== undefined) {
        data.gender = change.gender;
      }
      if (change.domicileCity !== undefined) {
        data.domicileCity = change.domicileCity || null;
        data.domicileAdminOverride = true;
      }
      await db.person.update({ where: { id: personId }, data });
      await this.changeContact(db, personId, change);
      await this.changeDeathDate(db, personId, deceased, change);
    });
  }

  async addPartner(personId: string, partner: NewPersonDto) {
    return this.change(async db => {
      const person = await this.activePerson(db, personId);
      if (person.role === 'PARTNER') {
        throw refused('Tambahkan pasangan dari anggota keturunan, bukan dari pasangannya.');
      }
      const added = await this.createPerson(db, partner, 'PARTNER', person.generation, person.branchId);
      const unions = await this.unionsOf(db, personId);
      // A union that waits for a spouse takes this one. A union with a note is a group of
      // children whose other parent is unknown, so it is left as it is.
      const waiting = unions.find(union => union.partners.length === 1 && !union.note);
      const unionId = waiting?.id ?? await this.createUnion(db, personId);

      await db.unionPartner.create({
        data: { unionId, personId: added.id, datasetId: datasetId(), position: 1 },
      });

      return { id: added.id };
    });
  }

  async addChild(parentId: string, child: NewChildDto) {
    return this.change(async db => {
      const parent = await this.activePerson(db, parentId);
      const unionId = await this.unionForChild(db, parent, child.unionId);
      const dataset = await db.dataset.findUniqueOrThrow({ where: { id: datasetId() } });
      if (unionId === dataset.rootUnionId) {
        throw refused('Anak pasangan pendiri membentuk cabang baru dan belum bisa ditambah dari sini.');
      }
      const partners = await db.unionPartner.findMany({
        where: { unionId, active: true, person: { active: true } },
        include: { person: true },
      });
      const bloodParent = partners.find(partner => partner.person.role !== 'PARTNER')?.person ?? parent;
      const added = await this.createPerson(
        db, child, 'MEMBER', bloodParent.generation + 1, bloodParent.branchId,
      );
      const siblings = await db.childLink.findMany({
        where: { unionId, active: true },
        include: { child: true },
        orderBy: { position: 'asc' },
      });
      const lastPosition = siblings.at(-1)?.position ?? -1;
      // A letter is only given when every sibling has one, or the order would be wrong.
      if (siblings.every(sibling => /^[A-Z]$/.test(sibling.child.sourceLabel ?? ''))) {
        const letters = siblings.map(sibling => sibling.child.sourceLabel!.charCodeAt(0));
        const next = Math.max('A'.charCodeAt(0) - 1, ...letters) + 1;
        if (next <= 'Z'.charCodeAt(0)) {
          await db.person.update({ where: { id: added.id }, data: { sourceLabel: String.fromCharCode(next) } });
        }
      }
      await db.childLink.create({
        data: {
          id: `${unionId}-child-${added.id}`, datasetId: datasetId(), unionId, childId: added.id,
          position: lastPosition + 1, kind: 'SOURCE_GROUP',
        },
      });

      return { id: added.id };
    });
  }

  async orderChildren(unionId: string, childIds: string[]) {
    await this.change(async db => {
      const links = await db.childLink.findMany({
        where: { unionId, datasetId: datasetId(), active: true },
      });
      if (links.some(link => link.kind === 'SOURCE_BRANCH')) {
        throw refused('Urutan anak pasangan pendiri menentukan urutan cabang dan tidak bisa diubah dari sini.');
      }
      const current = new Set(links.map(link => link.childId));
      if (childIds.length !== current.size || !childIds.every(childId => current.has(childId))) {
        throw refused('Daftar anak sudah berubah. Muat ulang lalu coba lagi.');
      }
      if (childIds.length > 26) {
        throw refused('Paling banyak 26 anak bisa diurutkan.');
      }
      for (const [position, childId] of childIds.entries()) {
        await db.childLink.update({ where: { unionId_childId: { unionId, childId } }, data: { position } });
        await db.person.update({ where: { id: childId }, data: { sourceLabel: birthLetter(position) } });
      }
    });
  }

  /** Nothing is deleted: the rows are switched off, as the importer does. */
  async removePerson(personId: string) {
    await this.change(async db => {
      const person = await this.activePerson(db, personId);
      if (person.role === 'FOUNDER' || person.role === 'ANCHOR') {
        throw refused('Pendiri dan kepala cabang tidak bisa dihapus.');
      }
      const unions = await this.unionsOf(db, personId);
      const unionIds = unions.map(union => union.id);
      const children = await db.childLink.count({
        where: { unionId: { in: unionIds }, active: true, child: { active: true } },
      });
      if (children > 0) {
        throw refused('Masih punya anak di silsilah. Hapus keturunannya dulu.');
      }
      const married = unions.some(union => union.partners.length > 1);
      if (person.role === 'MEMBER' && married) {
        throw refused('Masih punya pasangan. Hapus pasangannya dulu.');
      }
      await db.person.update({ where: { id: personId }, data: { active: false } });
      await db.unionPartner.updateMany({ where: { personId }, data: { active: false } });
      await db.childLink.updateMany({ where: { childId: personId }, data: { active: false } });
      // A union with nobody left in it would make the family graph invalid.
      const empty = unions.filter(union => union.partners.length === 1).map(union => union.id);
      await db.familyUnion.updateMany({ where: { id: { in: empty } }, data: { active: false } });
    });
  }

  /** A change and, with it, the date the family app shows as the last update. */
  private change<T>(work: (db: Transaction) => Promise<T>) {
    return this.db.$transaction(async db => {
      const result = await work(db);
      await db.dataset.update({ where: { id: datasetId() }, data: { importedAt: new Date() } });

      return result;
    });
  }

  private async activePerson(db: Transaction, personId: string) {
    const person = await db.person.findFirst({
      where: { id: personId, datasetId: datasetId(), active: true },
    });
    if (!person) {
      throw personNotFound();
    }

    return person;
  }

  /** The active unions of a person, each with its active partners. */
  private unionsOf(db: Transaction, personId: string) {
    return db.familyUnion.findMany({
      where: {
        datasetId: datasetId(), active: true,
        partners: { some: { personId, active: true } },
      },
      include: { partners: { where: { active: true, person: { active: true } } } },
      orderBy: { position: 'asc' },
    });
  }

  private async unionForChild(db: Transaction, parent: Person, chosenId?: string) {
    const unions = await this.unionsOf(db, parent.id);
    if (chosenId) {
      if (!unions.some(union => union.id === chosenId)) {
        throw refused('Pasangan yang dipilih tidak ditemukan.');
      }

      return chosenId;
    }
    if (unions.some(union => union.partners.length > 1)) {
      throw refused('Pilih anak dari pasangan yang mana.');
    }

    return unions[0]?.id ?? this.createUnion(db, parent.id);
  }

  private async createUnion(db: Transaction, personId: string) {
    const last = await db.familyUnion.aggregate({
      where: { datasetId: datasetId() }, _max: { position: true },
    });
    const id = newId('union');

    await db.familyUnion.create({
      data: {
        id, datasetId: datasetId(), position: (last._max.position ?? 0) + 1, sourcePath: 'admin', source: {},
      },
    });
    await db.unionPartner.create({ data: { unionId: id, personId, datasetId: datasetId(), position: 0 } });

    return id;
  }

  private createPerson(
    db: Transaction, person: NewPersonDto, role: 'MEMBER' | 'PARTNER', generation: number,
    branchId: string | null,
  ) {
    return db.person.create({
      data: {
        ...nameFields(person.name, false), id: newId('person'), datasetId: datasetId(), gender: person.gender,
        role, generation, branchId, sourcePath: 'admin', source: {},
      },
    });
  }

  private async changeContact(db: Transaction, personId: string, change: PersonChangeDto) {
    if (change.phoneNumber === undefined && change.phoneShared === undefined) {
      return;
    }
    const contact = await db.personPrivateContact.findUnique({ where: { personId } });
    const phoneNumber = change.phoneNumber ?? contact?.phoneNumber ?? '';
    const phoneShared = change.phoneShared ?? contact?.phoneShared ?? false;

    if (!phoneNumber) {
      if (change.phoneShared) {
        throw refused('Isi nomor HP sebelum membagikannya.');
      }
      await db.personPrivateContact.deleteMany({ where: { personId } });
      return;
    }
    await db.personPrivateContact.upsert({
      where: { personId },
      create: { personId, phoneNumber, phoneShared },
      update: { phoneNumber, phoneShared },
    });
  }

  private async changeDeathDate(
    db: Transaction, personId: string, deceased: boolean, change: PersonChangeDto,
  ) {
    if (change.deathDate && !deceased) {
      throw refused('Tanggal wafat hanya untuk anggota yang sudah wafat.');
    }
    if (!deceased || change.deathDate === null) {
      if (change.deceased !== undefined || change.deathDate === null) {
        await db.$executeRaw`DELETE FROM silsilah_haul.death_date WHERE person_id = ${personId}`;
      }
      return;
    }
    if (change.deathDate) {
      const { day, month, year } = change.deathDate;

      await db.$executeRaw`
        INSERT INTO silsilah_haul.death_date (person_id, day, month, year)
        VALUES (${personId}, ${day}, ${month}, ${year})
        ON CONFLICT (person_id) DO UPDATE SET day = ${day}, month = ${month}, year = ${year}`;
    }
  }
}
