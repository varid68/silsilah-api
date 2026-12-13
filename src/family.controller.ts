import { Controller, Get, Header, Headers, Param, Query } from '@nestjs/common';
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
