import type { FastifyInstance } from 'fastify';
import type { CashbackResponse, ApiTokenCreated, WidgetCashbackResponse } from '@zm/shared';
import { describe, expect, it } from 'vitest';
import { createLoggedIn, createTestApp, register } from './helpers.js';

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

async function createToken(
  t: { app: FastifyInstance; cookie: string },
  name = 'test agent',
): Promise<ApiTokenCreated> {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    headers: { cookie: t.cookie },
    payload: { name },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as ApiTokenCreated;
}

let rpcId = 0;

async function mcp(
  app: FastifyInstance,
  token: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: JsonRpcResponse }> {
  const res = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    payload: { jsonrpc: '2.0', id: ++rpcId, ...body },
  });
  return { status: res.statusCode, body: res.json() as JsonRpcResponse };
}

async function callTool(
  app: FastifyInstance,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: unknown }> {
  const { status, body } = await mcp(app, token, {
    method: 'tools/call',
    params: { name, arguments: args },
  });
  expect(status).toBe(200);
  expect(body.error).toBeUndefined();
  const result = body.result as {
    isError?: boolean;
    content: { type: string; text: string }[];
  };
  const text = result.content[0]?.text ?? '';
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // keep null: the tool returned a plain-text error
  }
  return { isError: Boolean(result.isError), text, json };
}

