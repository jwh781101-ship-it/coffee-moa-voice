'use strict';

/**
 * POST /api/voice-order
 *   { audioBase64, mimeType }  또는  { text }
 * → { ok, transcript, items:[{customerName, menuName, temperature, quantity, rawText, confidence}], unresolved }
 *
 * GitHub Pages(coffee-moa-voice)나 Android WebView처럼 다른 출처에서 부르는 경우가 있어
 * CORS를 열어 둔다. API 키는 환경변수(GEMINI_API_KEY)에서만 읽고 코드에는 두지 않는다.
 */

const core = require('../lib/voice-order-core.js');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const MAX_BODY_BYTES = 5000000;

// 개인 AI 사용량 대시보드로 호출 결과를 비동기로 남긴다.
// 응답을 기다리지 않고, 실패해도 주문 처리에는 아무 영향이 없다.
const AI_USAGE_URL = process.env.AI_USAGE_INGEST_URL || 'https://ai-usage-dashboard-jwh781101-ship-its-projects.vercel.app/api/ingest';
const AI_USAGE_TOKEN = process.env.AI_USAGE_INGEST_TOKEN || '4934e0d05faa032500edd6fb8d6fec0c77d3486d';
async function logAiUsage(entry) {
  if (process.env.NODE_ENV !== 'production' && !process.env.AI_USAGE_INGEST_TOKEN) return;
  try {
    // 서버리스에서는 응답 뒤에 함수가 멈추므로 최대 0.6초만 기다려 기록을 마친다.
    const pending = fetch(AI_USAGE_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-ingest-token': AI_USAGE_TOKEN},
      body: JSON.stringify({app: 'coffee-moa', ...entry}),
      signal: AbortSignal.timeout(2500),
    }).then(r => r.text()).catch(() => {});
    await Promise.race([pending, new Promise(r => setTimeout(r, 600))]);
  } catch (_) {}
}

function applyCors(res) {
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function parseBodyString(raw) {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch (_) {
    throw core.makeError('bad_request', '요청 본문이 올바른 JSON 객체가 아닙니다.', 400);
  }
}

async function readBody(req) {
  let body;
  try {
    // Vercel은 잘못된 JSON 본문을 만나면 req.body getter에서 던진다.
    body = req && req.body;
  } catch (_) {
    throw core.makeError('bad_request', '요청 본문이 올바른 JSON 객체가 아닙니다.', 400);
  }
  if (Buffer.isBuffer(body)) return parseBodyString(body.toString('utf8'));
  if (typeof body === 'string') return parseBodyString(body);
  if (body && typeof body === 'object') return body;
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return {};
  if (req.readableEnded) return {};
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw core.makeError('too_large', '요청 본문이 너무 큽니다.', 413);
      chunks.push(chunk);
    }
  } catch (error) {
    if (error && error.status) throw error;
    // 플랫폼이 JSON 파싱에 실패해 본문을 이미 읽어 버린 경우 등.
    throw core.makeError('bad_request', '요청 본문을 읽지 못했습니다. JSON 형식을 확인해 주세요.', 400);
  }
  if (!size) return {};
  return parseBodyString(Buffer.concat(chunks).toString('utf8'));
}

function validate(payload) {
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const audioBase64 = typeof payload.audioBase64 === 'string' ? payload.audioBase64.replace(/\s+/g, '') : '';
  const mimeType = typeof payload.mimeType === 'string' && payload.mimeType.trim()
    ? payload.mimeType.split(';')[0].trim().toLowerCase()
    : 'audio/webm';
  if (audioBase64) {
    if (audioBase64.length > core.MAX_AUDIO_BASE64) {
      throw core.makeError('audio_too_large', '음성이 너무 깁니다. 30초 안팎으로 나눠 말씀해 주세요.', 413);
    }
    if (!/^[A-Za-z0-9+/=_-]+$/.test(audioBase64)) {
      throw core.makeError('invalid_audio', 'audioBase64 형식이 올바르지 않습니다.', 400);
    }
    if (!/^audio\//.test(mimeType)) {
      throw core.makeError('invalid_mime', 'audio/* 형식의 mimeType이 필요합니다.', 400);
    }
    return {audioBase64, mimeType, text: ''};
  }
  if (text) {
    if (text.length > core.MAX_TEXT_LENGTH) {
      throw core.makeError('text_too_long', '텍스트가 너무 깁니다. 한 번에 ' + core.MAX_TEXT_LENGTH + '자까지 분석해요.', 400);
    }
    return {text, audioBase64: '', mimeType: ''};
  }
  throw core.makeError('empty_request', 'audioBase64 또는 text 중 하나가 필요합니다.', 400);
}

async function handler(req, res) {
  applyCors(res);
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Allow', 'POST, OPTIONS');
    res.end();
    return;
  }
  if (method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    sendJson(res, 405, {ok: false, error: 'method_not_allowed', message: 'POST로 요청해 주세요.'});
    return;
  }
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      sendJson(res, 500, {
        ok: false,
        error: 'missing_api_key',
        message: '서버에 GEMINI_API_KEY가 설정되어 있지 않습니다.',
      });
      return;
    }
    const payload = await readBody(req);
    const input = validate(payload);
    const result = await core.callGemini({
      apiKey,
      model: process.env.GEMINI_MODEL,
      text: input.text,
      audioBase64: input.audioBase64,
      mimeType: input.mimeType,
    });
    // 응답을 보내기 전에 기록을 마친다(서버리스는 응답 뒤에 함수가 멈출 수 있다). 최대 0.6초.
    await logAiUsage({
      provider: 'gemini',
      model: result.model,
      kind: input.audioBase64 ? 'audio' : 'text',
      input_tokens: (result.usage && result.usage.input) || 0,
      output_tokens: (result.usage && result.usage.output) || 0,
      meta: {items: (result.items || []).length},
    });
    sendJson(res, 200, {
      ok: true,
      model: result.model,
      analysis: input.audioBase64 ? 'audio' : 'text',
      transcript: result.transcript,
      items: result.items,
      unresolved: result.unresolved,
    });
  } catch (error) {
    const status = Number.isInteger(error && error.status) ? error.status : 500;
    const code = (error && error.code) || 'server_error';
    if (status >= 500) {
      // Vercel Runtime Logs에서 원인을 볼 수 있게 남긴다. 키·본문은 남기지 않는다.
      console.error('[voice-order]', code, error && error.name, error && error.message, error && error.stack);
    }
    const message = status >= 500 && code === 'server_error'
      ? '음성 주문을 분석하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'
      : (error && error.message) || '음성 주문을 분석하지 못했습니다.';
    sendJson(res, status, {ok: false, error: code, message});
  }
}

module.exports = handler;
module.exports.handler = handler;
module.exports.CORS_HEADERS = CORS_HEADERS;
module.exports.validate = validate;
module.exports.readBody = readBody;
