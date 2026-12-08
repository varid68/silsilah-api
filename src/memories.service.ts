import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PhotoStorageService } from './photo-storage.service';
import { PrismaService } from './prisma.service';

const pageSize = 60;
const photoKey = (id: string) => `photos/${id}.jpg`;
const thumbnailKey = (id: string) => `thumbnails/${id}.jpg`;
const photoNotFound = () => new NotFoundException('Foto tidak ditemukan.');

export type NewPhoto = { width: number; height: number; size: number; thumbnailSize: number };

type PhotoRow = { id: string; uploaded_by: string; width: number; height: number; created_at: Date };
type SizeRow = { byte_size: number; thumbnail_byte_size: number };

@Injectable()
export class MemoriesService {
  constructor(private readonly db: PrismaService, private readonly storage: PhotoStorageService) {}

  /** Step 1 of an upload: the app then sends both files to the returned URLs. */
  async createUpload(userId: string, photo: NewPhoto) {
    const id = randomUUID();
    const [uploadUrl, thumbnailUploadUrl] = await Promise.all([
      this.storage.uploadUrl(photoKey(id), photo.size),
      this.storage.uploadUrl(thumbnailKey(id), photo.thumbnailSize),
    ]);
    await this.db.$executeRaw`
      INSERT INTO silsilah_memory.photo (id, uploaded_by, width, height, byte_size, thumbnail_byte_size)
      VALUES (${id}::uuid, ${userId}::uuid, ${photo.width}, ${photo.height}, ${photo.size}, ${photo.thumbnailSize})`;
    return { id, uploadUrl, thumbnailUploadUrl };
  }

  /** Step 2 of an upload: the photo shows in the gallery once both files really arrived. */
  async completeUpload(userId: string, id: string) {
    const [photo] = await this.db.$queryRaw<SizeRow[]>`
      SELECT byte_size, thumbnail_byte_size FROM silsilah_memory.photo
      WHERE id = ${id}::uuid AND uploaded_by = ${userId}::uuid AND deleted_at IS NULL`;
    if (!photo) throw photoNotFound();

    const [size, thumbnailSize] = await Promise.all([
      this.storage.size(photoKey(id)),
      this.storage.size(thumbnailKey(id)),
    ]);
    if (size !== photo.byte_size || thumbnailSize !== photo.thumbnail_byte_size) {
      throw new ConflictException('Unggahan belum lengkap. Coba unggah lagi.');
    }

    await this.db.$executeRaw`
      UPDATE silsilah_memory.photo SET uploaded_at = now()
      WHERE id = ${id}::uuid AND uploaded_at IS NULL`;
  }

  /** Newest first. The cursor is the id of the last photo of the previous page. */
  async list(userId: string, cursor?: string) {
    const after = cursor ?? null;
    const rows = await this.db.$queryRaw<PhotoRow[]>`
      SELECT id, uploaded_by, width, height, created_at FROM silsilah_memory.photo
      WHERE uploaded_at IS NOT NULL AND deleted_at IS NULL
        AND (${after}::uuid IS NULL OR (created_at, id) <
          (SELECT created_at, id FROM silsilah_memory.photo WHERE id = ${after}::uuid))
      ORDER BY created_at DESC, id DESC
      LIMIT ${pageSize + 1}`;
    const page = rows.slice(0, pageSize);

    const photos = await Promise.all(page.map(async row => ({
      id: row.id,
      width: row.width,
      height: row.height,
      createdAt: row.created_at.toISOString(),
      url: await this.storage.readUrl(photoKey(row.id)),
      thumbnailUrl: await this.storage.readUrl(thumbnailKey(row.id)),
      canDelete: row.uploaded_by === userId,
    })));
    return { photos, nextCursor: rows.length > pageSize ? page[page.length - 1].id : null };
  }

  /** Only the account that uploaded a photo may remove it. The files are kept for now. */
  async remove(userId: string, id: string) {
    const removed = await this.db.$executeRaw`
      UPDATE silsilah_memory.photo SET deleted_at = now()
      WHERE id = ${id}::uuid AND uploaded_by = ${userId}::uuid AND deleted_at IS NULL`;
    if (!removed) throw photoNotFound();
  }
}
