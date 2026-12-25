import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { masterOptionsAll, type Labelled } from '../master/master-options';
import { PrismaService } from '../prisma/prisma.service';
import { ATTACHMENT_LIMITS } from './attachment-limits';

/** Lists for dropdowns. Any signed-in user may read them (Laravel: no `can:` on these two routes). */
@ApiTags('Meta')
@Controller('meta')
export class MetaController {
  constructor(private readonly prisma: PrismaService) {}

  /** Upload limits per record, the same for every module: images and files are counted separately (deleted ones do not count). */
  @Get('attachment-limits')
  attachmentLimits(): { data: typeof ATTACHMENT_LIMITS } {
    return { data: { ...ATTACHMENT_LIMITS } };
  }

  /**
   * Fixed option lists (stat_group, tna_group, shr_group, training_group, equipment_status, ...) plus
   * `plant_area` = [{value: plant area id, label: name}] and `tool_template` = [{value: template id, label: name}] of the
   * templates that have at least one tool.
   */
  @Get('enums')
  async enums(): Promise<{ data: Record<string, readonly string[] | Labelled[] | { value: number; label: string }[]> }> {
    const templates = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT t.id, t.name FROM tool_templates t
      WHERE t.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM tool_template_items i WHERE i.tool_template_id = t.id AND i.deleted_at IS NULL)
      ORDER BY lower(t.name), t.id`;
    const plantAreas = await this.prisma.$queryRaw<{ id: bigint; name: string }[]>`
      SELECT id, name FROM plant_areas WHERE deleted_at IS NULL ORDER BY sort_order, lower(name)`;
    const option = (row: { id: bigint; name: string }) => ({ value: Number(row.id), label: row.name });
    return { data: { ...masterOptionsAll(), tool_template: templates.map(option), plant_area: plantAreas.map(option) } };
  }
}
