import 'dotenv/config';

export function readConfig(env = process.env) {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const production = env.NODE_ENV === 'production';
  const apiReadToken = env.API_READ_TOKEN?.trim() ?? '';
  if (production && apiReadToken.length < 32) {
    throw new Error('Production requires API_READ_TOKEN with at least 32 characters');
  }
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required; see .env.example');
  const adminKey = env.ADMIN_KEY?.trim();
  if (adminKey) {
    if (adminKey.length < 32) {
      throw new Error('ADMIN_KEY must have at least 32 characters');
    }
    if (production && !env.ADMIN_DATABASE_URL) {
      throw new Error('ADMIN_KEY requires ADMIN_DATABASE_URL, a role that may change the family data');
    }
  }
  const authUrl = env.CONTACT_SUPABASE_URL?.trim();
  const authKey = env.CONTACT_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (Boolean(authUrl) !== Boolean(authKey)) {
    throw new Error('Set both CONTACT_SUPABASE_URL and CONTACT_SUPABASE_PUBLISHABLE_KEY');
  }
  if (authUrl) {
    const url = new URL(authUrl);
    const allowedLocal = !production && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((!allowedLocal && url.protocol !== 'https:') || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid CONTACT_SUPABASE_URL');
  }
  return {
    port, production, apiReadToken,
    host: env.HOST ?? '0.0.0.0',
    datasetId: env.DATASET_ID ?? 'asrori',
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  };
}
