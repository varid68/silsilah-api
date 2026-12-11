import type { PrismaClient } from '@prisma/client';

export type DeathDateRow = {
  personId: string;
  name: string;
  day: number;
  month: number;
  year: number | null;
};

type KnownPerson = { id: string; name: string; annotations: string[] };

const REQUIRED_COLUMNS = ['person_id', 'tanggal', 'bulan', 'tahun_h'];

/** Splits CSV text into rows of fields. Understands "quoted, fields" and "" inside them. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^﻿/, '');
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const isDeceased = (person: KnownPerson) =>
  person.annotations.some(mark => mark.trim().toUpperCase() === 'W');

/**
 * Reads the filled-in rows of the death date list. Rows without a date are skipped.
 * Every problem is collected so that the whole list can be fixed in one go.
 */
export function readDeathDates(text: string, people: KnownPerson[]) {
  const [header = [], ...lines] = parseCsv(text);
  const column = (name: string) => header.map(title => title.trim()).indexOf(name);
  const errors: string[] = [];
  const rows: DeathDateRow[] = [];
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
    const [personId, day, month, year] = REQUIRED_COLUMNS.map(value);
    if (!fields.some(field => field.trim())) return;
    if (!day && !month && !year) {
      skipped++;
      return;
    }

    const problems: string[] = [];
    const person = peopleById.get(personId);
    if (!person) {
      problems.push(`person_id "${personId}" is not a member`);
    } else if (!isDeceased(person)) {
      problems.push(`${person.name} is not marked as deceased (W)`);
    }
    if (seen.has(personId)) problems.push(`person_id "${personId}" appears more than once`);
    seen.add(personId);

    const whole = (digits: string, min: number, max: number) =>
      /^\d+$/.test(digits) && Number(digits) >= min && Number(digits) <= max;
    if (!whole(day, 1, 30)) problems.push(`tanggal "${day}" must be a number from 1 to 30`);
    if (!whole(month, 1, 12)) problems.push(`bulan "${month}" must be a number from 1 to 12`);
    if (year && !whole(year, 1300, 1500)) problems.push(`tahun_h "${year}" must be empty or a number from 1300 to 1500`);

    if (problems.length || !person) {
      errors.push(`Line ${line}: ${problems.join('; ')}`);
      return;
    }
    rows.push({
      personId, name: person.name, day: Number(day), month: Number(month),
      year: year ? Number(year) : null,
    });
  });
  return { rows, skipped, errors };
}

/** Adds or replaces the dates in the list. A member that is not in the list is left alone. */
export async function saveDeathDates(prisma: PrismaClient, rows: DeathDateRow[]) {
  await prisma.$transaction(rows.map(row => prisma.$executeRaw`
    INSERT INTO silsilah_haul.death_date (person_id, day, month, year)
    VALUES (${row.personId}, ${row.day}::smallint, ${row.month}::smallint, ${row.year}::smallint)
    ON CONFLICT (person_id)
    DO UPDATE SET day = EXCLUDED.day, month = EXCLUDED.month, year = EXCLUDED.year
  `));
}
