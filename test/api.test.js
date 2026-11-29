'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const handler = require('../api/voice-order.js');
const core = require('../lib/voice-order-core.js');

function makeReq({method = 'POST', body, headers = {}} = {}) {
  return {method, body, headers};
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
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const MODEL_REPLY = {
  candidates: [{
    content: {parts: [{text: JSON.stringify({
      transcript: '아아두잔뜨아하나 민지님 딸바한잔',
      items: [
        {customerName: '', menuName: '아메리카노', temperature: 'ICED', quantity: 2, rawText: '아아두잔', confidence: 'high'},
        {customerName: '', menuName: '아메리카노', temperature: 'HOT', quantity: 1, rawText: '뜨아하나', confidence: 'high'},
        {customerName: '민지', menuName: '딸기 바나나', temperature: '', quantity: 1, rawText: '민지님 딸바한잔', confidence: 'high'},
      ],
    })}]},
    finishReason: 'STOP',
  }],
};

function withEnv(values, run) {
  const saved = {};
  for (const key of Object.keys(values)) {
    saved[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve().then(run).finally(restore);
}

function withFetch(fetchImpl, run) {
  const saved = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const restore = () => { globalThis.fetch = saved; };
  return Promise.resolve().then(run).finally(restore);
}

test('OPTIONS는 CORS 헤더와 함께 204로 끝난다', async () => {
  const res = makeRes();
  await handler(makeReq({method: 'OPTIONS'}), res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['access-control-allow-methods'], 'POST, OPTIONS');
  assert.match(res.headers['access-control-allow-headers'], /Content-Type/);
  assert.equal(res.ended, true);
});

test('POST가 아닌 요청은 405와 Allow 헤더로 거절한다', async () => {
  const res = makeRes();
  await handler(makeReq({method: 'GET'}), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST, OPTIONS');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.payload.error, 'method_not_allowed');
});

test('GEMINI_API_KEY가 없으면 500과 안내를 돌려준다', async () => {
  await withEnv({GEMINI_API_KEY: undefined}, async () => {
    const res = makeRes();
    await handler(makeReq({body: {text: '아아 한 잔'}}), res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.payload.error, 'missing_api_key');
  });
});

test('audioBase64도 text도 없으면 400', async () => {
  await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
    const res = makeRes();
    await handler(makeReq({body: {}}), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.error, 'empty_request');
    assert.equal(res.headers['access-control-allow-origin'], '*');
  });
});

test('너무 큰 오디오는 Gemini로 보내지 않고 413으로 막는다', async () => {
  let called = 0;
  await withFetch(async () => { called++; return jsonResponse(200, MODEL_REPLY); }, async () => {
    await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
      const res = makeRes();
      const audioBase64 = 'A'.repeat(core.MAX_AUDIO_BASE64 + 4);
      await handler(makeReq({body: {audioBase64, mimeType: 'audio/webm'}}), res);
      assert.equal(res.statusCode, 413);
      assert.equal(res.payload.error, 'audio_too_large');
      assert.equal(called, 0);
    });
  });
});

test('audio/*가 아닌 mimeType은 400', async () => {
  await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
    const res = makeRes();
    await handler(makeReq({body: {audioBase64: 'AAAA', mimeType: 'text/plain'}}), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.error, 'invalid_mime');
  });
});

