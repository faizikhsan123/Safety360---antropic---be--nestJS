import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../auth/require-permission.decorator';
import { SettingsService, type Settings } from './settings.service';

@ApiTags('Settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Get app settings: `{data: {max_hours_per_day, tbm_repeat_days}}`. */
  @Get()
  @RequirePermission('settings.view')
  async show(): Promise<{ data: Settings }> {
    return { data: await this.settings.all() };
  }

  /** Update app settings (both keys required). */
  @Put()
  @RequirePermission('settings.update')
  async update(@Body() body: unknown): Promise<{ data: Settings }> {
    return { data: await this.settings.update(body) };
  }
}
