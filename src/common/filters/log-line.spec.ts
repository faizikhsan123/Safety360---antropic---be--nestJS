import { logLine } from './all-exceptions.filter';

describe('logLine (no data values in 5xx logs)', () => {
  it('keeps the message and stack of an ordinary error', () => {
    const err = new Error('boom');
    expect(logLine(err)).toEqual({ text: 'boom', stack: err.stack });
  });

  it('reduces a Prisma error to its class and code, dropping the quoted values and the stack', () => {
    const err = Object.assign(new Error('Invalid `prisma.users.create()`: Unique constraint failed on (email) = (secret@example.com)'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      clientVersion: '7.0.0',
    });
    const line = logLine(err);
    expect(line.text).toBe('PrismaClientKnownRequestError P2002 (database error details withheld from the log)');
    expect(line.text).not.toContain('secret@example.com');
    expect(line.stack).toBeUndefined();
  });

  it('treats a pg driver error (detail field) the same way', () => {
    const err = Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: 'Key (email)=(a@b.c) already exists.',
      severity: 'ERROR',
    });
    expect(logLine(err).text).not.toContain('a@b.c');
  });
});
