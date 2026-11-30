'use strict';

/**
 * 통합 화면(index.html) 검사 — 음성 주문 패널이 브랜드별 후보를 만들고
 * 주문표(브랜드별 보기)에 그대로 담기는지 jsdom으로 확인한다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const JSDOM_PATH = process.env.JSDOM_PATH || '/workspace/tools/claspenv/node_modules/jsdom';
const { JSDOM } = require(JSDOM_PATH);

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

const VOICE_REPLY = {
  ok: true,
  analysis: 'text',
  transcript: '스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔',
  items: [
    {customerName: '', brandId: 'starbucks', brandName: '스타벅스', menuName: '아메리카노', temperature: '아이스', quantity: 2, rawText: '스타벅스 아아 두 잔', confidence: 'high'},
    {customerName: '', brandId: 'mega', brandName: '메가MGC커피', menuName: '딸기 바나나', temperature: '', quantity: 1, rawText: '메가커피 딸바 하나', confidence: 'high'},
    {customerName: '민지', brandId: 'compose', brandName: '컴포즈커피', menuName: '라떼', temperature: '', quantity: 1, rawText: '민지님 컴포즈 라떼 한 잔', confidence: 'medium'},
  ],
  unresolved: [],
};

const openedWindows = [];
test.after(() => { for (const w of openedWindows) { try { w.close(); } catch (_) { /* 이미 닫힘 */ } } });

function buildDom(calls, options = {}) {
  const dom = new JSDOM(HTML, {
    runScripts: 'dangerously',
    url: options.url || 'https://coffee-moa-voice.vercel.app/',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.HTMLDialogElement && ['showModal', 'show', 'close'].forEach(name => {
        window.HTMLDialogElement.prototype[name] = function () {
          if (name === 'close') this.removeAttribute('open');
          else this.setAttribute('open', '');
        };
      });
      Object.defineProperty(window.HTMLDialogElement.prototype, 'open', {
        configurable: true,
        get() { return this.hasAttribute('open'); },
      });
      window.fetch = async (url, init) => {
        const payload = init && init.body ? JSON.parse(init.body) : null;
        calls.push({url: String(url), payload});
        const responder = options.responder && options.responder(String(url), payload);
        const body = responder || {ok: false, error: 'unexpected', message: 'unexpected ' + url};
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      };
    },
  });
  const errors = [];
  dom.window.addEventListener('error', e => errors.push(String(e.message)));
  openedWindows.push(dom.window);
  return {dom, window: dom.window, errors};
}

const wait = (ms = 60) => new Promise(r => setTimeout(r, ms));

async function boot(options = {}) {
  const calls = [];
  const {window, errors} = buildDom(calls, options);
  await wait(400);
  return {window, errors, calls, ev: code => window.eval(code)};
}

test('통합 화면이 부트되고 음성 주문 패널을 보여 준다', async () => {
  const {ev, errors} = await boot();
  assert.deepEqual(errors, []);
  const info = ev(`({
    hasCard: !!document.getElementById('voiceCard'),
    actions: [...document.querySelectorAll('#voiceCard [data-action]')].map(b => b.dataset.action),
    menus: document.querySelectorAll('#menuGrid [data-action="add"]').length,
    boot: BOOT,
  })`);
  assert.equal(info.hasCard, true);
  assert.ok(info.actions.includes('voiceRecord'));
  assert.ok(info.actions.includes('voiceText'));
  assert.ok(info.menus > 0, '메뉴 카드가 그려져야 합니다.');
  assert.equal(info.boot.roomId, '');
  assert.match(info.boot.url, /^https:\/\/coffee-moa-voice\.vercel\.app\/$/);
});

