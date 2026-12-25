import { uniqueViolationErrors } from './unique-violation';

describe('uniqueViolationErrors', () => {
  it('reads Prisma P2002 with columns, a registered constraint, a plain pg error and P2010 raw errors', () => {
    expect(uniqueViolationErrors({ code: 'P2002', meta: { target: ['code'] } })).toEqual({ code: ['The code has already been taken.'] });
    expect(
      uniqueViolationErrors({ code: 'P2002', meta: { driverAdapterError: { cause: { constraint: { fields: ['legal_name'] } } } } }),
    ).toEqual({
      legal_name: ['The legal name has already been taken.'],
    });
    expect(
      uniqueViolationErrors({
        code: 'P2002',
        meta: { driverAdapterError: { cause: { constraint: { index: 'auth_user_email_lower_unique' } } } },
      }),
    ).toEqual({
      email: ['Email already used by another account'],
    });
    expect(uniqueViolationErrors({ code: '23505', constraint: 'workers_uid_unique', detail: 'Key (uid)=(VTS-1) already exists.' })).toEqual(
      {
        uid: ['The uid has already been taken.'],
      },
    );
    expect(uniqueViolationErrors({ code: '23505', detail: 'Key (lower(email::text))=(x@y) already exists.' })).toEqual({
      email: ['The email has already been taken.'],
    });
    expect(uniqueViolationErrors({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '23505' } } } })).toEqual({
      record: ['The record has already been taken.'],
    });
  });

  it('is null for anything else (so other errors keep their own mapping)', () => {
    expect(uniqueViolationErrors({ code: 'P2025' })).toBeNull();
    expect(uniqueViolationErrors({ code: '23503' })).toBeNull();
    expect(uniqueViolationErrors('boom')).toBeNull();
  });
});
