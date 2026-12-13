import { Body, Controller, Headers, HttpCode, HttpException, NotFoundException, Post } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { ContactAuthService } from './contact-auth.service';
import { PrismaService } from './prisma.service';
import { TelegramService } from './telegram.service';

const topics = ['nama', 'hubungan', 'domisili', 'nomor_hp', 'wafat', 'lainnya'];

const topicLabels: Record<string, string> = {
  nama: 'Nama', hubungan: 'Hubungan keluarga', domisili: 'Domisili',
  nomor_hp: 'Nomor HP', wafat: 'Wafat', lainnya: 'Lainnya',
};

// The accounts are shared, so the total is also capped to keep the table small.
const maxPerHour = 30;

const trimmed = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class CorrectionDto {
  @IsString() @Length(1, 100)
  memberId!: string;

  @IsIn(topics)
  topic!: string;

  @Transform(trimmed) @IsString() @Length(1, 500)
  message!: string;

  @Transform(trimmed) @IsString() @Length(1, 80)
  senderName!: string;

  @Transform(trimmed) @IsOptional() @Matches(/^(?=.{8,20}$)\+?[0-9 ()-]+$/)
  senderPhone?: string;
}

@Controller('corrections')
export class CorrectionsController {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: ContactAuthService,
    private readonly telegram: TelegramService,
  ) {}

  @Post()
  @HttpCode(204)
  async create(@Body() body: CorrectionDto, @Headers('authorization') authorization?: string) {
    await this.auth.session(authorization);
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    const person = await this.db.person.findFirst({
      where: { id: body.memberId, datasetId, active: true },
      select: { name: true },
    });
    if (!person) throw new NotFoundException('Anggota tidak ditemukan.');

    const saved = await this.db.$executeRaw`
      INSERT INTO silsilah_feedback.correction
        (person_id, person_name, topic, message, sender_name, sender_phone)
      SELECT ${body.memberId}, ${person.name}, ${body.topic}, ${body.message},
        ${body.senderName}, ${body.senderPhone ?? null}
      WHERE (SELECT count(*) FROM silsilah_feedback.correction
             WHERE created_at > now() - interval '1 hour') < ${maxPerHour}`;
    if (!saved) throw new HttpException('Terlalu banyak kiriman. Coba lagi nanti.', 429);

    // The sender's phone number stays in the database and is not sent to Telegram.
    await this.telegram.notify([
      'Koreksi data baru',
      '',
      `Anggota: ${person.name}`,
      `Topik: ${topicLabels[body.topic]}`,
      `Pesan: ${body.message}`,
      `Dari: ${body.senderName}`,
      ...(body.senderPhone ? ['Pengirim menyertakan nomor HP (lihat di database).'] : []),
    ].join('\n'));
  }
}