test('텍스트 분석 → 브랜드별 후보 3건 → 브랜드별 주문표 3카드', async () => {
  const {ev, calls, errors, window} = await boot({
    responder: url => (url === '/api/voice-order' ? VOICE_REPLY : {ok: true, result: []}),
  });
  ev(`(() => { tab='collect'; render(); voiceOpen = true; voiceRenderBody(); [voiceTranscript, voiceState, voiceOpen]; })()`);
  ev(`document.querySelector('[data-action="voiceText"]').click()`);
  await wait(40);
  const ta = ev(`document.getElementById('voiceTranscript')`);
  ta.value = '스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔';
  ta.dispatchEvent(new window.Event('input', {bubbles: true}));
  ev(`document.querySelector('[data-action="voiceAnalyze"]').click()`);
  await wait(150);

  const candidates = ev(`voiceCandidates.map(c => [c.name, c.brandId, c.menu, c.qty])`);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates)), [
    ['', 'starbucks', '아이스 아메리카노', 2],
    ['', 'mega', '딸기 바나나', 1],
    ['민지', 'compose', '라떼', 1],
  ]);
  assert.ok(calls.some(c => c.url === '/api/voice-order' && c.payload.text), '텍스트 분석 요청이 가야 합니다.');

  const rows = ev(`document.querySelectorAll('#voiceBody .voice-row').length`);
  assert.equal(rows, 3);
  const selects = ev(`[...document.querySelectorAll('#voiceBody .voice-brand')].map(s => s.value)`);
  assert.deepEqual(JSON.parse(JSON.stringify(selects)), ['starbucks', 'mega', 'compose']);

  // 후보 카드에서 브랜드를 바꾸면 그 브랜드로 저장된다(메가 → 할리스).
  const sel = ev(`document.querySelectorAll('#voiceBody .voice-brand')[1]`);
  sel.value = 'hollys';
  sel.dispatchEvent(new window.Event('change', {bubbles: true}));
  assert.equal(ev(`voiceCandidates[1].brandId`), 'hollys');

  ev(`document.querySelector('[data-action="voiceAdd"]').click()`);
  await wait(250);

  const orders = ev(`state.orders.map(o => [o.name, o.menuName, o.brandId, o.qty])`);
  assert.deepEqual(JSON.parse(JSON.stringify(orders)), [
    ['', '아이스 아메리카노', 'starbucks', 2],
    ['', '딸기 바나나', 'hollys', 1],
    ['민지', '라떼', 'compose', 1],
  ]);
  assert.equal(ev(`total()`), 4);
  assert.deepEqual(errors, []);

  ev(`tab='receipt'; receiptView='brand'; render()`);
  const cards = ev(`[...document.querySelectorAll('.brand-group')].map(g => g.querySelector('.brand-group-name').textContent)`);
  assert.deepEqual(JSON.parse(JSON.stringify(cards)), ['스타벅스', '컴포즈커피', '할리스']);
  const heads = ev(`[...document.querySelectorAll('.brand-group-count')].map(b => b.textContent.replace(/\\s+/g,''))`);
  assert.deepEqual(JSON.parse(JSON.stringify(heads)), ['총2잔', '총1잔', '총1잔']);
  assert.equal(ev(`document.querySelectorAll('.brand-group').length`), 3);
});

test('브랜드가 없는 발화는 지금 고른 브랜드로 담긴다', async () => {
  const reply = {
    ok: true,
    transcript: '아아 두 잔',
    items: [{customerName: '', brandId: '', brandName: '', menuName: '아메리카노', temperature: '아이스', quantity: 2, rawText: '아아 두 잔', confidence: 'high'}],
    unresolved: [],
  };
  const {ev} = await boot({responder: url => (url === '/api/voice-order' ? reply : {ok: true, result: []})});
  ev(`(() => { tab='collect'; render(); state.menuSource = {brandId:'ediya', checkedAt:'2026-11-24T00:00:00Z', custom:false}; voiceApply(${JSON.stringify(reply)}); })()`);
  const candidates = ev(`voiceCandidates.map(c => [c.brandId, c.menu])`);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates)), [['ediya', '아이스 아메리카노']]);
});

