import * as bcrypt from 'bcryptjs';

/** Laravel's BCRYPT_ROUNDS default is 12 (config/hashing.php). */
export const BCRYPT_ROUNDS = 12;

/**
 * Better Auth password hasher. Writes bcrypt with the Laravel prefix ($2y$) so that a rollback to Laravel (Hash::check)
 * keeps working for passwords changed on the Nest side.
 */
export async function hashPassword(password: string): Promise<string> {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  return hash.replace(/^\$2[abxy]\$/, '$2y$');
}

/** Verifies bcrypt hashes with any revision prefix ($2y$ from Laravel/PHP, $2a$, $2b$). */
export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}