test('텍스트 주문을 Gemini로 보내고 분리된 주문을 돌려준다', async () => {
  const requests = [];
  await withFetch(async (url, init) => {
    requests.push({url, init});
    return jsonResponse(200, MODEL_REPLY);
  }, async () => {
    await withEnv({GEMINI_API_KEY: 'test-key', GEMINI_MODEL: undefined}, async () => {
      const res = makeRes();
      await handler(makeReq({body: {text: '아아두잔뜨아하나 민지님 딸바한잔'}}), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
      assert.equal(res.payload.ok, true);
      assert.equal(res.payload.analysis, 'text');
      assert.equal(res.payload.model, 'gemini-3.5-flash');
      assert.equal(res.payload.items.length, 3);
      assert.deepEqual(res.payload.items.map(item => [item.menuName, item.temperature, item.quantity]), [
        ['아메리카노', '아이스', 2],
        ['아메리카노', '따뜻한', 1],
        ['딸기 바나나', '', 1],
      ]);
      assert.equal(requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
      assert.equal(requests[0].init.headers['x-goog-api-key'], 'test-key');
    });
  });
});

test('오디오(inlineData)를 실어 보내고 analysis:audio로 답한다', async () => {
  let sentBody = null;
  await withFetch(async (url, init) => {
    sentBody = JSON.parse(init.body);
    return jsonResponse(200, MODEL_REPLY);
  }, async () => {
    await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
      const res = makeRes();
      await handler(makeReq({body: {audioBase64: 'QUJD', mimeType: 'audio/mp4;codecs=mp4a.40.2'}}), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.payload.analysis, 'audio');
      assert.equal(sentBody.contents[0].parts[1].inlineData.data, 'QUJD');
      assert.equal(sentBody.contents[0].parts[1].inlineData.mimeType, 'audio/mp4');
      assert.equal(sentBody.generationConfig.responseMimeType, 'application/json');
    });
  });
});

test('GEMINI_MODEL 환경변수를 따르고 잘못된 JSON 본문은 400', async () => {
  let usedUrl = '';
  await withFetch(async (url, init) => {
    usedUrl = url;
    return jsonResponse(200, MODEL_REPLY);
  }, async () => {
    await withEnv({GEMINI_API_KEY: 'test-key', GEMINI_MODEL: 'gemini-3.5-flash-lite'}, async () => {
      const res = makeRes();
      await handler(makeReq({body: {text: '아아 한 잔'}}), res);
      assert.equal(res.statusCode, 200);
      assert.match(usedUrl, /gemini-3\.5-flash-lite:generateContent$/);

      const bad = makeRes();
      await handler(makeReq({body: '{"text": '}), bad);
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.payload.error, 'bad_request');
    });
  });
});

test('Gemini 오류는 502로 감싸고 키를 노출하지 않는다', async () => {
  await withFetch(async () => jsonResponse(429, {error: {message: 'Quota exceeded for metric: generate_content_free_tier_requests'}}), async () => {
    await withEnv({GEMINI_API_KEY: 'secret-key-value'}, async () => {
      const res = makeRes();
      await handler(makeReq({body: {text: '아아 한 잔'}}), res);
      assert.equal(res.statusCode, 502);
      assert.equal(res.payload.error, 'gemini_error');
      assert.match(res.payload.message, /Quota exceeded/);
      assert.doesNotMatch(JSON.stringify(res.payload), /secret-key-value/);
    });
  });
});

test('스트림 body도 읽는다', async () => {
  await withFetch(async () => jsonResponse(200, MODEL_REPLY), async () => {
    await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
      const res = makeRes();
      async function* stream() { yield Buffer.from('{"text":"아아 한 잔"}'); }
      const req = {method: 'POST', headers: {}, [Symbol.asyncIterator]: stream};
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.payload.ok, true);
    });
  });
});

test('읽을 수 없는 본문은 500이 아니라 400으로 답한다', async () => {
  await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
    const res = makeRes();
    async function* broken() { throw new Error('stream already consumed'); }
    const req = {method: 'POST', headers: {}, [Symbol.asyncIterator]: broken};
    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.error, 'bad_request');
  });
});

test('본문 getter가 던지는 플랫폼(Vercel Invalid JSON)도 400으로 답한다', async () => {
  await withEnv({GEMINI_API_KEY: 'test-key'}, async () => {
    const res = makeRes();
    const req = {method: 'POST', headers: {}};
    Object.defineProperty(req, 'body', {get() { throw new Error('Invalid JSON'); }});
    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.error, 'bad_request');
  });
});
