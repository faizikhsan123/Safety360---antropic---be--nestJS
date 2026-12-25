import type { PrismaService } from '../../src/prisma/prisma.service';

export const PDF_HEAD = '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
export const pdfBytes = (pad = 0): Buffer => Buffer.from(PDF_HEAD + ' '.repeat(pad));

/** The two Tech Docs roots are the areas with the codes GAS and IC (the master tables are emptied by the specs, so create them here). */
export async function seedRootAreas(prisma: PrismaService): Promise<{ gas: number; ic: number }> {
  await prisma.areas.createMany({
    data: [
      { code: 'GAS', name: 'Gas Analyzer' },
      { code: 'IC', name: 'I&C' },
    ],
  });
  const rows = await prisma.areas.findMany({ where: { code: { in: ['GAS', 'IC'] } } });
  const id = (code: string) => Number(rows.find((r) => r.code === code)!.id);
  return { gas: id('GAS'), ic: id('IC') };
}

/**
 * A non-owner account with techdoc.manage (Laravel `givePermissionTo('techdoc.manage')` on a viewer): a role of its own that holds
 * techdoc.view + techdoc.manage, assigned through auth_user.role. Call once per spec file, then `PermissionsService.sync()` resets the cache.
 */
export async function seedManagerRole(prisma: PrismaService, name = 'techdoc-manager'): Promise<void> {
  const now = new Date();
  await prisma.roles.create({ data: { name, guard_name: 'web', created_at: now, updated_at: now } });
  const role = await prisma.roles.findFirstOrThrow({ where: { name, guard_name: 'web' } });
  const perms = await prisma.permissions.findMany({ where: { name: { in: ['techdoc.view', 'techdoc.manage'] }, guard_name: 'web' } });
  await prisma.role_has_permissions.createMany({ data: perms.map((p) => ({ role_id: role.id, permission_id: p.id })) });
}

export async function dropManagerRole(prisma: PrismaService, name = 'techdoc-manager'): Promise<void> {
  const role = await prisma.roles.findFirst({ where: { name } });
  if (!role) return;
  await prisma.role_has_permissions.deleteMany({ where: { role_id: role.id } });
  await prisma.roles.delete({ where: { id: role.id } });
}
