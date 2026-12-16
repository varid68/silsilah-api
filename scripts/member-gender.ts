import type { Gender, PrismaClient } from '@prisma/client';
import { parseCsv } from './death-dates';
import { quote, spouseNamesOf, withoutDeceasedMark } from './member-contacts';

export const GENDER_COLUMNS = ['person_id', 'nama', 'cabang', 'generasi', 'keterangan', 'jenis_kelamin'];
const REQUIRED_COLUMNS = ['person_id', 'jenis_kelamin'];
const GENDERS: string[] = ['male', 'female'];

export type MemberGenderRow = { personId: string; gender: Gender };

/**
 * Reads the filled-in rows of the member list. A row with an empty gender is skipped, so it
 * never removes a value that is already stored. Every problem is collected so that the whole
 * list can be fixed in one go.
 */
export function readMemberGenders(text: string, people: Array<{ id: string }>) {
  const [header = [], ...lines] = parseCsv(text);
  const column = (name: string) => header.map(title => title.trim()).indexOf(name);
  const errors: string[] = [];
  const rows: MemberGenderRow[] = [];
  let skipped = 0;

  const missing = REQUIRED_COLUMNS.filter(name => column(name) < 0);
  if (missing.length) {
    errors.push(`The header is missing the column(s): ${missing.join(', ')}. Save the file as CSV with commas.`);
    return { rows, skipped, errors };
  }

  const knownIds = new Set(people.map(person => person.id));
  const seen = new Set<string>();
  lines.forEach((fields, index) => {
    const line = index + 2;
    if (!fields.some(field => field.trim())) return;
    const [personId, gender] = REQUIRED_COLUMNS.map(name => (fields[column(name)] ?? '').trim());
    if (!gender) {
      skipped++;
      return;
    }

    const problems: string[] = [];
    if (!knownIds.has(personId)) problems.push(`person_id "${personId}" is not an active member`);
    if (seen.has(personId)) problems.push(`person_id "${personId}" appears more than once`);
    seen.add(personId);
    if (!GENDERS.includes(gender)) problems.push(`jenis_kelamin "${gender}" must be male or female`);

    if (problems.length) {
      errors.push(`Line ${line}: ${problems.join('; ')}`);
      return;
    }
    rows.push({ personId, gender: gender as Gender });
  });
  return { rows, skipped, errors };
}

/** Sets the gender of the listed members, all of them or none. */
export async function saveMemberGenders(prisma: PrismaClient, rows: MemberGenderRow[]) {
  await prisma.$transaction(GENDERS.map(gender => prisma.person.updateMany({
    where: { id: { in: rows.filter(row => row.gender === gender).map(row => row.personId) } },
    data: { gender: gender as Gender },
  })));
}

/**
 * The list to fill in: every active member, the living and the deceased, because the gender
 * of someone who has passed away is needed too. The last column holds what is stored now, so
 * that the list can be imported again.
 */
export async function buildMemberGenderList(prisma: PrismaClient, datasetId: string) {
  const where = { datasetId, active: true };
  const [people, branches, unions] = await Promise.all([
    prisma.person.findMany({ where }),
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
  const listed = [...people].sort((a, b) =>
    (branchOrder.get(a.branchId ?? '') ?? 99) - (branchOrder.get(b.branchId ?? '') ?? 99)
    || a.generation - b.generation
    || a.name.localeCompare(b.name));

  const lines = [GENDER_COLUMNS.join(',')];
  for (const person of listed) {
    const notes = [
      spouseOf.has(person.id) ? `Pasangan dari ${spouseOf.get(person.id)}` : '',
      isDeceased(person.annotations) ? 'Wafat' : '',
    ].filter(Boolean).join('; ');
    lines.push([
      person.id, person.name, person.branchId ? branchName.get(person.branchId) ?? '' : 'Keluarga utama',
      person.generation, notes, person.gender ?? '',
    ].map(quote).join(','));
  }
  return { csv: `${lines.join('\n')}\n`, count: listed.length };
}
