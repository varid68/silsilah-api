import { PhotoStorageService } from '../src/photo-storage.service';

// Signing happens locally, so fake credentials are enough and nothing leaves the machine.
const fakeR2 = {
  R2_ACCOUNT_ID: 'example-account',
  R2_ACCESS_KEY_ID: 'example-key',
  R2_SECRET_ACCESS_KEY: 'example-secret',
  R2_BUCKET: 'example-bucket',
};

describe('photo storage URLs', () => {
  beforeEach(() => jest.replaceProperty(process, 'env', { ...process.env, ...fakeR2 }));
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('an upload URL is bound to the file type and exact size', async () => {
    const url = new URL(await new PhotoStorageService().uploadUrl('photos/example.jpg', 1234));
    expect(url.hostname).toBe('example-bucket.example-account.r2.cloudflarestorage.com');
    expect(url.pathname).toBe('/photos/example.jpg');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect([...url.searchParams.keys()].filter(name => /checksum/i.test(name))).toEqual([]);
  });

  test('a read URL stays the same within the hour and changes afterwards', async () => {
    const storage = new PhotoStorageService();
    jest.useFakeTimers({ now: new Date('2026-12-08T10:05:00Z') });
    const first = await storage.readUrl('photos/example.jpg');
    jest.setSystemTime(new Date('2026-12-08T10:55:00Z'));
    expect(await storage.readUrl('photos/example.jpg')).toBe(first);
    jest.setSystemTime(new Date('2026-12-08T11:05:00Z'));
    expect(await storage.readUrl('photos/example.jpg')).not.toBe(first);
    expect(new URL(first).searchParams.get('X-Amz-Expires')).toBe('7200');
  });

  test('answers unavailable when R2 is not configured', () => {
    delete process.env.R2_BUCKET;
    expect(() => new PhotoStorageService().uploadUrl('photos/example.jpg', 1)).toThrow('Memori belum tersedia.');
  });
});
