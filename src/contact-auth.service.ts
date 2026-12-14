import { HttpException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from './prisma.service';

const invalidSession = () => new UnauthorizedException('Sesi tidak aktif. Silakan masuk kembali.');
const invalidCredentials = () => new UnauthorizedException('Username atau kata sandi tidak cocok.');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const idleDays = 30;

function readToken(header?: string) {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(header ?? '')?.[1];
  if (!token) throw invalidSession();
  return hash(token);
}

type Account = { user_id: string; email: string };
type Session = { expires_at: Date };
type NamedSession = Session & { username: string };

@Injectable()
export class ContactAuthService {
  // Fixed, bounded windows per process. Supabase also limits password sign-ins.
  private windowEnd = 0;
  private attempts = 0;
  private readonly byIp = new Map<string, number>();

  constructor(private readonly db: PrismaService) {}

  private limitLogin(ip: string) {
    const now = Date.now();
    if (now >= this.windowEnd) {
      this.windowEnd = now + 60_000;
      this.attempts = 0;
      this.byIp.clear();
    }
    const count = this.byIp.get(ip) ?? 0;
    if (count >= 20 || this.attempts >= 100) {
      throw new HttpException('Terlalu banyak percobaan. Coba lagi dalam satu menit.', 429);
    }
    this.attempts += 1;
    this.byIp.set(ip, count + 1);
  }

  async login(username: string, password: string, ip: string) {
    this.limitLogin(ip);
    const origin = process.env.CONTACT_SUPABASE_URL?.trim();
    const key = process.env.CONTACT_SUPABASE_PUBLISHABLE_KEY?.trim();
    if (!origin || !key) throw new ServiceUnavailableException('Layanan masuk belum tersedia.');

    const [account] = await this.db.$queryRaw<Account[]>`
      SELECT user_id, email FROM silsilah_auth.contact_account
      WHERE username = ${username} AND enabled`;
    if (!account) throw invalidCredentials();

    // Supabase manages the password. Its tokens are never sent to the app or stored here.
    let response: Response;
    try {
      response = await fetch(new URL('/auth/v1/token?grant_type=password', origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: account.email, password }),
      });
    } catch {
      throw new ServiceUnavailableException('Layanan masuk belum tersedia.');
    }
    if (response.status === 429) throw new HttpException('Terlalu banyak percobaan. Coba lagi nanti.', 429);
    if ([400, 403, 422].includes(response.status)) throw invalidCredentials();
    if (!response.ok) throw new ServiceUnavailableException('Layanan masuk belum tersedia.');
    const result = await response.json().catch(() => null) as { user?: { id?: unknown } } | null;
    if (result?.user?.id !== account.user_id) throw invalidCredentials();

    const token = randomBytes(32).toString('hex');
    await this.db.$executeRaw`DELETE FROM silsilah_auth.contact_session WHERE expires_at <= now()`;
    const [session] = await this.db.$queryRaw<Session[]>`
      INSERT INTO silsilah_auth.contact_session (token_hash, user_id, expires_at)
      SELECT ${hash(token)}, user_id, now() + make_interval(days => ${idleDays}::int)
      FROM silsilah_auth.contact_account
      WHERE user_id = ${account.user_id}::uuid AND enabled
      RETURNING expires_at`;
    if (!session) throw invalidCredentials();
    return { token, expiresAt: session.expires_at.toISOString(), username };
  }

  async session(authorization?: string, touch = true) {
    const tokenHash = readToken(authorization);
    const [session] = touch ? await this.db.$queryRaw<NamedSession[]>`
      UPDATE silsilah_auth.contact_session AS session
      SET expires_at = GREATEST(session.expires_at, now() + make_interval(days => ${idleDays}::int))
      FROM silsilah_auth.contact_account AS account
      WHERE session.token_hash = ${tokenHash} AND session.expires_at > now()
        AND session.user_id = account.user_id AND account.enabled
      RETURNING session.expires_at, account.username` : await this.db.$queryRaw<NamedSession[]>`
      SELECT session.expires_at, account.username FROM silsilah_auth.contact_session AS session
      JOIN silsilah_auth.contact_account AS account USING (user_id)
      WHERE session.token_hash = ${tokenHash} AND session.expires_at > now() AND account.enabled`;
    if (!session) throw invalidSession();
    return { expiresAt: session.expires_at.toISOString(), username: session.username };
  }

  /** The signed-in account, and whether it may delete photos and name faces. */
  async account(authorization?: string) {
    await this.session(authorization);
    const [account] = await this.db.$queryRaw<{ user_id: string; username: string; can_manage: boolean }[]>`
      SELECT account.user_id, account.username, account.can_manage FROM silsilah_auth.contact_session AS session
      JOIN silsilah_auth.contact_account AS account USING (user_id)
      WHERE session.token_hash = ${readToken(authorization)}`;
    if (!account) throw invalidSession();
    return { userId: account.user_id, username: account.username, canManage: account.can_manage };
  }

  async logout(authorization?: string) {
    const tokenHash = readToken(authorization);
    await this.db.$executeRaw`DELETE FROM silsilah_auth.contact_session WHERE token_hash = ${tokenHash}`;
  }
}
