import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';
/** Route needs no signed-in user (login, csrf-cookie, health, docs). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
