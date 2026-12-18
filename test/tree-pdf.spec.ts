import 'reflect-metadata';
import { NotFoundException, UnprocessableEntityException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Person } from '@silsilah/family';
import { normalizeSource } from '@silsilah/family/import';
import { AppModule } from '../src/app.module';
import { FamilyService } from '../src/family.service';
import { PrismaService } from '../src/prisma.service';
import { setupApp } from '../src/setup';
import { renderTreePdf } from '../src/tree-pdf';
import { buildTreePdfLayout } from '../src/tree-pdf-layout';

const graph = normalizeSource(
  JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8')),
).graph;

const anchorNamed = (name: string): Person => {
  const anchor = graph.people.find(person => person.role === 'ANCHOR' && person.name.includes(name));

  if (!anchor) {
    throw new Error(`No branch anchor named ${name}`);
  }

  return anchor;
};

const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;

describe('tree PDF layout', () => {
  test("lays out the Rif'an branch on one A4 page", () => {
    const layout = buildTreePdfLayout(graph, anchorNamed("Rif'an"));

    expect(layout.counts).toEqual({ anak: 4, menantu: 4, cucu: 13, 'cucu menantu': 6, cicit: 5 });
    expect(layout.boxes).toHaveLength(35);
    expect(layout.isA4).toBe(true);
    expect(layout.boxHeight).toBe(44);
    expect(layout.headName).toBe("Rif'an");
    expect(layout.headDeceased).toBe(true);
  });

  test('uses the tight boxes when a column is long (Hj. Masufatun)', () => {
    const layout = buildTreePdfLayout(graph, anchorNamed('Masufatun'));

    expect(layout.counts).toEqual({ anak: 5, menantu: 3, cucu: 11, 'cucu menantu': 5, cicit: 8 });
    expect(layout.isA4).toBe(true);
    expect(layout.boxHeight).toBe(40);
  });

  test("grows the page for a very big branch (Qona'ah)", () => {
    const layout = buildTreePdfLayout(graph, anchorNamed("Qona'ah"));

    expect(layout.counts).toEqual({ anak: 8, menantu: 8, cucu: 25, 'cucu menantu': 18, cicit: 42 });
    expect(layout.boxes).toHaveLength(103);
    expect(layout.isA4).toBe(false);
    expect(layout.pageWidth).toBeGreaterThan(1123);
    expect(layout.pageHeight).toBeGreaterThan(794);
  });

  test('makes a short page for a tree of children only', () => {
    const ulyana = graph.people.find(person => /^Ulyana/.test(person.name) && person.role !== 'PARTNER')!;
    const layout = buildTreePdfLayout(graph, ulyana);

    expect(layout.counts).toEqual({ anak: 7, menantu: 0, cucu: 0, 'cucu menantu': 0, cicit: 0 });
    expect(layout.pageHeight).toBeLessThan(794);
    expect(layout.boxes.every(box => box.y + layout.boxHeight <= layout.pageHeight)).toBe(true);
  });

  test('puts every box inside the page', () => {
    for (const name of ["Rif'an", 'Masufatun', "Qona'ah"]) {
      const layout = buildTreePdfLayout(graph, anchorNamed(name));

      for (const box of layout.boxes) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(layout.pageWidth);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + layout.boxHeight).toBeLessThanOrEqual(layout.pageHeight);
      }
    }
  });

  test('leaves the gender out when it is not known', () => {
    const unknown = { ...graph, people: graph.people.map(person => ({ ...person, gender: null })) };
    const head = unknown.people.find(person => person.id === anchorNamed("Rif'an").id)!;
    const layout = buildTreePdfLayout(unknown, head);

    expect(layout.boxes).toHaveLength(35);
    expect(layout.boxes.every(box => box.person.gender === null)).toBe(true);
  });
});

