'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Gemini = require('../voice-order-gemini.js');
const {loadParser} = require('./helpers/parser.js');

const DEPLOYED = 'https://coffee-moa-voice.vercel.app/api/voice-order';

test('apiUrl: GitHub Pages는 Vercel 배포 주소로, Vercel·로컬은 같은 출처로 부른다', () => {
  assert.equal(Gemini.apiUrl({hostname: 'jwh781101-ship-it.github.io'}), DEPLOYED);
  assert.equal(Gemini.apiUrl({hostname: 'coffee-moa-voice.vercel.app'}), '/api/voice-order');
  assert.equal(Gemini.apiUrl({hostname: 'coffee-moa-voice-git-main.vercel.app'}), '/api/voice-order');
  assert.equal(Gemini.apiUrl({hostname: 'localhost'}), '/api/voice-order');
  assert.equal(Gemini.apiUrl({hostname: '127.0.0.1'}), '/api/voice-order');
  assert.equal(Gemini.apiUrl(null), DEPLOYED);
  assert.equal(Gemini.apiUrl({hostname: ''}), DEPLOYED);
});

test('pickRecorderMime: iOS는 audio/mp4, Chromium은 audio/webm을 고른다', () => {
  const iosSupported = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2'];
  assert.equal(Gemini.pickRecorderMime(type => iosSupported.includes(type)), 'audio/mp4;codecs=mp4a.40.2');
  assert.equal(Gemini.pickRecorderMime(type => type === 'audio/mp4'), 'audio/mp4');
  assert.equal(Gemini.pickRecorderMime(type => type.startsWith('audio/webm')), 'audio/webm;codecs=opus');
  assert.equal(Gemini.pickRecorderMime(() => false), '');
  assert.equal(Gemini.pickRecorderMime(undefined), '');
});

test('toParserResult: Gemini 항목을 앱의 주문 구조로 바꾼다', () => {
  const parser = loadParser();
  const result = Gemini.toParserResult({
    transcript: '민지님 아아 두 잔에 딸바 하나',
    items: [
      {customerName: '민지', menuName: '아메리카노', temperature: '아이스', quantity: 2, rawText: '민지님 아아 두 잔', confidence: 'high'},
      {customerName: '', menuName: '딸기 바나나', temperature: '', quantity: 1, rawText: '딸바 하나', confidence: 'high'},
      {customerName: '', menuName: '라떼', temperature: '', quantity: 1, rawText: '라떼', confidence: 'low'},
      {customerName: '', menuName: '', temperature: '', quantity: 1, rawText: '어 뭐지', confidence: 'low'},
      {customerName: '', menuName: '아메리카노', temperature: '따뜻한', quantity: 0, rawText: '따뜻한 아메리카노', confidence: 'medium'},
    ],
    unresolved: [{rawText: '자몽 뭐시기', reason: '메뉴 확인 필요'}],
  }, parser);
  assert.equal(result.orders.length, 3);
  assert.deepEqual(result.orders[0], {
    menu: '아이스아메리카노',
    quantity: 2,
    person: '민지',
    original: '민지님 아아 두 잔',
  });
  assert.equal(result.orders[1].menu, '딸기바나나');
  assert.equal(result.orders[1].reviewWarning, undefined, '온도가 정해진 메뉴는 경고하지 않습니다.');
  assert.equal(result.orders[2].menu, '라떼');
  assert.match(result.orders[2].reviewWarning, /온도/);
  assert.match(result.orders[2].reviewWarning, /신뢰도/);
  assert.equal(result.unresolved.length, 3);
  assert.equal(result.unresolved[0].reason, '메뉴를 확인하지 못했어요.');
  assert.equal(result.unresolved[1].reason, '수량을 확인하지 못했어요.');
  assert.equal(result.unresolved[2].text, '자몽 뭐시기');
});

test('toParserResult: 빈 응답에도 안전하다', () => {
  const parser = loadParser();
  assert.deepEqual(Gemini.toParserResult({}, parser), {orders: [], unresolved: []});
  assert.deepEqual(Gemini.toParserResult(null, parser), {orders: [], unresolved: []});
});

test('requestVoiceOrder: 성공·오류 응답을 구분한다', async () => {
  const calls = [];
  const ok = await Gemini.requestVoiceOrder({text: '아아'}, {
    url: 'https://example.test/api/voice-order',
    fetchImpl: async (url, init) => {
      calls.push({url, init});
      return {ok: true, status: 200, json: async () => ({ok: true, transcript: '아아', items: []})};
    },
  });
  assert.equal(ok.transcript, '아아');
  assert.equal(calls[0].url, 'https://example.test/api/voice-order');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), {text: '아아'});

  await assert.rejects(
    Gemini.requestVoiceOrder({text: '아아'}, {
      url: 'x',
      fetchImpl: async () => ({ok: false, status: 413, json: async () => ({ok: false, error: 'audio_too_large', message: '음성이 너무 깁니다.'})}),
    }),
    error => error.status === 413 && error.code === 'audio_too_large',
  );

  await assert.rejects(
    Gemini.requestVoiceOrder({text: '아아'}, {
      url: 'x',
      fetchImpl: async () => { throw Object.assign(new Error('offline'), {name: 'TypeError'}); },
    }),
    error => error.code === 'network',
  );

  await assert.rejects(
    Gemini.requestVoiceOrder({text: '아아'}, {
      url: 'x',
      fetchImpl: async () => ({ok: false, status: 502, json: async () => null}),
    }),
    error => error.status === 502,
  );
});

test('blobToBase64: 녹음 Blob을 base64로 바꾼다', async () => {
  const blob = new Blob([new Uint8Array([1, 2, 3, 4])], {type: 'audio/webm'});
  const base64 = await Gemini.blobToBase64(blob);
  assert.equal(base64, Buffer.from([1, 2, 3, 4]).toString('base64'));
  await assert.rejects(Gemini.blobToBase64(null), /녹음 파일/);
});

test('describeError가 사용자에게 보여줄 문장을 만든다', () => {
  assert.match(Gemini.describeError({code: 'timeout'}), /응답이 늦어/);
  assert.match(Gemini.describeError({code: 'network'}), /연결하지 못했어요/);
  assert.match(Gemini.describeError({status: 413, message: '음성이 너무 깁니다.'}), /음성이 너무 깁니다/);
  assert.match(Gemini.describeError({status: 500}), /잠시 응답하지 못했어요/);
  assert.match(Gemini.describeError(new Error('boom')), /boom/);
});
