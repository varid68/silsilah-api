import {
  Body, Controller, Delete, ForbiddenException, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';
import { ContactAuthService } from './contact-auth.service';
import { MemoriesService } from './memories.service';

// The app resizes photos before uploading, so these limits leave plenty of room.
const maxSide = 10_000;
const maxPhotoBytes = 5_000_000;
const maxThumbnailBytes = 300_000;

class NewPhotoDto {
  @IsInt() @Min(1) @Max(maxSide)
  width!: number;

  @IsInt() @Min(1) @Max(maxSide)
  height!: number;

  @IsInt() @Min(1) @Max(maxPhotoBytes)
  size!: number;

  @IsInt() @Min(1) @Max(maxThumbnailBytes)
  thumbnailSize!: number;
}

class PhotoListDto {
  @IsOptional() @IsUUID()
  cursor?: string;

  @IsOptional() @IsUUID()
  faceId?: string;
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

// Family photos are only for signed-in accounts: every route starts with the session check.
@Controller('memories')
export class MemoriesController {
  constructor(private readonly memories: MemoriesService, private readonly auth: ContactAuthService) {}

  @Get('photos')
  @Header('Cache-Control', 'private, no-store')
  async list(@Query() query: PhotoListDto, @Headers('authorization') authorization?: string) {
    const { canManage } = await this.auth.account(authorization);
    return { ...await this.memories.list(query.cursor, query.faceId), canManage };
  }

  @Post('photos')
  @Header('Cache-Control', 'private, no-store')
  async create(@Body() body: NewPhotoDto, @Headers('authorization') authorization?: string) {
    const { userId } = await this.auth.account(authorization);
    return this.memories.createUpload(userId, body);
  }

  @Post('photos/:id/complete')
  @HttpCode(204)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    const { userId } = await this.auth.account(authorization);
    await this.memories.completeUpload(userId, id);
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
  ) {
    await this.requireManager(authorization);
    return this.memories.nameFace(id, body.memberId);
  }

  @Delete('photos/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    await this.requireManager(authorization);
    await this.memories.remove(id);
  }

  private async requireManager(authorization?: string) {
    const { canManage } = await this.auth.account(authorization);
    if (!canManage) throw new ForbiddenException('Akun ini tidak boleh mengubah foto atau nama wajah.');
  }
}
