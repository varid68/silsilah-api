import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PhotoStorageService } from './photo-storage.service';
import { PrismaService } from './prisma.service';

const pageSize = 60;
// Named faces come first, so only rarely seen unnamed ones fall off.
const faceLimit = 300;
// The face worker gives up on a photo after this many tries.
const faceAttempts = 3;
// Photos of one account that finish within this many minutes of each other are one upload session.
const uploadSessionMinutes = 10;
const photoKey = (id: string) => `photos/${id}.jpg`;
const thumbnailKey = (id: string) => `thumbnails/${id}.jpg`;
const faceKey = (id: string) => `faces/${id}.jpg`;
const photoNotFound = () => new NotFoundException('Foto tidak ditemukan.');
const eventNotFound = () => new NotFoundException('Acara tidak ditemukan.');

export type NewPhoto = {
  width: number; height: number; size: number; thumbnailSize: number; takenAt?: string;
};

// A camera with a wrong clock must not fail the upload: such a date is simply not kept.
const plausibleDate = (value?: string) => {
  const date = value ? new Date(value) : null;
  return date && date.getUTCFullYear() >= 1900 && date.getTime() <= Date.now() + 86_400_000 ? date : null;
};

type PhotoRow = { id: string; width: number; height: number; created_at: Date; taken_at: Date | null; event_id: string | null };
type EventRow = {
  id: string; name: string; year: number; description: string | null;
  photo_count: number; cover_photo_id: string | null;
};
type SizeRow = { byte_size: number; thumbnail_byte_size: number };
type FaceRow = { id: string; member_id: string | null; photo_count: number; avatar_face_id: string };
type PhotoFaceRow = {
  id: string; person_id: string; member_id: string | null;
  box_x: number; box_y: number; box_width: number; box_height: number;
};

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
      INSERT INTO silsilah_memory.photo
        (id, uploaded_by, width, height, byte_size, thumbnail_byte_size, taken_at)
      VALUES (${id}::uuid, ${userId}::uuid, ${photo.width}, ${photo.height}, ${photo.size}, ${photo.thumbnailSize},
        ${plausibleDate(photo.takenAt)}::timestamptz)`;
    return { id, uploadUrl, thumbnailUploadUrl };
  }

  /**
   * Step 2 of an upload: the photo shows in the gallery once both files really arrived.
   * Answers whether this photo starts a new upload session, so the manager is told once and not
   * for each of the ten photos the app can send in a row.
   */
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

    // Only the request that really completes the photo can start a session: a retry gets no row back.
    const completed = await this.db.$queryRaw<{ starts_session: boolean }[]>`
      UPDATE silsilah_memory.photo SET uploaded_at = now()
      WHERE id = ${id}::uuid AND uploaded_at IS NULL
      RETURNING NOT EXISTS (
        SELECT 1 FROM silsilah_memory.photo AS earlier
        WHERE earlier.uploaded_by = ${userId}::uuid
          AND earlier.uploaded_at > now() - make_interval(mins => ${uploadSessionMinutes}::int)
      ) AS starts_session`;
    return completed[0]?.starts_session ?? false;
  }

  /**
   * Newest first. The cursor is the id of the last photo of the previous page.
   * With a face id, only the photos of that person; with an event id, only the photos of that event.
   */
  async list(cursor?: string, faceId?: string, eventId?: string) {
    const after = cursor ?? null;
    const face = faceId ?? null;
    const event = eventId ?? null;
    const rows = await this.db.$queryRaw<PhotoRow[]>`
      SELECT id, width, height, created_at, taken_at, event_id FROM silsilah_memory.photo
      WHERE uploaded_at IS NOT NULL AND deleted_at IS NULL
        AND (${after}::uuid IS NULL OR (created_at, id) <
          (SELECT created_at, id FROM silsilah_memory.photo WHERE id = ${after}::uuid))
        AND (${face}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM silsilah_memory.face
          JOIN silsilah_memory.face_group AS of_face ON of_face.id = face.group_id
          JOIN silsilah_memory.face_group AS chosen ON chosen.id = ${face}::uuid
          WHERE face.photo_id = photo.id
            AND (of_face.id = chosen.id OR of_face.member_id = chosen.member_id)))
        AND (${event}::uuid IS NULL OR event_id = ${event}::uuid)
      ORDER BY created_at DESC, id DESC
      LIMIT ${pageSize + 1}`;
    const page = rows.slice(0, pageSize);

    const photos = await Promise.all(page.map(async row => ({
      id: row.id,
      width: row.width,
      height: row.height,
      createdAt: row.created_at.toISOString(),
      takenAt: row.taken_at?.toISOString() ?? null,
      eventId: row.event_id,
      url: await this.storage.readUrl(photoKey(row.id)),
      thumbnailUrl: await this.storage.readUrl(thumbnailKey(row.id)),
    })));
    return { photos, nextCursor: rows.length > pageSize ? page[page.length - 1].id : null };
  }

  /** Newest events first. The cover is the newest photo of the event, if it has any. */
  async events() {
    const rows = await this.db.$queryRaw<EventRow[]>`
      SELECT event.id, event.name, event.year, event.description, count(photo.id)::int AS photo_count,
        (array_agg(photo.id ORDER BY photo.created_at DESC, photo.id DESC)
          FILTER (WHERE photo.id IS NOT NULL))[1] AS cover_photo_id
      FROM silsilah_memory.event
      LEFT JOIN silsilah_memory.photo
        ON photo.event_id = event.id AND photo.uploaded_at IS NOT NULL AND photo.deleted_at IS NULL
      GROUP BY event.id
      ORDER BY event.year DESC, event.name, event.id`;
    return Promise.all(rows.map(async row => ({
      id: row.id,
      name: row.name,
      year: row.year,
      description: row.description,
      photoCount: row.photo_count,
      coverThumbnailUrl: row.cover_photo_id ? await this.storage.readUrl(thumbnailKey(row.cover_photo_id)) : null,
    })));
  }

  /**
   * Puts photos in an event, moving those that were in another one, or takes them out of
   * their event when `eventId` is null. Either all photos change or none does.
   */
  async setPhotoEvent(photoIds: string[], eventId: string | null) {
    await this.db.$transaction(async transaction => {
      if (eventId) {
        const found = await transaction.$queryRaw<{ id: string }[]>`
          SELECT id FROM silsilah_memory.event WHERE id = ${eventId}::uuid`;
        if (found.length === 0) throw eventNotFound();
      }
      const changed = await transaction.$queryRaw<{ id: string }[]>`
        UPDATE silsilah_memory.photo SET event_id = ${eventId}::uuid
        WHERE id = ANY(${photoIds}::uuid[]) AND uploaded_at IS NOT NULL AND deleted_at IS NULL
        RETURNING id`;
      if (changed.length !== photoIds.length) throw photoNotFound();
    });
  }

  /**
   * Who is in one photo, from left to right. `faceId` is the id under which that
   * person is listed by `faces`; the box holds shares of the photo's size.
   */
  async photoFaces(photoId: string) {
    const [photo] = await this.db.$queryRaw<{ searching: boolean }[]>`
      SELECT faces_processed_at IS NULL AND face_attempts < ${faceAttempts}::int AS searching
      FROM silsilah_memory.photo
      WHERE id = ${photoId}::uuid AND uploaded_at IS NOT NULL AND deleted_at IS NULL`;
    if (!photo) throw photoNotFound();

    const rows = await this.db.$queryRaw<PhotoFaceRow[]>`
      SELECT face.id, face.box_x, face.box_y, face.box_width, face.box_height, face_group.member_id,
        COALESCE((
          SELECT same.id FROM silsilah_memory.face_group AS same
          WHERE same.member_id = face_group.member_id
          ORDER BY same.created_at, same.id LIMIT 1), face_group.id) AS person_id
      FROM silsilah_memory.face
      JOIN silsilah_memory.face_group ON face_group.id = face.group_id
      WHERE face.photo_id = ${photoId}::uuid
      ORDER BY face.box_x, face.box_y`;

    const faces = await Promise.all(rows.map(async row => ({
      id: row.id,
      faceId: row.person_id,
      memberId: row.member_id,
      box: { x: row.box_x, y: row.box_y, width: row.box_width, height: row.box_height },
      avatarUrl: await this.storage.readUrl(faceKey(row.id)),
    })));
    return { searching: photo.searching, faces };
  }

  async memberPhotoCount(memberId: string) {
    const rows = await this.db.$queryRaw<{ photo_count: number }[]>`
      SELECT count(DISTINCT face.photo_id)::int AS photo_count
      FROM silsilah_memory.face
      JOIN silsilah_memory.face_group ON face_group.id = face.group_id
      JOIN silsilah_memory.photo ON photo.id = face.photo_id
      WHERE face_group.member_id = ${memberId}
        AND photo.uploaded_at IS NOT NULL AND photo.deleted_at IS NULL`;
    return { photoCount: rows[0].photo_count };
  }

  /**
   * One entry per person: groups named after the same member are shown together.
   * With a face id, only that person, also when outside the limit of the list.
   */
  async faces(faceId?: string) {
    const only = faceId ?? null;
    const rows = await this.db.$queryRaw<FaceRow[]>`
      SELECT
        (array_agg(face_group.id ORDER BY face_group.created_at, face_group.id))[1] AS id,
        face_group.member_id,
        count(DISTINCT face.photo_id)::int AS photo_count,
        -- A sure and large face makes the clearest picture.
        (array_agg(face.id ORDER BY face.detection_score * LEAST(face.box_width * photo.width, 240) DESC))[1]
          AS avatar_face_id
      FROM silsilah_memory.face
      JOIN silsilah_memory.face_group ON face_group.id = face.group_id
      JOIN silsilah_memory.photo ON photo.id = face.photo_id
      WHERE photo.uploaded_at IS NOT NULL AND photo.deleted_at IS NULL
        AND (${only}::uuid IS NULL OR face_group.id = ${only}::uuid OR face_group.member_id =
          (SELECT member_id FROM silsilah_memory.face_group WHERE id = ${only}::uuid))
      GROUP BY COALESCE(face_group.member_id, face_group.id::text), face_group.member_id
      ORDER BY (face_group.member_id IS NULL), photo_count DESC, id
      LIMIT ${faceLimit}`;

    const faces = await Promise.all(rows.map(async row => ({
      id: row.id,
      memberId: row.member_id,
      photoCount: row.photo_count,
      avatarUrl: await this.storage.readUrl(faceKey(row.avatar_face_id)),
    })));
    return { faces };
  }

  /**
   * Names a person's face, or removes the name with `null`. Returns the id under
   * which that person is now listed, and the names the controller reports.
   */
  async nameFace(faceId: string, memberId: string | null) {
    const [group] = await this.db.$queryRaw<{ member_id: string | null }[]>`
      SELECT member_id FROM silsilah_memory.face_group WHERE id = ${faceId}::uuid`;
    if (!group) throw new NotFoundException('Wajah tidak ditemukan.');

    let memberName: string | null = null;
    if (memberId !== null) {
      const member = await this.db.person.findFirst({ where: { id: memberId, active: true }, select: { name: true } });
      if (!member) throw new NotFoundException('Anggota tidak ditemukan.');
      memberName = member.name;
    }
    const previous = group.member_id
      ? await this.db.person.findUnique({ where: { id: group.member_id }, select: { name: true } })
      : null;

    await this.db.$executeRaw`
      UPDATE silsilah_memory.face_group SET member_id = ${memberId}
      WHERE id = ${faceId}::uuid OR member_id = ${group.member_id}`;

    const change = { memberName, previousName: previous?.name ?? null, changed: group.member_id !== memberId };
    if (memberId === null) return { id: faceId, ...change };
    const [listed] = await this.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM silsilah_memory.face_group WHERE member_id = ${memberId}
      ORDER BY created_at, id LIMIT 1`;
    return { id: listed.id, ...change };
  }

  /**
   * Who did something, for the family manager. Families share an account, so the member chosen as
   * "Siapa saya?" on the phone comes first. Anyone can choose any member: never use it for access.
   */
  async senderName(username: string, selfId?: string) {
    if (!selfId) return username;
    const member = await this.db.person.findFirst({ where: { id: selfId, active: true }, select: { name: true } });
    return member ? `${member.name} (${username})` : username;
  }

  /** Deletes a photo for good: its files, its face pictures and its rows. */
  async remove(id: string) {
    await this.db.$transaction(async transaction => {
      // The lock waits for the face worker if it is still busy with this photo.
      const [photo] = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id FROM silsilah_memory.photo WHERE id = ${id}::uuid FOR UPDATE`;
      if (!photo) throw photoNotFound();

      const faces = await transaction.$queryRaw<{ id: string; group_id: string }[]>`
        SELECT id, group_id FROM silsilah_memory.face WHERE photo_id = ${id}::uuid`;
      // Files first: if this fails, the rows stay and the photo can be deleted again.
      await this.storage.remove([photoKey(id), thumbnailKey(id), ...faces.map(face => faceKey(face.id))]);

      // Its face rows are deleted with it.
      await transaction.$executeRaw`DELETE FROM silsilah_memory.photo WHERE id = ${id}::uuid`;
      // Groups that had no face outside this photo are now empty.
      const groupIds = faces.map(face => face.group_id);
      await transaction.$executeRaw`
        DELETE FROM silsilah_memory.face_group
        WHERE id = ANY(${groupIds}::uuid[])
          AND NOT EXISTS (SELECT 1 FROM silsilah_memory.face WHERE face.group_id = face_group.id)`;
    }, { timeout: 20_000 });
  }
}
