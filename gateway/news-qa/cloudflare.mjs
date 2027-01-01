/** Cloudflare Workers 入口（与 handler.mjs 共用核心逻辑，内联提示词同源）。 */
import { handleNewsQa } from './handler.mjs';

export default {
  async fetch(request, env) {
    let body = {};
    if (request.method === 'POST') {
      try { body = await request.json(); } catch { body = {}; }
    }
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'Content-Type, X-Session-Id',
      'cache-control': 'no-store',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const result = await handleNewsQa({
      method: request.method,
      headers: request.headers,
      ip: request.headers.get('cf-connecting-ip') || '127.0.0.1',
      json: async () => body,
    }, env);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json; charset=utf-8', ...cors },
    });
  },
};
