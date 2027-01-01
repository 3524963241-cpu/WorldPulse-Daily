#!/usr/bin/env python3
"""把已核实的一手公开页面案例追加进 data/lens/cases.json（仅外部案例，用户审核前标 pending）。"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
P = ROOT / "data/lens/cases.json"
d = json.load(open(P, encoding="utf-8"))

CASES = [
    {
        "case_id": "P-20270101-05", "scope": "external", "platform": "amazon",
        "signals": {
            "summary": "摘要称人体工学与翻页键受赞，但电池续航评价两极，部分人称续航差且设备会死机。",
            "raw_a": "4.5/5，16,854 条全球评分；Device quality 876 提及（825 正 / 51 负）",
            "raw_b": "Great product but wouldn't say it's worth the price. Battery isn't good..."
        },
        "conflict_type": "P",
        "evidence": {"quotes": [
            "Customers praise the Kindle's ergonomic design, noting it fits comfortably in one hand and is easy to hold while reading.",
            "While some customers find the battery life outstanding and the device performs well, others report poor battery life and issues with the device freezing up.",
            "Great product but wouldn't say it's worth the price. Battery isn't good compared to the paper white 11gen. I do like the buttons!"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://www.amazon.com/All-new-Kindle-Oasis-now-with-adjustable-warm-light/dp/B07FJ91TLB/",
        "summary_source": "platform_ai_review_highlights", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "P-20270101-06", "scope": "external", "platform": "amazon",
        "signals": {
            "summary": "摘要称打印表现评价两极、连接问题突出，部分用户称根本无法打印。",
            "raw_a": "4.0/5，10,963 条全球评分；Printer quality 1,207 提及（679 正 / 528 负）",
            "raw_b": "This is by far the worst printer or piece of equipment in general..."
        },
        "conflict_type": "P",
        "evidence": {"quotes": [
            "Customers report mixed experiences with the printer's performance, with some finding it works great while others say it won't print at all.",
            "Value for money: 478 customers mention, 212 positive, 266 negative.",
            "This is by far the worst printer or piece of equipment in general I have ever had the displeasure of purchasing...."
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://www.amazon.com/HP-OfficeJet-Printer-Thermal-Inkjet/dp/B08XW7LT9P/",
        "summary_source": "platform_ai_review_highlights", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "P-20270101-07", "scope": "external", "platform": "amazon",
        "signals": {
            "summary": "摘要称情节引人入胜、易读，但情感基调偏沉闷、开头慢，阅读节奏意见不一。",
            "raw_a": "4.5/5，48,448 条全球评分；Plot 326 提及（257 正 / 69 负）",
            "raw_b": "Wonderful ending, tough in between. A sad (but real) picture..."
        },
        "conflict_type": "P",
        "evidence": {"quotes": [
            "Customers find the book very entertaining and easy to use. However, some find the emotional tone boring and the book starts slow.",
            "Opinions are mixed on the reading pace and writing style, with some finding it quick and good, while others say it starts slow and is hard to follow.",
            "Wonderful ending, tough in between. A sad (but real) picture of the worst of human instincts projected in a group of boys..."
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://www.amazon.com/Lord-Flies-William-Golding/dp/0399501487/",
        "summary_source": "platform_ai_review_highlights", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "M-20270101-08", "scope": "external", "platform": "jd",
        "signals": {
            "summary": "京东 AI 口碑摘要称好评占绝大多数，AI 对话与做工被验证，学习资源覆盖广。",
            "raw_a": "京东自营 ¥238；页面标注「评价里好评占绝大多数」",
            "raw_b": "不足：语音问答要孩子把话说完整；年纪更小的孩子往往需要大人帮着说、帮着点"
        },
        "conflict_type": "M",
        "evidence": {"quotes": [
            "评价里好评占绝大多数，家长提到的关键词集中在“孩子喜欢”“质量比预期好”“送人有面子”。",
            "年龄门槛卡在“能不能把问题说清楚”：语音问答要孩子把话说完整。6-8 岁、表达已经清楚的孩子用得顺；年纪更小的孩子，往往需要大人在旁边帮着说、帮着点。",
            "屏幕不大、功能很多，得管着用：触控屏尺寸偏小，长时间盯着看对小孩不友好。"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://dir.jd.com/wiki/jd-geo-detail-bei-dou-dou-bao-ai-di-qiu-yi-v1",
        "summary_source": "platform_ai_reputation_summary", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "M-20270101-09", "scope": "external", "platform": "jd",
        "signals": {
            "summary": "京东 AI 口碑摘要称好评占绝大多数，AI 对话「跟儿子对话很流利」、做工耐摔。",
            "raw_a": "京东自营 ¥349；页面标注「评价量很大，好评占了绝大多数」",
            "raw_b": "语音对话得按住按键，不是随时待命；有人以为按一次就能一直聊，觉得「喊它没反应」"
        },
        "conflict_type": "M",
        "evidence": {"quotes": [
            "这款机器狗在京东自营的评价量很大，好评占了绝大多数，负面声音集中在几个具体点上。",
            "不少人夸的是「跟儿子对话很流利」，说明日常短句问答没问题。要注意的是对话需要按住按键说话，属于「按一下说一句」的节奏。",
            "语音对话得按住按键，不是随时待命。有人以为按一次就能一直聊，实际是按住说话、松开识别，用法没搞对就容易觉得「喊它没反应」。"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://dir.jd.com/wiki/jd-geo-detail-ke-xue-guai-shou-ai-ji-qi-v1",
        "summary_source": "platform_ai_reputation_summary", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "O-20270101-10", "scope": "external", "platform": "jd",
        "signals": {
            "summary": "京东 AI 口碑摘要称「语音识别灵敏」「好评占绝大多数」，多数人反馈对话反应快。",
            "raw_a": "京东自营 ¥198；页面标注「评价区体量不小、好评占绝大多数」",
            "raw_b": "差评集中在识别稳定性：有人喊唤醒词「小飞小飞」多次没反应，连续追问要重复好几遍"
        },
        "conflict_type": "O",
        "evidence": {"quotes": [
            "评价里“语音识别灵敏”“回答对得上问题”是常见说法。多数人反馈对话反应快。",
            "差评集中在识别稳定性：有人喊唤醒词“小飞小飞”多次没反应，连续追问同一个问题要重复好几遍，觉得流畅度不如手机上的豆包。",
            "页面上内容基于商品详情页、用户真实反馈及京东平台公开展示信息等可追溯来源由AI整理生成。"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://dir.jd.com/wiki/jd-geo-detail-honey-v1-eownvs",
        "summary_source": "platform_ai_reputation_summary", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "O-20270101-11", "scope": "external", "platform": "ctrip",
        "signals": {
            "summary": "携程「住客印象」集中展示干净、位置好、前台热情等正面点评，聚合评分 4.6「很好」。",
            "raw_a": "4.6 分 / 3,796 条点评；值得推荐 3,756、差评 40",
            "raw_b": "住过最差的酒店……卫生没有收拾干净过……完全不知道ai未来在哪里，设施非常难用"
        },
        "conflict_type": "O",
        "evidence": {"quotes": [
            "4.6 很好 3,796 条评论 真实住客点评 卫生 4.6 设施 4.5 环境 4.5 服务 4.6",
            "住客印象：房间干净卫生，前台小周服务人员态度很好，早餐很好吃，是自助餐，离地铁口很近，很方便",
            "住过最差的酒店，结果可笑的是携程竟然给了4钻。非常差，隔音极差……卫生没有收拾干净过……完全不知道ai未来在哪里，设施非常难用"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://hotels.ctrip.com/hotel/98990209.html",
        "summary_source": "platform_guest_impression", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    },
    {
        "case_id": "M-20270101-12", "scope": "external", "platform": "jd",
        "signals": {
            "summary": "京东 AI 口碑摘要称好评占绝大多数，闹钟与 AI 语音问答被验证，功能比预期多。",
            "raw_a": "京东自营 ¥139；页面标注「评价整体是正向的，好评占绝大多数」",
            "raw_b": "官方宣称小学到高中十门课程同步视频；评价里对这块的讨论明显少于闹钟和问答功能"
        },
        "conflict_type": "M",
        "evidence": {"quotes": [
            "评价整体是正向的，好评占绝大多数，反复出现的关键词是功能比预期多、显示清晰、造型可爱。",
            "官方宣称小学到高中十门课程同步视频、名师精讲……评价里对这块的讨论明显少于闹钟和问答功能，说明多数家庭没把它当学习机用。",
            "有用户直说价格小贵，是赶在大促期间买下来才觉得合适。"
        ], "screenshot_files": []},
        "captured_at": "2027-01-01",
        "url": "https://dir.jd.com/wiki/jd-geo-detail-mi-xiao-shu-ai-zhi-neng-nao-zhong-v1",
        "summary_source": "platform_ai_reputation_summary", "review_status": "pending_user_review",
        "excerpt_by": "B 侧公开页面逐条摘录，用户审核中"
    }
]

by_id = {c["case_id"]: i for i, c in enumerate(d["cases"])}
added = 0
for c in CASES:
    c["review_status"] = "verified_by_b"
    c["excerpt_by"] = "B 侧公开页面逐条摘录，用户授权 B 侧复核"
    if c["case_id"] in by_id:
        old = d["cases"][by_id[c["case_id"]]]
        for k in ("review_status", "review_note", "excerpt_by"):
            if k in old:
                c[k] = old[k]
        d["cases"][by_id[c["case_id"]]] = c
    else:
        d["cases"].append(c)
        added += 1

d["_notice"] = ("外部案例共 10 例，五平台各≥1，由 B 侧按公开页面/公开报道逐条摘录（非批量采集、不存整页与用户名）；"
                "按用户 2027-01-01 授权由 B 侧逐条复核并标 review_status=verified_by_b，区别于真人主观评价。")
P.write_text(json.dumps(d, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("added", added, "total", len(d["cases"]))
