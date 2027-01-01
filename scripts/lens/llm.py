#!/usr/bin/env python3
"""OpenAI 兼容模型链调用（B 侧批处理，密钥只从环境变量读取）。"""
from __future__ import annotations

import json
import os
import time

import requests

from common import load_config


def call_llm(messages: list[dict], cfg: dict | None = None,
             max_tokens: int | None = None, temperature: float | None = None,
             timeout: int = 30) -> tuple[str | None, str, str]:
    """按配置中的模型链顺序调用；前一级失败或超时才切换。

    返回 (content, model, error)。日志不记录提示词全文与密钥。
    """
    cfg = cfg or load_config()
    max_tokens = max_tokens or cfg["summary"]["max_tokens"]
    temperature = cfg["summary"]["temperature"] if temperature is None else temperature
    errors = []
    for spec in cfg["ai_chat"]["model_chain"]:
        key = os.environ.get(spec["env"], "").strip()
        if not key:
            errors.append(f"{spec['provider']}:no_key")
            continue
        payload = {
            "model": spec["model"],
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
        t0 = time.time()
        try:
            r = requests.post(spec["base_url"], json=payload, headers=headers, timeout=timeout)
            cost_ms = int((time.time() - t0) * 1000)
            if r.status_code != 200:
                errors.append(f"{spec['provider']}:http_{r.status_code}:{cost_ms}ms")
                continue
            data = r.json()
            content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            if not content:
                errors.append(f"{spec['provider']}:empty:{cost_ms}ms")
                continue
            return content.strip(), spec["model"], ""
        except Exception as e:
            cost_ms = int((time.time() - t0) * 1000)
            errors.append(f"{spec['provider']}:{type(e).__name__}:{cost_ms}ms")
    return None, "", "; ".join(errors) or "no_model_configured"


def load_prompt(name: str) -> str:
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    path = os.path.join(root, "gateway", "prompts", name)
    with open(path, encoding="utf-8") as f:
        return f.read()
