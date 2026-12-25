import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { toLaravelIso } from '../common/http/laravel-date';
import { permissionsForRole } from './permissions';

export interface MeArea {
  id: number;
  code: string;
  name: string;
}

/** Shape of Laravel MeResource (UserResource + permissions). */
export interface Me {
  id: number;
  name: string;
  email: string;
  role: 'owner' | 'viewer';
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  areas: MeArea[];
  permissions: string[];
}

@Injectable()
export class MeService {
  constructor(private readonly prisma: PrismaService) {}

  async build(userId: number): Promise<Me> {
    const user = await this.prisma.auth_user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    const role: 'owner' | 'viewer' = user.role === 'owner' ? 'owner' : 'viewer';
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role,
      is_active: user.isActive,
      must_change_password: user.mustChangePassword,
      last_login_at: toLaravelIso(user.lastLoginAt),
      areas: await this.accessibleAreas(user.id, role),
      permissions: permissionsForRole(role),
    };
  }

  /**
   * Owner: every area. Viewer: assigned areas (user_areas.user_id references the Laravel users.id, which equals
   * auth_user.id after the cut-over copy; empty until then). Both sorted by code.
   */
  private async accessibleAreas(userId: number, role: 'owner' | 'viewer'): Promise<MeArea[]> {
    let where: { deleted_at: null; id?: { in: bigint[] } } = { deleted_at: null };
    if (role !== 'owner') {
      const links = await this.prisma.user_areas.findMany({ where: { user_id: BigInt(userId) }, select: { area_id: true } });
      where = { deleted_at: null, id: { in: links.map((link) => link.area_id) } };
    }
    const areas = await this.prisma.areas.findMany({ where, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } });
    return areas.map((area) => ({ id: Number(area.id), code: area.code, name: area.name }));
  }
}
