import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import {
  assertPeriod,
  currentPeriod,
  deleteCashbackSnapshot,
  listCashback,
  listCashbackCards,
  PERIOD_RE,
  saveCashback,
} from '../domain/cashback.js';

const categorySchema = z.object({
  name: z
    .string()
    .min(1)
    .max(200)
    .describe('Название категории как в банке, например «Супермаркеты»'),
  percent: z.number().min(0).max(100).describe('Процент кэшбэка числом: 5 для 5%, 1.5 для 1.5%'),
  maxAmount: z
    .number()
    .min(0)
    .nullable()
    .optional()
    .describe('Максимальная выплата за месяц в рублях, если банк её ограничивает'),
  note: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .describe('Уточнение условия: «в Городе», «только на Туту», «при покупках от 1000 ₽»'),
});

function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function errorText(e: unknown) {
  return {
    content: [
      { type: 'text' as const, text: `Ошибка: ${e instanceof Error ? e.message : String(e)}` },
    ],
    isError: true,
  };
}

export function buildMcpServer(db: Db, userId: number, now: () => Date = () => new Date()) {
  const server = new McpServer(
    { name: 'zenmoney-analytics', version: '1.0.0' },
    {
      instructions: [
        'Сервер хранит категории кэшбэка по банковским картам пользователя.',
        'Когда пользователь присылает скриншоты категорий кэшбэка, разбери их и для каждой карты и месяца',
        'вызови save_cashback один раз со всеми категориями этой карты за этот месяц.',
        'Период (period) — месяц, в котором действуют категории, в формате YYYY-MM:',
        '«Категории в январе» → 2026-01, «Категории на февраль» → 2026-02.',
        'Повторный вызов save_cashback для той же карты и месяца заменяет весь список категорий,',
        'поэтому при исправлении пришли полный список заново.',
        'Название банка и карты должны быть постоянными между месяцами (используй list_cashback_cards,',
        'чтобы не создавать дубли с другим написанием). В source укажи имя файла скриншота.',
        'Для проверки сохранённого используй get_cashback.',
      ].join(' '),
    },
  );

  server.registerTool(
    'list_cashback_cards',
    {
      title: 'Список карт и программ кэшбэка',
      description:
        'Возвращает уже сохранённые карты (банк, название карты/программы) и месяцы, за которые есть категории. Используй перед save_cashback, чтобы писать названия банка и карты так же, как раньше.',
      inputSchema: {},
    },
    async () => {
      try {
        return json({ cards: listCashbackCards(db, userId) });
      } catch (e) {
        return errorText(e);
      }
    },
  );

  server.registerTool(
    'save_cashback',
    {
      title: 'Сохранить категории кэшбэка',
      description:
        'Сохраняет категории кэшбэка одной карты за один месяц (YYYY-MM). Карта определяется парой bank + card (без учёта регистра) и создаётся автоматически. Повторный вызов за ту же карту и месяц заменяет весь список категорий — отправляй полный список. Категорию «Все покупки» тоже включай как обычную категорию.',
      inputSchema: {
        bank: z
          .string()
          .min(1)
          .max(100)
          .describe('Банк: «Т-Банк», «Альфа-Банк», «Яндекс Банк» и т. п.'),
        card: z
          .string()
          .min(1)
          .max(120)
          .describe('Карта или программа: «Black», «Яндекс Пэй», «Кредитная карта» и т. п.'),
        period: z
          .string()
          .regex(PERIOD_RE, 'Ожидается месяц в формате YYYY-MM')
          .optional()
          .describe('Месяц действия категорий, YYYY-MM. По умолчанию — текущий месяц'),
        source: z
          .string()
          .max(500)
          .optional()
          .describe('Откуда данные: имя файла скриншота или приложения'),
        note: z.string().max(1000).optional().describe('Общий комментарий к месяцу'),
        categories: z
          .array(categorySchema)
          .min(1)
          .max(100)
          .describe('Все категории карты за этот месяц'),
      },
    },
    async (args) => {
      try {
        const period = args.period ?? currentPeriod(now());
        assertPeriod(period);
        const result = saveCashback(db, userId, {
          bank: args.bank,
          cardName: args.card,
          period,
          source: args.source ?? null,
          note: args.note ?? null,
          categories: args.categories,
        });
        return json(result);
      } catch (e) {
        return errorText(e);
      }
    },
  );

  server.registerTool(
    'get_cashback',
    {
      title: 'Прочитать сохранённые категории кэшбэка',
      description:
        'Возвращает сохранённые снимки категорий кэшбэка с фильтрами. Без фильтров — все карты и месяцы.',
      inputSchema: {
        period: z
          .string()
          .regex(PERIOD_RE, 'Ожидается месяц в формате YYYY-MM')
          .optional()
          .describe('Фильтр по месяцу, YYYY-MM'),
        bank: z.string().max(100).optional().describe('Фильтр по банку (без учёта регистра)'),
        card: z
          .string()
          .max(120)
          .optional()
          .describe('Фильтр по названию карты (без учёта регистра)'),
      },
    },
    async (args) => {
      try {
        return json(
          listCashback(db, userId, {
            period: args.period,
            bank: args.bank,
            cardName: args.card,
          }),
        );
      } catch (e) {
        return errorText(e);
      }
    },
  );

  server.registerTool(
    'delete_cashback_snapshot',
    {
      title: 'Удалить снимок категорий',
      description:
        'Удаляет сохранённый снимок категорий карты за месяц по его id (из get_cashback).',
      inputSchema: {
        id: z.number().int().positive().describe('id снимка из get_cashback'),
      },
    },
    async (args) => {
      try {
        const deleted = deleteCashbackSnapshot(db, userId, args.id);
        if (!deleted) return errorText(new Error(`Снимок ${args.id} не найден`));
        return json({ ok: true, deleted: args.id });
      } catch (e) {
        return errorText(e);
      }
    },
  );

  return server;
}
