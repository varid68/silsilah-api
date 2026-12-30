import 'reflect-metadata';
import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { focusPerson, members, summarize } from '@silsilah/family';
import { normalizeSource } from '@silsilah/family/import';
import { AdminPrismaService } from '../src/admin/admin-prisma.service';
import { AppModule } from '../src/app.module';
import { FamilyService } from '../src/family.service';
import { PrismaService } from '../src/prisma.service';
import { readConfig } from '../src/config';
import { setupApp } from '../src/setup';

const graph = normalizeSource(JSON.parse(readFileSync(resolve(__dirname, '../../../data/silsilah-keluarga.json'), 'utf8'))).graph;
const sharedExamplePhone = '+12025550142';
describe('Read-only HTTP API', () => {
  let app: INestApplication;
  const originalReadToken = process.env.API_READ_TOKEN;
  beforeAll(async () => {
    delete process.env.API_READ_TOKEN;
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService).useValue({ $queryRaw: async () => [{ ok: 1 }] })
      // A real client would read .env and bring the read token back.
      .overrideProvider(AdminPrismaService).useValue({})
      .overrideProvider(FamilyService).useValue({
        summary: () => summarize(graph),
        graph: () => graph,
        list: (query: object) => members(graph, query),
        deathDates: () => [{ personId: 'example-person', day: 10, month: 7, year: 1440 }],
        cities: () => [{ personId: 'example-person', city: 'Jepara' }],
        sharedPhone: (id: string) => ({ phoneNumber: id === 'example-shared' ? sharedExamplePhone : null }),
        focus: (id: string) => {
          const result = focusPerson(graph, id);
          if (!result) throw new NotFoundException();
          return result;
        },
      }).compile();
    app = module.createNestApplication();
    setupApp(app);
    await app.init();
  });
  afterAll(async () => {
    if (originalReadToken === undefined) delete process.env.API_READ_TOKEN;
    else process.env.API_READ_TOKEN = originalReadToken;
    await app.close();
  });

  describe('public app share links', () => {
    const playStoreUrl = 'https://play.google.com/store/apps/details?id=com.silsilah';
    const appStoreUrl = 'https://apps.apple.com/us/app/dzikir-app-digital-tasbih/id1638489103';
    const fingerprint = Array<string>(32).fill('AB').join(':');

    beforeEach(() => {
      jest.replaceProperty(process, 'env', {
        ...process.env,
        API_READ_TOKEN: 'test-family-key-12345678901234567890',
        ANDROID_APP_LINK_SHA256_FINGERPRINTS: ` ${fingerprint.toLowerCase()} , ${fingerprint} `,
      });
    });
    afterEach(() => jest.restoreAllMocks());

    test('serves preview HTML and redirects Android browser navigation to Google Play', async () => {
      const { text, headers } = await request(app.getHttpServer()).get('/share?url=https://example.org')
        .set('User-Agent', 'Mozilla/5.0 (Linux; Android 15)')
        .expect('Cache-Control', 'no-store')
        .expect('Vary', /User-Agent/i)
        .expect(200);
      expect(text).toContain('property="og:image"');
      const script = text.match(/<script>(.*?)<\/script>/)?.[1];
      expect(script).toBeDefined();
      const hash = createHash('sha256').update(script!).digest('base64');
      expect(headers['content-security-policy']).toContain(`'sha256-${hash}'`);
      const replace = jest.fn();
      runInNewContext(script!, { window: { location: { replace } } });
      expect(replace).toHaveBeenCalledWith(playStoreUrl);
    });

    test.each([
      ['an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'],
      ['an iPad', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'],
    ])('redirects %s to the App Store', async (_device, userAgent) => {
      const { text, headers } = await request(app.getHttpServer()).get('/share')
        .set('User-Agent', userAgent)
        .expect('Cache-Control', 'no-store')
        .expect('Vary', /User-Agent/i)
        .expect(200);
      expect(text).toContain(`href="${appStoreUrl}"`);
      expect(text).toContain('Buka App Store');
      expect(text).not.toContain('Buka Google Play');
      const script = text.match(/<script>(.*?)<\/script>/)?.[1];
      expect(script).toBeDefined();
      const hash = createHash('sha256').update(script!).digest('base64');
      expect(headers['content-security-policy']).toContain(`'sha256-${hash}'`);
      const replace = jest.fn();
      runInNewContext(script!, { window: { location: { replace } } });
      expect(replace).toHaveBeenCalledWith(appStoreUrl);
    });

    test('lets the CSP run the redirect of each platform', async () => {
      const { headers } = await request(app.getHttpServer()).get('/share')
        .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0)')
        .expect(200);
      const hashes = headers['content-security-policy'].match(/'sha256-[^']+'/g);
      expect(hashes).toHaveLength(2);
    });

    test.each([
      ['a desktop browser', 'Mozilla/5.0 (Windows NT 10.0)'],
      ['an iPad that reports itself as a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'],
    ])('shows both stores for %s, without a redirect', async (_device, userAgent) => {
      const { text } = await request(app.getHttpServer()).get('/share')
        .set('User-Agent', userAgent)
        .expect('Content-Type', /text\/html/)
        .expect('Cache-Control', 'no-store')
        .expect('Vary', /User-Agent/i)
        .expect(200);
      expect(text).toContain(`href="${playStoreUrl}"`);
      expect(text).toContain(`href="${appStoreUrl}"`);
      expect(text).not.toContain('<script>');
    });

    test('gives WhatsApp a description and an accessible PNG preview', async () => {
      const { text } = await request(app.getHttpServer()).get('/share')
        .set('User-Agent', 'WhatsApp/2.0')
        .expect('Content-Type', /text\/html/)
        .expect(200);
      expect(text).toContain(
        'property="og:description" content="Download Bani Asrori apps untuk melihat silsilah bani asrori 5 generasi"',
      );
      expect(text).toContain('property="og:url" content="https://asrori.vercel.app/share"');
      expect(text).toContain('property="og:image" content="https://asrori.vercel.app/share-preview.png"');

      const { body } = await request(app.getHttpServer()).get('/share-preview.png')
        .expect('Content-Type', 'image/png')
        .expect('Cross-Origin-Resource-Policy', 'cross-origin')
        .expect(200);
      expect(body.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'));
      // WhatsApp shows a small thumbnail, not a large card, for an image narrower than ~300 px.
      // The PNG header holds the width and height at bytes 16-23.
      expect(body.readUInt32BE(16)).toBe(256);
      expect(body.readUInt32BE(20)).toBe(256);
      expect(text).toContain('property="og:image:width" content="256"');
      expect(text).toContain('property="og:image:height" content="256"');
    });

    test('publishes Android Digital Asset Links while keeping family data protected', async () => {
      await request(app.getHttpServer()).get('/.well-known/assetlinks.json')
        .expect('Content-Type', /application\/json/)
        .expect(200, [{
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'com.silsilah',
            sha256_cert_fingerprints: [fingerprint],
          },
        }]);
      await request(app.getHttpServer()).get('/api/v1/tree').expect(401);
      await request(app.getHttpServer()).get('/api/v1/share').expect(404);
      await request(app.getHttpServer()).get('/app').expect(404);
    });

    test('publishes the Apple app site association for the share link only', async () => {
      process.env.IOS_APP_LINK_TEAM_ID = ' ABCDE12345 ';
      await request(app.getHttpServer()).get('/.well-known/apple-app-site-association')
        .expect('Content-Type', /application\/json/)
        .expect(200, {
          applinks: {
            details: [{ appIDs: ['ABCDE12345.com.baniasrori.silsilah'], components: [{ '/': '/share' }] }],
          },
        });
    });

    test.each(['', 'invalid', 'ABCDE12345.com.example'])('rejects an invalid or missing team ID (%s)', async value => {
      process.env.IOS_APP_LINK_TEAM_ID = value;
      await request(app.getHttpServer()).get('/.well-known/apple-app-site-association').expect(503);
      await request(app.getHttpServer()).get('/share').expect(200);
    });

    test.each(['', 'invalid', `${fingerprint},invalid`])('rejects invalid or missing fingerprints (%s)', async value => {
      process.env.ANDROID_APP_LINK_SHA256_FINGERPRINTS = value;
      await request(app.getHttpServer()).get('/.well-known/assetlinks.json').expect(503);
      await request(app.getHttpServer()).get('/share').expect(200);
    });
  });

  test('health and totals', async () => {
    await request(app.getHttpServer()).get('/api/v1/health').expect(200, { status: 'ok' });
    const { body } = await request(app.getHttpServer()).get('/api/v1/family').expect(200);
    expect(body.totalPeople).toBe(434);
  });
  test('search, filters, pagination, and validation are real', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/api/v1/members').query({ q: 'Zaenuri', limit: 1 }).expect(200);
    expect(body.total).toBe(3);
    expect(body.items).toHaveLength(1);
    await request(app.getHttpServer()).get('/api/v1/members?limit=1000').expect(400);
    await request(app.getHttpServer()).get('/api/v1/members?generation=abc').expect(400);
    await request(app.getHttpServer()).get('/api/v1/members?unexpected=true').expect(400);
  });
  test('opens an exact identity and its family, or returns 404', async () => {
    const id = graph.people.find(p => p.name === 'Inafah')!.id;
    const { body } = await request(app.getHttpServer()).get(`/api/v1/tree/${id}`).expect(200);
    expect(body.person.id).toBe(id);
    expect(body.children.map((p: { name: string }) => p.name)).toEqual(['Farida Khasna', 'Farid Tanwir']);
    await request(app.getHttpServer()).get('/api/v1/tree/missing').expect(404);
  });
  test('death dates are sent apart from the family tree, behind the family key', async () => {
    process.env.API_READ_TOKEN = 'test-family-key-12345678901234567890';
    try {
      await request(app.getHttpServer()).get('/api/v1/haul').expect(401);
      const { body } = await request(app.getHttpServer()).get('/api/v1/haul')
        .set('x-family-key', process.env.API_READ_TOKEN)
        .expect(200);
      expect(body).toEqual([{ personId: 'example-person', day: 10, month: 7, year: 1440 }]);
      const tree = await request(app.getHttpServer()).get('/api/v1/tree')
        .set('x-family-key', process.env.API_READ_TOKEN)
        .expect(200);
      expect(tree.body.people.some((person: { deathDate?: unknown }) => 'deathDate' in person)).toBe(false);
    } finally {
      delete process.env.API_READ_TOKEN;
    }
  });
  test('cities are sent apart from the family tree, behind the family key', async () => {
    process.env.API_READ_TOKEN = 'test-family-key-12345678901234567890';
    try {
      await request(app.getHttpServer()).get('/api/v1/cities').expect(401);
      const { body } = await request(app.getHttpServer()).get('/api/v1/cities')
        .set('x-family-key', process.env.API_READ_TOKEN)
        .expect(200);
      expect(body).toEqual([{ personId: 'example-person', city: 'Jepara' }]);
    } finally {
      delete process.env.API_READ_TOKEN;
    }
  });
  test('there are no write endpoints', async () => {
    await request(app.getHttpServer()).post('/api/v1/members').send({ name: 'No' }).expect(404);
    await request(app.getHttpServer()).patch('/api/v1/members/example').send({ name: 'No' }).expect(404);
    await request(app.getHttpServer()).delete('/api/v1/members/example').expect(404);
  });
  test('former admin endpoints are unavailable', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/members').expect(404);
    await request(app.getHttpServer()).get('/api/v1/admin/members/example').expect(404);
    await request(app.getHttpServer()).patch('/api/v1/admin/members/example')
      .send({ domicileCity: 'Kota Bandung' }).expect(404);
  });
  test('old clients without a personal session are blocked even with the family key', async () => {
    process.env.API_READ_TOKEN = 'test-family-key-12345678901234567890';
    try {
      await request(app.getHttpServer()).get('/api/v1/members/example-shared/phone').expect(401);
      await request(app.getHttpServer()).get('/api/v1/members/example-shared/phone')
        .set('x-family-key', process.env.API_READ_TOKEN)
        .expect(401);
      await request(app.getHttpServer()).get('/api/v1/tree')
        .set('x-family-key', process.env.API_READ_TOKEN)
        .expect(200);
    } finally {
      delete process.env.API_READ_TOKEN;
    }
  });
  test('access key is checked, health stays available', async () => {
    process.env.API_READ_TOKEN = 'test-family-key-12345678901234567890';
    await request(app.getHttpServer()).get('/api/v1/tree').expect(401);
    await request(app.getHttpServer()).get('/api/v1/tree').set('x-family-key', 'wrong').expect(401);
    await request(app.getHttpServer()).get('/api/v1/tree')
      .set('x-family-key', process.env.API_READ_TOKEN).expect(200);
    await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    delete process.env.API_READ_TOKEN;
  });
  test('production rejects missing/short credentials', () => {
    expect(() => readConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://example' })).toThrow('API_READ_TOKEN');
    expect(() => readConfig({ PORT: '-1' })).toThrow('Invalid PORT');
  });
});
