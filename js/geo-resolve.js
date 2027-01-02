/* ============================================================
   地点精度解析（city → capital → country）
   ------------------------------------------------------------
   数据侧历史包袱：B 的 news.json 只给 country + 国家级形心坐标，
   同一国家的所有新闻坐标完全相同，看起来"点位固定且粗"。

   本模块在不改 data/ 的前提下做前端解析，优先级：
     ① 条目自带的城市字段（city / city_zh / location / place / geo.city）
     ② 从标题 + 摘要的文本里识别城市名（内置 gazetteer + data/locations.json）
     ③ 该国的首都
     ④ 退回国家级形心（数据侧原坐标）
   命中 ①② 记为 city，命中 ③ 记为 capital，都未命中记 country——
   三档在视觉上可区分，绝不把国家级坐标伪装成精确地点。
   ============================================================ */

/* 内置城市表：中文别名 → { lat, lng, country(英文), zh(标准中文名) }
   覆盖时事高频城市；不认识的地名不猜，直接降级到首都/国家。 */
const CITY_GAZETTEER = [
  // —— 美国 ——
  { zh: "华盛顿", alias: ["华盛顿", "washington", "d.c.", "dc"], lat: 38.9072, lng: -77.0369, country: "United States of America" },
  { zh: "纽约", alias: ["纽约", "new york", "曼哈顿", "华尔街", "wall street", "纳斯达克", "纽交所"], lat: 40.7128, lng: -74.006, country: "United States of America" },
  { zh: "洛杉矶", alias: ["洛杉矶", "los angeles"], lat: 34.0522, lng: -118.2437, country: "United States of America" },
  { zh: "旧金山", alias: ["旧金山", "硅谷", "san francisco", "silicon valley"], lat: 37.7749, lng: -122.4194, country: "United States of America" },
  { zh: "芝加哥", alias: ["芝加哥", "chicago"], lat: 41.8781, lng: -87.6298, country: "United States of America" },
  { zh: "休斯敦", alias: ["休斯敦", "休斯顿", "houston"], lat: 29.7604, lng: -95.3698, country: "United States of America" },
  { zh: "迈阿密", alias: ["迈阿密", "miami"], lat: 25.7617, lng: -80.1918, country: "United States of America" },
  { zh: "西雅图", alias: ["西雅图", "seattle"], lat: 47.6062, lng: -122.3321, country: "United States of America" },
  { zh: "波士顿", alias: ["波士顿", "boston"], lat: 42.3601, lng: -71.0589, country: "United States of America" },
  { zh: "亚特兰大", alias: ["亚特兰大", "atlanta"], lat: 33.749, lng: -84.388, country: "United States of America" },
  // —— 中国 ——
  { zh: "北京", alias: ["北京", "beijing", "中南海"], lat: 39.9042, lng: 116.4074, country: "China" },
  { zh: "上海", alias: ["上海", "shanghai"], lat: 31.2304, lng: 121.4737, country: "China" },
  { zh: "香港", alias: ["香港", "hong kong"], lat: 22.3193, lng: 114.1694, country: "China" },
  { zh: "台北", alias: ["台北", "taipei"], lat: 25.033, lng: 121.5654, country: "China" },
  { zh: "深圳", alias: ["深圳", "shenzhen"], lat: 22.5431, lng: 114.0579, country: "China" },
  { zh: "广州", alias: ["广州", "guangzhou"], lat: 23.1291, lng: 113.2644, country: "China" },
  // —— 欧洲 ——
  { zh: "伦敦", alias: ["伦敦", "london", "唐宁街"], lat: 51.5074, lng: -0.1278, country: "United Kingdom" },
  { zh: "巴黎", alias: ["巴黎", "paris", "爱丽舍宫"], lat: 48.8566, lng: 2.3522, country: "France" },
  { zh: "柏林", alias: ["柏林", "berlin"], lat: 52.52, lng: 13.405, country: "Germany" },
  { zh: "布鲁塞尔", alias: ["布鲁塞尔", "brussels"], lat: 50.8503, lng: 4.3517, country: "Belgium" },
  { zh: "日内瓦", alias: ["日内瓦", "geneva"], lat: 46.2044, lng: 6.1432, country: "Switzerland" },
  { zh: "苏黎世", alias: ["苏黎世", "zurich"], lat: 47.3769, lng: 8.5417, country: "Switzerland" },
  { zh: "达沃斯", alias: ["达沃斯", "davos"], lat: 46.8027, lng: 9.8360, country: "Switzerland" },
  { zh: "维也纳", alias: ["维也纳", "vienna"], lat: 48.2082, lng: 16.3738, country: "Austria" },
  { zh: "罗马", alias: ["罗马", "rome"], lat: 41.9028, lng: 12.4964, country: "Italy" },
  { zh: "马德里", alias: ["马德里", "madrid"], lat: 40.4168, lng: -3.7038, country: "Spain" },
  { zh: "阿姆斯特丹", alias: ["阿姆斯特丹", "amsterdam"], lat: 52.3676, lng: 4.9041, country: "Netherlands" },
  { zh: "海牙", alias: ["海牙", "the hague"], lat: 52.0705, lng: 4.3007, country: "Netherlands" },
  { zh: "基辅", alias: ["基辅", "kyiv", "kiev"], lat: 50.4501, lng: 30.5234, country: "Ukraine" },
  { zh: "莫斯科", alias: ["莫斯科", "moscow", "克里姆林宫", "kremlin"], lat: 55.7558, lng: 37.6173, country: "Russia" },
  { zh: "华沙", alias: ["华沙", "warsaw"], lat: 52.2297, lng: 21.0122, country: "Poland" },
  { zh: "布达佩斯", alias: ["布达佩斯", "budapest"], lat: 47.4979, lng: 19.0402, country: "Hungary" },
  { zh: "布拉格", alias: ["布拉格", "prague"], lat: 50.0755, lng: 14.4378, country: "Czechia" },
  { zh: "斯德哥尔摩", alias: ["斯德哥尔摩", "stockholm"], lat: 59.3293, lng: 18.0686, country: "Sweden" },
  { zh: "雅典", alias: ["雅典", "athens"], lat: 37.9838, lng: 23.7275, country: "Greece" },
  { zh: "伊斯坦布尔", alias: ["伊斯坦布尔", "istanbul"], lat: 41.0082, lng: 28.9784, country: "Turkey" },
  { zh: "安卡拉", alias: ["安卡拉", "ankara"], lat: 39.9334, lng: 32.8597, country: "Turkey" },
  { zh: "贝尔格莱德", alias: ["贝尔格莱德", "belgrade"], lat: 44.7866, lng: 20.4489, country: "Serbia" },
  // —— 中东 ——
  { zh: "德黑兰", alias: ["德黑兰", "tehran"], lat: 35.6892, lng: 51.389, country: "Iran" },
  { zh: "利雅得", alias: ["利雅得", "riyadh"], lat: 24.7136, lng: 46.6753, country: "Saudi Arabia" },
  { zh: "特拉维夫", alias: ["特拉维夫", "tel aviv"], lat: 32.0853, lng: 34.7818, country: "Israel" },
  { zh: "耶路撒冷", alias: ["耶路撒冷", "jerusalem"], lat: 31.7683, lng: 35.2137, country: "Israel" },
  { zh: "加沙", alias: ["加沙", "gaza"], lat: 31.5017, lng: 34.4668, country: "Palestine" },
  { zh: "迪拜", alias: ["迪拜", "dubai"], lat: 25.2048, lng: 55.2708, country: "United Arab Emirates" },
  { zh: "阿布扎比", alias: ["阿布扎比", "abu dhabi"], lat: 24.4539, lng: 54.3773, country: "United Arab Emirates" },
  { zh: "多哈", alias: ["多哈", "doha"], lat: 25.2854, lng: 51.531, country: "Qatar" },
  { zh: "贝鲁特", alias: ["贝鲁特", "beirut"], lat: 33.8938, lng: 35.5018, country: "Lebanon" },
  { zh: "大马士革", alias: ["大马士革", "damascus"], lat: 33.5138, lng: 36.2765, country: "Syria" },
  { zh: "巴格达", alias: ["巴格达", "baghdad"], lat: 33.3152, lng: 44.3661, country: "Iraq" },
  // —— 亚太 ——
  { zh: "东京", alias: ["东京", "tokyo"], lat: 35.6762, lng: 139.6503, country: "Japan" },
  { zh: "首尔", alias: ["首尔", "seoul"], lat: 37.5665, lng: 126.978, country: "South Korea" },
  { zh: "平壤", alias: ["平壤", "pyongyang"], lat: 39.0392, lng: 125.7625, country: "North Korea" },
  { zh: "新加坡", alias: ["新加坡", "singapore"], lat: 1.3521, lng: 103.8198, country: "Singapore" },
  { zh: "新德里", alias: ["新德里", "new delhi", "德里", "delhi"], lat: 28.6139, lng: 77.209, country: "India" },
  { zh: "孟买", alias: ["孟买", "mumbai"], lat: 19.076, lng: 72.8777, country: "India" },
  { zh: "堪培拉", alias: ["堪培拉", "canberra"], lat: -35.2809, lng: 149.13, country: "Australia" },
  { zh: "悉尼", alias: ["悉尼", "sydney"], lat: -33.8688, lng: 151.2093, country: "Australia" },
  { zh: "墨尔本", alias: ["墨尔本", "melbourne"], lat: -37.8136, lng: 144.9631, country: "Australia" },
  { zh: "雅加达", alias: ["雅加达", "jakarta"], lat: -6.2088, lng: 106.8456, country: "Indonesia" },
  { zh: "马尼拉", alias: ["马尼拉", "manila"], lat: 14.5995, lng: 120.9842, country: "Philippines" },
  { zh: "曼谷", alias: ["曼谷", "bangkok"], lat: 13.7563, lng: 100.5018, country: "Thailand" },
  { zh: "河内", alias: ["河内", "hanoi"], lat: 21.0278, lng: 105.8342, country: "Vietnam" },
  { zh: "吉隆坡", alias: ["吉隆坡", "kuala lumpur"], lat: 3.139, lng: 101.6869, country: "Malaysia" },
  { zh: "伊斯兰堡", alias: ["伊斯兰堡", "islamabad"], lat: 33.6844, lng: 73.0479, country: "Pakistan" },
  { zh: "喀布尔", alias: ["喀布尔", "kabul"], lat: 34.5553, lng: 69.2075, country: "Afghanistan" },
  // —— 美洲 / 非洲 ——
  { zh: "渥太华", alias: ["渥太华", "ottawa"], lat: 45.4215, lng: -75.6972, country: "Canada" },
  { zh: "多伦多", alias: ["多伦多", "toronto"], lat: 43.6532, lng: -79.3832, country: "Canada" },
  { zh: "温哥华", alias: ["温哥华", "vancouver"], lat: 49.2827, lng: -123.1207, country: "Canada" },
  { zh: "阿尔伯塔", alias: ["阿尔伯塔", "alberta", "埃德蒙顿", "edmonton", "卡尔加里", "calgary"], lat: 53.9333, lng: -116.5765, country: "Canada" },
  { zh: "墨西哥城", alias: ["墨西哥城", "mexico city"], lat: 19.4326, lng: -99.1332, country: "Mexico" },
  { zh: "巴西利亚", alias: ["巴西利亚", "brasilia"], lat: -15.7975, lng: -47.8919, country: "Brazil" },
  { zh: "布宜诺斯艾利斯", alias: ["布宜诺斯艾利斯", "buenos aires"], lat: -34.6037, lng: -58.3816, country: "Argentina" },
  { zh: "开罗", alias: ["开罗", "cairo"], lat: 30.0444, lng: 31.2357, country: "Egypt" },
  { zh: "约翰内斯堡", alias: ["约翰内斯堡", "johannesburg"], lat: -26.2041, lng: 28.0473, country: "South Africa" },
  { zh: "比勒陀利亚", alias: ["比勒陀利亚", "pretoria"], lat: -25.7479, lng: 28.2293, country: "South Africa" },
  { zh: "开普敦", alias: ["开普敦", "cape town"], lat: -33.9249, lng: 18.4241, country: "South Africa" },
  { zh: "内罗毕", alias: ["内罗毕", "nairobi"], lat: -1.2921, lng: 36.8219, country: "Kenya" },
  { zh: "亚的斯亚贝巴", alias: ["亚的斯亚贝巴", "addis ababa"], lat: 9.032, lng: 38.7469, country: "Ethiopia" },
];