test('목록에 없는 브랜드는 직접 입력 브랜드로 유지하고 후보 카드에 선택해 둔다', async () => {
  const reply = {
    ok: true,
    transcript: '파리바게뜨 아아 하나',
    items: [{customerName: '', brandId: '', brandName: '파리바게뜨', menuName: '아메리카노', temperature: '아이스', quantity: 1, rawText: '파리바게뜨 아아 하나', confidence: 'low'}],
    unresolved: [],
  };
  const {ev} = await boot();
  ev(`(() => { tab='collect'; render(); voiceApply(${JSON.stringify(reply)}); })()`);
  assert.equal(ev(`voiceCandidates[0].brandId`), 'custom:파리바게뜨');
  assert.match(ev(`voiceBrandNote(voiceCandidates[0])`), /파리바게뜨/);
  assert.match(ev(`document.querySelector('#voiceBody .voice-brand-note').textContent`), /직접 입력/);
  const options = ev(`[...document.querySelectorAll('#voiceBody .voice-brand option')].map(o => [o.value, o.selected])`);
  assert.ok(options.some(([value, selected]) => value === 'custom:파리바게뜨' && selected), '직접 입력 브랜드가 선택돼 있어야 합니다.');
  assert.ok(options.some(([value]) => value === '__custom__'), '기타(직접 입력) 항목이 있어야 합니다.');
});

test('공유방에 연결되면 읽기·담기가 /api/room 으로 가고 링크가 유지된다', async () => {
  const roomState = {id: 'room-1', title: '오늘의 커피 주문', cafe: '', menus: [{id: 'default-representative-0', name: '아이스 아메리카노'}], roster: [], orders: [], closed: false, revision: 1, updatedAt: Date.now(), summary: [], totalQty: 0, ownOrders: [], admin: true};
  const calls = [];
  const {window, errors} = buildDom(calls, {
    url: 'https://coffee-moa-voice.vercel.app/?room=room-1',
    responder: (url, payload) => {
      if (url !== '/api/room') return {ok: false, error: 'unexpected'};
      if (payload.action === 'readRoom') return {ok: true, result: roomState};
      if (payload.action === 'changeRoom') return {ok: true, result: {...roomState, revision: 2, orders: [{id: 'o1', name: '민지', menuId: 'default-representative-0', menuName: '아이스 아메리카노', brandId: 'compose', brandName: '컴포즈커피', qty: 2}], summary: [{name: '아이스 아메리카노', menuId: 'default-representative-0', brandId: 'compose', brandName: '컴포즈커피', qty: 2}], totalQty: 2}};
      if (payload.action === 'getStoredCatalogs') return {ok: true, result: []};
      return {ok: false, error: 'unexpected_action'};
    },
  });
  const ev = code => window.eval(code);
  await wait(500);
  assert.equal(ev(`BOOT.roomId`), 'room-1');
  assert.ok(calls.some(c => c.payload && c.payload.action === 'readRoom' && c.payload.args[0] === 'room-1'), 'readRoom 이 room-1 으로 가야 합니다.');
  assert.equal(ev(`isAdmin()`), false, '링크로 들어온 참여자는 담당자가 아닙니다.');
  assert.match(ev(`JSON.stringify(credential())`), /editKey/, '참여자는 수정 키로 요청합니다.');

  const reply = {ok: true, transcript: '민지님 컴포즈 라떼 두 잔', items: [{customerName: '민지', brandId: 'compose', brandName: '컴포즈커피', menuName: '아메리카노', temperature: '아이스', quantity: 2, rawText: 'x', confidence: 'high'}], unresolved: []};
  ev(`(() => { tab='collect'; render(); voiceApply(${JSON.stringify(reply)}); })()`);
  ev(`document.querySelector('[data-action="voiceAdd"]').click()`);
  await wait(250);
  const change = calls.filter(c => c.payload && c.payload.action === 'changeRoom').pop();
  assert.ok(change, 'changeRoom 요청이 있어야 합니다.');
  assert.equal(change.payload.args[2].type, 'add');
  assert.equal(change.payload.args[2].order.brandId, 'compose');
  assert.ok(change.payload.args[1] && change.payload.args[1].editKey);
  assert.equal(change.payload.args[2].order.menuId, 'default-representative-0');
  assert.deepEqual(errors, []);
  window.close();
});

