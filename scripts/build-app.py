#!/usr/bin/env python3
"""커피모아 통합 화면 빌드.

`src/base-app.html`(Google Apps Script v17 배포본)에서
- `<?!= bootJson ?>` 부트 템플릿을 정적 부트로 바꾸고
- `google.script.run` 다리(gas)를 Vercel `/api/room` 호출로 바꾸고
- 음성 주문 패널(src/voice-order-ui.html 조각)을 넣어
`index.html`(Vercel 메인)을 만든다.

치환은 하나라도 개수가 맞지 않으면 실패한다(조용한 누락 방지).
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BASE = ROOT / "src" / "base-app.html"
CSS = ROOT / "src" / "voice-order-ui.css"
JS = ROOT / "src" / "voice-order-ui.js"
OUT = ROOT / "index.html"

BOOT_OLD = "const BOOT = <?!= bootJson ?>;"
BOOT_NEW = (
    "const BOOT = (function () {\n"
    "  let params = new URLSearchParams('');\n"
    "  try { params = new URLSearchParams((globalThis.location && globalThis.location.search) || ''); } catch (_) { /* 기본값 */ }\n"
    "  const room = String(params.get('room') || '').trim().slice(0, 100);\n"
    "  const base = (globalThis.location && globalThis.location.origin ? globalThis.location.origin : '')\n"
    "    + ((globalThis.location && globalThis.location.pathname) || '/').replace(/[^/]*$/, '');\n"
    "  return {roomId: room, url: base || ''};\n"
    "})();"
)

GAS_OLD = (
    "function gas(name,...args){return new Promise((resolve,reject)=>{"
    "if(!globalThis.google?.script?.run)return reject(new Error('공유 주문방은 배포된 웹 주소에서 사용할 수 있습니다.'));"
    "google.script.run.withSuccessHandler(resolve).withFailureHandler(e=>reject(new Error(e.message||String(e))))[name](...args);});}"
)
GAS_NEW = (
    "/* 모든 화면이 Vercel 함수(/api/room)를 거쳐 기존 GAS 공유방 저장소를 쓴다. */\n"
    "function gas(name,...args){if(typeof fetch!=='function')return Promise.reject(new Error('이 브라우저에서는 서버에 연결할 수 없어요.'));"
    "return fetch('/api/room',{method:'POST',headers:{'Content-Type':'application/json'},"
    "body:JSON.stringify({action:name,args})}).then(res=>res.json().catch(()=>({})).then(data=>({res,data}))).then(({res,data})=>{"
    "if(!res.ok||!data||data.ok===false)throw new Error((data&&(data.error||data.message))||('HTTP '+(res&&res.status)));"
    "return data.result;});}"
)

BUSY_GUARD_OLD = "!['tab','receipt','receiptView','filter','person','anonymous','qty','big','dismiss','shortcut'].includes(a)"
BUSY_GUARD_NEW = "!['tab','receipt','receiptView','filter','person','anonymous','qty','big','dismiss','shortcut','voiceRecord','voiceText','voiceAnalyze','voiceQty','voiceRemove','voiceClear','voiceBrandApply'].includes(a)"

CLICK_TAIL_OLD = "else if(a==='refresh')await refresh();\n}catch(error){toast(friendly(error));}});"
CLICK_TAIL_NEW = (
    "else if(a==='refresh')await refresh();\n"
    "else if(a==='voiceRecord')await voiceRecordToggle();\n"
    "else if(a==='voiceText'){voiceOpen=true;voiceRenderBody();setTimeout(()=>{const t=$('voiceTranscript');if(t)t.focus();},0);}\n"
    "else if(a==='voiceAnalyze')await voiceAnalyzeText();\n"
    "else if(a==='voiceQty'){voiceSync();const c=voiceCandidates[Number(b.dataset.vindex)];if(c){c.qty=Math.max(1,Math.min(99,c.qty+Number(b.dataset.delta)));voiceRenderBody();}}\n"
    "else if(a==='voiceRemove'){voiceSync();voiceCandidates.splice(Number(b.dataset.vindex),1);voiceRenderBody();}\n"
    "else if(a==='voiceBrandApply')voiceApplyCustomBrand(Number(b.dataset.vindex));\n"
    "else if(a==='voiceClear'){voiceCandidates=[];voiceUnresolved=[];voiceTranscript='';voiceNote='';voiceRenderBody();}\n"
    "else if(a==='voiceAdd')await voiceAddAll();\n"
    "}catch(error){toast(friendly(error));}});"
)

LOCAL_ADD_OLD = "const brand=brandPickForMenu(m.id);state.orders.push({id:uid(),name:String(a.order."
LOCAL_ADD_NEW = "const brand=voiceBrandForAction(a,m.id);state.orders.push({id:uid(),name:String(a.order."
LOCAL_CUSTOM_OLD = "const brand=brandPickForMenu(m.id),order={id:uid(),name:person,menuId:m.id"
LOCAL_CUSTOM_NEW = "const brand=voiceBrandForAction(a,m.id),order={id:uid(),name:person,menuId:m.id"

COLLECT_OLD = "${tab==='collect'?`<div class=\"layout\">"
COLLECT_NEW = "${tab==='collect'?`${voiceCardHTML()}<div class=\"layout\">"

SHORTCUT_OLD = "const SHORTCUT_PAGE_URL='https://jwh781101-ship-it.github.io/coffee-moa-voice/home.html?install=auto&build=64f0bff';"
SHORTCUT_NEW = "const SHORTCUT_PAGE_URL='https://coffee-moa-voice.vercel.app/home.html?install=auto&build=v18';"

FINAL_INIT = "document.addEventListener('keydown'"


def replace_once(text, old, new, label):
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"[build-app] {label}: expected 1 occurrence, found {count}")
    return text.replace(old, new)


def replace_all(text, old, new, label, expected):
    count = text.count(old)
    if count != expected:
        raise SystemExit(f"[build-app] {label}: expected {expected} occurrences, found {count}")
    return text.replace(old, new)


def main():
    html = BASE.read_text(encoding="utf-8")
    css = CSS.read_text(encoding="utf-8").strip()
    js = JS.read_text(encoding="utf-8").rstrip()

    html = replace_once(html, BOOT_OLD, BOOT_NEW, "boot")
    html = replace_once(html, GAS_OLD, GAS_NEW, "gas bridge")
    html = replace_once(html, BUSY_GUARD_OLD, BUSY_GUARD_NEW, "busy guard allowlist")
    html = replace_once(html, CLICK_TAIL_OLD, CLICK_TAIL_NEW, "click handler")
    html = replace_once(html, SHORTCUT_OLD, SHORTCUT_NEW, "shortcut page url")
    html = replace_once(html, COLLECT_OLD, COLLECT_NEW, "voice card in collect tab")
    # 기기 저장(로컬) 모드에서도 후보별 브랜드를 그대로 기록한다.
    html = replace_once(html, LOCAL_ADD_OLD, LOCAL_ADD_NEW, "local add brand")
    html = replace_once(html, LOCAL_CUSTOM_OLD, LOCAL_CUSTOM_NEW, "local custom brand")

    # 서버(google.script.run) 전용이던 안내·가드는 이제 항상 사용 가능하다.
    html = replace_all(html, "if(!globalThis.google?.script?.run)return;", "", "loadStoredCatalogs guard", 1)
    html = replace_all(html, "if(!globalThis.google?.script?.run)throw new Error('공식 메뉴 업데이트는 배포된 웹 주소에서 이용해 주세요.');", "", "updatePickedBrand guard", 1)
    html = replace_all(html, "if(!globalThis.google?.script?.run)throw new Error('내려받은 파일은 기기 저장형입니다. 공유는 배포된 웹 주소에서 사용해 주세요.');", "", "createShared guard", 1)
    html = replace_all(html, "||!globalThis.google?.script?.run?'disabled':''", "?'disabled':''", "brand dialog update button", 1)
    html = replace_all(html,
        "(!globalThis.google?.script?.run?'<p class=\"form-help\">내려받은 파일은 저장 목록만 사용합니다. 공식 메뉴 업데이트는 배포된 웹 주소에서 이용해 주세요.</p>':'')",
        "''", "brand dialog file notice", 1)
    if "google?.script?.run" in html or "google.script.run" in html:
        raise SystemExit("[build-app] google.script.run reference left in output")

    html = replace_once(html, "</style>", "\n" + css + "\n</style>", "voice css")
    html = replace_once(html, FINAL_INIT, js + "\n\ndocument.addEventListener('keydown'", "voice js")

    OUT.write_text(html, encoding="utf-8")
    print(f"wrote {OUT} ({len(html)} chars)")


if __name__ == "__main__":
    main()
