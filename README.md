# 커피모아

커피모아 앱의 정적 아이콘 자원과 바로가기 안내 페이지입니다.

[커피모아 열기](https://script.google.com/macros/s/AKfycbza2n_Kvvr2bB77T1dLzDszs5ncd288O-4kAKpDfMEXWecpuhS_htvx9LDwtsR3AACvOQ/exec?v=10)

아이콘: 64, 180, 192, 512 픽셀 PNG

## 음성 주문 (voice-order.html)

- GitHub Pages: <https://jwh781101-ship-it.github.io/coffee-moa-voice/voice-order.html>
- Vercel: <https://coffee-moa-voice.vercel.app/voice-order.html>

`음성으로 주문 듣기`는 브라우저에서 `MediaRecorder`로 녹음해 `POST /api/voice-order`로 보내고,
Vercel Serverless Function이 Google Gemini에 오디오(`inlineData`)를 직접 보내 전사와 주문 분리를
한 번에 받아 옵니다. `말한 내용 확인` 입력란의 `텍스트에서 후보 만들기`도 Gemini 텍스트 분석을 먼저
시도하고, 연결이 안 되면 기존 `CoffeeVoiceParser`(규칙 분석)와 브라우저 `SpeechRecognition`으로 대신합니다.

### 구성

| 파일 | 역할 |
| --- | --- |
| `api/voice-order.js` | Vercel Serverless Function. `{ audioBase64, mimeType }` 또는 `{ text }` → `{ ok, transcript, items[], unresolved[] }`, CORS 허용 |
| `lib/voice-order-core.js` | Gemini 프롬프트·JSON 스키마·응답 정리·호출 (단위 테스트 대상) |
| `voice-order-gemini.js` | 브라우저 쪽 도우미 — API 주소 선택, 녹음 형식 선택, 결과를 앱 주문 구조로 변환 |
| `voice-order.html` | 화면과 앱 로직 (`CoffeeVoiceParser` 규칙 분석 포함) |
| `test/*.test.js` | 파서·API 핸들러·클라이언트 도우미 단위 테스트 |
| `scripts/live-check.js` | 실제 Gemini / 배포된 엔드포인트 라이브 확인 |

### 환경변수 (Vercel → Settings → Environment Variables)

- `GEMINI_API_KEY` (필수, Production·Preview)
- `GEMINI_MODEL` (선택, 기본값 `gemini-3.5-flash`)

키는 코드·커밋에 넣지 않습니다. 로컬에서는 `GEMINI_API_KEY=... node scripts/live-check.js --text "아아두잔뜨아하나"`처럼 씁니다.

### 테스트

Node.js 18 이상이면 의존성 설치 없이 실행됩니다.

```sh
node --test                     # 전체 단위 테스트
node scripts/live-check.js --endpoint https://coffee-moa-voice.vercel.app/api/voice-order --text "아아두잔뜨아하나민지님딸바한잔" --expect 3
```

### 동작 메모

- iOS Safari는 `audio/mp4`, Chromium 계열은 `audio/webm`(Opus)으로 녹음합니다(`voice-order-gemini.js`의 `RECORDER_TYPES` 순서).
- 녹음은 `MediaRecorder.onstart`가 실제로 불린 뒤 300ms 후에 "듣고 있어요 · 말씀하세요"로 바뀌어 첫 음절이 잘리지 않게 합니다.
- 서버는 오디오를 저장하지 않고 응답 후 버립니다. 브라우저도 녹음 파일을 보관하지 않습니다.
- GitHub Pages(다른 출처)에서 부르면 `https://coffee-moa-voice.vercel.app/api/voice-order`로, Vercel에 배포된 페이지에서는 같은 출처의 `/api/voice-order`로 호출합니다. `?api=` 쿼리로 주소를 바꿀 수 있습니다.
