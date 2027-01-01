#!/usr/bin/env python3
"""v3.1 lens 管线公共工具（B 侧）。"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import re
import time
import urllib.robotparser
from urllib.parse import urlparse

import requests

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CONFIG_PATH = os.path.join(ROOT, "data", "lens", "config.json")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
_ROBOTS_CACHE: dict[str, urllib.robotparser.RobotFileParser | None] = {}

POSITIVE_WORDS = {
    "beat", "beats", "beating", "surge", "surged", "growth", "grew", "gain", "gained",
    "rise", "rose", "strong", "raised", "upgrade", "optimism", "profit", "record",
    "超预期", "上涨", "增长", "利好", "强劲", "回升", "盈利", "乐观", "上调",
}
NEGATIVE_WORDS = {
    "fell", "fall", "drop", "dropped", "plunge", "plunged", "slump", "miss", "missed",
    "warn", "warning", "risk", "risky", "concern", "concerns", "decline", "declined",
    "weak", "weakness", "loss", "lost", "cut", "narrowed", "selloff", "crisis",
    "下跌", "下滑", "疲软", "不及预期", "风险", "警告", "担忧", "收窄", "亏损", "抛售",
}
NEGATION_WORDS = {"not", "no", "never", "without", "unlikely", "未", "不", "没有", "并非"}


def utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_config() -> dict:
    with open(CONFIG_PATH, encoding="utf-8") as f:
        return json.load(f)


def config_hash(cfg: dict | None = None) -> str:
    cfg = cfg or load_config()
    parts = {
        "prompt_version": cfg["summary"]["prompt_version"],
        "opinion_prompt_version": cfg["summary"]["opinion_prompt_version"],
        "temperature": cfg["summary"]["temperature"],
        "max_tokens": cfg["summary"]["max_tokens"],
        "model_chain": [m["model"] for m in cfg["ai_chat"]["model_chain"]],
        "thresholds": cfg["thresholds"],
    }
    raw = json.dumps(parts, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:12]


def write_json_atomic(path: str, obj) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def make_session() -> requests.Session:
    s = requests.Session()
    s.headers.update({"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8"})
    return s


def robots_allowed(url: str, session: requests.Session | None = None) -> tuple[bool, str]:
    """遵守 robots.txt；使用带浏览器 UA 的会话解析，避免 urllib 默认 UA 被 CDN 拦截。

    取不到 robots.txt（404 / 403 / 超时）时记为 robots_unavailable 并按允许处理，
    同时仍受白名单、频率与单篇条数约束；明确出现 Disallow 时一律拒绝。
    """
    cfg = load_config()
    if not cfg["collection"].get("robots_check", True):
        return True, "disabled"
    parsed = urlparse(url)
    host = parsed.netloc
    if host not in _ROBOTS_CACHE:
        s = session or make_session()
        rp = urllib.robotparser.RobotFileParser()
        try:
            r = s.get(f"{parsed.scheme}://{host}/robots.txt", timeout=8)
            if r.status_code == 200:
                rp.parse(r.text.splitlines())
                _ROBOTS_CACHE[host] = rp
            else:
                _ROBOTS_CACHE[host] = None
        except Exception:
            _ROBOTS_CACHE[host] = None
    rp = _ROBOTS_CACHE[host]
    if rp is None:
        return True, "robots_unavailable"
    try:
        ok = rp.can_fetch(UA, url)
        return ok, "allowed" if ok else "disallowed"
    except Exception:
        return True, "robots_error"


def fetch_url(url: str, timeout: int = 30, retries: int = 2,
              session: requests.Session | None = None) -> tuple[str | None, int | None, str]:
    """单条最多重试 2 次；返回 (text, status, error)。"""
    s = session or make_session()
    last_err = ""
    status = None
    for attempt in range(retries + 1):
        try:
            r = s.get(url, timeout=timeout)
            status = r.status_code
            if r.status_code == 200:
                return r.text, status, ""
            last_err = f"HTTP {r.status_code}"
            if r.status_code in (401, 403, 404, 410):
                break
        except Exception as e:
            status = None
            last_err = f"{type(e).__name__}: {str(e)[:80]}"
        if attempt < retries:
            time.sleep(1.5)
    return None, status, last_err


def clean_text(text: str) -> str:
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"[\u200b-\u200f\ufeff]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def trim_quote(text: str, limit: int = 80) -> str:
    text = clean_text(text)
    if len(text) <= limit:
        return text
    cut = text[: limit - 1].rstrip()
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" ,;:") + "…"


def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?])\s+|(?<=[。！？])\s*", text or "")
    return [p.strip() for p in parts if len(p.strip()) >= 24]


def numbers_in(text: str) -> set[str]:
    return set(re.findall(r"\$?\d+(?:[.,]\d+)?\s*(?:%|basis points|bps|billion|million|trillion|万亿|亿|万)?", text or ""))


def polarity_score(text: str) -> float:
    """中英情感词典初筛，返回 -1..1。"""
    tokens = re.findall(r"[a-zA-Z]+|[\u4e00-\u9fff]{2,}", (text or "").lower())
    pos = sum(1 for t in tokens if t in POSITIVE_WORDS)
    neg = sum(1 for t in tokens if t in NEGATIVE_WORDS)
    neg_tokens = set(tokens)
    if any(w in neg_tokens for w in NEGATION_WORDS):
        pos, neg = min(pos, neg), max(pos, neg)
    total = pos + neg
    if total == 0:
        return 0.0
    return round((pos - neg) / total, 3)


def load_gazetteer_aliases() -> list[tuple[str, str, str]]:
    """返回 [(alias, name, kind)]，kind 为 country/city。"""
    path = os.path.join(ROOT, "data", "locations.json")
    if not os.path.exists(path):
        return []
    data = json.load(open(path, encoding="utf-8"))
    out = []
    for kind, key in (("country", "locations"), ("city", "cities")):
        for item in data.get(key, []):
            name = item.get("name", "")
            for alias in [name] + list(item.get("aliases", [])):
                if len(alias) >= 3:
                    out.append((alias.lower(), name, kind))
    return out


def jaccard(a: str, b: str) -> float:
    sa = set(re.findall(r"[a-z0-9\u4e00-\u9fff]+", a.lower()))
    sb = set(re.findall(r"[a-z0-9\u4e00-\u9fff]+", b.lower()))
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)
