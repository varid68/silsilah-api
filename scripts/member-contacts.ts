import type { PrismaClient } from '@prisma/client';
import { parseCsv } from './death-dates';

export const CONTACT_COLUMNS = [
  'person_id', 'nama', 'cabang', 'generasi', 'keterangan', 'kota', 'no_hp', 'bagikan_hp',
];
const REQUIRED_COLUMNS = ['person_id', 'kota', 'no_hp', 'bagikan_hp'];
const MAX_CITY_LENGTH = 100;
const YES = ['ya', 'y', 'true', '1'];
const NO = ['tidak', 't', 'n', 'false', '0'];

export type MemberContactRow = {
  personId: string;
  name: string;
  city: string | null;
  phone: string | null;
  phoneShared: boolean;
};

type KnownPerson = { id: string; name: string };

/** The same rule the app uses before it dials: 08…, 62… or +62…, with 7 to 15 digits. */
export function isValidPhone(raw: string) {
  const compact = raw.trim().replace(/[\s().-]/g, '');
  let number = compact;
  if (compact.startsWith('0')) number = `+62${compact.slice(1)}`;
  else if (compact.startsWith('62')) number = `+${compact}`;
  return /^\+[1-9]\d{6,14}$/.test(number);
}

/**
 * Reads the filled-in rows of the member list. A row without a city, number and choice is
 * skipped, and an empty cell never removes a value that is already stored.
 * Every problem is collected so that the whole list can be fixed in one go.
 */
export function readMemberContacts(text: string, people: KnownPerson[]) {
  const [header = [], ...lines] = parseCsv(text);
  const column = (name: string) => header.map(title => title.trim()).indexOf(name);
  const errors: string[] = [];
  const rows: MemberContactRow[] = [];
  let skipped = 0;

  const missing = REQUIRED_COLUMNS.filter(name => column(name) < 0);
  if (missing.length) {
    errors.push(`The header is missing the column(s): ${missing.join(', ')}. Save the file as CSV with commas.`);
    return { rows, skipped, errors };
  }

  const peopleById = new Map(people.map(person => [person.id, person]));
  const seen = new Set<string>();
  lines.forEach((fields, index) => {
    const line = index + 2;
    const value = (name: string) => (fields[column(name)] ?? '').trim();
    const [personId, city, phone, share] = REQUIRED_COLUMNS.map(value);
    if (!fields.some(field => field.trim())) return;
    if (!city && !phone && !share) {
      skipped++;
      return;
    }

    const problems: string[] = [];
    const person = peopleById.get(personId);
    if (!person) problems.push(`person_id "${personId}" is not an active member`);
    if (seen.has(personId)) problems.push(`person_id "${personId}" appears more than once`);
    seen.add(personId);

    if (city.length > MAX_CITY_LENGTH) problems.push(`kota is longer than ${MAX_CITY_LENGTH} characters`);
    if (phone && !isValidPhone(phone)) {
      problems.push('no_hp must look like 081234567890 or +6281234567890 (a spreadsheet may have dropped the leading 0: make the column text)');
    }
    if (!phone && share) problems.push('bagikan_hp needs a no_hp on the same line');
    if (share && ![...YES, ...NO].includes(share.toLowerCase())) {
      problems.push(`bagikan_hp "${share}" must be ya or tidak`);
    }

    if (problems.length || !person) {
      errors.push(`Line ${line}: ${problems.join('; ')}`);
      return;
    }
    rows.push({
      personId, name: person.name, city: city || null, phone: phone || null,
      phoneShared: YES.includes(share.toLowerCase()),
    });
  });
  return { rows, skipped, errors };
}

/** Sets the city and the phone number. What a row leaves empty is left as it is. */
export async function saveMemberContacts(prisma: PrismaClient, rows: MemberContactRow[]) {
  await prisma.$transaction(rows.flatMap(row => [
    ...(row.city ? [prisma.person.update({
      where: { id: row.personId }, data: { domicileCity: row.city },
    })] : []),
    ...(row.phone ? [prisma.personPrivateContact.upsert({
      where: { personId: row.personId },
      create: { personId: row.personId, phoneNumber: row.phone, phoneShared: row.phoneShared },
      update: { phoneNumber: row.phone, phoneShared: row.phoneShared },
    })] : []),
  ]));
}

export const quote = (value: string | number) => {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export const withoutDeceasedMark = (name: string) => name.replace(/\s*\(W\)\s*$/i, '').trim();

/** For each partner by marriage, the name of the member they are married to. */
export function spouseNamesOf(
  byId: Map<string, { role: string; name: string }>,
  unions: Array<{ partners: Array<{ personId: string }> }>,
) {
  const spouseOf = new Map<string, string>();
  for (const union of unions) {
    const ids = union.partners.map(partner => partner.personId);
    for (const id of ids) {
      const other = ids.find(candidate => candidate !== id && byId.has(candidate));
      if (other && byId.get(id)?.role === 'PARTNER') spouseOf.set(id, withoutDeceasedMark(byId.get(other)!.name));
    }
  }
  return spouseOf;
}

/**
 * The list to fill in: active members of the given generations who are alive, with the
 * city and phone number that are stored now, so that the list can be imported again.
 */
export async function buildMemberContactList(
  prisma: PrismaClient, datasetId: string, generations: number[],
) {
  const where = { datasetId, active: true };
  const [people, branches, unions] = await Promise.all([
    prisma.person.findMany({ where, include: { privateContact: true } }),
    prisma.branch.findMany({ where, orderBy: { position: 'asc' } }),
    prisma.familyUnion.findMany({
      where, include: { partners: { where: { active: true }, orderBy: { position: 'asc' } } },
    }),
  ]);
  const byId = new Map(people.map(person => [person.id, person]));
  const branchOrder = new Map(branches.map((branch, index) => [branch.id, index]));
  const branchName = new Map(branches.map(branch => {
    const anchor = byId.get(branch.anchorId);
    return [branch.id, anchor ? withoutDeceasedMark(anchor.name) : `Cabang ${branch.sourceFamilyId}`];
  }));

  const spouseOf = spouseNamesOf(byId, unions);

  const isDeceased = (annotations: string[]) =>
    annotations.some(mark => mark.trim().toUpperCase() === 'W');
  const listed = people
    .filter(person => generations.includes(person.generation) && !isDeceased(person.annotations))
    .sort((a, b) =>
      (branchOrder.get(a.branchId ?? '') ?? 99) - (branchOrder.get(b.branchId ?? '') ?? 99)
      || a.generation - b.generation
      || a.name.localeCompare(b.name));

  const lines = [CONTACT_COLUMNS.join(',')];
  for (const person of listed) {
    const contact = person.privateContact;
    lines.push([
      person.id, person.name, person.branchId ? branchName.get(person.branchId) ?? '' : 'Keluarga utama',
      person.generation, spouseOf.has(person.id) ? `Pasangan dari ${spouseOf.get(person.id)}` : '',
      person.domicileCity ?? '', contact?.phoneNumber ?? '',
      contact ? (contact.phoneShared ? 'ya' : 'tidak') : '',
    ].map(quote).join(','));
  }
  return { csv: `${lines.join('\n')}\n`, count: listed.length };
}
