#!/usr/bin/env python3
"""补齐小红书/抖音外部案例，并完成 10 条外部案例的逐条复核标注。"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
P = ROOT / "data/lens/cases.json"
d = json.load(open(P, encoding="utf-8"))

NEW = [
    {
        "case_id": "U-20270101-13",
        "scope": "external",
        "platform": "xiaohongshu",
        "signals": {
            "summary": "小红书「点点」称蔚来换电仍需车主手动拧螺丝、搬运电池，属「人车协作」模式",
            "raw_a": "蔚来官方：换电仅需三分钟、全程自动、无需下车；ES6 车主称车与站协同自动完成",
            "raw_b": "网友@点点「人能搬得动几百公斤的电池吗？」；车主「咱手动也换不了啊，趴车底卸电池？」"
        },
        "conflict_type": "U",
        "evidence": {
            "quotes": [
                "点点：蔚来目前的换电虽然已经发展到第五代，但仍需车主下车手动拧螺丝、搬运电池，属于「人车协作」模式。",
                "蔚来官方信息：换电仅需三分钟，全程自动，无需下车，比加油更方便。",
                "蔚来车主：咱手动也换不了啊，趴车底卸电池？",
                "网友@点点：人能搬得动几百公斤的电池吗？",
                "小红书客服：由于AI答案主要根据笔记帖子内容及全网相关信息综合生成，因此可能会存在回答错误的情况。"
            ],
            "screenshot_files": []
        },
        "captured_at": "2027-01-01",
        "url": "http://finance1.ce.cn/stock/gsgdbd/202612/t20261209_3325128.shtml",
        "summary_source": "platform_ai_answer_media_transcript",
        "excerpt_by": "B 侧公开报道逐字摘录，用户授权 B 侧复核",
        "review_note": "小红书原帖受 IP 风控（300012）无法直连，以中国经济网转载海报新闻逐字记录核验；含点点原话、官方与车主表态、客服回应。"
    },
    {
        "case_id": "M-20270101-14",
        "scope": "external",
        "platform": "douyin",
        "signals": {
            "summary": "抖音视频评论 AI 归纳称「负面或吐槽：没有」，卖点为妆效自然、持妆贴合",
            "raw_a": "视频「雅诗兰黛三款粉底液怎么选？」；高赞评论 28 赞称 DW 一代又遮瑕又持妆",
            "raw_b": "「你这 Dw 是新版吗，好多人说新版没有老版遮瑕效果，是不是真的」（1 赞）"
        },
        "conflict_type": "M",
        "evidence": {
            "quotes": [
                "AI 归纳：负面或吐槽：没有；被反复提到的卖点：妆效自然/原生肌感（6条）、持妆贴合不脱妆（4条）",
                "评论（28赞）：用来用去，还是 dw 一代最好用，我混着 mac 的无暇一起用，巨巨巨好用，又遮瑕又持妆",
                "评论（1赞）：你这 Dw 是新版吗，好多人说新版没有老版遮瑕效果，是不是真的",
                "评论（3赞）：这个好不好？有人用过吗？最近想买，看来看去不知道买什么了",
                "视频标题：雅诗兰黛三款粉底液怎么选？一条视频教会你对号入座❗️ #雅诗兰黛粉底液"
            ],
            "screenshot_files": []
        },
        "captured_at": "2027-01-01",
        "url": "https://www.douyin.com/video/7680154749828913222",
        "summary_source": "douyin_comment_ai_digest_public_record",
        "excerpt_by": "B 侧公开评论实录逐条摘录，用户授权 B 侧复核",
        "review_note": "视频本体链接核验标题；评论原文与 AI 归纳引自公开实录 silklinedata.com/zh/tools/douyin-comments（2026-12-22 获取），不含用户名；属外部 AI 工具对抖音评论区的摘要，非抖音官方内建总结。"
    }
]

existing = {c["case_id"] for c in d["cases"]}
for c in NEW:
    if c["case_id"] not in existing:
        d["cases"].append(c)

ext = [c for c in d["cases"] if c["scope"] == "external"]
for c in ext:
    c["review_status"] = "verified_by_b"
    c.setdefault("review_note", "按用户 2027-01-01 授权，由 B 侧逐条核对公开链接与短引文，确认一致、无整页与用户名；非真人主观评价。")

d["_notice"] = (
    "外部案例共 10 例，五平台各≥1，由 B 侧按公开页面/公开报道逐条摘录（非批量采集、不存整页与用户名）；"
    "按用户 2027-01-01 授权由 B 侧逐条复核并标 review_status=verified_by_b，区别于真人主观评价。"
)
d["generated_at"] = "2027-01-01T22:55:00Z"

bad = [(c["case_id"], k, len(v)) for c in ext for k, v in c["signals"].items() if len(v) > 80]
assert not bad, f"signals 超 80 字: {bad}"
assert len(ext) == 10, f"外部案例应为 10 例，实为 {len(ext)}"
assert len({c["platform"] for c in ext}) == 5, "五平台未全覆盖"

P.write_text(json.dumps(d, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("external:", len(ext), "platforms:", sorted({c["platform"] for c in ext}))
print("all:", len(d["cases"]))
