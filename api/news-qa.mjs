/** Vercel Functions 入口：POST /api/news-qa（密钥在 Vercel 环境变量中配置）。 */
import { handleNewsQa } from '../gateway/news-qa/handler.mjs';

export default async function handler(req, res) {
  const result = await handleNewsQa({
    method: req.method,
    headers: req.headers,
    ip: req.socket?.remoteAddress,
    json: async () => {
      if (req.body && typeof req.body === 'object') return req.body;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return JSON.parse(raw || '{}');
    },
  }, process.env);
  res.status(result.status).json(result.body);
}
