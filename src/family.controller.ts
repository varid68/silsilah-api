import { Controller, Get, Header, Headers, Param, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { ContactAuthService } from './contact-auth.service';
import { FamilyService } from './family.service';
import { MemberQueryDto } from './member-query.dto';

@Controller()
export class FamilyController {
  constructor(private readonly family: FamilyService, private readonly auth: ContactAuthService) {}

  @Get('family')
  @Header('Cache-Control', 'private, max-age=30')
  summary() { return this.family.summary(); }

  @Get('tree')
  @Header('Cache-Control', 'private, max-age=30')
  tree() { return this.family.graph(); }

  @Get('haul')
  @Header('Cache-Control', 'private, max-age=30')
  deathDates() { return this.family.deathDates(); }

  @Get('cities')
  @Header('Cache-Control', 'private, max-age=30')
  cities() { return this.family.cities(); }

  @Get('tree/:personId')
  focus(@Param('personId') id: string) { return this.family.focus(id); }

  @Get('tree/:personId/pdf')
  @Header('Cache-Control', 'private, no-store')
  async treePdf(@Param('personId') id: string, @Res({ passthrough: true }) response: Response) {
    const { pdf, fileName } = await this.family.treePdf(id);
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return new StreamableFile(pdf, { type: 'application/pdf', length: pdf.length });
  }

  @Get('members')
  list(@Query() query: MemberQueryDto) { return this.family.list(query); }

  @Get('members/:personId')
  detail(@Param('personId') id: string) { return this.family.focus(id); }

  @Get('members/:personId/phone')
  @Header('Cache-Control', 'private, no-store')
  async phone(@Param('personId') id: string, @Headers('authorization') authorization?: string) {
    await this.auth.session(authorization);
    return this.family.sharedPhone(id);
  }
}
