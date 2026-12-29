import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CashbackResponse, WidgetCashbackResponse, WidgetCashbackRow } from '@zm/shared';
import { findApiTokenUser } from '../auth/tokens.js';
import type { Db } from '../db/index.js';
import { deleteCashbackSnapshot, listCashback, PERIOD_RE } from '../domain/cashback.js';
import { HttpError, parseWith, requireUser } from '../http.js';

const listSchema = z.object({
  period: z.string().regex(PERIOD_RE, 'ожидается месяц YYYY-MM').optional(),
});

const widgetSchema = z.object({
  period: z.string().regex(PERIOD_RE, 'ожидается месяц YYYY-MM').optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const MONTHS = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

function monthLabel(period: string): string {
  const [year, month] = period.split('-');
  const name = MONTHS[Number(month) - 1] ?? month;
  return `${name} ${year}`;
}

function formatPercentText(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace('.', ',');
  return `${text}%`;
}

/**
 * Read access for the browser (session cookie) and for other clients such as the
 * Android widget (personal API token in `Authorization: Bearer …`).
 */
function readUser(db: Db, request: FastifyRequest): { id: number; email: string } {
  if (request.user) return request.user;
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '');
  const token = match?.[1];
  if (!token) throw new HttpError(401, 'Требуется вход');
  const user = findApiTokenUser(db, token);
  if (!user) throw new HttpError(401, 'Неверный или отозванный токен');
  return { id: user.id, email: user.email };
}

export async function cashbackRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.get('/api/cashback', async (request): Promise<CashbackResponse> => {
    const me = readUser(db, request);
    const { period } = parseWith(listSchema, request.query);
    return listCashback(db, me.id, { period });
  });

  /**
   * Compact feed for home screen widgets (KWGT flows, scripts): one row per category
   * with the best card for the latest (or requested) month, already formatted for display.
   */
  app.get('/api/widget/cashback', async (request): Promise<WidgetCashbackResponse> => {
    const me = readUser(db, request);
    const q = parseWith(widgetSchema, request.query);
    const data = listCashback(db, me.id, { period: q.period });
    const period = q.period ?? data.periods[0] ?? null;
    if (!period) return { period: null, periodLabel: null, rows: [] };

    const best = new Map<string, WidgetCashbackRow>();
    for (const snapshot of data.snapshots) {
      if (snapshot.period !== period) continue;
      for (const category of snapshot.categories) {
        const key = category.name.trim().toLowerCase().replace(/ё/g, 'е');
        const previous = best.get(key);
        if (previous && category.percent <= previous.percent) continue;
        const percentText = formatPercentText(category.percent);
        best.set(key, {
          category: category.name,
          percent: category.percent,
          percentText,
          bank: snapshot.bank,
          cardName: snapshot.cardName,
          note: category.note ?? snapshot.note,
          line: `${category.name} — ${percentText} · ${snapshot.bank}`,
        });
      }
    }
    const rows = [...best.values()].sort((a, b) => b.percent - a.percent);
    return {
      period,
      periodLabel: monthLabel(period),
      rows: q.limit ? rows.slice(0, q.limit) : rows,
    };
  });

  app.delete('/api/cashback/snapshots/:id', async (request) => {
    const me = requireUser(request);
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Некорректный идентификатор');
    if (!deleteCashbackSnapshot(db, me.id, id)) throw new HttpError(404, 'Снимок не найден');
    return { ok: true };
  });
}
