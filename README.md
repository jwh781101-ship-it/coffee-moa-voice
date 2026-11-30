# 커피모아

커피 주문을 한 주문표에 모으는 앱입니다. **메인 앱은 Vercel**(<https://coffee-moa-voice.vercel.app>)에서 열리고,
브랜드별 메뉴·주문표·공유방은 기존 Google Apps Script(`커피 모아 · 현장 주문 취합`) 저장소를 그대로 씁니다.

## 화면

| 주소 | 내용 |
| --- | --- |
| `/` (`index.html`) | 통합 화면 — 브랜드 선택, 메뉴 담기, 직접 메뉴, 주문표(전체/브랜드별 보기), 공유방, 큰 글씨·인쇄, **🎙️ 말로 주문 추가** |
| `/voice-order.html` | 예전 음성 주문 북마크 → 통합 화면 `/?voice=1` 로 이동 |
| `/home.html` | 아이폰·안드로이드 홈 화면 추가 안내 |
| `/api/voice-order` | Gemini 음성/텍스트 → 브랜드별 주문 후보 |
| `/api/room` | 기존 GAS 공유방 저장소(`createRoom`·`readRoom`·`changeRoom`·`getStoredCatalogs`·`updateBrandCatalog`) 중계 |

기존 GAS 웹앱(<https://script.google.com/macros/s/AKfycbza2n_…/exec>)도 그대로 남아 있고 같은 데이터를 봅니다.
공유방 링크(`?room=…`)·관리 키·7일 보관 규칙은 두 화면이 동일합니다.

## 음성 주문

- 브라우저에서 `MediaRecorder`로 녹음(iOS `audio/mp4`, Chromium `audio/webm`)해 `/api/voice-order`로 보내고,
  Gemini가 전사·주문 분리·**브랜드 인식**까지 한 번에 처리합니다.
- 예: “스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔”
  → 스타벅스(아이스 아메리카노 2) / 메가MGC커피(딸기 바나나 1) / 컴포즈커피(민지 라떼 1)
- 후보 카드에서 **브랜드 드롭다운·메뉴명·수량·이름**을 고친 뒤 `주문표에 담기`를 누르면
  기기 저장 주문표에 바로 담기고, 공유방에 연결돼 있으면 같은 방에 저장됩니다.
- 브랜드가 없는 발화는 화면에서 고른 브랜드(없으면 `브랜드 미지정`)로 담깁니다.
- **15개 목록에 없는 카페도 그대로 담깁니다.** `맨랩커피 딸기에이드 두 잔`처럼 말하면 후보 카드에
  `맨랩커피 · 직접 입력` 브랜드가 선택되고, 담으면 주문표 `브랜드별 보기`에 `맨랩커피` 카드로 묶입니다.
  후보 카드의 브랜드 목록에서 `기타(직접 입력)…`을 골라 다른 이름으로 바꿀 수도 있습니다.
- 터치 화면은 브랜드 목록의 **`기타(직접 입력)…`**으로 카페 이름을 적고(예: 맨랩커피),
  `+ 직접 메뉴 추가`에서 메뉴판에 없는 메뉴(예: 딸기에이드)를 그 브랜드로 담습니다.
  공유방 참여자도 수정 키로 직접 메뉴를 담을 수 있습니다.
- 커스텀 브랜드는 `custom:브랜드명` id로 저장되며 GAS 저장소(`Code.gs`)도 그대로 받습니다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 통합 화면 (**생성물** — `python3 scripts/build-app.py`로 다시 만듭니다) |
| `src/base-app.html` | 바탕: GAS v17 배포본(`커피 모아 · 현장 주문 취합`) 사본 |
| `src/voice-order-ui.js`·`.css` | 음성 주문 패널(녹음·후보 카드·담기) |
| `scripts/build-app.py` | base + 음성 패널 → `index.html` (치환 개수가 다르면 실패) |
| `api/voice-order.js` | Vercel 함수: `{audioBase64,mimeType}` 또는 `{text}` → `{ok, transcript, items[], unresolved[]}` |
| `lib/voice-order-core.js` | Gemini 프롬프트·JSON 스키마·응답 정리·브랜드 정규화 (단위 테스트 대상) |
| `api/room.js` | Vercel 함수: GAS JSON API(`doPost`) 중계 |
| `voice-order-gemini.js` | 단독 음성 페이지용 도우미 (지금은 `voice-order-standalone.html`에서만 사용) |
| `voice-order-standalone.html` | 예전 단독 음성 주문 페이지 사본(파서 테스트가 소스를 읽습니다) |
| `test/*.test.js` | 파서·코어·API·클라이언트·공유방 중계·통합 화면(jsdom) 테스트 |
| `scripts/live-check.js` | 실제 Gemini / 배포 엔드포인트 라이브 확인 |

### GAS 쪽 JSON API

`projects/coffee-moa-gas/Code.gs`의 `doPost(e)`가 `{action, args:[…]}`를 받아
`createRoom`·`readRoom`·`changeRoom`·`getStoredCatalogs`·`updateBrandCatalog`를 실행하고
`{ok:true, result}` 또는 `{ok:false, error, message}`를 돌려줍니다(배포 v20 = 기능 v18).

## 환경변수 (Vercel → Settings → Environment Variables)

- `GEMINI_API_KEY` (필수, Production·Preview)
- `GEMINI_MODEL` (선택, 기본 `gemini-3.5-flash`)
- `COFFEE_ROOM_API_URL` (선택, 기본값이 현재 GAS 배포 주소)

키는 코드·커밋에 넣지 않습니다.

## 테스트

Node.js 18 이상이면 의존성 설치 없이 실행됩니다. 통합 화면 테스트는 jsdom이 필요합니다(`JSDOM_PATH`로 경로 지정).

```sh
node --test                        # 파서·코어·API·중계·통합 화면 (58개)
node scripts/live-check.js --endpoint https://coffee-moa-voice.vercel.app/api/voice-order \
  --text "스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔" --expect 3
```

## 동작 메모

- 화면은 서버 호출을 모두 `/api/room` 하나로 보냅니다. GAS가 302로 넘기는 응답을 Vercel 함수가 따라가 JSON만 돌려줍니다.
- 서버는 오디오를 저장하지 않고 응답 후 버립니다.
- 메뉴 목록(`getStoredCatalogs`)은 첫 화면에서 한 번 받아 `localStorage`에 캐시합니다.
