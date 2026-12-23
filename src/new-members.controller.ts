import { Body, Controller, Headers, HttpCode, HttpException, NotFoundException, Post } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, ValidateIf } from 'class-validator';
import { ContactAuthService } from './contact-auth.service';
import { PrismaService } from './prisma.service';
import { TelegramService } from './telegram.service';

const genderLabels: Record<string, string> = { male: 'Laki-laki', female: 'Perempuan' };

// The accounts are shared, so the total is also capped to keep the table small.
const maxPerHour = 30;

const trimmed = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class NewMemberDto {
  @IsIn(['kelahiran', 'pernikahan'])
  kind!: string;

  /** The parent of the child, or the member who got married. */
  @IsString() @Length(1, 100)
  memberId!: string;

  @Transform(trimmed) @IsString() @Length(1, 80)
  name!: string;

  @ValidateIf((body: NewMemberDto) => body.kind === 'kelahiran') @IsIn(['male', 'female'])
  gender?: string;

  @Transform(trimmed) @IsOptional() @IsString() @Length(1, 80)
  hometown?: string;

  @Transform(trimmed) @IsString() @Length(1, 80)
  senderName!: string;
}

@Controller('new-members')
export class NewMembersController {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: ContactAuthService,
    private readonly telegram: TelegramService,
  ) {}

  @Post()
  @HttpCode(204)
  async create(@Body() body: NewMemberDto, @Headers('authorization') authorization?: string) {
    await this.auth.session(authorization);
    const datasetId = process.env.DATASET_ID ?? 'asrori';
    const person = await this.db.person.findFirst({
      where: { id: body.memberId, datasetId, active: true },
      select: { name: true },
    });
    if (!person) throw new NotFoundException('Anggota tidak ditemukan.');

    const birth = body.kind === 'kelahiran';
    const gender = birth && body.gender ? body.gender : null;
    const hometown = !birth && body.hometown ? body.hometown : null;

    const saved = await this.db.$executeRaw`
      INSERT INTO silsilah_feedback.new_member
        (kind, person_id, person_name, name, gender, hometown, sender_name)
      SELECT ${body.kind}, ${body.memberId}, ${person.name}, ${body.name}, ${gender}, ${hometown},
        ${body.senderName}
      WHERE (SELECT count(*) FROM silsilah_feedback.new_member
             WHERE created_at > now() - interval '1 hour') < ${maxPerHour}`;
    if (!saved) throw new HttpException('Terlalu banyak kiriman. Coba lagi nanti.', 429);

    await this.telegram.notify([
      'Laporan anggota baru',
      '',
      `Kabar: ${birth ? 'Kelahiran anak' : 'Pernikahan'}`,
      `${birth ? 'Anak dari' : 'Menikah dengan'}: ${person.name}`,
      `Nama: ${body.name}`,
      ...(gender ? [`Jenis kelamin: ${genderLabels[gender]}`] : []),
      ...(hometown ? [`Kota asal: ${hometown}`] : []),
      `Dari: ${body.senderName}`,
    ].join('\n'));
  }
}
