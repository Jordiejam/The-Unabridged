import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, serial, text, timestamp, varchar } from 'drizzle-orm/pg-core';

import { apiKeys } from './api-keys';
import { users } from './auth';

/** An approval waiting to be exchanged for tokens. Kept after use so a replayed code can be recognised. */
export const mcpOauthCodes = pgTable(
  'mcp_oauth_codes',
  {
    id: serial('id').primaryKey(),
    codeHash: varchar('code_hash', { length: 64 }).notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    clientName: varchar('client_name', { length: 100 }).notNull(),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: varchar('code_challenge', { length: 43 }).notNull(),
    sharePersonal: boolean('share_personal').notNull().default(false),
    /** Null means every library the person can see. */
    libraryIds: integer('library_ids').array(),
    /** Null means the connection never expires. */
    lifetimeDays: integer('lifetime_days'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    apiKeyId: integer('api_key_id').references(() => apiKeys.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('mcp_oauth_codes_expires_idx').on(t.expiresAt),
    index('mcp_oauth_codes_user_idx').on(t.userId),
    index('mcp_oauth_codes_api_key_idx').on(t.apiKeyId),
  ],
);

export const mcpOauthTokens = pgTable(
  'mcp_oauth_tokens',
  {
    id: serial('id').primaryKey(),
    apiKeyId: integer('api_key_id')
      .notNull()
      .references(() => apiKeys.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 10 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** When a refresh token was first exchanged. Seeing it again much later means it was copied. */
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('mcp_oauth_tokens_api_key_idx').on(t.apiKeyId),
    index('mcp_oauth_tokens_expires_idx').on(t.expiresAt),
    check('mcp_oauth_tokens_kind_chk', sql`${t.kind} in ('access', 'refresh')`),
  ],
);
