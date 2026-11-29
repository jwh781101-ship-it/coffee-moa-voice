#!/usr/bin/env node
'use strict';

/**
 * 라이브 확인 스크립트. Gemini 키(또는 배포된 엔드포인트)로 실제 요청을 보내 결과를 출력한다.
 *
 *   GEMINI_API_KEY=... node scripts/live-check.js --text "아아두잔뜨아하나민지님딸바한잔"
 *   GEMINI_API_KEY=... node scripts/live-check.js --audio ./sample.wav
 *   node scripts/live-check.js --endpoint https://coffee-moa-voice.vercel.app/api/voice-order --text "..."
 *   node scripts/live-check.js --endpoint https://coffee-moa-voice.vercel.app/api/voice-order --audio ./sample.mp4
 *
 * --expect N 을 주면 분리된 주문 개수가 N과 다를 때 종료 코드 1로 끝난다.
 */

const fs = require('node:fs');
const path = require('node:path');

const core = require('../lib/voice-order-core.js');

function parseArgs(argv) {
  const args = {text: '', audio: '', endpoint: '', expect: 0, mime: ''};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i] || '';
    if (key === '--text') args.text = next();
    else if (key === '--audio') args.audio = next();
    else if (key === '--mime') args.mime = next();
    else if (key === '--endpoint') args.endpoint = next();
    else if (key === '--expect') args.expect = Number(next()) || 0;
    else if (key === '--help' || key === '-h') args.help = true;
    else if (key) args.text = args.text ? args.text + ' ' + key : key;
  }
  return args;
}

function guessMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.mp4' || ext === '.m4a') return 'audio/mp4';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.flac') return 'audio/flac';
  return 'audio/webm';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('사용: GEMINI_API_KEY=... node scripts/live-check.js --text "주문 문장" [--expect 3]');
    console.log('      GEMINI_API_KEY=... node scripts/live-check.js --audio ./sample.wav');
    console.log('      node scripts/live-check.js --endpoint https://.../api/voice-order --audio ./sample.mp4');
    return 0;
  }
  const payload = {};
  if (args.audio) {
    const file = path.resolve(args.audio);
    if (!fs.existsSync(file)) {
      console.error('오디오 파일을 찾지 못했습니다: ' + file);
      return 2;
    }
    payload.audioBase64 = fs.readFileSync(file).toString('base64');
    payload.mimeType = args.mime || guessMime(file);
  } else if (args.text) {
    payload.text = args.text;
  } else {
    console.error('--text 또는 --audio 중 하나가 필요합니다.');
    return 2;
  }

  let data;
  const started = Date.now();
  if (args.endpoint) {
    const response = await fetch(args.endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    console.log('HTTP ' + response.status + ' ' + (response.headers.get('access-control-allow-origin') || '(CORS 헤더 없음)'));
    try { data = JSON.parse(text); } catch (_) {
      console.error('JSON이 아닌 응답: ' + text.slice(0, 300));
      return 1;
    }
    if (!response.ok || data.ok === false) {
      console.error(JSON.stringify(data, null, 2));
      return 1;
    }
  } else {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error('GEMINI_API_KEY 환경변수가 필요합니다.');
      return 2;
    }
    data = await core.callGemini(Object.assign({apiKey, model: process.env.GEMINI_MODEL || undefined, mimeType: payload.mimeType}, payload));
  }
  const elapsed = Date.now() - started;

  console.log('model      : ' + (data.model || '(서버가 알려주지 않음)'));
  console.log('전사        : ' + (data.transcript || ''));
  console.log('주문 ' + (data.items || []).length + '건 / 확인 필요 ' + (data.unresolved || []).length + '건 · ' + elapsed + 'ms');
  for (const item of data.items || []) {
    console.log('  - ' + (item.customerName || '이름 미지정') + ' / ' + item.temperature + ' ' + item.menuName + ' x' + item.quantity + '  ← "' + item.rawText + '" (' + item.confidence + ')');
  }
  for (const issue of data.unresolved || []) {
    console.log('  ! "' + issue.rawText + '" — ' + issue.reason);
  }
  if (args.expect && (data.items || []).length !== args.expect) {
    console.error('기대한 주문 ' + args.expect + '건과 다릅니다.');
    return 1;
  }
  return (data.items || []).length ? 0 : 1;
}

main().then(code => process.exit(code)).catch(error => {
  console.error('실패: ' + (error && error.message ? error.message : error));
  process.exit(1);
});
