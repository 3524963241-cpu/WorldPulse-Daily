#!/usr/bin/env python3
"""WP1 原文正文与关键句抽取（B 侧）。

用法：
  python3 scripts/lens/fetch_article.py --news data/news.json --out data/lens/.raw/2026-10-20-articles.json
  python3 scripts/lens/fetch_article.py --id 143c5ebd451d --url 'https://...' --title '...' --out /tmp/one.json

规则（v3.1 第 5.1.1 节）：
  - 只存 3—5 句短摘录，单句 ≤ 80 字，每篇总长 ≤ 300 字，不镜像全文；
  - 含数字、引语、转折、结论的句子优先；记录 para_index 与字符偏移；
  - key_facts 必须绑定 source_quotes 的 qid，没有出处的不写入；
  - 单条最多重试 2 次、单次超时 30 秒；遵守 robots.txt。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time

from bs4 import BeautifulSoup

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    ROOT, clean_text, config_hash, fetch_url, jaccard, load_config, load_gazetteer_aliases,
    make_session, numbers_in, robots_allowed, split_sentences, trim_quote, utc_now,
    write_json_atomic,
)

TRANSITION = re.compile(
    r"\b(however|but|despite|yet|while|although|meanwhile|instead|still)\b|"
    r"(不过|但是|然而|与此同时|尽管|反而)", re.I
)
CONCLUSION = re.compile(
    r"\b(said|says|announced|reported|fell|rose|dropped|narrowed|raised|cut|beat|missed|"
    r"will|expects|awaiting|pricing|decision|guidance)\b|"
    r"(表示|宣布|收窄|上调|下调|预计|等待)", re.I
)
WHAT_VERBS = ["narrowed", "raised", "fell", "rose", "dropped", "announced", "beat", "missed", "cut", "said"]
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December")
YEAR_RE = re.compile(r"\b(?:19|20)\d{2}\b")
MONTH_RE = re.compile(r"\b(?:" + "|".join(MONTHS) + r")\b", re.I)
DAY_RE = re.compile(r"\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b", re.I)
LEAD_ENTITY_RE = re.compile(r"^([A-Z][A-Za-z.&'-]+(?:\s+[A-Z][A-Za-z.&'-]+){0,3})\b")
NOISE_RE = re.compile(r"(subscribe|sign up|cookie|privacy policy|copyright|all rights reserved|"
                      r"read more|related|advertisement|newsletter|订阅|版权所有)", re.I)


def _jsonld_article_body(soup: BeautifulSoup) -> str:
    def walk(node):
        if isinstance(node, dict):
            body = node.get("articleBody")
            if isinstance(body, str) and len(body) > 120:
                return body
            for v in node.values():
                got = walk(v)
                if got:
                    return got
        elif isinstance(node, list):
            for v in node:
                got = walk(v)
                if got:
                    return got
        return ""

    for tag in soup.find_all("script", type="application/ld+json"):
        try:
            got = walk(json.loads(tag.get_text() or "{}"))
            if got:
                return got
        except Exception:
            continue
    return ""


def _extract_paragraphs(html: str) -> list[str]:
    # lxml 优先（容错更好），缺失时回退标准库 html.parser，避免环境差异导致整批失败
    try:
        soup = BeautifulSoup(html, "lxml")
    except Exception:
        soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg", "form", "iframe"]):
        tag.decompose()

    body = _jsonld_article_body(soup)
    if body:
        paras = [clean_text(p) for p in re.split(r"\n+", body)]
        return [p for p in paras if len(p) >= 40]

    container = soup.find("article") or soup.find(attrs={"role": "main"}) or soup.find("main") or soup
    out = []
    seen = set()
    for p in container.find_all("p"):
        cls = " ".join(p.get("class") or []).lower()
        pid = (p.get("id") or "").lower()
        if any(k in cls or k in pid for k in ("promo", "related", "ad-", "advert", "nav", "footer", "subscribe")):
            continue
        txt = clean_text(p.get_text(" ", strip=True))
        if len(txt) < 40 or NOISE_RE.search(txt) or txt in seen:
            continue
        seen.add(txt)
        out.append(txt)
    return out


def _score_sentence(s: str, idx: int) -> float:
    score = 0.0
    if numbers_in(s):
        score += 4
    if '"' in s or "“" in s or "'" in s:
        score += 3
    if TRANSITION.search(s):
        score += 3
    if CONCLUSION.search(s):
        score += 2
    if idx < 5:
        score += 2
    if 40 <= len(s) <= 180:
        score += 2
    return score


def _subclauses(sent: str, max_chars: int) -> list[str]:
    """英文长句按逗号/分号/破折号拆成合规短摘录，避免截断丢掉关键数字。"""
    if len(sent) <= max_chars:
        return [sent]
    parts = [p.strip() for p in re.split(r";\s+|,\s+| — | - ", sent) if p.strip()]
    merged = []
    buf = ""
    for p in parts:
        if len(buf) + len(p) + 2 <= max_chars:
            buf = (buf + ", " + p).strip(", ") if buf else p
        else:
            if buf:
                merged.append(buf)
            buf = p
    if buf:
        merged.append(buf)
    return [m for m in merged if len(m) >= 24] or [trim_quote(sent, max_chars)]


def _pick_quotes(paragraphs: list[str], max_quotes: int = 5, max_chars: int = 80,
                 max_excerpt: int = 300) -> list[dict]:
    full_text = "\n".join(paragraphs)
    candidates = []
    cursor = 0
    for para_index, para in enumerate(paragraphs):
        for sent in split_sentences(para):
            offset = full_text.find(sent, cursor)
            if offset < 0:
                offset = full_text.find(sent)
            cursor = max(cursor, offset + len(sent)) if offset >= 0 else cursor
            for part in _subclauses(sent, max_chars):
                qtext = trim_quote(part, max_chars)
                qoff = full_text.find(part, max(0, offset)) if offset >= 0 else 0
                candidates.append({
                    "text": qtext,
                    "para_index": para_index,
                    "offset": max(0, qoff),
                    "score": _score_sentence(part, para_index),
                    "order": len(candidates),
                })
    if not candidates:
        return []

    picked = []
    for cand in sorted(candidates, key=lambda c: (-c["score"], c["order"])):
        if any(jaccard(cand["text"], p["text"]) > 0.62 for p in picked):
            continue
        picked.append(cand)
        if len(picked) >= max_quotes:
            break
    picked.sort(key=lambda c: c["order"])

    # 总摘录 ≤ 300 字；超出则只保留前三条（按 v3.1 第 5.1.1 节）
    quotes = [{"qid": f"q{i}", "text": c["text"], "para_index": c["para_index"], "offset": c["offset"]}
              for i, c in enumerate(picked, 1)]
    if sum(len(q["text"]) for q in quotes) > max_excerpt:
        quotes = quotes[:3]
    while len(quotes) > 1 and sum(len(q["text"]) for q in quotes) > max_excerpt:
        quotes.pop()
    return quotes


def _extract_key_facts(quotes: list[dict], title: str, aliases: list[tuple[str, str, str]]) -> list[dict]:
    facts = []
    seen = set()

    def add(kind: str, value: str, qid: str):
        key = (kind, value, qid)
        if key not in seen and value:
            seen.add(key)
            facts.append({"type": kind, "value": value, "qid": qid})

    for q in quotes:
        text, qid = q["text"], q["qid"]
        for num in list(numbers_in(text))[:2]:
            add("number", num.strip(), qid)
        m = MONTH_RE.search(text) or YEAR_RE.search(text) or DAY_RE.search(text)
        if m:
            add("when", m.group(0), qid)
        # 地点只取被引句中真实出现的地名，城市优先
        city_hit = next(((alias, name) for alias, name, kind in aliases
                         if kind == "city" and re.search(r"(?<![a-z])" + re.escape(alias) + r"(?![a-z])", text, re.I)), None)
        country_hit = next(((alias, name) for alias, name, kind in aliases
                            if kind == "country" and re.search(r"(?<![a-z])" + re.escape(alias) + r"(?![a-z])", text, re.I)), None)
        if city_hit:
            add("where", city_hit[1], qid)
        elif country_hit:
            add("where", country_hit[1], qid)
        lead = LEAD_ENTITY_RE.match(text)
        if lead:
            entity = lead.group(1).strip()
            if len(entity) >= 3 and entity.lower() not in (
                "the", "this", "that", "while", "after", "meanwhile", "however",
                "despite", "although", "but", "yet", "in", "on", "at", "as", " investors",
            ):
                add("who", entity, qid)
        for verb in WHAT_VERBS:
            if re.search(r"\b" + verb + r"\b", text, re.I):
                add("what", verb, qid)
                break
        # 标题里的主体若在句中出现，也作为 who 证据
        for token in re.findall(r"[A-Z][A-Za-z.]{3,}", title or ""):
            if token.lower() in ("with", "from", "after", "over", "into", "amid", "says"):
                continue
            if re.search(r"(?<![a-z])" + re.escape(token) + r"(?![a-z])", text, re.I):
                add("who", token, qid)
                break
    return facts[:12]


def extract_one(item: dict, session, cfg: dict, aliases: list[tuple[str, str, str]]) -> dict:
    url = item["url"]
    collection = cfg["collection"]
    result = {
        "id": item["id"],
        "url": url,
        "source": item.get("source", ""),
        "source_quotes": [],
        "key_facts": [],
        "article_meta": {
            "author": "",
            "site": item.get("source", ""),
            "published_at": item.get("published_at", ""),
            "fetched_at": utc_now(),
        },
        "fetch_status": "ok",
        "fetch_error": "",
    }
    ok, robots = robots_allowed(url, session)
    if not ok:
        result["fetch_status"] = "robots_disallowed"
        result["fetch_error"] = robots
        return result
    html, status, err = fetch_url(url, timeout=collection["article_timeout_s"],
                                  retries=2, session=session)
    if not html:
        result["fetch_status"] = "http_error"
        result["fetch_error"] = err or f"HTTP {status}"
        return result
    paragraphs = _extract_paragraphs(html)
    if not paragraphs:
        result["fetch_status"] = "no_body"
        result["fetch_error"] = "正文抽取为空（可能反爬或动态渲染）"
        return result
    quotes = _pick_quotes(paragraphs, collection["max_quotes_per_article"],
                          collection["max_quote_chars"], collection["max_excerpt_chars"])
    if not quotes:
        result["fetch_status"] = "no_quotes"
        result["fetch_error"] = "未抽到符合长度的句子"
        return result
    result["source_quotes"] = quotes
    result["key_facts"] = _extract_key_facts(quotes, item.get("title", ""), aliases)
    result["excerpt_chars"] = sum(len(q["text"]) for q in quotes)
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--news", help="news.json 路径（整期模式）")
    ap.add_argument("--id", help="单条新闻 id")
    ap.add_argument("--url", help="单条新闻 url")
    ap.add_argument("--title", default="", help="单条新闻标题")
    ap.add_argument("--out", required=True, help="输出 JSON 路径")
    args = ap.parse_args()

    cfg = load_config()
    aliases = load_gazetteer_aliases()
    session = make_session()
    if args.news:
        payload = json.load(open(args.news, encoding="utf-8"))
        items = payload["news"]
        date = payload.get("date_beijing", "")
    elif args.url and args.id:
        items = [{"id": args.id, "url": args.url, "title": args.title}]
        date = ""
    else:
        ap.error("请提供 --news 或同时提供 --id 与 --url")

    articles = []
    status_counts = {}
    for i, item in enumerate(items, 1):
        a = extract_one(item, session, cfg, aliases)
        articles.append(a)
        status_counts[a["fetch_status"]] = status_counts.get(a["fetch_status"], 0) + 1
        print(f"[{i:02d}/{len(items)}] {a['id']} {a['fetch_status']} "
              f"quotes={len(a['source_quotes'])} facts={len(a['key_facts'])} {a['fetch_error']}", flush=True)
        if i < len(items):
            time.sleep(max(0.5, cfg["collection"]["request_interval_s"] / 4))

    out = {
        "schema_version": "3.0",
        "date": date,
        "generated_at": utc_now(),
        "config_hash": config_hash(cfg),
        "articles": articles,
        "stats": {"total": len(items), "ok": status_counts.get("ok", 0), "status_counts": status_counts},
    }
    write_json_atomic(args.out, out)
    print(f"完成：{out['stats']['ok']}/{len(items)} 条原文抽取成功 -> {args.out}")


if __name__ == "__main__":
    main()
