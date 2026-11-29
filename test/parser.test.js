'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {loadParser, extractParserSource} = require('./helpers/parser.js');

const parser = loadParser();
// vm 안에서 만들어진 배열은 프로토타입이 달라 깊은 비교 전에 평범한 객체로 바꾼다.
const plain = value => JSON.parse(JSON.stringify(value));

test('파서 모듈이 음성 주문 페이지 안에서 그대로 내보내진다', () => {
  assert.equal(typeof parser.parseTranscript, 'function');
  assert.equal(typeof parser.canonicalMenu, 'function');
  const source = extractParserSource();
  assert.match(source, /Object\.freeze\(\{parseTranscript, canonicalMenu\}\)/);
});

test('이름·메뉴·수량을 갖춘 기본 문장을 나눈다', () => {
  const result = parser.parseTranscript('민지님 아이스 아메리카노 두 잔, 수현님 따뜻한 라떼 한 잔');
  assert.deepEqual(plain(result.unresolved), []);
  assert.deepEqual(plain(result.orders.map(o => [o.person, o.menu, o.quantity])), [
    ['민지', '아이스아메리카노', 2],
    ['수현', '따뜻한라떼', 1],
  ]);
});

test('줄임말을 실제 메뉴로 편다', () => {
  const cases = [
    ['아아 한 잔', '아이스아메리카노'],
    ['뜨아 두 잔', '따뜻한아메리카노'],
    ['아라 한 잔', '아이스라떼'],
    ['뜨라 한 잔', '따뜻한라떼'],
    ['아바라 한 잔', '아이스바닐라라떼'],
    ['딸바 두 잔', '딸기바나나'],
    ['아샷추 한 잔', '아이스티샷추가'],
  ];
  for (const [text, menu] of cases) {
    const result = parser.parseTranscript(text);
    assert.equal(result.unresolved.length, 0, text + ' → ' + JSON.stringify(result.unresolved));
    assert.equal(result.orders.length, 1, text);
    assert.equal(result.orders[0].menu, menu, text);
  }
});

test('canonicalMenu는 띄어쓰기와 온도 표현을 흡수한다', () => {
  assert.equal(parser.canonicalMenu('아이스 아메리카노'), '아이스아메리카노');
  assert.equal(parser.canonicalMenu('따뜻한 카페라떼'), '따뜻한라떼');
  assert.equal(parser.canonicalMenu('아이스티'), '아이스티');
  assert.equal(parser.canonicalMenu('딸기 바나나'), '딸기바나나');
  assert.equal(parser.canonicalMenu('자몽허니'), '자몽허니블랙티');
  assert.equal(parser.canonicalMenu('바닐라 라떼'), null);
  assert.equal(parser.canonicalMenu(''), null);
  assert.equal(parser.canonicalMenu(null), null);
});

test('여러 메뉴를 수량 없이 붙여 말하면 합산하지 않고 확인을 요청한다', () => {
  const result = parser.parseTranscript('아아뜨아');
  assert.deepEqual(plain(result.orders), []);
  assert.ok(result.unresolved.length > 0);
});

test('붙여 말한 여러 주문도 결과 형태를 잃지 않는다(규칙 분석의 한계, Gemini가 보완)', () => {
  const result = parser.parseTranscript('아아두잔뜨아하나');
  assert.ok(Array.isArray(result.orders));
  assert.ok(Array.isArray(result.unresolved));
  for (const order of result.orders) {
    assert.equal(typeof order.menu, 'string');
    assert.ok(Number.isInteger(order.quantity));
  }
});

test('이름이 없으면 이름을 만들지 않는다', () => {
  const result = parser.parseTranscript('아이스 아메리카노 한 잔');
  assert.deepEqual(plain(result.unresolved), []);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orders[0].person, null);
});
