/**
 * 跨域白名单与响应头（所有网关入口共用）。
 * A 侧前端托管在 GitHub Pages，本地开发端口为 8137；
 * 预检 OPTIONS 返回 204，正式响应暴露 Retry-After 供 429 冷却提示读取。
 */
export const ALLOWED_ORIGINS = [
  'https://3524963241-cpu.github.io',
  'http://127.0.0.1:8137',
  'http://localhost:8137',
];

export function corsHeaders(origin) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin)
    ? origin
    : ALLOWED_ORIGINS[0];
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-session-id',
    'access-control-expose-headers': 'Retry-After',
    'access-control-max-age': '86400',
    'vary': 'Origin',
  };
}