/* 常见国家英文名 → 首都坐标（gazetteer 覆盖不到时的第二档） */
const CAPITAL_FALLBACK = {
  "Canada": { zh: "渥太华", lat: 45.4215, lng: -75.6972 },
  "China": { zh: "北京", lat: 39.9042, lng: 116.4074 },
  "United States of America": { zh: "华盛顿", lat: 38.9072, lng: -77.0369 },
  "United Kingdom": { zh: "伦敦", lat: 51.5074, lng: -0.1278 },
  "France": { zh: "巴黎", lat: 48.8566, lng: 2.3522 },
  "Germany": { zh: "柏林", lat: 52.52, lng: 13.405 },
  "Russia": { zh: "莫斯科", lat: 55.7558, lng: 37.6173 },
  "Ukraine": { zh: "基辅", lat: 50.4501, lng: 30.5234 },
  "Iran": { zh: "德黑兰", lat: 35.6892, lng: 51.389 },
  "Saudi Arabia": { zh: "利雅得", lat: 24.7136, lng: 46.6753 },
  "Israel": { zh: "耶路撒冷", lat: 31.7683, lng: 35.2137 },
  "Australia": { zh: "堪培拉", lat: -35.2809, lng: 149.13 },
  "Japan": { zh: "东京", lat: 35.6762, lng: 139.6503 },
  "South Korea": { zh: "首尔", lat: 37.5665, lng: 126.978 },
  "India": { zh: "新德里", lat: 28.6139, lng: 77.209 },
};

