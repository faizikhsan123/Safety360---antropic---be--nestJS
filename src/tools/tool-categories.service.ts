import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CategoryMasterService } from './category-master.service';

@Injectable()
export class ToolCategoriesService extends CategoryMasterService {
  constructor(prisma: PrismaService) {
    super(prisma, {
      table: 'tool_categories',
      subject: 'ToolCategory',
      owned: { table: 'tools', fk: 'tool_category_id', plural: 'tools', singular: 'tool' },
    });
  }
}