describe('tree PDF file', () => {
  test('is one page with embedded fonts only', async () => {
    const pdf = await renderTreePdf(buildTreePdfLayout(graph, anchorNamed("Rif'an")));
    const text = pdf.toString('latin1');

    expect(text.startsWith('%PDF-')).toBe(true);
    expect(pageCount(pdf)).toBe(1);
    expect(text).toContain('Figtree');
    expect(text).toContain('LibreBaskerville');
    expect(text).not.toContain('/BaseFont /Helvetica');
  });

  test('stays one page for the biggest branch', async () => {
    const pdf = await renderTreePdf(buildTreePdfLayout(graph, anchorNamed("Qona'ah")));

    expect(pageCount(pdf)).toBe(1);
  });
});

describe('FamilyService.treePdf', () => {
  const service = new FamilyService({} as PrismaService);
  const personNamed = (pattern: RegExp, role: Person['role']) => graph.people.find(p => pattern.test(p.name) && p.role === role)!;

  beforeEach(() => {
    jest.spyOn(service, 'graph').mockResolvedValue(graph);
  });

  test('names the file after the head of the tree', async () => {
    const { pdf, fileName } = await service.treePdf(anchorNamed("Rif'an").id);

    expect(fileName).toBe('silsilah-rifan.pdf');
    expect(pageCount(pdf)).toBe(1);
  });

  test('a spouse who married in gets the tree of the member they married', async () => {
    const khaizun = personNamed(/^Khaizun/, 'MEMBER');
    const alwiyah = personNamed(/^Alwiyah/, 'PARTNER');

    const { fileName } = await service.treePdf(alwiyah.id);

    expect(fileName).toBe(`silsilah-${khaizun.name.replace(/\s*\(W\)/, '').toLowerCase()}.pdf`);
  });

  test('is not found for an unknown member', async () => {
    await expect(service.treePdf('nobody')).rejects.toBeInstanceOf(NotFoundException);
  });

  test('has no PDF for generation 1, the whole family', async () => {
    const founder = graph.people.find(person => person.role === 'FOUNDER')!;

    await expect(service.treePdf(founder.id)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  test('has no PDF for a member without descendants', async () => {
    const withoutChildren = graph.people.find(
      person => person.role !== 'PARTNER' && person.generation === 5,
    )!;

    await expect(service.treePdf(withoutChildren.id)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('GET /api/v1/tree/:personId/pdf', () => {
  let app: INestApplication;
  const readToken = 'test-family-key-12345678901234567890';
  const originalReadToken = process.env.API_READ_TOKEN;
  const rifan = anchorNamed("Rif'an");

  beforeAll(async () => {
    process.env.API_READ_TOKEN = readToken;
    const realService = new FamilyService({} as PrismaService);
    jest.spyOn(realService, 'graph').mockResolvedValue(graph);
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService).useValue({ $queryRaw: async () => [{ ok: 1 }] })
      .overrideProvider(FamilyService).useValue(realService)
      .compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (originalReadToken === undefined) {
      delete process.env.API_READ_TOKEN;
    } else {
      process.env.API_READ_TOKEN = originalReadToken;
    }

    await app.close();
  });

  test('sends the PDF as a download that is never cached', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/tree/${rifan.id}/pdf`)
      .set('x-family-key', readToken)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200)
      .expect('Content-Type', /application\/pdf/)
      .expect('Content-Disposition', 'attachment; filename="silsilah-rifan.pdf"')
      .expect('Cache-Control', 'private, no-store');

    expect((response.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(Number(response.headers['content-length'])).toBe((response.body as Buffer).length);
  });

  test('needs the family key', async () => {
    await request(app.getHttpServer()).get(`/api/v1/tree/${rifan.id}/pdf`).expect(401);
  });

  test('answers 404 for an unknown member and 422 when there is nothing to draw', async () => {
    const founder = graph.people.find(person => person.role === 'FOUNDER')!;

    await request(app.getHttpServer()).get('/api/v1/tree/nobody/pdf').set('x-family-key', readToken).expect(404);
    await request(app.getHttpServer()).get(`/api/v1/tree/${founder.id}/pdf`).set('x-family-key', readToken).expect(422);
  });
});
