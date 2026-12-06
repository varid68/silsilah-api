import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppShareController } from './app-share.controller';
import { ContactAuthController } from './contact-auth.controller';
import { ContactAuthService } from './contact-auth.service';
import { FamilyController } from './family.controller';
import { FamilyService } from './family.service';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma.service';
import { ReadAccessGuard } from './read-access.guard';

@Module({
  controllers: [AppShareController, ContactAuthController, FamilyController, HealthController],
  providers: [PrismaService, FamilyService, ContactAuthService, { provide: APP_GUARD, useClass: ReadAccessGuard }],
})
export class AppModule {}
