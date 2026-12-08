import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

const uploadSeconds = 5 * 60;
const readPeriodSeconds = 60 * 60;

/** Private Cloudflare R2 bucket. Files go straight between the app and R2 through signed URLs. */
@Injectable()
export class PhotoStorageService {
  private client?: S3Client;

  private storage() {
    const accountId = process.env.R2_ACCOUNT_ID?.trim();
    const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
    const bucket = process.env.R2_BUCKET?.trim();
    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
      throw new ServiceUnavailableException('Memori belum tersedia.');
    }

    this.client ??= new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey },
      // R2 rejects the extra checksums that newer SDK versions add by default.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    return { client: this.client, bucket };
  }

  /** The URL only accepts a JPEG of exactly this size. */
  uploadUrl(key: string, size: number) {
    const { client, bucket } = this.storage();
    const command = new PutObjectCommand({
      Bucket: bucket, Key: key, ContentType: 'image/jpeg', ContentLength: size,
    });
    return getSignedUrl(client, command, {
      expiresIn: uploadSeconds,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
  }

  /** Returns the same URL for an hour, so the app's image cache keeps working. */
  readUrl(key: string) {
    const { client, bucket } = this.storage();
    const periodStart = Math.floor(Date.now() / 1000 / readPeriodSeconds) * readPeriodSeconds;
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
      signingDate: new Date(periodStart * 1000),
      expiresIn: 2 * readPeriodSeconds,
    });
  }

  /** Deletes files for good. A file that is already gone is not an error. */
  async remove(keys: string[]) {
    const { client, bucket } = this.storage();
    await Promise.all(keys.map(key => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))));
  }

  /** Size of a stored file, or undefined when it was never uploaded. */
  async size(key: string) {
    const { client, bucket } = this.storage();
    try {
      const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return result.ContentLength;
    } catch (error) {
      if (error instanceof Error && error.name === 'NotFound') return undefined;
      throw error;
    }
  }
}
