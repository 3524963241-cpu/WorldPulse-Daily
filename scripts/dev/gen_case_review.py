#!/usr/bin/env python3
"""生成外部案例离线审核页 tools/review-cases.html（内嵌 10 条外部案例，可复查并导出结果）。"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
d = json.load(open(ROOT / "data/lens/cases.json", encoding="utf-8"))
cases = [c for c in d["cases"] if c["scope"] == "external"]
payload = json.dumps(cases, ensure_ascii=False).replace("</", "<\\/")

html = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WorldPulse Daily · 五平台外部案例审核</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1b1f24;--muted:#667085;--line:#e4e7ec;--accent:#2563eb;--ok:#059669;--bad:#dc2626;--warn:#d97706}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
header{background:#101828;color:#fff;padding:18px 24px}header h1{margin:0;font-size:19px}header p{margin:6px 0 0;color:#cbd5e1;font-size:13px}
.wrap{max-width:1000px;margin:0 auto;padding:20px}
.bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:16px}
button{font:inherit;padding:7px 13px;border-radius:7px;border:1px solid var(--line);background:#fff;cursor:pointer}
button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
.stat{display:flex;gap:16px;font-size:13px;color:var(--muted);margin-left:auto}.stat b{color:var(--ink)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin-bottom:12px}
.card.ok{border-left:4px solid var(--ok)}.card.fix{border-left:4px solid var(--warn)}.card.drop{border-left:4px solid var(--bad)}
.head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
.tag{font-size:12px;padding:2px 8px;border-radius:5px;background:#eff4ff;color:#1d4ed8;font-weight:600}
.tag.pf{background:#f2f4f7;color:#475467}.tag.ct{background:#fff4ed;color:#c2410c}
.title{font-weight:600;font-size:16px;margin:0 0 6px}
a{color:var(--accent);text-decoration:none;word-break:break-all}a:hover{text-decoration:underline}
.row{display:grid;grid-template-columns:74px 1fr;gap:8px;font-size:14px;margin:5px 0}
.row .k{color:var(--muted);font-size:12px;padding-top:2px}
.quotes{background:#f8fafc;border:1px solid var(--line);border-radius:7px;padding:8px 12px;margin-top:8px;font-size:13px;color:#344054}
.quotes div{margin:4px 0}
.judge{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)}
.judge label{cursor:pointer;font-size:13px}.judge input[type=radio]{accent-color:var(--accent)}
.note{flex:1;min-width:180px;padding:6px 9px;border:1px solid var(--line);border-radius:6px;font:inherit;font-size:13px}
footer{text-align:center;color:var(--muted);font-size:12px;padding:20px}
</style></head>
<body>
<header><h1>WorldPulse Daily · 五平台外部案例审核</h1>
<p>B 侧公开页面逐条摘录并复核，共 <span id="cnt"></span> 例（五平台各≥1）；不批量采集、不存整页与用户名。review_status=verified_by_b 表示已按用户授权逐条核对公开链接与短引文，可继续复查。</p></header>
<div class="wrap"><div class="bar">
<button class="primary" id="exportBtn">导出案例审核结果 JSON</button>
<div class="stat" id="stat"></div></div><div id="list"></div></div>
<footer>案例库 data/lens/cases.json 中外部案例已标 review_status=verified_by_b；复查结论可导出 JSON 交回 B 侧。</footer>
<script>
const CASES = __PAYLOAD__;
const state = {};
const $ = id => document.getElementById(id);
function esc(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function setV(id,k,val,noRender){state[id]=state[id]||{v:'',note:''};state[id][k]=val;
  if(noRender){stat();const el=document.querySelector('[data-id="'+id+'"]');if(el){el.classList.remove('ok','fix','drop');if(state[id].v)el.classList.add(state[id].v);}}
  else render();}
function stat(){let ok=0,fix=0,drop=0;CASES.forEach(c=>{const v=(state[c.case_id]||{}).v;if(v==='ok')ok++;if(v==='fix')fix++;if(v==='drop')drop++;});
  $('stat').innerHTML='已审核 <b>'+(ok+fix+drop)+'/'+CASES.length+'</b> · 通过 <b>'+ok+'</b> · 需修正 <b>'+fix+'</b> · 弃用 <b>'+drop+'</b>';}
function render(){stat();$('cnt').textContent=CASES.length;
  $('list').innerHTML=CASES.map((c,i)=>{const v=state[c.case_id]||{v:'',note:''};
    return '<div class="card '+v.v+'" data-id="'+c.case_id+'">'
    +'<div class="head"><span class="tag pf">'+c.platform+'</span><span class="tag ct">'+c.conflict_type+'</span><span style="font-size:12px;color:var(--muted)">'+(i+1)+' / '+CASES.length+' · <code>'+c.case_id+'</code> · '+c.review_status+'</span></div>'
    +'<div class="title">'+esc(c.signals.summary)+'</div>'
    +'<div style="font-size:12px;color:var(--muted);margin-bottom:8px">公开链接：<a href="'+esc(c.url)+'" target="_blank" rel="noopener">'+esc(c.url)+'</a></div>'
    +'<div class="row"><span class="k">摘要信号</span><span>'+esc(c.signals.summary)+'（来源：'+esc(c.summary_source)+'）</span></div>'
    +'<div class="row"><span class="k">原始评分</span><span>'+esc(c.signals.raw_a)+'</span></div>'
    +'<div class="row"><span class="k">原始评论</span><span>'+esc(c.signals.raw_b)+'</span></div>'
    +'<div class="quotes">'+c.evidence.quotes.map(q=>'<div>“'+esc(q)+'”</div>').join('')+'</div>'
    +(c.review_note?'<div style="font-size:12px;color:var(--muted);margin-top:6px">复核说明：'+esc(c.review_note)+'</div>':'')
    +'<div class="judge">'
    +'<label><input type="radio" name="v-'+c.case_id+'" '+(v.v==='ok'?'checked':'')+' onchange="setV(\\''+c.case_id+'\\',\\'v\\',\\'ok\\')"> 通过</label>'
    +'<label><input type="radio" name="v-'+c.case_id+'" '+(v.v==='fix'?'checked':'')+' onchange="setV(\\''+c.case_id+'\\',\\'v\\',\\'fix\\')"> 需修正</label>'
    +'<label><input type="radio" name="v-'+c.case_id+'" '+(v.v==='drop'?'checked':'')+' onchange="setV(\\''+c.case_id+'\\',\\'v\\',\\'drop\\')"> 弃用</label>'
    +'<input class="note" placeholder="备注（可选）" value="'+esc(v.note)+'" oninput="setV(\\''+c.case_id+'\\',\\'note\\',this.value,true)">'
    +'</div></div>';
  }).join('');}
$('exportBtn').onclick=()=>{const out={exported_at:new Date().toISOString(),results:CASES.filter(c=>state[c.case_id]&&state[c.case_id].v).map(c=>({case_id:c.case_id,verdict:state[c.case_id].v==='ok'?'通过':state[c.case_id].v==='fix'?'需修正':'弃用',note:state[c.case_id].note||''}))};
  const blob=new Blob([JSON.stringify(out,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='case-review-result.json';a.click();};
render();
</script></body></html>
"""
(ROOT / "tools/review-cases.html").write_text(html.replace("__PAYLOAD__", payload), encoding="utf-8")
print("cases", len(cases))
