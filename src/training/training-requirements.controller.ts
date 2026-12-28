import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { TrainingRequirementsService } from './training-requirements.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Training requirements (TRN-02): position x training matrix plus per-worker exceptions. Exceptions follow the worker's
 * visibility (a read-only user only sees workers of their areas). Permission module `training`.
 */
@ApiTags('training')
@Controller()
export class TrainingRequirementsController {
  constructor(private readonly requirements: TrainingRequirementsService) {}

  /** Matrix of positions x trainings. `cells` lists only the required pairs; `legend` is `{M: Mandatory, '-': Not required}`. */
  @Get('training-requirements/matrix')
  @RequirePermission('training.view')
  async matrix(): Promise<{ data: unknown }> {
    return { data: await this.requirements.matrix() };
  }

  /** Toggle one matrix cell. Body: `{position_id, training_id, is_required}`. Idempotent. */
  @Put('training-requirements/position')
  @OwnerOnly() // M12: the position x training matrix is shared by every area
  @RequirePermission('training.update')
  async setPosition(@Body() body: unknown): Promise<{ data: unknown }> {
    return { data: await this.requirements.setPosition(body) };
  }

  /** Per-worker exceptions: the complete list `{data: [...]}` without pagination (capped at 1000). Query: filter[worker_id], filter[training_id], sort. */
  @Get('training-requirements/exceptions')
  @RequirePermission('training.view')
  async indexExceptions(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.requirements.listExceptions(userOf(req), query) };
  }

  /** Add an exception. Body: `{worker_id, training_id, is_required}`. */
  @Post('training-requirements/exceptions')
  @HttpCode(201)
  @RequirePermission('training.create')
  async storeException(@Req() req: Request, @Body() body: unknown): Promise<{ data: unknown }> {
    return { data: await this.requirements.storeException(userOf(req), body) };
  }

  /** Change the rule of an exception. Body: `{is_required}`. */
  @Put('training-requirements/exceptions/:id')
  @RequirePermission('training.update')
  async updateException(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: unknown }> {
    return { data: await this.requirements.updateException(userOf(req), id, body) };
  }

  /** Remove an exception (soft delete); the position rule applies again. */
  @Delete('training-requirements/exceptions/:id')
  @HttpCode(204)
  @RequirePermission('training.delete')
  async destroyException(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.requirements.destroyException(userOf(req), id);
  }

  /**
   * Trainings a worker must have: position requirements with the worker's exceptions applied (an exception beats the position
   * rule). `source` = position | worker. A worker of another area is a 404.
   */
  @Get('workers/:id/required-trainings')
  @RequirePermission('training.view')
  async requiredForWorker(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: unknown }> {
    return { data: await this.requirements.requiredForWorker(userOf(req), id) };
  }
}
