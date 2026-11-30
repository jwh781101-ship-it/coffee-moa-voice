'use strict';

/**
 * POST /api/room
 *   { action, args:[...] }  →  { ok, result }
 *
 * 커피모아 통합 화면(Vercel)이 기존 Google Apps Script 공유방 저장소를 그대로 쓰도록
 * 얇게 중계한다. 공유방·관리 키·7일 보관 규칙은 GAS 쪽 `createRoom`/`readRoom`/`changeRoom`
 * 함수가 그대로 처리하므로 이미 만들어진 공유 링크가 계속 동작한다.
 *
 * GAS는 웹앱 응답을 302 + googleusercontent.com 으로 넘기므로 fetch의 자동 리다이렉트를 쓴다.
 * 실제 권한(관리 키·수정 키)은 각 요청이 함께 보내고 GAS가 검증한다.
 */

const DEFAULT_ROOM_API_URL = 'https://script.google.com/macros/s/AKfycbza2n_Kvvr2bB77T1dLzDszs5ncd288O-4kAKpDfMEXWecpuhS_htvx9LDwtsR3AACvOQ/exec';
const ALLOWED_ACTIONS = new Set(['createRoom', 'readRoom', 'changeRoom', 'getStoredCatalogs', 'updateBrandCatalog', 'apiPing']);
const MAX_BODY_BYTES = 400000;
const MAX_ARGS_BYTES = 300000;
const UPSTREAM_TIMEOUT_MS = 55000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function applyHeaders(res) {
  for (const [key, value] of Object.entries(CORS_HEADERS)) res.setHeader(key, value);
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function makeError(code, message, status) {
  const error = new Error(message || code);
  error.code = code;
  error.status = status || 400;
  return error;
}

async function readBody(req) {
  let body;
  try {
    body = req && req.body;
  } catch (_) {
    throw makeError('bad_request', '요청 본문이 올바른 JSON 객체가 아닙니다.', 400);
  }
  if (body && typeof body === 'object' && !Buffer.isBuffer(body) && typeof body !== 'string') return body;
  let text = '';
  if (Buffer.isBuffer(body)) text = body.toString('utf8');
  else if (typeof body === 'string') text = body;
  else if (req && typeof req[Symbol.asyncIterator] === 'function' && !req.readableEnded) {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) throw makeError('too_large', '요청이 너무 큽니다.', 413);
        chunks.push(chunk);
      }
    } catch (error) {
      if (error && error.status) throw error;
      throw makeError('bad_request', '요청 본문을 읽지 못했습니다.', 400);
    }
    text = Buffer.concat(chunks).toString('utf8');
  }
  text = text.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch (_) {
    throw makeError('bad_request', '요청 본문이 올바른 JSON 객체가 아닙니다.', 400);
  }
}

function validate(payload) {
  const action = typeof payload.action === 'string' ? payload.action.trim() : '';
  if (!action) throw makeError('invalid_action', 'action이 필요합니다.', 400);
  if (!ALLOWED_ACTIONS.has(action)) throw makeError('unknown_action', '허용되지 않은 요청입니다.', 400);
  const args = payload.args === undefined ? [] : payload.args;
  if (!Array.isArray(args) || args.length > 5) throw makeError('invalid_args', 'args 형식이 올바르지 않습니다.', 400);
  const body = JSON.stringify({action, args});
  if (Buffer.byteLength(body) > MAX_ARGS_BYTES) throw makeError('too_large', '요청이 너무 큽니다.', 413);
  return body;
}

async function forward(body) {
  const url = (process.env.COFFEE_ROOM_API_URL || DEFAULT_ROOM_API_URL).trim();
  const fetchImpl = globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw makeError('fetch_unavailable', '서버에서 저장소에 연결할 수 없습니다.', 500);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  if (controller) timer = setTimeout(() => { try { controller.abort(); } catch (_) {} }, UPSTREAM_TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body,
      redirect: 'follow',
      signal: controller ? controller.signal : undefined,
    });
  } catch (error) {
    if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) {
      throw makeError('timeout', '공유 주문방 응답이 늦어요. 잠시 뒤 다시 시도해 주세요.', 504);
    }
    throw makeError('network', '공유 주문방 저장소에 연결하지 못했어요.', 502);
  } finally {
    if (timer) clearTimeout(timer);
  }
  const text = await response.text().catch(() => '');
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch (_) { payload = null; }
  if (!payload || typeof payload !== 'object') {
    throw makeError('bad_upstream', '공유 주문방 저장소가 알 수 없는 응답을 보냈어요. (HTTP ' + (response.status || 0) + ')', 502);
  }
  if (payload.ok === true) return payload.result === undefined ? null : payload.result;
  const code = typeof payload.error === 'string' && payload.error.trim() ? payload.error.trim() : 'ROOM_ERROR';
  throw makeError(code, typeof payload.message === 'string' && payload.message.trim() ? payload.message.trim() : code, 409);
}

async function handler(req, res) {
  applyHeaders(res);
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
    const payload = await readBody(req);
    const body = validate(payload);
    const result = await forward(body);
    sendJson(res, 200, {ok: true, result});
  } catch (error) {
    const status = Number.isInteger(error && error.status) ? error.status : 500;
    const code = (error && error.code) || 'server_error';
    if (status >= 500) console.error('[room]', code, error && error.name, error && error.message);
    sendJson(res, status, {ok: false, error: code, message: (error && error.message) || '공유 주문방 요청을 처리하지 못했어요.'});
  }
}

module.exports = handler;
module.exports.handler = handler;
module.exports.CORS_HEADERS = CORS_HEADERS;
module.exports.ALLOWED_ACTIONS = ALLOWED_ACTIONS;
module.exports.validate = validate;
module.exports.readBody = readBody;
module.exports.forward = forward;
