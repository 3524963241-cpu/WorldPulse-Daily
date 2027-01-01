#!/usr/bin/env python3
"""WP1 公开读者评论采集（B 侧，白名单 + 频控 + 去标识）。

允许来源：hackernews（公开 API）、manual（人工摘录文件）、reddit / npr / cnbc（预留白名单）。
不采集登录态、后台或非公开评论；不保存用户名、头像、主页、邮箱与手机号。
"""
from __future__ import annotations

import argparse
import html as html_lib
import json
import os
import re
import sys
import time
from urllib.parse import quote, urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    ROOT, clean_text, config_hash, fetch_url, load_config, make_session,
    robots_allowed, utc_now, write_json_atomic,
)

STOP = {"the", "and", "for", "with", "from", "that", "this", "into", "after", "over",
        "amid", "says", "what", "when", "where", "who", "why", "how", "its", "his", "her",
        "their", "about", "will", "have", "been", "were", "are", "was", "not", "new", "2026"}
EMOJI_ONLY = re.compile(r"^[\W_]+$", re.U)
AD_RE = re.compile(r"(buy now|click here|subscribe|spam|promo code|立即购买|加群|广告)", re.I)


def normalize_url(u: str) -> str:
    if not u:
        return ""
    p = urlparse(u.strip())
    path = p.path.rstrip("/").lower()
    return (p.netloc.lower().replace("www.", "") + path).replace("index.html", "")


def slug_words(url: str) -> set[str]:
    slug = urlparse(url).path.rstrip("/").split("/")[-1]
    return {w for w in re.findall(r"[a-z0-9]+", slug.lower()) if len(w) > 3 and w not in STOP}


def clean_comment(raw: str, max_chars: int = 280) -> str:
    text = html_lib.unescape(raw or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) < 12 or EMOJI_ONLY.match(text) or AD_RE.search(text):
        return ""
    if len(text) > max_chars:
        text = text[: max_chars - 1].rstrip() + "…"
    return text


def hn_match_score(item: dict, hit: dict) -> float:
    url_eq = normalize_url(hit.get("url") or "") == normalize_url(item.get("url") or "")
    if url_eq:
        return 1.0
    sw = slug_words(item.get("url") or "")
    if len(sw) < 2:
        return 0.0
    blob = ((hit.get("title") or "") + " " + (hit.get("url") or "")).lower()
    words = set(re.findall(r"[a-z0-9]+", blob))
    overlap = len(sw & words)
    if overlap < 2:
        return 0.0
    score = overlap / max(len(sw), 1)
    # 同站报道加分，跨站同事件降权但允许
    host_item = urlparse(item.get("url") or "").netloc.replace("www.", "")
    host_hit = urlparse(hit.get("url") or "").netloc.replace("www.", "")
    if host_item and host_item == host_hit:
        score += 0.15
    return round(min(score, 0.95), 3)


def flatten_hn_comments(node: dict, out: list) -> None:
    for child in node.get("children") or []:
        if not isinstance(child, dict):
            continue
        text = clean_comment(child.get("text") or "")
        if text:
            out.append({
                "text": text,
                "created_at": child.get("created_at") or "",
                "platform": "hackernews",
                "likes": int(child.get("points") or 0),
                "lang": "en",
            })
        flatten_hn_comments(child, out)


