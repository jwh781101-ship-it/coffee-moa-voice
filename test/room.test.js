'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const handler = require('../api/room.js');

function makeReq({method = 'POST', body} = {}) {
  return {method, body};
}

function makeRes() {
  const res = {statusCode: 0, headers: {}, payload: null, ended: false};
  res.setHeader = (key, value) => { res.headers[key.toLowerCase()] = value; };
  res.end = chunk => {
    res.ended = true;
    if (typeof chunk === 'string' && chunk.length) res.payload = JSON.parse(chunk);
  };
  return res;
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  };
}

async function withFetch(impl, run) {
  const saved = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = saved;
  }
}

test('OPTIONS 는 204와 CORS 헤더를 돌려준다', async () => {
  const res = makeRes();
  await handler(makeReq({method: 'OPTIONS'}), res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['access-control-allow-methods'], 'POST, OPTIONS');
});

test('GET 은 405', async () => {
  const res = makeRes();
  await handler(makeReq({method: 'GET'}), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.payload.ok, false);
});

test('허용되지 않은 action 은 저장소를 부르지 않고 400', async () => {
  let called = 0;
  await withFetch(async () => { called++; return jsonResponse(200, {ok: true, result: null}); }, async () => {
    const res = makeRes();
    await handler(makeReq({body: {action: 'dropEverything', args: []}}), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.error, 'unknown_action');
  });
  assert.equal(called, 0);
});

test('readRoom 결과를 그대로 돌려준다', async () => {
  const state = {title: '오늘의 커피 주문', orders: [{name: '민지', menuName: '라떼', qty: 2, brandId: 'compose'}], revision: 3};
  let sent = null;
  await withFetch(async (url, options) => {
    sent = {url, options};
    return jsonResponse(200, {ok: true, result: state});
  }, async () => {
    const res = makeRes();
    await handler(makeReq({body: {action: 'readRoom', args: ['room-1', {editKey: 'k'.repeat(64)}]}}), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.ok, true);
    assert.deepEqual(res.payload.result, state);
    assert.equal(sent.options.method, 'POST');
    assert.equal(sent.options.redirect, 'follow');
    assert.deepEqual(JSON.parse(sent.options.body), {action: 'readRoom', args: ['room-1', {editKey: 'k'.repeat(64)}]});
    assert.match(sent.options.headers['Content-Type'], /application\/json/);
  });
});

test('저장소의 오류 코드는 409로 그대로 전달한다', async () => {
  await withFetch(async () => jsonResponse(200, {ok: false, error: 'ROOM_NOT_FOUND', message: 'ROOM_NOT_FOUND'}), async () => {
    const res = makeRes();
    await handler(makeReq({body: {action: 'readRoom', args: ['nope', {editKey: 'x'}]}}), res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.payload.error, 'ROOM_NOT_FOUND');
  });
});

test('저장소가 JSON이 아닌 응답을 주면 502', async () => {
  await withFetch(async () => jsonResponse(200, '<html>error</html>'), async () => {
    const res = makeRes();
    await handler(makeReq({body: {action: 'apiPing', args: []}}), res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.payload.error, 'bad_upstream');
  });
});

test('네트워크 실패는 502 로 정리한다', async () => {
  await withFetch(async () => { throw new Error('boom'); }, async () => {
    const res = makeRes();
    await handler(makeReq({body: {action: 'apiPing', args: []}}), res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.payload.error, 'network');
  });
});

test('깨진 JSON 본문은 400', async () => {
  const res = makeRes();
  const req = {method: 'POST', body: undefined, readableEnded: true};
  await handler(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.error, 'invalid_action');
});

test('args 는 배열이어야 한다', async () => {
  const res = makeRes();
  await handler(makeReq({body: {action: 'createRoom', args: 'nope'}}), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.error, 'invalid_args');
});

test('validate 는 action 과 args 만 저장소로 보낸다', () => {
  const body = handler.validate({action: 'changeRoom', args: [{a: 1}], extra: 'drop'});
  assert.deepEqual(JSON.parse(body), {action: 'changeRoom', args: [{a: 1}]});
});
