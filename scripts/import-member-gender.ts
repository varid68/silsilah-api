import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { normalizeSource } from '@silsilah/family/import';
import { readMemberGenders, saveMemberGenders } from './member-gender';

// Reads the list that was filled in (data/jenis-kelamin.csv). Without --apply it only checks
// the list against the family source file and prints what would be written.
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
    : resolve(__dirname, '../../../data/jenis-kelamin.csv');
  const datasetId = process.env.DATASET_ID ?? 'asrori';
  const csv = await readFile(path, 'utf8');

  let prisma: PrismaClient | undefined;
  let people;
  if (apply) {
    const url = process.env.DIRECT_URL;
    if (!url) throw new Error('DIRECT_URL is required for administrative imports');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    people = await prisma.person.findMany({ where: { datasetId, active: true }, select: { id: true } });
  } else {
    const sourcePath = resolve(__dirname, '../../../data/silsilah-keluarga.json');
    people = normalizeSource(JSON.parse(await readFile(sourcePath, 'utf8')), datasetId).graph.people;
  }

  try {
    const { rows, skipped, errors } = readMemberGenders(csv, people);
    console.log(JSON.stringify({
      mode: apply ? 'APPLY' : 'DRY RUN (no database writes)',
      file: path,
      checkedAgainst: apply ? 'database' : 'family source file',
      activeMembers: people.length,
      toWrite: rows.length,
      male: rows.filter(row => row.gender === 'male').length,
      female: rows.filter(row => row.gender === 'female').length,
      skippedEmpty: skipped, errors,
    }, null, 2));
    if (errors.length) {
      process.exitCode = 1;
      return;
    }
    if (apply && prisma) {
      await saveMemberGenders(prisma, rows);
      console.log(`Saved ${rows.length} member(s).`);
    }
  } finally { await prisma?.$disconnect(); }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
