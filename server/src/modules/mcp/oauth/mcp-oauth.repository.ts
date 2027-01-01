import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db/db.module';
import * as schema from '../../../db/schema';

const codes = schema.mcpOauthCodes;
const tokens = schema.mcpOauthTokens;
const keys = schema.apiKeys;

type NewCode = Omit<typeof codes.$inferInsert, 'id' | 'usedAt' | 'apiKeyId' | 'createdAt'>;
type NewToken = Pick<typeof tokens.$inferInsert, 'apiKeyId' | 'kind' | 'tokenHash' | 'expiresAt'>;

const tokenColumns = {
  id: tokens.id,
  kind: tokens.kind,
  expiresAt: tokens.expiresAt,
  usedAt: tokens.usedAt,
  keyId: keys.id,
  ownerId: keys.userId,
  clientId: keys.oauthClientId,
  keyExpiresAt: keys.expiresAt,
};

@Injectable()
export class McpOauthRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  async insertCode(row: NewCode): Promise<void> {
    await this.db.insert(codes).values(row);
  }

  /** Marks a live code used and returns it, or null. Only one of two simultaneous exchanges gets it. */
  async claimCode(codeHash: string) {
    const [row] = await this.db
      .update(codes)
      .set({ usedAt: new Date() })
      .where(and(eq(codes.codeHash, codeHash), isNull(codes.usedAt), gt(codes.expiresAt, new Date())))
      .returning();
    return row ?? null;
  }

  async findUsedCode(codeHash: string) {
    const [row] = await this.db.select({ userId: codes.userId, apiKeyId: codes.apiKeyId }).from(codes).where(eq(codes.codeHash, codeHash)).limit(1);
    return row ?? null;
  }

  async recordCodeKey(codeId: number, apiKeyId: number): Promise<void> {
    await this.db.update(codes).set({ apiKeyId }).where(eq(codes.id, codeId));
  }

  async insertTokens(rows: NewToken[]): Promise<void> {
    await this.db.insert(tokens).values(rows);
  }

  async findToken(tokenHash: string) {
    const [row] = await this.db
      .select(tokenColumns)
      .from(tokens)
      .innerJoin(keys, eq(keys.id, tokens.apiKeyId))
      .where(eq(tokens.tokenHash, tokenHash))
      .limit(1);
    return row ?? null;
  }

  async markUsed(tokenId: number): Promise<void> {
    await this.db
      .update(tokens)
      .set({ usedAt: new Date() })
      .where(and(eq(tokens.id, tokenId), isNull(tokens.usedAt)));
  }

  async deleteExpired(cutoff: Date): Promise<number> {
    const [removedCodes, removedTokens] = await Promise.all([
      this.db.delete(codes).where(lt(codes.expiresAt, cutoff)),
      this.db.delete(tokens).where(lt(tokens.expiresAt, cutoff)),
    ]);
    return (removedCodes.rowCount ?? 0) + (removedTokens.rowCount ?? 0);
  }
}
