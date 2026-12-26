import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminFamilyController } from './admin/admin-family.controller';
import { AdminFamilyService } from './admin/admin-family.service';
import { AdminInboxController } from './admin/admin-inbox.controller';
import { AdminPrismaService } from './admin/admin-prisma.service';
import { AppShareController } from './app-share.controller';
import { ContactAuthController } from './contact-auth.controller';
import { ContactAuthService } from './contact-auth.service';
import { CorrectionsController } from './corrections.controller';
import { FamilyController } from './family.controller';
import { FamilyService } from './family.service';
import { HealthController } from './health.controller';
import { MemoriesController } from './memories.controller';
import { MemoriesService } from './memories.service';
import { NewMembersController } from './new-members.controller';
import { PhotoStorageService } from './photo-storage.service';
import { PrismaService } from './prisma.service';
import { ReadAccessGuard } from './read-access.guard';
import { TelegramService } from './telegram.service';

@Module({
  controllers: [
    AppShareController, ContactAuthController, CorrectionsController, FamilyController, HealthController,
    MemoriesController, NewMembersController, AdminFamilyController, AdminInboxController,
  ],
  providers: [
    PrismaService, FamilyService, ContactAuthService, MemoriesService, PhotoStorageService, TelegramService,
    AdminPrismaService, AdminFamilyService,
    { provide: APP_GUARD, useClass: ReadAccessGuard },
  ],
})
export class AppModule {}
