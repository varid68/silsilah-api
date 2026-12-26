import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * The connection that may change the family data. The rest of the API keeps the read-only
 * role. It connects on the first query, so a server without admin needs no second URL.
 */
@Injectable()
export class AdminPrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    const url = process.env.ADMIN_DATABASE_URL || process.env.DATABASE_URL;
    super({ datasources: { db: { url } } });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