describe('cashback via MCP', () => {
  it('requires a personal token and rejects bad tokens', async () => {
    const { app } = await createLoggedIn();
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { 'content-type': 'application/json' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(res.statusCode).toBe(401);

    const bad = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer zmcp_not-a-real-token',
        'content-type': 'application/json',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('creates, lists and revokes API tokens; the secret is shown once', async () => {
    const t = await createLoggedIn();
    const created = await createToken(t, 'Claude');
    expect(created.token).toMatch(/^zmcp_/);
    expect(created.name).toBe('Claude');

    const listRes = await t.app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { cookie: t.cookie },
    });
    const list = listRes.json() as Record<string, unknown>[];
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('token');
    expect(list[0]).not.toHaveProperty('tokenHash');
    expect(list[0]!.prefix).toBe(created.prefix);

    // Stored hashed, not in plain text.
    const row = t.db.$client.prepare('SELECT token_hash FROM api_tokens').get() as {
      token_hash: string;
    };
    expect(row.token_hash).not.toContain(created.token);

    const del = await t.app.inject({
      method: 'DELETE',
      url: `/api/tokens/${created.id}`,
      headers: { cookie: t.cookie },
    });
    expect(del.statusCode).toBe(200);

    const after = await mcp(t.app, created.token, { method: 'tools/list' });
    expect(after.status).toBe(401);
  });

  it('lists tools and saves categories, replacing the list on re-save', async () => {
    const t = await createLoggedIn();
    const { token } = await createToken(t);

    const init = await mcp(t.app, token, {
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.body.error).toBeUndefined();

    const list = await mcp(t.app, token, { method: 'tools/list' });
    const names = (list.body.result as { tools: { name: string }[] }).tools.map((x) => x.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'save_cashback',
        'get_cashback',
        'list_cashback_cards',
        'delete_cashback_snapshot',
      ]),
    );

    const saved = await callTool(t.app, token, 'save_cashback', {
      bank: 'Яндекс Банк',
      card: 'Яндекс Пэй',
      period: '2026-01',
      source: '3016.jpg',
      categories: [
        { name: 'Сервисы Яндекса', percent: 3 },
        { name: 'Одежда и обувь', percent: 5 },
        { name: 'Кафе, бары и рестораны', percent: 3 },
        { name: 'Супермаркеты', percent: 3 },
      ],
    });
    expect(saved.isError).toBe(false);
    expect(saved.json).toMatchObject({
      bank: 'Яндекс Банк',
      cardName: 'Яндекс Пэй',
      period: '2026-01',
      categoriesCount: 4,
      replaced: false,
    });

    const api = await t.app.inject({
      method: 'GET',
      url: '/api/cashback',
      headers: { cookie: t.cookie },
    });
    const data = api.json() as CashbackResponse;
    expect(data.periods).toEqual(['2026-01']);
    expect(data.snapshots).toHaveLength(1);
    expect(data.snapshots[0]!.categories.map((c) => c.name)).toEqual([
      'Сервисы Яндекса',
      'Одежда и обувь',
      'Кафе, бары и рестораны',
      'Супермаркеты',
    ]);
    expect(data.snapshots[0]!.source).toBe('3016.jpg');

    // Same card, different case → same card, categories replaced.
    const resaved = await callTool(t.app, token, 'save_cashback', {
      bank: 'яндекс банк',
      card: 'яндекс пэй',
      period: '2026-01',
      categories: [{ name: 'Супермаркеты', percent: 7, maxAmount: 3000, note: 'до 3000 ₽' }],
    });
    expect(resaved.json).toMatchObject({ categoriesCount: 1, replaced: true });

    const fetched = await callTool(t.app, token, 'get_cashback', { period: '2026-01' });
    const payload = fetched.json as CashbackResponse;
    expect(payload.snapshots).toHaveLength(1);
    expect(payload.snapshots[0]!.categories).toEqual([
      {
        id: expect.any(Number),
        name: 'Супермаркеты',
        percent: 7,
        maxAmount: 3000,
        note: 'до 3000 ₽',
      },
    ]);

    // A second card in the same month is stored separately.
    await callTool(t.app, token, 'save_cashback', {
      bank: 'Т-Банк',
      card: 'Black',
      period: '2026-01',
      categories: [
        { name: 'Супермаркеты', percent: 5 },
        { name: 'Аптеки', percent: 5 },
      ],
    });
    const cards = await callTool(t.app, token, 'list_cashback_cards', {});
    expect((cards.json as { cards: unknown[] }).cards).toHaveLength(2);

    const both = await callTool(t.app, token, 'get_cashback', { period: '2026-01' });
    expect((both.json as CashbackResponse).snapshots).toHaveLength(2);
  });

  it('defaults the period to the current month and validates input', async () => {
    const now = () => new Date('2026-02-15T10:00:00Z');
    const t = await createLoggedIn({}, now);
    const { token } = await createToken(t);

    const saved = await callTool(t.app, token, 'save_cashback', {
      bank: 'Альфа-Банк',
      card: 'Кредитная',
      categories: [{ name: 'Все покупки', percent: 1.5 }],
    });
    expect(saved.json).toMatchObject({ period: '2026-02' });

    const tooHigh = await callTool(t.app, token, 'save_cashback', {
      bank: 'Альфа-Банк',
      card: 'Кредитная',
      period: '2026-03',
      categories: [{ name: 'Всё', percent: 150 }],
    });
    expect(tooHigh.isError).toBe(true);

    const badPeriod = await callTool(t.app, token, 'save_cashback', {
      bank: 'Альфа-Банк',
      card: 'Кредитная',
      period: '2026-13',
      categories: [{ name: 'Всё', percent: 1 }],
    });
    expect(badPeriod.isError).toBe(true);

    const empty = await callTool(t.app, token, 'save_cashback', {
      bank: 'Альфа-Банк',
      card: 'Кредитная',
      period: '2026-03',
      categories: [],
    });
    expect(empty.isError).toBe(true);

    // Failed calls did not create anything new.
    const all = await callTool(t.app, token, 'get_cashback', {});
    expect((all.json as CashbackResponse).periods).toEqual(['2026-02']);
  });

  it('keeps each user’s cards and tokens isolated', async () => {
    const t = await createLoggedIn({ ALLOW_REGISTRATION: 'true' });
    const { token } = await createToken(t);
    await callTool(t.app, token, 'save_cashback', {
      bank: 'Сбер',
      card: 'Дебетовая',
      period: '2026-01',
      categories: [{ name: 'Супермаркеты', percent: 3 }],
    });

    const other = await register(t.app, 'other@example.com', 'secret-password');
    expect(other.res.statusCode).toBe(200);
    const otherCookie = other.cookie;
    const otherRes = await t.app.inject({
      method: 'GET',
      url: '/api/cashback',
      headers: { cookie: otherCookie },
    });
    expect(otherRes.json()).toEqual({ periods: [], snapshots: [] });

    // First user's token cannot see data as the second user, and the second user has no tokens.
    const otherTokensRes = await t.app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { cookie: otherCookie },
    });
    expect(otherTokensRes.json()).toEqual([]);
  });

  it('deletes a snapshot via API and MCP', async () => {
    const t = await createLoggedIn();
    const { token } = await createToken(t);
    const first = await callTool(t.app, token, 'save_cashback', {
      bank: 'ВТБ',
      card: 'Мультикарта',
      period: '2026-01',
      categories: [{ name: 'Кафе', percent: 5 }],
    });
    const snapshotId = (first.json as { snapshotId: number }).snapshotId;

    const delMcp = await callTool(t.app, token, 'delete_cashback_snapshot', { id: snapshotId });
    expect(delMcp.isError).toBe(false);
    const empty = await t.app.inject({
      method: 'GET',
      url: '/api/cashback',
      headers: { cookie: t.cookie },
    });
    expect((empty.json() as CashbackResponse).snapshots).toEqual([]);

    const second = await callTool(t.app, token, 'save_cashback', {
      bank: 'ВТБ',
      card: 'Мультикарта',
      period: '2026-01',
      categories: [{ name: 'Кафе', percent: 5 }],
    });
    const id2 = (second.json as { snapshotId: number }).snapshotId;
    // Card is reused, not duplicated.
    const cards = await callTool(t.app, token, 'list_cashback_cards', {});
    expect((cards.json as { cards: unknown[] }).cards).toHaveLength(1);

    const delApi = await t.app.inject({
      method: 'DELETE',
      url: `/api/cashback/snapshots/${id2}`,
      headers: { cookie: t.cookie },
    });
    expect(delApi.statusCode).toBe(200);

    const delMissing = await t.app.inject({
      method: 'DELETE',
      url: `/api/cashback/snapshots/${id2}`,
      headers: { cookie: t.cookie },
    });
    expect(delMissing.statusCode).toBe(404);
  });

  it('allows read-only Bearer token access to cashback (for widgets and scripts)', async () => {
    const t = await createLoggedIn({ ALLOW_REGISTRATION: 'true' });
    const { token } = await createToken(t, 'widget');
    const saved = await callTool(t.app, token, 'save_cashback', {
      bank: 'Т-Банк',
      card: 'Black',
      period: '2026-01',
      categories: [{ name: 'Супермаркеты', percent: 5 }],
    });
    const snapshotId = (saved.json as { snapshotId: number }).snapshotId;

    const withToken = await t.app.inject({
      method: 'GET',
      url: '/api/cashback?period=2026-01',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(withToken.statusCode).toBe(200);
    const data = withToken.json() as CashbackResponse;
    expect(data.snapshots).toHaveLength(1);
    expect(data.snapshots[0]!.categories[0]!.name).toBe('Супермаркеты');

    const badToken = await t.app.inject({
      method: 'GET',
      url: '/api/cashback',
      headers: { authorization: 'Bearer zmcp_wrong' },
    });
    expect(badToken.statusCode).toBe(401);

    // The token must not grant write access.
    const deleteWithToken = await t.app.inject({
      method: 'DELETE',
      url: `/api/cashback/snapshots/${snapshotId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(deleteWithToken.statusCode).toBe(401);

    // An MCP token of another user sees only that user's data.
    const other = await register(t.app, 'other@example.com');
    expect(other.res.statusCode).toBe(200);
    const otherTokenRes = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { cookie: other.cookie },
      payload: { name: 'other widget' },
    });
    const otherToken = (otherTokenRes.json() as ApiTokenCreated).token;
    const otherCashback = await t.app.inject({
      method: 'GET',
      url: '/api/cashback',
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(otherCashback.json()).toEqual({ periods: [], snapshots: [] });
  });

  it('returns a compact widget feed with the best card per category', async () => {
    const t = await createLoggedIn();
    const { token } = await createToken(t, 'kwgt');
    await callTool(t.app, token, 'save_cashback', {
      bank: 'Т-Банк',
      card: 'Black',
      period: '2026-01',
      categories: [
        { name: 'Супермаркеты', percent: 5 },
        { name: 'Аптеки', percent: 1.5 },
      ],
    });
    await callTool(t.app, token, 'save_cashback', {
      bank: 'Яндекс Банк',
      card: 'Пэй',
      period: '2026-01',
      categories: [
        { name: 'Супермаркеты', percent: 7, note: 'до 3000 ₽' },
        { name: 'Такси', percent: 3 },
      ],
    });

    const res = await t.app.inject({
      method: 'GET',
      url: '/api/widget/cashback',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const feed = res.json() as WidgetCashbackResponse;
    expect(feed.period).toBe('2026-01');
    expect(feed.periodLabel).toBe('Январь 2026');
    expect(feed.rows.map((r) => [r.category, r.percentText, r.bank])).toEqual([
      ['Супермаркеты', '7%', 'Яндекс Банк'],
      ['Такси', '3%', 'Яндекс Банк'],
      ['Аптеки', '1,5%', 'Т-Банк'],
    ]);
    expect(feed.rows[0]!.line).toBe('Супермаркеты — 7% · Яндекс Банк');
    expect(feed.rows[0]!.note).toBe('до 3000 ₽');

    const limited = await t.app.inject({
      method: 'GET',
      url: '/api/widget/cashback?limit=1',
      headers: { authorization: `Bearer ${token}` },
    });
    expect((limited.json() as WidgetCashbackResponse).rows).toHaveLength(1);

    const noAuth = await t.app.inject({ method: 'GET', url: '/api/widget/cashback' });
    expect(noAuth.statusCode).toBe(401);
  });

  it('requires login for the cashback and token APIs', async () => {
    const { app } = await createTestApp();
    for (const [method, url] of [
      ['GET', '/api/cashback'],
      ['GET', '/api/tokens'],
      ['POST', '/api/tokens'],
      ['DELETE', '/api/cashback/snapshots/1'],
    ] as const) {
      const res = await app.inject({ method, url, payload: method === 'POST' ? {} : undefined });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});
