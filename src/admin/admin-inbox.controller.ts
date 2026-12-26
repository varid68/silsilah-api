import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsString, Length, Max, Min } from 'class-validator';
import { AdminRoute } from '../read-access.guard';
import { AdminKeyGuard } from './admin-key.guard';
import { AdminPrismaService } from './admin-prisma.service';

const trimmed = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class StatusDto {
  @IsIn(['baru', 'selesai', 'ditolak'])
  status!: string;
}

class EventDto {
  @Transform(trimmed) @IsString() @Length(1, 100)
  name!: string;

  @IsInt() @Min(1900) @Max(2200)
  year!: number;
}

/** What the family sends from the app, and the events of the photo gallery. */
@AdminRoute(true)
@UseGuards(AdminKeyGuard)
@Controller('admin')
export class AdminInboxController {
  constructor(private readonly db: AdminPrismaService) {}

  @Get('feedback')
  async feedback() {
    const corrections = await this.db.$queryRaw`
      SELECT id, created_at AS "createdAt", status, person_id AS "personId", person_name AS "personName",
        topic, message, sender_name AS "senderName", sender_phone AS "senderPhone"
      FROM silsilah_feedback.correction ORDER BY created_at DESC`;
    const newMembers = await this.db.$queryRaw`
      SELECT id, created_at AS "createdAt", status, kind, person_id AS "personId",
        person_name AS "personName", name, gender, hometown, sender_name AS "senderName"
      FROM silsilah_feedback.new_member ORDER BY created_at DESC`;

    return { corrections, newMembers };
  }

  @Patch('feedback/corrections/:id')
  @HttpCode(204)
  async correctionStatus(@Param('id', ParseUUIDPipe) id: string, @Body() body: StatusDto) {
    this.mustExist(await this.db.$executeRaw`
      UPDATE silsilah_feedback.correction SET status = ${body.status} WHERE id = ${id}::uuid`);
  }

  @Patch('feedback/new-members/:id')
  @HttpCode(204)
  async newMemberStatus(@Param('id', ParseUUIDPipe) id: string, @Body() body: StatusDto) {
    this.mustExist(await this.db.$executeRaw`
      UPDATE silsilah_feedback.new_member SET status = ${body.status} WHERE id = ${id}::uuid`);
  }

  @Get('events')
  async events() {
    const events = await this.db.$queryRaw`
      SELECT event.id, event.name, event.year, count(photo.id)::int AS "photoCount"
      FROM silsilah_memory.event
      LEFT JOIN silsilah_memory.photo
        ON photo.event_id = event.id AND photo.uploaded_at IS NOT NULL AND photo.deleted_at IS NULL
      GROUP BY event.id
      ORDER BY event.year DESC, event.name, event.id`;

    return { events };
  }

  @Post('events')
  async addEvent(@Body() event: EventDto) {
    const [added] = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO silsilah_memory.event (name, year) VALUES (${event.name}, ${event.year}) RETURNING id`;

    return added;
  }

  @Patch('events/:id')
  @HttpCode(204)
  async changeEvent(@Param('id', ParseUUIDPipe) id: string, @Body() event: EventDto) {
    this.mustExist(await this.db.$executeRaw`
      UPDATE silsilah_memory.event SET name = ${event.name}, year = ${event.year} WHERE id = ${id}::uuid`);
  }

  private mustExist(changedRows: number) {
    if (changedRows === 0) {
      throw new NotFoundException('Data tidak ditemukan.');
    }
  }
}
