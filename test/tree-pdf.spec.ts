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

describe('tree PDF boxes', () => {
  const overlapping = (layout: ReturnType<typeof buildTreePdfLayout>) => {
    const found: string[] = [];

    layout.boxes.forEach((first, index) => {
      for (const second of layout.boxes.slice(index + 1)) {
        const overlapsX = first.x < second.x + second.width && second.x < first.x + first.width;
        const overlapsY = first.y < second.y + layout.boxHeight && second.y < first.y + layout.boxHeight;

        if (overlapsX && overlapsY) {
          found.push(`${first.person.name} / ${second.person.name}`);
        }
      }
    });

    return found;
  };

  test.each(['Qona', "Rif'an", 'Masufatun', 'Zaenuri', 'Abdul Muhith', "Sun'ah"])(
    'no box of the %s branch lies on another',
    name => {
      expect(overlapping(buildTreePdfLayout(graph, anchorNamed(name)))).toEqual([]);
    },
  );

  test('a grandchild with two husbands has room in its column (Zaenuri)', () => {
    const layout = buildTreePdfLayout(graph, anchorNamed('Zaenuri'));
    const anita = layout.boxes.find(box => box.person.name === 'Anita Rachim')!;
    const second = layout.boxes.find(box => box.person.name === 'Saiful')!;
    const nextColumn = layout.boxes.find(box => box.person.name === 'Zulfah')!;

    expect(second.y).toBe(anita.y);
    expect(second.x + second.width).toBeLessThan(nextColumn.x);
  });
});

describe('tree PDF with more than one spouse', () => {
  const labelsOf = (name: string) => buildTreePdfLayout(graph, anchorNamed(name)).labels.map(label => label.text);

  test("says which wife the children of Abdul Kholiq were born to (Qona'ah)", () => {
    const layout = buildTreePdfLayout(graph, anchorNamed('Qona'));
    const labels = layout.labels.filter(label => label.text.includes("Sa'adah"));
    const wulandari = layout.boxes.find(box => box.person.name === 'Wulandari')!;
    const hasan = layout.boxes.find(box => box.person.name === 'Hasan')!;

    expect(layout.labels.map(label => label.text)).not.toContain('Anak dari Yatemi'); // Yatemi has no children
    expect(labels).toHaveLength(1);
    // The line sits above Wulandari and Hasan, on the same column, and does not touch their boxes.
    expect(labels[0].x).toBe(wulandari.x);
    expect(labels[0].y).toBeLessThan(wulandari.y);
    expect(wulandari.y).toBeLessThan(hasan.y);
  });

  /** The x of the vertical line that leaves the top row, between two top boxes. */
  const linkXBetween = (layout: ReturnType<typeof buildTreePdfLayout>, left: string, right: string) => {
    const leftBox = layout.boxes.find(box => box.person.name === left)!;
    const rightBox = layout.boxes.find(box => box.person.name === right)!;

    return (leftBox.x + leftBox.width + rightBox.x) / 2;
  };

  const hangsFrom = (layout: ReturnType<typeof buildTreePdfLayout>, x: number) =>
    layout.lines.some(line => line.x1 === x && line.x2 === x && line.y2 > line.y1);

  const headOf = (name: string) => {
    const head = graph.people.find(person => person.name.includes(name) && person.role !== 'PARTNER')!;

    return buildTreePdfLayout(graph, head);
  };

  test('the children hang from the line to their mother, not from the first wife (Abdul Kholiq)', () => {
    const layout = headOf('Abdul Kholiq');

    expect(hangsFrom(layout, linkXBetween(layout, 'Abdul Kholiq', "Sa'adah"))).toBe(true);
    expect(hangsFrom(layout, linkXBetween(layout, 'Yatemi', 'Abdul Kholiq'))).toBe(false);
    expect(layout.labels).toEqual([]); // the line already says it
  });

  test("the children of Rif'an hang from the line to Sa'adah, the wife they were born to", () => {
    const layout = headOf("Rif'an");

    expect(hangsFrom(layout, linkXBetween(layout, "Sa'adah", "Rif'an"))).toBe(true);
    expect(hangsFrom(layout, linkXBetween(layout, "Rif'an", 'Nasijah'))).toBe(false);
    expect(layout.labels).toEqual([]);
  });

  test('two spouses with children each get their own line, and the lines do not meet (Abdul Muhith)', () => {
    const layout = headOf('Abdul Muhith');
    const first = linkXBetween(layout, 'Chulailah', 'Abdul Muhith');
    const second = linkXBetween(layout, 'Abdul Muhith', "Munti'ah");
    const busLines = layout.lines.filter(line => line.y1 === line.y2 && line.x2 - line.x1 > 100 && line.y1 < 300); // not the short line between two spouses
    const [left, right] = busLines.sort((a, b) => a.x1 - b.x1);

    expect(hangsFrom(layout, first)).toBe(true);
    expect(hangsFrom(layout, second)).toBe(true);
    expect(busLines).toHaveLength(2);
    expect(left.x2).toBeLessThan(right.x1);
  });

  test('labels the group of each husband of a granddaughter (Zaenuri)', () => {
    const labels = labelsOf('Zaenuri');

    expect(labels).toEqual(expect.arrayContaining(['Anak dari Agus Tri W', 'Anak dari Arif Susanto', 'Anak dari Amirul Isnaini']));
    expect(labels).not.toContain('Anak dari Saiful'); // no children
  });

  test('a member with one spouse gets no label (Hj. Masufatun)', () => {
    expect(labelsOf('Masufatun')).toEqual([]);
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
