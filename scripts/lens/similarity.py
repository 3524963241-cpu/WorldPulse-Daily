#!/usr/bin/env python3
"""S3 生成稳定性相似度口径（B 侧，供采样与发布门禁共享复算）。

口径：去引用角标与标点后，取字符 bigram 多重集合的余弦相似度；
三份同输入采样两两计算后取均值，目标 >= 0.85，温度固定 0.2。
不引入外部 embedding 服务，保证离线可复现、门禁复算差异为 0。
"""
from __future__ import annotations

import math
import re
from collections import Counter

METHOD = "char_bigram_cosine_v1"
_CITE_RE = re.compile(r"\[q\d+\]")
_NON_WORD_RE = re.compile(r"[\s\W_]+", re.UNICODE)


def normalize_for_similarity(text: str) -> str:
    return _NON_WORD_RE.sub("", _CITE_RE.sub("", text or "")).lower()


def bigram_counter(text: str) -> Counter:
    s = normalize_for_similarity(text)
    if len(s) < 2:
        return Counter([s]) if s else Counter()
    return Counter(s[i:i + 2] for i in range(len(s) - 1))


def cosine_similarity(a: str, b: str) -> float:
    ca, cb = bigram_counter(a), bigram_counter(b)
    if not ca or not cb:
        return 0.0
    dot = sum(v * cb.get(k, 0) for k, v in ca.items())
    na = math.sqrt(sum(v * v for v in ca.values()))
    nb = math.sqrt(sum(v * v for v in cb.values()))
    return round(dot / (na * nb), 4) if na and nb else 0.0


def pairwise_similarities(samples: list[str]) -> list[float]:
    if len(samples) != 3:
        raise ValueError("stability 采样必须为 3 份")
    return [cosine_similarity(samples[0], samples[1]),
            cosine_similarity(samples[0], samples[2]),
            cosine_similarity(samples[1], samples[2])]


def stability_score(pairwise: list[float]) -> float:
    return round(sum(pairwise) / 3.0, 4)