/* data/locations.json 可选的追加/覆盖表：B 侧补充后无需改前端 */
let EXTRA_PLACES = [];

async function loadPlaces() {
  try {
    const res = await fetch(typeof dataUrl === "function" ? dataUrl("data/locations.json") : "data/locations.json", { cache: "no-cache" });
    if (!res.ok) return;                       // 文件不存在属正常情况
    const j = await res.json();
    const arr = Array.isArray(j) ? j : (j && Array.isArray(j.places) ? j.places : []);
    EXTRA_PLACES = arr.filter((p) => p && p.zh && isFinite(p.lat) && isFinite(p.lng));
    if (EXTRA_PLACES.length) console.info("[地点] 已载入扩展地名表：" + EXTRA_PLACES.length + " 条");
  } catch (e) {
    /* 静默降级：没有扩展表就只用内置表 */
  }
}

/* 归一化文本：小写、去空格与标点，中文不分割 */
function normText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。；：、！？“”‘’（）《》【】·—…,.!?;:"'()\[\]<>-]/g, "");
}

/* 中文国名 → 英文（用于和城市表的 country 比对） */
const ZH2EN_COUNTRY = (() => {
  const m = {};
  if (typeof COUNTRY_ZH === "object" && COUNTRY_ZH) {
    Object.keys(COUNTRY_ZH).forEach((en) => { m[COUNTRY_ZH[en]] = en; });
  }
  // 常见别名补充（COUNTRY_ZH 未覆盖或叫法不同）
  Object.assign(m, {
    "美国": "United States of America", "英国": "United Kingdom", "韩国": "South Korea",
    "朝鲜": "North Korea", "俄罗斯": "Russia", "伊朗": "Iran", "沙特": "Saudi Arabia",
    "沙特阿拉伯": "Saudi Arabia", "以色列": "Israel", "巴勒斯坦": "Palestine",
    "阿联酋": "United Arab Emirates", "捷克": "Czechia", "土耳其": "Turkey",
    "中国": "China", "日本": "Japan", "印度": "India", "法国": "France",
    "德国": "Germany", "意大利": "Italy", "西班牙": "Spain", "加拿大": "Canada",
    "澳大利亚": "Australia", "巴西": "Brazil", "墨西哥": "Mexico", "埃及": "Egypt",
    "南非": "South Africa", "乌克兰": "Ukraine", "波兰": "Poland", "荷兰": "Netherlands",
    "比利时": "Belgium", "瑞士": "Switzerland", "奥地利": "Austria", "瑞典": "Sweden",
    "希腊": "Greece", "匈牙利": "Hungary", "塞尔维亚": "Serbia", "黎巴嫩": "Lebanon",
    "叙利亚": "Syria", "伊拉克": "Iraq", "卡塔尔": "Qatar", "越南": "Vietnam",
    "泰国": "Thailand", "菲律宾": "Philippines", "印尼": "Indonesia", "印度尼西亚": "Indonesia",
    "马来西亚": "Malaysia", "新加坡": "Singapore", "巴基斯坦": "Pakistan",
    "阿富汗": "Afghanistan", "肯尼亚": "Kenya", "埃塞俄比亚": "Ethiopia",
    "阿根廷": "Argentina",
  });
  return m;
})();

