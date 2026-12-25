import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CategoryMasterService } from '../tools/category-master.service';

@Injectable()
export class SharedEquipmentCategoriesService extends CategoryMasterService {
  constructor(prisma: PrismaService) {
    super(prisma, {
      table: 'shared_equipment_categories',
      subject: 'SharedEquipmentCategory',
      owned: { table: 'shared_equipment', fk: 'category_id', plural: 'units', singular: 'unit' },
    });
  }
}