def collect_hn(item: dict, session, cfg: dict, min_interval: float) -> tuple[list[dict], str]:
    sw = slug_words(item.get("url") or "")
    query = " ".join(sorted(sw)[:5])
    if not query:
        return [], "no_query"
    ok, robots = robots_allowed("https://hn.algolia.com/", session)
    if not ok:
        return [], f"robots_{robots}"
    try:
        r = session.get("https://hn.algolia.com/api/v1/search",
                        params={"query": query, "tags": "story", "hitsPerPage": 10}, timeout=15)
        if r.status_code != 200:
            return [], f"hn_search_http_{r.status_code}"
        hits = r.json().get("hits", [])
    except Exception as e:
        return [], f"hn_search_{type(e).__name__}"
    time.sleep(min_interval)

    best, best_score = None, 0.0
    for hit in hits:
        s = hn_match_score(item, hit)
        if s > best_score:
            best, best_score = hit, s
    if not best or best_score < 0.45 or int(best.get("num_comments") or 0) == 0:
        return [], "no_matching_discussion"

    try:
        r2 = session.get(f"https://hn.algolia.com/api/v1/items/{best['objectID']}", timeout=20)
        if r2.status_code != 200:
            return [], f"hn_item_http_{r2.status_code}"
        raw = []
        flatten_hn_comments(r2.json(), raw)
    except Exception as e:
        return [], f"hn_item_{type(e).__name__}"
    time.sleep(min_interval)

    max_c = cfg["collection"]["max_comments_per_article"]
    raw.sort(key=lambda c: (-c["likes"], c["created_at"]))
    seen, dedup = set(), []
    for c in raw:
        key = re.sub(r"\W+", "", c["text"].lower())[:120]
        if key in seen:
            continue
        seen.add(key)
        dedup.append(c)
        if len(dedup) >= max_c:
            break
    return dedup, f"hn_match_{best_score:.2f}"


def load_manual(date: str) -> dict:
    path = os.path.join(ROOT, "data", "lens", "manual", f"{date}.json")
    if not os.path.exists(path):
        return {}
    data = json.load(open(path, encoding="utf-8"))
    return data.get("comments_by_id", {})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--news", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--articles", help="可选：fetch_article 输出，仅对原文抽取成功的条目采评论")
    args = ap.parse_args()

    cfg = load_config()
    session = make_session()
    payload = json.load(open(args.news, encoding="utf-8"))
    items = payload["news"]
    date = payload.get("date_beijing", "")
    only_ids = None
    if args.articles:
        art = json.load(open(args.articles, encoding="utf-8"))
        only_ids = {a["id"] for a in art["articles"] if a.get("fetch_status") == "ok"}
    manual = load_manual(date)
    min_interval = float(cfg["collection"]["request_interval_s"])

    results = {}
    ok_count = 0
    for i, item in enumerate(items, 1):
        nid = item["id"]
        if only_ids is not None and nid not in only_ids:
            continue
        raw, note = [], "no_source"
        if nid in manual:
            raw = [{
                "text": clean_comment(c.get("text", ""), cfg["collection"]["max_comment_chars"]),
                "created_at": c.get("created_at", ""),
                "platform": c.get("platform", "manual"),
                "likes": int(c.get("likes") or 0),
                "lang": c.get("lang", "zh"),
            } for c in manual[nid]]
            raw = [c for c in raw if c["text"]]
            note = "manual"
        else:
            raw, note = collect_hn(item, session, cfg, min_interval)

        comments = []
        seen = set()
        for j, c in enumerate(raw[: cfg["collection"]["max_comments_per_article"]], 1):
            key = re.sub(r"\W+", "", c["text"].lower())[:120]
            if key in seen:
                continue
            seen.add(key)
            comments.append({
                "cid": f"c{j}", "text": c["text"], "created_at": c["created_at"],
                "platform": c["platform"], "likes": c["likes"], "lang": c["lang"],
            })
        n = len(comments)
        status = "ok" if n >= 5 else ("insufficient" if n > 0 else "none")
        if status == "ok":
            ok_count += 1
        results[nid] = {
            "comments": comments,
            "comment_stats": {
                "total": n,
                "used": n if status == "ok" else 0,
                "platforms": sorted({c["platform"] for c in comments}),
                "status": status,
            },
            "match_note": note,
        }
        print(f"[{i:02d}/{len(items)}] {nid} comments={n:2d} status={status:12s} {note}", flush=True)

    out = {
        "schema_version": "3.0",
        "date": date,
        "generated_at": utc_now(),
        "config_hash": config_hash(cfg),
        "comments_by_id": results,
        "stats": {"attempted": len(results), "ok": ok_count},
    }
    write_json_atomic(args.out, out)
    print(f"完成：{ok_count}/{len(results)} 条达到评论摘要门槛（≥5 条）-> {args.out}")


if __name__ == "__main__":
    main()
