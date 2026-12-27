import {
  Body, Controller, Delete, ForbiddenException, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf,
} from 'class-validator';
import { ContactAuthService } from './contact-auth.service';
import { MemoriesService } from './memories.service';
import { TelegramService } from './telegram.service';

// The app resizes photos before uploading, so these limits leave plenty of room.
const maxSide = 10_000;
const maxPhotoBytes = 5_000_000;
const maxThumbnailBytes = 300_000;
const maxPhotosPerChange = 100;
const deleteSessionMs = 10 * 60_000;

// Set UPLOADS_ENABLED=false to stop new uploads, for example when storage is nearly full.
const uploadsEnabled = () => process.env.UPLOADS_ENABLED?.trim().toLowerCase() !== 'false';

class NewPhotoDto {
  @IsInt() @Min(1) @Max(maxSide)
  width!: number;

  @IsInt() @Min(1) @Max(maxSide)
  height!: number;

  @IsInt() @Min(1) @Max(maxPhotoBytes)
  size!: number;

  @IsInt() @Min(1) @Max(maxThumbnailBytes)
  thumbnailSize!: number;

  @IsOptional() @IsISO8601()
  takenAt?: string;
}

class PhotoListDto {
  @IsOptional() @IsUUID()
  cursor?: string;

  @IsOptional() @IsUUID()
  faceId?: string;

  @IsOptional() @IsUUID()
  eventId?: string;
}

class FaceListDto {
  @IsOptional() @IsUUID()
  id?: string;
}

class FaceNameDto {
  // `null` removes the name.
  @ValidateIf((body: FaceNameDto) => body.memberId !== null)
  @IsString() @Length(1, 100)
  memberId!: string | null;
}

class PhotoEventDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(maxPhotosPerChange) @ArrayUnique() @IsUUID('all', { each: true })
  photoIds!: string[];

  // `null` takes the photos out of their event.
  @ValidateIf((body: PhotoEventDto) => body.eventId !== null)
  @IsUUID()
  eventId!: string | null;
}

// Only names of members, who are already public in the app: never a face picture or a photo.
function faceNameMessage(sender: string, memberName: string | null, previousName: string | null) {
  if (memberName === null) return `Nama wajah dihapus\n\nAnggota: ${previousName ?? 'yang sudah tidak ada'}\nOleh: ${sender}`;
  const lines = ['Wajah diberi nama', '', `Anggota: ${memberName}`];
  if (previousName) lines.push(`Sebelumnya: ${previousName}`);
  lines.push(`Oleh: ${sender}`);
  return lines.join('\n');
}

// Family photos are only for signed-in accounts: every route that gives out photos or faces
// starts with the session check.
@Controller('memories')
export class MemoriesController {
  // When each sender was last reported for deleting. A deleted photo leaves no row to look this up in.
  // Kept per process: a restart can only cause one message too many.
  private readonly deletesReported = new Map<string, number>();

  constructor(
    private readonly memories: MemoriesService,
    private readonly auth: ContactAuthService,
    private readonly telegram: TelegramService,
  ) {}

  // Open without a session, so the app can tell a guest that there is something to sign in for.
  // It answers with a number only.
  @Get('members/:memberId/photo-count')
  @Header('Cache-Control', 'private, no-store')
  memberPhotoCount(@Param('memberId') memberId: string) {
    return this.memories.memberPhotoCount(memberId);
  }

  @Get('photos')
  @Header('Cache-Control', 'private, no-store')
  async list(@Query() query: PhotoListDto, @Headers('authorization') authorization?: string) {
    const { canManage } = await this.auth.account(authorization);
    const page = await this.memories.list(query.cursor, query.faceId, query.eventId);
    return { ...page, canManage, uploadEnabled: uploadsEnabled() };
  }

  @Get('events')
  @Header('Cache-Control', 'private, no-store')
  async events(@Headers('authorization') authorization?: string) {
    const { canManage } = await this.auth.account(authorization);
    return { events: await this.memories.events(), canManage };
  }

  @Post('photos')
  @Header('Cache-Control', 'private, no-store')
  async create(@Body() body: NewPhotoDto, @Headers('authorization') authorization?: string) {
    const { userId } = await this.auth.account(authorization);
    // 503, which released apps already show as "Memori is not available".
    if (!uploadsEnabled()) throw new ServiceUnavailableException('Unggah foto sedang dimatikan.');
    return this.memories.createUpload(userId, body);
  }

  @Post('photos/:id/complete')
  @HttpCode(204)
  async complete(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-member-id') selfId?: string,
  ) {
    const { userId, username } = await this.auth.account(authorization);
    const startsSession = await this.memories.completeUpload(userId, id);
    // Nothing of the photo itself is sent: only who uploaded.
    if (startsSession) {
      const sender = await this.memories.senderName(username, selfId);
      await this.telegram.notify(`Foto baru diunggah\n\nOleh: ${sender}`);
    }
  }

  @Get('photos/:id/faces')
  @Header('Cache-Control', 'private, no-store')
  async photoFaces(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    await this.auth.account(authorization);
    return this.memories.photoFaces(id);
  }

  @Get('faces')
  @Header('Cache-Control', 'private, no-store')
  async faces(@Query() query: FaceListDto, @Headers('authorization') authorization?: string) {
    const { canManage } = await this.auth.account(authorization);
    return { ...await this.memories.faces(query.id), canManage };
  }

  @Post('faces/:id/name')
  @HttpCode(200)
  async nameFace(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: FaceNameDto,
    @Headers('authorization') authorization?: string,
    @Headers('x-member-id') selfId?: string,
  ) {
    const { username } = await this.requireManager(authorization);
    const { changed, memberName, previousName, ...listed } = await this.memories.nameFace(id, body.memberId);
    // Only a name that really changed is worth a message: the app may repeat a request.
    if (changed) {
      const sender = await this.memories.senderName(username, selfId);
      await this.telegram.notify(faceNameMessage(sender, memberName, previousName));
    }
    return listed;
  }

  @Post('photos/event')
  @HttpCode(204)
  async setPhotoEvent(@Body() body: PhotoEventDto, @Headers('authorization') authorization?: string) {
    await this.requireManager(authorization);
    await this.memories.setPhotoEvent(body.photoIds, body.eventId);
  }

  @Delete('photos/:id')
  @HttpCode(204)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-member-id') selfId?: string,
  ) {
    const { username } = await this.requireManager(authorization);
    await this.memories.remove(id);

    // The app deletes a selection one by one: that is told once, like a series of uploads.
    const sender = await this.memories.senderName(username, selfId);
    if (Date.now() - (this.deletesReported.get(sender) ?? 0) < deleteSessionMs) return;
    this.deletesReported.set(sender, Date.now());
    await this.telegram.notify(`Foto dihapus\n\nOleh: ${sender}`);
  }

  private async requireManager(authorization?: string) {
    const { canManage, username } = await this.auth.account(authorization);
    if (!canManage) throw new ForbiddenException('Akun ini tidak boleh mengubah foto, acara, atau nama wajah.');
    return { username };
  }
}
