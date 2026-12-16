import 'dotenv/config';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { buildMemberGenderList } from './member-gender';

// Writes the list of all active members (data/jenis-kelamin.csv) to fill in the gender. It only
// reads the database, and it never replaces a file that is already there, because that file
// may hold what was typed in.
async function main() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file') { i++; if (!args[i]) throw new Error('--file needs a path'); }
    else if (args[i] !== '--force') throw new Error(`Unknown argument: ${args[i]}`);
  }
  const fileIndex = args.indexOf('--file');
  const path = fileIndex >= 0
    ? resolve(args[fileIndex + 1])
    : resolve(__dirname, '../../../data/jenis-kelamin.csv');
  if (existsSync(path) && !args.includes('--force')) {
    throw new Error(`${path} already exists and may hold what was typed in. Move it, or add --force to replace it.`);
  }
  const url = process.env.DIRECT_URL;
  if (!url) throw new Error('DIRECT_URL is required for administrative exports');
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const { csv, count } = await buildMemberGenderList(prisma, process.env.DATASET_ID ?? 'asrori');
    await writeFile(path, csv, 'utf8');
    console.log(`Wrote ${count} member(s) to ${path}`);
  } finally { await prisma.$disconnect(); }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
