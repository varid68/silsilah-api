import {
  Injectable, NotFoundException, ServiceUnavailableException, UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  assertGraph, childrenOf, focusPerson, members, summarize,
  type DeathDate, type FamilyGraph, type MemberQuery, type PersonFocus,
} from '@silsilah/family';
import { gregorianDateOf } from './gregorian-date';
import { PrismaService } from './prisma.service';
import { renderTreePdf } from './tree-pdf';
import { buildTreePdfLayout, displayName } from './tree-pdf-layout';

/**
 * A family table in the schema named by DATABASE_URL, the one Prisma's own queries use.
 * Raw SQL must name it: through the Supabase pooler the connection's search_path can fall
 * back to `public`, which holds an old "Person" table without the newer columns.
 */
function familyTable(name: string): Prisma.Sql {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  const schema = new URL(databaseUrl).searchParams.get('schema') ?? 'public';
  return Prisma.raw(`"${schema.replaceAll('"', '""')}"."${name}"`);
}

@Injectable()
export class FamilyService {
  private cached: { graph: FamilyGraph; expiresAt: number } | undefined;
  private pending: Promise<FamilyGraph> | undefined;

  constructor(private readonly prisma: PrismaService) {}

  /** Called after a change, so the next request reads the database again. */
  forgetGraph() {
    this.cached = undefined;
  }

  async graph(): Promise<FamilyGraph> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.graph;
    if (!this.pending) {
      this.pending = this.loadGraph().then(graph => {
        this.cached = { graph, expiresAt: Date.now() + 30_000 };
        return graph;
      }).finally(() => { this.pending = undefined; });
    }
    return this.pending;
  }

  private async loadGraph(): Promise<FamilyGraph> {
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    const where = { datasetId, active: true };
    const [dataset, people, branches, unions, links] = await this.prisma.$transaction([
      this.prisma.dataset.findUnique({ where: { id: datasetId } }),
      this.prisma.person.findMany({ where, orderBy: { id: 'asc' } }),
      this.prisma.branch.findMany({ where, orderBy: { position: 'asc' } }),
      this.prisma.familyUnion.findMany({
        where, orderBy: { position: 'asc' },
        include: {
          partners: {
            where: { active: true, person: { active: true } },
            orderBy: { position: 'asc' },
          },
        },
      }),
      this.prisma.childLink.findMany({ where, orderBy: { position: 'asc' } }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    if (!dataset) throw new ServiceUnavailableException('Data keluarga belum diimpor.');
    const graph: FamilyGraph = {
      dataset: {
        id: dataset.id, title: dataset.title, notes: dataset.notes,
        checksum: dataset.checksum, importedAt: dataset.importedAt.toISOString(),
        rootUnionId: dataset.rootUnionId,
      },
      people: people.map(p => ({
        id: p.id, name: p.name, searchName: p.searchName, generation: p.generation,
        domicileCity: p.domicileCity,
        gender: p.gender,
        role: p.role, branchId: p.branchId, sourceLabel: p.sourceLabel,
        sourcePath: p.sourcePath, annotations: p.annotations,
      })),
      branches: branches.map(b => ({
        id: b.id, anchorId: b.anchorId, sourceFamilyId: b.sourceFamilyId, position: b.position,
      })),
      unions: unions.map(u => ({
        id: u.id, partnerIds: u.partners.map(p => p.personId), label: u.label,
        note: u.note, position: u.position, sourcePath: u.sourcePath,
      })),
      childLinks: links.map(c => ({
        id: c.id, unionId: c.unionId, childId: c.childId, kind: c.kind, position: c.position,
      })),
    };
    try { assertGraph(graph); } catch {
      throw new ServiceUnavailableException('Relasi keluarga perlu diperiksa oleh administrator.');
    }
    return graph;
  }

  async summary() { return summarize(await this.graph()); }
  async list(query: MemberQuery) { return members(await this.graph(), query); }
  async sharedPhone(personId: string): Promise<{ phoneNumber: string | null }> {
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    const [row] = await this.prisma.$queryRaw<Array<{ phoneNumber: string }>>`
      SELECT "phoneNumber" FROM ${familyTable('SharedPersonPhone')}
      WHERE "datasetId" = ${datasetId} AND "personId" = ${personId}
    `;
    return { phoneNumber: row?.phoneNumber ?? null };
  }

  /** Death dates of the active members, kept out of the family graph so they are always fresh. */
  async deathDates(): Promise<DeathDate[]> {
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    const rows = await this.prisma.$queryRaw<DeathDate[]>`
      SELECT d.person_id AS "personId", d.day, d.month, d.year
      FROM silsilah_haul.death_date d
      JOIN ${familyTable('Person')} p ON p.id = d.person_id
      WHERE p."datasetId" = ${datasetId} AND p.active
      ORDER BY d.person_id
    `;

    return rows.map(row => ({ ...row, gregorianDate: gregorianDateOf(row) }));
  }

  /** The domicile city of the active members that have one, kept out of the family graph. */
  async cities(): Promise<Array<{ personId: string; city: string }>> {
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    return this.prisma.$queryRaw<Array<{ personId: string; city: string }>>`
      SELECT p.id AS "personId", p."domicileCity" AS city
      FROM ${familyTable('Person')} p
      WHERE p."datasetId" = ${datasetId} AND p.active AND btrim(p."domicileCity") <> ''
      ORDER BY p.id
    `;
  }

  /**
   * The PDF of the family tree a member opens in the app: that member, the spouses and every
   * descendant. Only generations 2 to 4 have one: generation 1 is the whole family and
   * generation 5 has no descendants.
   */
  async treePdf(personId: string): Promise<{ pdf: Buffer; fileName: string }> {
    const graph = await this.graph();
    const focus = focusPerson(graph, personId);
    if (!focus) throw new NotFoundException('Anggota tidak ditemukan.');
    // The tree of a spouse who married in is the tree of the member they married.
    const head = focus.person.role === 'PARTNER'
      ? focus.partners.find(partner => partner.role !== 'PARTNER') ?? focus.person
      : focus.person;
    if (head.generation < 2 || head.generation > 4) {
      throw new UnprocessableEntityException('PDF hanya tersedia untuk keluarga generasi 2 sampai 4.');
    }
    if (childrenOf(graph, head.id).length === 0) {
      throw new UnprocessableEntityException('Anggota ini belum punya keturunan tercatat.');
    }
    const pdf = await renderTreePdf(buildTreePdfLayout(graph, head));
    const slug = displayName(head.name).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return { pdf, fileName: `silsilah-${slug || 'keluarga'}.pdf` };
  }

  async focus(id: string): Promise<PersonFocus> {
    const focus = focusPerson(await this.graph(), id);
    if (!focus) throw new NotFoundException('Anggota tidak ditemukan.');
    return focus;
  }
}