test('음성 API 가 실패하면 안내만 남고 화면은 살아 있다', async () => {
  const {ev, errors} = await boot({
    responder: url => (url === '/api/voice-order' ? {ok: false, message: '음성이 너무 깁니다.'} : {ok: true, result: []}),
  });
  ev(`(() => { tab='collect'; render(); voiceOpen=true; voiceTranscript='아아 두 잔'; voiceRenderBody(); })()`);
  ev(`document.querySelector('[data-action="voiceAnalyze"]').click()`);
  await wait(150);
  assert.match(ev(`document.querySelector('#voiceBody .voice-status').textContent`), /음성이 너무 깁니다/);
  assert.equal(ev(`voiceCandidates.length`), 0);
  assert.deepEqual(errors, []);
});

test('맨랩커피 딸기에이드 두 잔, 스타벅스 아아 하나 → 브랜드별 카드 2개', async () => {
  const reply = {
    ok: true,
    transcript: '맨랩커피 딸기에이드 두 잔, 스타벅스 아아 하나',
    items: [
      {customerName: '', brandId: 'custom:맨랩커피', brandName: '맨랩커피', menuName: '딸기에이드', temperature: '', quantity: 2, rawText: '맨랩커피 딸기에이드 두 잔', confidence: 'low'},
      {customerName: '', brandId: 'starbucks', brandName: '스타벅스', menuName: '아메리카노', temperature: '아이스', quantity: 1, rawText: '스타벅스 아아 하나', confidence: 'high'},
    ],
    unresolved: [],
  };
  const {ev, errors} = await boot();
  ev(`(() => { tab='collect'; render(); voiceApply(${JSON.stringify(reply)}); })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(ev(`voiceCandidates.map(c => [c.brandId, c.menu, c.qty])`))), [
    ['custom:맨랩커피', '딸기에이드', 2],
    ['starbucks', '아이스 아메리카노', 1],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(ev(`[...document.querySelectorAll('#voiceBody .voice-brand')].map(s => s.value)`))), ['custom:맨랩커피', 'starbucks']);

  ev(`document.querySelector('[data-action="voiceAdd"]').click()`);
  await wait(250);
  assert.deepEqual(JSON.parse(JSON.stringify(ev(`state.orders.map(o => [o.brandId, o.menuName, o.qty])`))), [
    ['custom:맨랩커피', '딸기에이드', 2],
    ['starbucks', '아이스 아메리카노', 1],
  ]);
  assert.equal(ev(`total()`), 3);

  ev(`tab='receipt'; receiptView='brand'; render()`);
  const cards = ev(`[...document.querySelectorAll('.brand-group')].map(g => [g.querySelector('.brand-group-name').textContent, g.querySelector('.brand-group-count').textContent.replace(/\\s+/g,'')])`);
  assert.deepEqual(JSON.parse(JSON.stringify(cards)), [['스타벅스', '총1잔'], ['맨랩커피', '총2잔']]);
  assert.match(ev(`receiptText()`), /\[맨랩커피 2잔\][\s\S]*딸기에이드 2잔/);
  assert.deepEqual(errors, []);
});

test('후보 카드에서 기타(직접 입력)을 골라 브랜드 이름을 직접 적는다', async () => {
  const reply = {
    ok: true,
    transcript: '딸기에이드 두 잔',
    items: [{customerName: '', brandId: '', brandName: '', menuName: '딸기에이드', temperature: '', quantity: 2, rawText: '딸기에이드 두 잔', confidence: 'medium'}],
    unresolved: [],
  };
  const {window, ev} = await boot();
  ev(`(() => { tab='collect'; render(); voiceApply(${JSON.stringify(reply)}); })()`);
  assert.equal(ev(`voiceCandidates[0].brandId`), '');
  const select = ev(`document.querySelector('#voiceBody .voice-brand')`);
  select.value = '__custom__';
  select.dispatchEvent(new window.Event('change', {bubbles: true}));
  await wait(30);
  assert.equal(ev(`$('dialog').open`), true, '브랜드 이름 입력창이 떠야 합니다.');
  ev(`document.getElementById('voiceBrandName').value = '맨랩커피'`);
  ev(`document.querySelector('[data-action="voiceBrandApply"]').click()`);
  await wait(60);
  assert.equal(ev(`voiceCandidates[0].brandId`), 'custom:맨랩커피');
  assert.equal(ev(`document.querySelector('#voiceBody .voice-brand').value`), 'custom:맨랩커피');
});

test('터치 화면에서 기타(직접 입력) 브랜드 + 직접 메뉴를 담으면 그 브랜드 카드로 묶인다', async () => {
  const {window, ev, errors} = await boot();
  ev(`(() => { tab='collect'; render(); })()`);
  const select = ev(`document.getElementById('activeBrand')`);
  assert.ok([...select.options].some(o => o.value === '__custom__'), '브랜드 목록에 기타(직접 입력)이 있어야 합니다.');
  select.value = '__custom__';
  select.dispatchEvent(new window.Event('change', {bubbles: true}));
  await wait(30);
  assert.equal(ev(`$('dialog').open`), true, '카페 이름 입력창이 떠야 합니다.');
  ev(`document.getElementById('customBrandName').value = '맨랩커피'`);
  ev(`document.querySelector('[data-action="saveCustomBrand"]').click()`);
  await wait(120);
  assert.equal(ev(`state.menuSource.brandId`), 'custom:맨랩커피');
  assert.equal(ev(`state.cafe`), '맨랩커피');
  assert.equal(ev(`activeBrand().name`), '맨랩커피');
  assert.equal(ev(`document.querySelector('.brand-label').textContent`), '맨랩커피');

  ev(`customMenuDialog()`);
  assert.equal(ev(`document.getElementById('customMenuBrand').value`), 'custom:맨랩커피', '직접 메뉴 창의 브랜드가 지금 고른 브랜드여야 합니다.');
  ev(`document.getElementById('customMenuName').value = '딸기에이드'; document.getElementById('customMenuQty').value = '2';`);
  ev(`document.querySelector('[data-action="saveCustomMenu"]').click()`);
  await wait(150);
  assert.deepEqual(JSON.parse(JSON.stringify(ev(`state.orders.map(o => [o.brandId, o.menuName, o.qty])`))), [['custom:맨랩커피', '딸기에이드', 2]]);

  ev(`tab='receipt'; render()`);
  // 브랜드가 하나뿐이면 카드로 나누지 않고 메뉴 줄에 브랜드 이름을 붙인다.
  assert.equal(ev(`document.querySelector('.receipt .brand-tag').textContent`), '맨랩커피');
  assert.match(ev(`receiptText()`), /딸기에이드 · 맨랩커피 2잔/);

  // 주문 수정 창에서도 직접 입력 브랜드가 유지된다.
  ev(`tab='orders'; render(); editOrder(state.orders[0].id)`);
  const editOptions = ev(`[...document.getElementById('editBrand').options].map(o => [o.value, o.selected])`);
  assert.ok(editOptions.some(([value, selected]) => value === 'custom:맨랩커피' && selected), '수정 창에 직접 입력 브랜드가 선택돼 있어야 합니다.');
  assert.deepEqual(errors, []);
});
