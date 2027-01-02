/**
 * WorldPulse Daily —— 国内可直连单端口 HTTP 网关服务
 * 复用 gateway/news-qa/handler.mjs 核心逻辑；密钥只从环境变量或本地 .env.local 读取，不写入仓库。
 * 监听 PORT（默认 3000）与 0.0.0.0；同时提供 /data/ 与静态站点文件，便于前端联调。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleNewsQa } from './news-qa/handler.mjs';
import { corsHeaders } from './news-qa/cors.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;

// 读取本地 .env.local（不覆盖已注入的环境变量）
const envFile = path.join(ROOT, '.env.local');
const ENV = { ...process.env };
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in ENV)) ENV[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
};

const dataCache = new Map();
function localData(date) {
  try {
    const lensP = path.join(ROOT, 'data/lens', `${date}.json`);
    const newsP = path.join(ROOT, 'data/news.json');
    const archiveP = path.join(ROOT, 'data/archive', `${date}.json`);
    if (!fs.existsSync(lensP)) return null;
    const key = [
      date,
      fs.statSync(lensP).mtimeMs,
      fs.existsSync(newsP) ? fs.statSync(newsP).mtimeMs : 0,
      fs.existsSync(archiveP) ? fs.statSync(archiveP).mtimeMs : 0,
    ].join(':');
    if (dataCache.has(key)) return dataCache.get(key);
    const data = {
      lens: JSON.parse(fs.readFileSync(lensP, 'utf8')),
      news: fs.existsSync(newsP) ? JSON.parse(fs.readFileSync(newsP, 'utf8')) : null,
      archive: fs.existsSync(archiveP) ? JSON.parse(fs.readFileSync(archiveP, 'utf8')) : null,
    };
    dataCache.clear();
    dataCache.set(key, data);
    return data;
  } catch {
    return null;
  }
}

function send(res, status, body, origin, extra = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body)
    ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' || Buffer.isBuffer(body)
      ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...corsHeaders(origin),
    ...extra,
  });
  res.end(payload);
}

function serveStatic(res, pathname, origin) {
  const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname).replace(/^\/+/, '');
  const parts = rel.split('/').filter(Boolean);
  // 安全：禁止点文件、网关源码与任何隐藏目录对外可读（尤其 .env.local）
  if (parts.some((p) => p.startsWith('.') || ['gateway', 'scripts', 'api', 'tools'].includes(p))) {
    return send(res, 403, 'forbidden', origin);
  }
  const full = path.resolve(ROOT, rel);
  if (!full.startsWith(ROOT + path.sep) && full !== ROOT) return send(res, 403, 'forbidden', origin);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return send(res, 404, 'not_found', origin);
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
    ...corsHeaders(origin),
  });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;
  const origin = req.headers.origin;

  if (req.method === 'OPTIONS') return send(res, 204, '', origin);
  if (pathname === '/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'worldpulse-news-qa',
      ai_chat_enabled: Boolean(ENV.ZHIPU_API_KEY || ENV.DEEPSEEK_API_KEY || ENV.DASHSCOPE_API_KEY),
      time: new Date().toISOString(),
    }, origin);
  }
  if (pathname === '/api/news-qa' || pathname === '/api/news-qa/') {
    let body;
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    const local = /^\d{4}-\d{2}-\d{2}$/.test(body?.date || '') ? localData(body.date) : null;
    const wrapped = {
      method: req.method,
      headers: req.headers,
      ip: (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim()
        || req.headers['x-real-ip'] || req.socket.remoteAddress || '127.0.0.1',
      json: async () => body,
    };
    const result = await handleNewsQa(wrapped, {
      ...ENV,
      LOCAL_DATA: local || undefined,
      LENS_BASE_URL: ENV.LENS_BASE_URL || 'https://3524963241-cpu.github.io/WorldPulse-Daily',
    });
    return send(res, result.status, result.body, origin, result.headers || {});
  }
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(res, pathname, origin);
  return send(res, 405, { error: 'method_not_allowed' }, origin);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`WorldPulse Daily gateway listening on 0.0.0.0:${PORT}`);
});
