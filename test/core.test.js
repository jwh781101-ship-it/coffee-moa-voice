'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../lib/voice-order-core.js');

test('기본 모델과 프롬프트에 한국 카페 줄임말 지침이 들어 있다', () => {
  assert.equal(core.DEFAULT_MODEL, 'gemini-3.5-flash');
  for (const hint of ['아아', '뜨아', '아바라', '딸바', '자몽허니']) {
    assert.ok(core.SYSTEM_PROMPT.includes(hint), hint + ' 지침이 프롬프트에 없습니다.');
  }
  assert.match(core.SYSTEM_PROMPT, /붙여 말해도 각각 별도 주문으로 나눈다/);
  assert.match(core.SYSTEM_PROMPT, /앞 주문의 이름을 다음 주문에 물려주지 않는다/);
});

test('splitMenu가 온도와 줄임말을 메뉴에서 분리한다', () => {
  assert.deepEqual(core.splitMenu('아메리카노', '아이스'), {name: '아메리카노', temperature: '아이스'});
  assert.deepEqual(core.splitMenu('아이스 아메리카노', ''), {name: '아메리카노', temperature: '아이스'});
  assert.deepEqual(core.splitMenu('따뜻한 카페라떼', ''), {name: '라떼', temperature: '따뜻한'});
  assert.deepEqual(core.splitMenu('아아', ''), {name: '아메리카노', temperature: '아이스'});
  assert.deepEqual(core.splitMenu('뜨아', '아이스'), {name: '아메리카노', temperature: '아이스'});
  assert.deepEqual(core.splitMenu('아바라', ''), {name: '바닐라 라떼', temperature: '아이스'});
  assert.deepEqual(core.splitMenu('딸바', ''), {name: '딸기 바나나', temperature: ''});
  assert.deepEqual(core.splitMenu('아이스티', '아이스'), {name: '아이스티', temperature: ''});
  assert.deepEqual(core.splitMenu('콜드브루', ''), {name: '콜드브루', temperature: ''});
  assert.equal(core.splitMenu('', ''), null);
  const conflict = core.splitMenu('콜드브루', '따뜻한');
  assert.ok(conflict.conflict, '콜드브루 + 따뜻한은 확인 필요로 넘겨야 합니다.');
});

test('normalizeResult가 모델의 흔한 실수를 정리한다', () => {
  const result = core.normalizeResult({
    transcript: '  아아두잔뜨아하나민지님딸바한잔 ',
    items: [
      {customerName: '":null"', menuName: '아메리카노', temperature: 'ICED', quantity: 2, rawText: '아아두잔', confidence: 'HIGH'},
      {customerName: null, menuName: '아메리카노', temperature: 'hot', quantity: '1개', rawText: '뜨아하나', confidence: 'medium'},
      {customerName: '민지님', menuName: '딸기바나나', temperature: '', quantity: '1', rawText: '민지님딸바한잔', confidence: 'low'},
      {customerName: '', menuName: '', temperature: '', quantity: 1, rawText: '어?', confidence: 'low'},
    ],
    unresolved: [{rawText: '자몽 뭐시기', reason: '메뉴 확인 필요'}, {rawText: '   '}],
  });
  assert.equal(result.transcript, '아아두잔뜨아하나민지님딸바한잔');
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items.map(item => [item.customerName, item.menuName, item.temperature, item.quantity]), [
    ['', '아메리카노', '아이스', 2],
    ['', '아메리카노', '따뜻한', 1],
    ['민지', '딸기바나나', '', 1],
  ]);
  assert.equal(result.unresolved.length, 2);
  assert.equal(result.unresolved[0].reason, '메뉴를 확인하지 못했어요.');
  assert.equal(result.unresolved[1].rawText, '자몽 뭐시기');
});

test('수량은 1~99 정수로 다듬는다', () => {
  assert.equal(core.normalizeQuantity('두 잔'), 1);
  assert.equal(core.normalizeQuantity('7'), 7);
  assert.equal(core.normalizeQuantity(0), 1);
  assert.equal(core.normalizeQuantity(1000), 99);
  assert.equal(core.normalizeQuantity(undefined), 1);
});

