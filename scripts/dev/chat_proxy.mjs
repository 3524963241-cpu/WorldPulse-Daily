#!/usr/bin/env node
/**
 * 本地开发代理：读取 .env.local（不提交），在 http://127.0.0.1:8787/api/news-qa 提供对话接口。
 * 用法：node scripts/dev/chat_proxy.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleNewsQa } from '../../gateway/news-qa/handler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.PORT || 8787);

function loadEnvLocal() {
  const p = path.join(ROOT, '.env.local');
  if (!fs.existsSync(p)) return {};
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

const env = { ...loadEnvLocal(), ...process.env };
if (!env.ZHIPU_API_KEY && !env.DEEPSEEK_API_KEY && !env.DASHSCOPE_API_KEY) {
  console.warn('[chat_proxy] 未配置模型 Key，请求将返回 503 并指向静态问答降级文件。');
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, models: ['zhipu', 'deepseek', 'dashscope'].filter(
      (p) => env[({ zhipu: 'ZHIPU_API_KEY', deepseek: 'DEEPSEEK_API_KEY', dashscope: 'DASHSCOPE_API_KEY' })[p]]) }));
    return;
  }
  if (req.url !== '/api/news-qa' || req.method !== 'POST') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
    return;
  }
  let raw = '';
  for await (const c of req) raw += c;
  const date = (() => { try { return JSON.parse(raw).date; } catch { return ''; } })();
  let localData = undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    const lp = path.join(ROOT, 'data', 'lens', `${date}.json`);
    const np = path.join(ROOT, 'data', 'news.json');
    if (fs.existsSync(lp) && fs.existsSync(np)) {
      localData = {
        lens: JSON.parse(fs.readFileSync(lp, 'utf8')),
        news: JSON.parse(fs.readFileSync(np, 'utf8')),
      };
    }
  }
  const result = await handleNewsQa({
    method: req.method,
    headers: req.headers,
    ip: req.socket?.remoteAddress,
    json: async () => JSON.parse(raw || '{}'),
  }, { ...env, LOCAL_DATA: localData });
  res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(result.body));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[chat_proxy] http://127.0.0.1:${PORT}/api/news-qa  (health: /health)`);
});
