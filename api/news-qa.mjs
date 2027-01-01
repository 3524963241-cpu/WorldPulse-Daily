/** Vercel Functions 入口：POST /api/news-qa（密钥在 Vercel 环境变量中配置）。 */
import { handleNewsQa } from '../gateway/news-qa/handler.mjs';

export default async function handler(req, res) {
  // A 侧前端托管在 GitHub Pages，与网关跨域；必须返回 CORS 头并处理 OPTIONS 预检
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Id');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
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
