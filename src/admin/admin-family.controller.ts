import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { FamilyService } from '../family.service';
import { AdminRoute } from '../read-access.guard';
import { ChildOrderDto, NewChildDto, NewPersonDto, PersonChangeDto } from './admin-family.dto';
import { AdminFamilyService } from './admin-family.service';
import { AdminKeyGuard } from './admin-key.guard';

@AdminRoute(true)
@UseGuards(AdminKeyGuard)
@Controller('admin')
export class AdminFamilyController {
  constructor(
    private readonly admin: AdminFamilyService,
    private readonly family: FamilyService,
  ) {}

  /** The family as it is now, not the copy kept for the family app. */
  @Get('family')
  async graph() {
    this.family.forgetGraph();

    return { graph: await this.family.graph(), deathDates: await this.family.deathDates() };
  }

  @Get('people/:personId/contact')
  contact(@Param('personId') personId: string) {
    return this.admin.contact(personId);
  }

  @Patch('people/:personId')
  @HttpCode(204)
  async changePerson(@Param('personId') personId: string, @Body() change: PersonChangeDto) {
    await this.admin.changePerson(personId, change);
    this.family.forgetGraph();
  }

  @Delete('people/:personId')
  @HttpCode(204)
  async removePerson(@Param('personId') personId: string) {
    await this.admin.removePerson(personId);
    this.family.forgetGraph();
  }

  @Post('people/:personId/partners')
  async addPartner(@Param('personId') personId: string, @Body() partner: NewPersonDto) {
    const added = await this.admin.addPartner(personId, partner);
    this.family.forgetGraph();

    return added;
  }

  @Post('people/:personId/children')
  async addChild(@Param('personId') personId: string, @Body() child: NewChildDto) {
    const added = await this.admin.addChild(personId, child);
    this.family.forgetGraph();

    return added;
  }

  @Put('unions/:unionId/child-order')
  @HttpCode(204)
  async orderChildren(@Param('unionId') unionId: string, @Body() order: ChildOrderDto) {
    await this.admin.orderChildren(unionId, order.childIds);
    this.family.forgetGraph();
  }
}