/* 中文国名 → 英文名（找不到返回空串） */
function countryEnOf(n) {
  if (n.country_en || n.countryEn) return String(n.country_en || n.countryEn);
  const zh = String(n.country || "").trim();
  return ZH2EN_COUNTRY[zh] || "";
}

/* 在文本里找地名，并且**必须是这个国家的城市**：
   不加国家约束的纯文本匹配会大量误报——实测「曼谷会议」被算成中国、
   「基辅」被算成中国、「旧金山」被算成沙特，因为摘要里只是顺带提到这些城市。
   所以：候选城市所属国家必须与条目的 country 一致，否则一律丢弃。 */
function findPlaceInText(text, countryEn) {
  const t = normText(text);
  if (!t) return null;
  const pool = EXTRA_PLACES.concat(CITY_GAZETTEER);
  let best = null;
  for (const p of pool) {
    // 国家约束：条目有国家信息时，只认该国的城市
    if (countryEn && p.country && p.country !== countryEn) continue;
    const aliases = [p.zh].concat(p.alias || []);
    for (const a of aliases) {
      const key = normText(a);
      if (!key || key.length < 2) continue;    // 单字地名误判率太高，跳过
      if (t.indexOf(key) === -1) continue;
      if (!best || key.length > best.keyLen) best = { place: p, keyLen: key.length };
    }
  }
  return best ? best.place : null;
}

