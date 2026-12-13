import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import { readMemberContacts, saveMemberContacts } from './member-contacts';

// Reads the list that was filled in (data/kontak-anggota.csv). Without --apply it only checks
// the list against the family source file and prints what would be written. The phone numbers
// are never printed.
async function main() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file') { i++; if (!args[i]) throw new Error('--file needs a path'); }
    else if (args[i] !== '--apply') throw new Error(`Unknown argument: ${args[i]}`);
  }
  const apply = args.includes('--apply');
  const fileIndex = args.indexOf('--file');
  const path = fileIndex >= 0
    ? resolve(args[fileIndex + 1])
    : resolve(__dirname, '../../../data/kontak-anggota.csv');
  const datasetId = process.env.DATASET_ID ?? 'asrori';
  const csv = await readFile(path, 'utf8');

  let prisma: PrismaClient | undefined;
  let people;
  if (apply) {
    const url = process.env.DIRECT_URL;
    if (!url) throw new Error('DIRECT_URL is required for administrative imports');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    people = await prisma.person.findMany({ where: { datasetId, active: true }, select: { id: true, name: true } });
  } else {
    const sourcePath = resolve(__dirname, '../../../data/silsilah-keluarga.json');
    people = normalizeSource(JSON.parse(await readFile(sourcePath, 'utf8')), datasetId).graph.people;
  }

  try {
    const { rows, skipped, errors } = readMemberContacts(csv, people);
    const withPhone = rows.filter(row => row.phone);
    console.log(JSON.stringify({
      mode: apply ? 'APPLY' : 'DRY RUN (no database writes)',
      file: path,
      checkedAgainst: apply ? 'database' : 'family source file',
      toWrite: rows.length,
      cities: rows.filter(row => row.city).length,
      phoneNumbers: withPhone.length,
      phoneShared: withPhone.filter(row => row.phoneShared).length,
      phoneNotShared: withPhone.filter(row => !row.phoneShared).length,
      skippedEmpty: skipped, errors,
      rows: rows.map(row => [
        row.name,
        row.city ? `kota ${row.city}` : '',
        row.phone ? `no. HP ${row.phoneShared ? 'dibagikan' : 'TIDAK dibagikan'}` : '',
      ].filter(Boolean).join(' | ')),
    }, null, 2));
    if (errors.length) {
      process.exitCode = 1;
      return;
    }
    if (apply && prisma) {
      await saveMemberContacts(prisma, rows);
      console.log(`Saved ${rows.length} member(s).`);
    }
  } finally { await prisma?.$disconnect(); }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
