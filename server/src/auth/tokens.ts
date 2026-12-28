import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { ApiTokenCreated, ApiTokenInfo } from '@zm/shared';
import type { Db } from '../db/index.js';
import { apiTokens, users } from '../db/schema.js';

export const TOKEN_PREFIX = 'zmcp_';

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function toInfo(row: {
  id: number;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}): ApiTokenInfo {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

export function listApiTokens(db: Db, userId: number): ApiTokenInfo[] {
  return db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.id))
    .all()
    .map(toInfo);
}

export function createApiToken(db: Db, userId: number, name: string): ApiTokenCreated {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const row = db
    .insert(apiTokens)
    .values({
      userId,
      name,
      tokenHash: hashApiToken(token),
      prefix: token.slice(0, TOKEN_PREFIX.length + 6),
      createdAt: new Date().toISOString(),
    })
    .returning()
    .get();
  return { ...toInfo(row), token };
}

export function deleteApiToken(db: Db, userId: number, id: number): boolean {
  const res = db
    .delete(apiTokens)
    .where(and(eq(apiTokens.userId, userId), eq(apiTokens.id, id)))
    .run();
  return res.changes > 0;
}

/**
 * Resolves a personal API token (sent as `Authorization: Bearer …`) to its owner
 * and records when it was last used.
 */
export function findApiTokenUser(
  db: Db,
  token: string,
): { id: number; email: string; tokenId: number } | null {
  const row = db
    .select({ id: users.id, email: users.email, tokenId: apiTokens.id })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashApiToken(token)))
    .get();
  if (!row) return null;
  db.update(apiTokens)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiTokens.id, row.tokenId))
    .run();
  return row;
}