/* 主入口：给一条新闻确定最终坐标与精度等级
   返回 { lat, lng, level, place } —— level: city | capital | country

   注意 level 的判定口径：
   - city    仅当数据侧显式给了城市字段（可信来源）
   - capital 文本里识别出本国城市（可能是事件地，也可能只是提及），
             保守按首都级别呈现，不宣称"精确到城市"
   - country 什么都识别不到，保留国家级形心
   宁可标得保守，也不要把"顺带提到的城市"当成事件发生地。 */
function resolvePreciseGeo(n, countryEnName) {
  const countryEn = countryEnName || countryEnOf(n);

  // ① 数据侧显式给出的城市字段（含 B 未来可能补的 geo.city）——最可信
  const explicit = n.city_zh || n.city || (n.geo && n.geo.city) || n.location || n.place;
  if (explicit) {
    const hit = findPlaceInText(explicit, countryEn);
    if (hit) return { lat: hit.lat, lng: hit.lng, level: "city", place: hit.zh };
    // 数据给了城市名但内置表不认识：原坐标可信度不明，按首都级别呈现
    if (n.lat != null && n.lng != null) {
      return { lat: n.lat, lng: n.lng, level: "capital", place: String(explicit) };
    }
  }

  // ② 文本里识别出本国城市：用城市坐标，但级别保守记 capital
  const inText = findPlaceInText(
    (n.title_zh || n.title || "") + " " + (n.summary || ""), countryEn);
  if (inText) return { lat: inText.lat, lng: inText.lng, level: "capital", place: inText.zh };

  // ③ 该国的首都
  const cap = countryEn && CAPITAL_FALLBACK[countryEn];
  if (cap) return { lat: cap.lat, lng: cap.lng, level: "capital", place: cap.zh };

  // ④ 国家级形心（数据侧原坐标）
  if (n.lat != null && n.lng != null) {
    return { lat: n.lat, lng: n.lng, level: "country", place: n.country || "" };
  }
  return null;
}
