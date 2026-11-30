'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const handler = require('../api/voice-order.js');

const MODEL_REPLY = {
  candidates: [{
    content: {parts: [{text: JSON.stringify({
      transcript: '아아두잔',
      items: [{customerName: '', menuName: '아메리카노', temperature: 'ICED', quantity: 2, rawText: '아아두잔', confidence: 'high'}],
    })}]},
    finishReason: 'STOP',
  }],
  usageMetadata: {promptTokenCount: 850, candidatesTokenCount: 120},
};

function makeReq(body) { return {method: 'POST', body, headers: {}}; }
function makeRes() {
  const res = {statusCode: 0, headers: {}, payload: null};
  res.setHeader = (key, value) => { res.headers[key.toLowerCase()] = value; };
  res.end = chunk => { if (typeof chunk === 'string' && chunk.length) res.payload = JSON.parse(chunk); };
  return res;
}

function withEnv(values, run) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  return Promise.resolve().then(run).finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('주문 처리는 대시보드 기록을 기다리지 않고, 토큰 수를 앱 이름과 함께 남긴다', async () => {
  const saved = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    const target = typeof url === 'string' ? url : url.url;
    requests.push({url: target, init, body: init && init.body ? JSON.parse(init.body) : null});
    if (target.includes('generativelanguage.googleapis.com')) {
      return {ok: true, status: 200, json: async () => MODEL_REPLY, text: async () => JSON.stringify(MODEL_REPLY)};
    }
    return {ok: true, status: 200, json: async () => ({ok: true}), text: async () => '{"ok":true}'};
  };
  try {
    await withEnv({GEMINI_API_KEY: 'test-key', NODE_ENV: 'production'}, async () => {
      const res = makeRes();
      await handler(makeReq({text: '아아두잔'}), res);
      assert.equal(res.statusCode, 200);
    });
    await new Promise(r => setTimeout(r, 20));
    const sent = requests.filter(r => /ai-usage-dashboard.*\/api\/ingest/.test(r.url));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.app, 'coffee-moa');
    assert.equal(sent[0].body.provider, 'gemini');
    assert.equal(sent[0].body.kind, 'text');
    assert.equal(sent[0].body.input_tokens, 850);
    assert.equal(sent[0].body.output_tokens, 120);
    assert.ok(sent[0].init.headers['x-ingest-token']);
  } finally {
    globalThis.fetch = saved;
  }
});

test('테스트 환경에서는 대시보드로 보내지 않는다', async () => {
  const saved = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(typeof url === 'string' ? url : url.url);
    return {ok: true, status: 200, json: async () => MODEL_REPLY, text: async () => JSON.stringify(MODEL_REPLY)};
  };
  try {
    await withEnv({GEMINI_API_KEY: 'test-key', NODE_ENV: undefined, AI_USAGE_INGEST_TOKEN: undefined}, async () => {
      const res = makeRes();
      await handler(makeReq({text: '아아두잔'}), res);
      assert.equal(res.statusCode, 200);
    });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(requests.filter(u => /api\/ingest/.test(u)).length, 0);
  } finally {
    globalThis.fetch = saved;
  }
});
