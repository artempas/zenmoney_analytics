import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { findApiTokenUser } from '../auth/tokens.js';
import type { Db } from '../db/index.js';
import { buildMcpServer } from '../mcp/server.js';

/**
 * MCP endpoint (Streamable HTTP) at POST /mcp.
 * Authentication is a personal API token in `Authorization: Bearer zmcp_…`; browser
 * session cookies are not accepted here.
 */
export async function mcpRoutes(app: FastifyInstance, opts: { db: Db; now: () => Date }) {
  const { db, now } = opts;

  const handle = async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      return reply
        .header('WWW-Authenticate', 'Bearer realm="zenmoney-analytics"')
        .code(401)
        .send({ error: 'Нужен заголовок Authorization: Bearer <токен MCP>' });
    }
    const user = findApiTokenUser(db, match[1]!);
    if (!user) {
      return reply
        .header('WWW-Authenticate', 'Bearer realm="zenmoney-analytics", error="invalid_token"')
        .code(401)
        .send({ error: 'Неверный или отозванный токен' });
    }

    // The SDK writes the response itself; hand the raw response over to it.
    reply.hijack();
    const server = buildMcpServer(db, user.id, now);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.raw.on('close', () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (e) {
      request.log.error(e);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Внутренняя ошибка' },
            id: null,
          }),
        );
      }
    }
  };

  app.post('/mcp', handle);
  app.get('/mcp', handle);
  app.delete('/mcp', handle);
}
