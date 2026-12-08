import {
  Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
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
}

// Family photos are only for signed-in accounts: every route starts with the session check.
@Controller('memories/photos')
export class MemoriesController {
  constructor(private readonly memories: MemoriesService, private readonly auth: ContactAuthService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Query() query: PhotoListDto, @Headers('authorization') authorization?: string) {
    const userId = await this.auth.userId(authorization);
    return this.memories.list(userId, query.cursor);
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  async create(@Body() body: NewPhotoDto, @Headers('authorization') authorization?: string) {
    const userId = await this.auth.userId(authorization);
    return this.memories.createUpload(userId, body);
  }

  @Post(':id/complete')
  @HttpCode(204)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    const userId = await this.auth.userId(authorization);
    await this.memories.completeUpload(userId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') authorization?: string) {
    const userId = await this.auth.userId(authorization);
    await this.memories.remove(userId, id);
  }
}
