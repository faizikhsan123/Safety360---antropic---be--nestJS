import { BETTER_AUTH_ADMIN_ROLES, BETTER_AUTH_ROLES } from '../src/auth/auth';

describe('Better Auth admin plugin rights (M12)', () => {
  it('the Admin (SPV) role has no plugin rights and adminRoles stays the Super Admin only', () => {
    expect(Object.keys(BETTER_AUTH_ROLES).sort()).toEqual(['owner', 'viewer']);
    expect(BETTER_AUTH_ROLES).not.toHaveProperty('admin');
    expect(BETTER_AUTH_ADMIN_ROLES).toEqual(['owner']);
  });
});
