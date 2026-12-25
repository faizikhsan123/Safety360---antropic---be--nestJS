import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { USER_SELECT, UserPresenter, type MeResource } from '../users/user.resource';
import { PermissionsService } from './permissions.service';

export type Me = MeResource;

@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presenter: UserPresenter,
    private readonly permissions: PermissionsService,
  ) {}

  /** Laravel MeResource: the account, its areas and its permission names (from the spatie tables, sorted). */
  async build(userId: number): Promise<Me> {
    const user = await this.prisma.auth_user.findFirst({ where: { id: userId, deletedAt: null }, select: USER_SELECT });
    if (!user) throw new UnauthorizedException();
    const [resource] = await this.presenter.present([user]);
    return { ...resource, permissions: await this.permissions.forRole(user.role) };
  }
}
