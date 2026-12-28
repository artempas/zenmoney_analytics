import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { CashbackCategory, CashbackResponse, CashbackSnapshot } from '@zm/shared';
import type { Db } from '../db/index.js';
import {
  cashbackCards,
  cashbackCategories,
  cashbackSnapshots,
  type CashbackCardRow,
  type CashbackSnapshotRow,
} from '../db/schema.js';

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface CashbackCategoryInput {
  name: string;
  percent: number;
  maxAmount?: number | null;
  note?: string | null;
}

export interface SaveCashbackInput {
  bank: string;
  cardName: string;
  period: string;
  source?: string | null;
  note?: string | null;
  categories: CashbackCategoryInput[];
}

export interface SaveCashbackResult {
  cardId: number;
  snapshotId: number;
  bank: string;
  cardName: string;
  period: string;
  categoriesCount: number;
  /** True when an existing snapshot for the same card and month was replaced. */
  replaced: boolean;
}

export function currentPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function clean(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function assertPeriod(period: string): string {
  if (!PERIOD_RE.test(period)) throw new Error(`Период должен быть в формате YYYY-MM: ${period}`);
  return period;
}

function findCard(
  db: Db,
  userId: number,
  bank: string,
  cardName: string,
): CashbackCardRow | undefined {
  return db
    .select()
    .from(cashbackCards)
    .where(
      and(
        eq(cashbackCards.userId, userId),
        sql`ulower(${cashbackCards.bank}) = ulower(${bank})`,
        sql`ulower(${cashbackCards.cardName}) = ulower(${cardName})`,
      ),
    )
    .get();
}

/**
 * Stores the cashback categories of one card for one month. A card is identified by
 * bank + card name (case-insensitive); a repeated save for the same card and month
 * replaces the whole category list, so an agent can safely re-send corrected data.
 */
export function saveCashback(
  db: Db,
  userId: number,
  input: SaveCashbackInput,
  now: Date = new Date(),
): SaveCashbackResult {
  const bank = clean(input.bank);
  const cardName = clean(input.cardName);
  const period = assertPeriod(input.period);
  const source = input.source ? clean(input.source) : null;
  const note = input.note ? clean(input.note) : null;
  const categories = input.categories.map((c, i) => ({
    name: clean(c.name),
    percent: c.percent,
    maxAmount: c.maxAmount ?? null,
    note: c.note ? clean(c.note) : null,
    sortOrder: i,
  }));
  const iso = now.toISOString();

  return db.transaction((tx) => {
    let card = findCard(tx as unknown as Db, userId, bank, cardName);
    if (!card) {
      card = tx
        .insert(cashbackCards)
        .values({ userId, bank, cardName, createdAt: iso, updatedAt: iso })
        .returning()
        .get();
    } else if (card.bank !== bank || card.cardName !== cardName) {
      // Keep the spelling from the latest save.
      tx.update(cashbackCards)
        .set({ bank, cardName, updatedAt: iso })
        .where(eq(cashbackCards.id, card.id))
        .run();
      card = { ...card, bank, cardName, updatedAt: iso };
    }

    const existing = tx
      .select({ id: cashbackSnapshots.id })
      .from(cashbackSnapshots)
      .where(
        and(
          eq(cashbackSnapshots.userId, userId),
          eq(cashbackSnapshots.cardId, card.id),
          eq(cashbackSnapshots.period, period),
        ),
      )
      .get();

    let snapshot: CashbackSnapshotRow;
    if (existing) {
      snapshot = tx
        .update(cashbackSnapshots)
        .set({ source, note, updatedAt: iso })
        .where(eq(cashbackSnapshots.id, existing.id))
        .returning()
        .get();
      tx.delete(cashbackCategories).where(eq(cashbackCategories.snapshotId, snapshot.id)).run();
    } else {
      snapshot = tx
        .insert(cashbackSnapshots)
        .values({
          userId,
          cardId: card.id,
          period,
          source,
          note,
          createdAt: iso,
          updatedAt: iso,
        })
        .returning()
        .get();
    }

    for (const c of categories) {
      tx.insert(cashbackCategories)
        .values({ snapshotId: snapshot.id, ...c })
        .run();
    }

    return {
      cardId: card.id,
      snapshotId: snapshot.id,
      bank: card.bank,
      cardName: card.cardName,
      period,
      categoriesCount: categories.length,
      replaced: Boolean(existing),
    };
  });
}

export interface CashbackFilter {
  period?: string;
  bank?: string;
  cardName?: string;
}

export function listCashback(
  db: Db,
  userId: number,
  filter: CashbackFilter = {},
): CashbackResponse {
  const conditions = [eq(cashbackSnapshots.userId, userId)];
  if (filter.period) conditions.push(eq(cashbackSnapshots.period, filter.period));
  if (filter.bank) {
    conditions.push(sql`ulower(${cashbackCards.bank}) = ulower(${filter.bank})`);
  }
  if (filter.cardName) {
    conditions.push(sql`ulower(${cashbackCards.cardName}) = ulower(${filter.cardName})`);
  }

  const rows = db
    .select({
      snapshot: cashbackSnapshots,
      bank: cashbackCards.bank,
      cardName: cashbackCards.cardName,
    })
    .from(cashbackSnapshots)
    .innerJoin(cashbackCards, eq(cashbackCards.id, cashbackSnapshots.cardId))
    .where(and(...conditions))
    .orderBy(
      desc(cashbackSnapshots.period),
      cashbackCards.bank,
      cashbackCards.cardName,
      cashbackSnapshots.id,
    )
    .all();

  const ids = rows.map((r) => r.snapshot.id);
  const categoryRows = ids.length
    ? db
        .select()
        .from(cashbackCategories)
        .where(inArray(cashbackCategories.snapshotId, ids))
        .orderBy(cashbackCategories.snapshotId, cashbackCategories.sortOrder, cashbackCategories.id)
        .all()
    : [];
  const bySnapshot = new Map<number, CashbackCategory[]>();
  for (const c of categoryRows) {
    const list = bySnapshot.get(c.snapshotId) ?? [];
    list.push({
      id: c.id,
      name: c.name,
      percent: c.percent,
      maxAmount: c.maxAmount,
      note: c.note,
    });
    bySnapshot.set(c.snapshotId, list);
  }

  const snapshots: CashbackSnapshot[] = rows.map((r) => ({
    id: r.snapshot.id,
    cardId: r.snapshot.cardId,
    bank: r.bank,
    cardName: r.cardName,
    period: r.snapshot.period,
    source: r.snapshot.source,
    note: r.snapshot.note,
    createdAt: r.snapshot.createdAt,
    updatedAt: r.snapshot.updatedAt,
    categories: bySnapshot.get(r.snapshot.id) ?? [],
  }));

  const periodRows = db
    .selectDistinct({ period: cashbackSnapshots.period })
    .from(cashbackSnapshots)
    .where(eq(cashbackSnapshots.userId, userId))
    .orderBy(desc(cashbackSnapshots.period))
    .all();

  return { periods: periodRows.map((r) => r.period), snapshots };
}

export function deleteCashbackSnapshot(db: Db, userId: number, snapshotId: number): boolean {
  const res = db
    .delete(cashbackSnapshots)
    .where(and(eq(cashbackSnapshots.userId, userId), eq(cashbackSnapshots.id, snapshotId)))
    .run();
  return res.changes > 0;
}

export function listCashbackCards(
  db: Db,
  userId: number,
): { id: number; bank: string; cardName: string; periods: string[] }[] {
  const rows = db
    .select({
      id: cashbackCards.id,
      bank: cashbackCards.bank,
      cardName: cashbackCards.cardName,
    })
    .from(cashbackCards)
    .where(eq(cashbackCards.userId, userId))
    .orderBy(cashbackCards.bank, cashbackCards.cardName)
    .all();
  const periods = db
    .select({ cardId: cashbackSnapshots.cardId, period: cashbackSnapshots.period })
    .from(cashbackSnapshots)
    .where(eq(cashbackSnapshots.userId, userId))
    .orderBy(desc(cashbackSnapshots.period))
    .all();
  const byCard = new Map<number, string[]>();
  for (const p of periods) {
    const list = byCard.get(p.cardId) ?? [];
    list.push(p.period);
    byCard.set(p.cardId, list);
  }
  return rows.map((r) => ({ ...r, periods: byCard.get(r.id) ?? [] }));
}
