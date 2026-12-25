import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma 7: the connection URL lives here, not in schema.prisma.
// Only ever point DATABASE_URL at safety360_nest / safety360_nest_test (never the Laravel dev DB `safety360`).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