test('buildRequestBody가 오디오와 텍스트를 각각 올바르게 담는다', () => {
  const audio = core.buildRequestBody({audioBase64: 'AAAA', mimeType: 'audio/mp4;codecs=mp4a.40.2'});
  assert.equal(audio.contents[0].parts[1].inlineData.mimeType, 'audio/mp4');
  assert.equal(audio.contents[0].parts[1].inlineData.data, 'AAAA');
  assert.equal(audio.generationConfig.responseMimeType, 'application/json');
  assert.equal(audio.generationConfig.responseJsonSchema, core.ORDER_SCHEMA);
  assert.ok(audio.systemInstruction.parts[0].text.includes('커피모아'));

  const text = core.buildRequestBody({text: '아아 두 잔'});
  assert.equal(text.contents[0].parts.length, 1);
  assert.match(text.contents[0].parts[0].text, /아아 두 잔/);
  assert.equal(text.contents[0].parts[0].inlineData, undefined);
});

test('parseModelJson이 코드블록으로 감싼 응답도 읽는다', () => {
  assert.deepEqual(core.parseModelJson('{"transcript":"x","items":[]}'), {transcript: 'x', items: []});
  assert.deepEqual(core.parseModelJson('```json\n{"transcript":"y","items":[]}\n```'), {transcript: 'y', items: []});
  assert.throws(() => core.parseModelJson(''), /빈 응답/);
  assert.throws(() => core.parseModelJson('not json'), /JSON/);
});

test('toOpenApiSchema가 responseSchema 형식으로 바꾼다', () => {
  const schema = core.toOpenApiSchema(core.ORDER_SCHEMA);
  assert.equal(schema.type, 'OBJECT');
  assert.equal(schema.properties.items.type, 'ARRAY');
  assert.equal(schema.properties.items.items.type, 'OBJECT');
  assert.deepEqual(schema.properties.items.items.properties.temperature.enum, ['아이스', '따뜻한', '']);
});

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('callGemini가 x-goog-api-key와 responseJsonSchema로 요청하고 결과를 정리한다', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, init});
    return jsonResponse(200, {
      candidates: [{
        content: {parts: [{text: JSON.stringify({
          transcript: '아아두잔뜨아하나민지님딸바한잔',
          items: [
            {customerName: '', menuName: '아메리카노', temperature: 'ICED', quantity: 2, rawText: '아아두잔', confidence: 'high'},
            {customerName: '', menuName: '아메리카노', temperature: 'HOT', quantity: 1, rawText: '뜨아하나', confidence: 'high'},
            {customerName: '민지', menuName: '딸기바나나', temperature: '', quantity: 1, rawText: '민지님딸바한잔', confidence: 'high'},
          ],
        })}]},
        finishReason: 'STOP',
      }],
    });
  };
  const result = await core.callGemini({apiKey: 'test-key', audioBase64: 'AAAA', mimeType: 'audio/webm'}, {fetchImpl});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, core.GEMINI_ENDPOINT + '/gemini-3.5-flash:generateContent');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-key');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.ok(body.generationConfig.responseJsonSchema);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].temperature, '아이스');
  assert.equal(result.items[1].temperature, '따뜻한');
  assert.equal(result.items[2].customerName, '민지');
  assert.equal(result.finishReason, 'STOP');
  assert.equal(result.model, 'gemini-3.5-flash');
});

test('responseJsonSchema를 모르는 API에서는 responseSchema로 한 번 더 시도한다', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return jsonResponse(400, {error: {message: 'Unknown name "responseJsonSchema" at \'generation_config\''}});
    }
    return jsonResponse(200, {candidates: [{content: {parts: [{text: '{"transcript":"아아","items":[]}'}]}}]});
  };
  const result = await core.callGemini({apiKey: 'k', text: '아아'}, {fetchImpl});
  assert.equal(bodies.length, 2);
  assert.ok(bodies[1].generationConfig.responseSchema);
  assert.equal(bodies[1].generationConfig.responseJsonSchema, undefined);
  assert.deepEqual(result.items, []);
});

test('callGemini가 키 누락·업스트림 실패를 구분해 알린다', async () => {
  await assert.rejects(core.callGemini({text: '아아'}, {fetchImpl: async () => jsonResponse(200, {})}), /GEMINI_API_KEY/);
  await assert.rejects(
    core.callGemini({apiKey: 'k', text: '아아'}, {fetchImpl: async () => jsonResponse(429, {error: {message: 'Quota exceeded for metric'}})}),
    error => error.code === 'gemini_error' && error.status === 502 && /Quota exceeded/.test(error.message),
  );
  await assert.rejects(
    core.callGemini({apiKey: 'k', text: '아아'}, {fetchImpl: async () => { throw Object.assign(new Error('offline'), {code: 'ENOTFOUND'}); }}),
    error => error.code === 'network' && error.status === 502,
  );
  await assert.rejects(core.callGemini({apiKey: 'k'}, {fetchImpl: async () => jsonResponse(200, {})}), /분석할 음성이나 텍스트/);
});
