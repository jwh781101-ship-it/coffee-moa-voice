/* VOICE_ORDER_V1 — 말한 주문을 브랜드별 후보로 만들고 주문표(또는 공유방)에 담는다. */
const VOICE_MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];
const VOICE_MIN_BYTES = 1200;
const VOICE_MAX_MS = 30000;
const VOICE_TIMEOUT_MS = 45000;
let voiceCandidates = [], voiceUnresolved = [], voiceTranscript = '', voiceNote = '',
  voiceState = 'idle', voiceOpen = false, voiceRec = null, voiceMaxTimer = null, voiceAnalyzing = false;
try {
  if (new URLSearchParams((globalThis.location && globalThis.location.search) || '').get('voice') === '1') voiceOpen = true;
} catch (_) { /* 주소를 읽지 못하면 접힌 상태로 시작 */ }

function voiceApiUrl() {
  try {
    const override = new URLSearchParams((globalThis.location && globalThis.location.search) || '').get('api');
    if (override) return override;
  } catch (_) { /* 기본 경로 사용 */ }
  return '/api/voice-order';
}

function voiceMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const type of VOICE_MIMES) {
    try { if (MediaRecorder.isTypeSupported(type)) return type; } catch (_) { /* 다음 형식 */ }
  }
  return '';
}

function voiceBrandIdOf(name) {
  const spoken = String(name || '').replace(/\s+/g, ' ').trim();
  const text = spoken.replace(/\s+/g, '').toLowerCase();
  if (!text) return '';
  const brand = BRAND_CATALOG.find(b => String(b.name || '').replace(/\s+/g, '').toLowerCase() === text
    || String(b.id || '').toLowerCase() === text);
  // 15개 목록에 없는 카페도 버리지 않고 직접 입력 브랜드로 유지한다.
  return brand ? brand.id : (spoken ? CUSTOM_BRAND_PREFIX + spoken.slice(0, 30) : '');
}

function voiceBrandOptions(selected) {
  const custom = isCustomBrandId(selected);
  return '<option value="">브랜드 미지정</option>' + BRAND_CATALOG
    .map(b => '<option value="' + h(b.id) + '"' + (b.id === selected ? ' selected' : '') + '>' + h(b.name) + '</option>')
    .join('')
    + (custom ? '<option value="' + h(selected) + '" selected>' + h(customBrandNameOf(selected)) + ' · 직접 입력</option>' : '')
    + '<option value="__custom__">기타(직접 입력)…</option>';
}

/** 기기 저장(로컬) 모드에서도 후보가 고른 브랜드를 그대로 쓴다. */
function voiceBrandForAction(action, menuId) {
  const own = menuBrandId(menuId);
  if (own) return {id: own, name: brandNameOf(own)};
  const source = (action && action.order) || action || {};
  const known = id => typeof id === 'string' && (BRAND_IDS.indexOf(id) >= 0 || isCustomBrandId(id));
  const wanted = known(source.brandId) ? source.brandId : (action && known(action.brandId) ? action.brandId : '');
  const wantedName = (typeof source.brandName === 'string' && source.brandName) || (action && typeof action.brandName === 'string' && action.brandName) || '';
  if (wanted) return {id: wanted, name: wantedName || brandNameOf(wanted)};
  if (action && action.brandExplicit) return {id: '', name: ''};
  return brandPickForMenu(menuId);
}

function voiceBrandNote(c) {
  if (!c) return '';
  if (isCustomBrandId(c.brandId)) return '“' + customBrandNameOf(c.brandId) + '” 직접 입력 브랜드로 담아요.';
  if (c.brandId) return '';
  if (c.brandSpoken) return '“' + c.brandSpoken + '” 브랜드를 고르거나 기타(직접 입력)으로 이름을 적어 주세요.';
  return '';
}

function voiceRowHTML(c, i) {
  return '<div class="voice-row">'
    + '<div class="voice-row-head"><input class="voice-name" data-vfield="name" data-vindex="' + i + '" maxlength="30" placeholder="이름 없이" value="' + h(c.name) + '" aria-label="주문자 이름">'
    + (c.confidence === 'low' ? '<span class="voice-badge">확인 필요</span>' : '') + '</div>'
    + '<select class="voice-brand" data-vfield="brand" data-vindex="' + i + '" aria-label="브랜드">' + voiceBrandOptions(c.brandId) + '</select>'
    + '<div class="voice-row-menu"><input class="voice-menu" data-vfield="menu" data-vindex="' + i + '" maxlength="80" value="' + h(c.menu) + '" aria-label="메뉴">'
    + '<div class="stepper voice-step"><button data-action="voiceQty" data-vindex="' + i + '" data-delta="-1" aria-label="수량 줄이기">−</button><b>' + c.qty + '</b><button data-action="voiceQty" data-vindex="' + i + '" data-delta="1" aria-label="수량 늘리기">+</button></div>'
    + '<button class="textbtn" data-action="voiceRemove" data-vindex="' + i + '" aria-label="이 후보 삭제">삭제</button></div>'
    + (voiceBrandNote(c) ? '<small class="voice-brand-note">' + h(voiceBrandNote(c)) + '</small>' : '')
    + '</div>';
}

function voiceCardHTML() {
  const n = voiceCandidates.length, q = voiceCandidates.reduce((a, c) => a + (Number(c.qty) || 0), 0);
  const label = voiceState === 'recording' ? '■ 녹음 마치기' : voiceState === 'analyzing' ? '정리 중…' : '🎙️ 말로 주문';
  return '<section class="card voice-card" id="voiceCard"><div class="section-head voice-head"><h2><span class="step">🎙️</span>말로 주문 추가</h2><small id="voiceHeadCount">' + (n ? n + '건 · ' + q + '잔 확인 중' : '브랜드까지 알아들어요') + '</small></div>'
    + '<p class="voice-help">예: “스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔”</p>'
    + '<div class="voice-actions">'
    + '<button class="btn primary voice-rec" data-action="voiceRecord"' + (voiceState === 'recording' ? ' data-rec="on"' : '') + '>' + label + '</button>'
    + '<button class="btn" data-action="voiceText">직접 입력</button>'
    + '<span id="voiceClearSlot">' + (n ? '<button class="btn" data-action="voiceClear">후보 비우기</button>' : '') + '</span>'
    + '</div><div id="voiceBody"></div></section>';
}

function voiceRenderBody() {
  const el = $('voiceBody');
  if (!el) return;
  const head = $('voiceHeadCount');
  if (head) {
    const qty = voiceCandidates.reduce((a, c) => a + (Number(c.qty) || 0), 0);
    head.textContent = voiceCandidates.length ? voiceCandidates.length + '건 · ' + qty + '잔 확인 중' : '브랜드까지 알아들어요';
  }
  const clearSlot = $('voiceClearSlot');
  if (clearSlot) clearSlot.innerHTML = voiceCandidates.length ? '<button class="btn" data-action="voiceClear">후보 비우기</button>' : '';
  const parts = [];
  if (voiceState === 'recording') parts.push('<p class="voice-status live"><span class="voice-dot"></span>듣고 있어요 · 말씀하세요</p>');
  else if (voiceNote) parts.push('<p class="voice-status">' + h(voiceNote) + '</p>');
  if (voiceOpen || voiceTranscript) {
    parts.push('<label class="voice-label" for="voiceTranscript">말한 내용 확인 <small>고쳐서 다시 만들 수 있어요</small></label>'
      + '<textarea id="voiceTranscript" class="voice-text" maxlength="2000" rows="3" placeholder="예: 스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔">' + h(voiceTranscript) + '</textarea>'
      + '<div class="inline-actions"><button class="btn soft small" data-action="voiceAnalyze"' + (voiceAnalyzing ? ' disabled' : '') + '>텍스트에서 후보 만들기</button></div>');
  }
  if (voiceCandidates.length) {
    parts.push('<div class="voice-list">' + voiceCandidates.map(voiceRowHTML).join('') + '</div>'
      + '<div class="voice-foot"><span class="helper">브랜드를 바꾸면 그 브랜드 주문으로 담겨요.</span>'
      + '<button class="btn primary" data-action="voiceAdd"' + (busy ? ' disabled' : '') + '>주문표에 담기 · ' + voiceCandidates.length + '건</button></div>');
  }
  if (voiceUnresolved.length) {
    parts.push('<div class="note warning">확인 필요: ' + voiceUnresolved.map(u => h(String(u.rawText || '')) + ' — ' + h(String(u.reason || ''))).join(' / ') + '</div>');
  }
  el.innerHTML = parts.join('');
}

function voiceSync() {
  document.querySelectorAll('#voiceBody [data-vfield]').forEach(el => {
    const c = voiceCandidates[Number(el.dataset.vindex)];
    if (!c) return;
    if (el.dataset.vfield === 'name') c.name = String(el.value || '').slice(0, 30);
    else if (el.dataset.vfield === 'menu') c.menu = String(el.value || '').slice(0, 80);
    else if (el.dataset.vfield === 'brand') { if (el.value !== '__custom__') c.brandId = el.value; }
  });
  const t = $('voiceTranscript');
  if (t) voiceTranscript = String(t.value || '').slice(0, 2000);
}

function voiceApply(data) {
  const items = Array.isArray(data && data.items) ? data.items : [];
  const current = state.menuSource && BRAND_IDS.indexOf(state.menuSource.brandId) >= 0 ? state.menuSource.brandId : '';
  voiceCandidates = [];
  voiceUnresolved = Array.isArray(data && data.unresolved) ? data.unresolved.slice(0, 20) : [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const menu = [it.temperature, it.menuName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (!menu) continue;
    const spoken = String(it.brandName || '').trim();
    const rawId = typeof it.brandId === 'string' ? it.brandId : '';
    const known = (BRAND_IDS.indexOf(rawId) >= 0 || isCustomBrandId(rawId)) ? rawId : voiceBrandIdOf(spoken);
    voiceCandidates.push({
      name: String(it.customerName || '').slice(0, 30),
      brandId: known || current,
      brandSpoken: known ? '' : spoken,
      menu: menu.slice(0, 80),
      qty: Math.max(1, Math.min(99, Number(it.quantity) || 1)),
      confidence: String(it.confidence || 'medium'),
    });
  }
  voiceOpen = true;
  voiceState = 'idle';
  voiceNote = voiceCandidates.length
    ? voiceCandidates.length + '건을 찾았어요. 브랜드·메뉴·잔수를 확인하고 담아 주세요.'
    : '주문을 찾지 못했어요. “스타벅스 아아 두 잔”처럼 브랜드·메뉴·잔수를 함께 말해 보세요.';
  voiceRenderBody();
}

function voiceBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    if (!blob) { reject(new Error('녹음 파일이 비어 있어요.')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('녹음 파일을 읽지 못했어요.'));
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    try { reader.readAsDataURL(blob); } catch (_) { reject(new Error('녹음 파일을 읽지 못했어요.')); }
  });
}

async function voiceRequest(payload) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  if (controller) timer = setTimeout(() => { try { controller.abort(); } catch (_) {} }, VOICE_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(voiceApiUrl(), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload || {}),
      signal: controller ? controller.signal : undefined,
    });
  } catch (error) {
    throw new Error(error && error.name === 'AbortError' ? '분석 응답이 늦어 요청을 취소했어요.' : '분석 서버에 연결하지 못했어요.');
  } finally {
    if (timer) clearTimeout(timer);
  }
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok || !data || data.ok === false) {
    throw new Error((data && data.message) || '음성 분석 서버가 응답하지 않았어요. (HTTP ' + (response.status || 0) + ')');
  }
  return data;
}

async function voiceStartRec() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function'
    || typeof MediaRecorder === 'undefined' || !globalThis.isSecureContext) {
    voiceOpen = true; voiceNote = '이 브라우저에서는 녹음을 쓸 수 없어요. 아래에 직접 입력해 주세요.'; voiceRenderBody(); return;
  }
  voiceOpen = true;
  voiceNote = '마이크를 준비하고 있어요. 권한 요청이 보이면 허용해 주세요.';
  voiceRenderBody();
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}});
  } catch (error) {
    const name = error && error.name;
    voiceNote = (name === 'NotAllowedError' || name === 'SecurityError')
      ? '마이크 권한이 거부됐어요. 브라우저 설정에서 허용한 뒤 다시 시도해 주세요.'
      : '마이크를 열지 못했어요. 아래에 직접 입력해 주세요.';
    voiceRenderBody();
    return;
  }
  const mime = voiceMime();
  let media = null;
  try { media = mime ? new MediaRecorder(stream, {mimeType: mime}) : new MediaRecorder(stream); }
  catch (_) {
    try { media = new MediaRecorder(stream); }
    catch (__) {
      try { stream.getTracks().forEach(t => t.stop()); } catch (___) { /* 무시 */ }
      voiceNote = '녹음을 시작하지 못했어요. 아래에 직접 입력해 주세요.'; voiceRenderBody(); return;
    }
  }
  const rec = {stream, media, chunks: [], mime: media.mimeType || mime || 'audio/webm', done: false};
  voiceRec = rec;
  voiceState = 'recording';
  voiceNote = '';
  media.ondataavailable = event => { if (event.data && event.data.size) rec.chunks.push(event.data); };
  media.onstop = () => { voiceFinishRec(rec).catch(() => {}); };
  media.onerror = () => {
    voiceState = 'idle'; voiceNote = '녹음 중 문제가 생겼어요. 다시 시도해 주세요.';
    try { stream.getTracks().forEach(t => t.stop()); } catch (_) { /* 무시 */ }
    if (voiceRec === rec) voiceRec = null;
    voiceRenderBody();
  };
  try { media.start(250); }
  catch (_) {
    try { stream.getTracks().forEach(t => t.stop()); } catch (__) { /* 무시 */ }
    voiceRec = null; voiceState = 'idle'; voiceNote = '녹음을 시작하지 못했어요. 아래에 직접 입력해 주세요.'; voiceRenderBody(); return;
  }
  voiceMaxTimer = setTimeout(() => { voiceNote = '30초가 지나 녹음을 마쳤어요.'; voiceStopRec(); }, VOICE_MAX_MS);
  voiceRenderBody();
}

function voiceStopRec() {
  if (voiceMaxTimer) { clearTimeout(voiceMaxTimer); voiceMaxTimer = null; }
  const rec = voiceRec;
  if (!rec || rec.done) return;
  if (voiceState === 'recording') { voiceState = 'analyzing'; voiceNote = '녹음을 마치고 주문을 정리하고 있어요…'; }
  try {
    if (rec.media && rec.media.state !== 'inactive') rec.media.stop();
    else voiceFinishRec(rec).catch(() => {});
  } catch (_) { voiceFinishRec(rec).catch(() => {}); }
  voiceRenderBody();
}

async function voiceFinishRec(rec) {
  if (!rec || rec.done) return;
  rec.done = true;
  if (voiceRec === rec) voiceRec = null;
  try { rec.stream.getTracks().forEach(t => t.stop()); } catch (_) { /* 무시 */ }
  const chunks = rec.chunks;
  rec.chunks = [];
  const type = (rec.media && rec.media.mimeType) || rec.mime || 'audio/webm';
  const blob = new Blob(chunks, {type});
  voiceState = 'analyzing';
  voiceRenderBody();
  if (!chunks.length || blob.size < VOICE_MIN_BYTES) {
    voiceState = 'idle'; voiceOpen = true;
    voiceNote = '녹음이 너무 짧아요. 버튼을 누르고 “듣고 있어요” 안내가 나온 뒤 말씀해 주세요.';
    voiceRenderBody();
    return;
  }
  try {
    const audioBase64 = await voiceBlobToBase64(blob);
    const data = await voiceRequest({audioBase64, mimeType: String(type).split(';')[0] || 'audio/webm'});
    if (typeof data.transcript === 'string' && data.transcript.trim()) voiceTranscript = data.transcript.trim().slice(0, 2000);
    voiceApply(data);
  } catch (error) {
    voiceState = 'idle'; voiceOpen = true;
    voiceNote = '음성 주문을 정리하지 못했어요. ' + ((error && error.message) || '') + ' 아래에 직접 입력해 주세요.';
    voiceRenderBody();
  }
}

async function voiceRecordToggle() {
  if (voiceState === 'recording') { voiceStopRec(); return; }
  if (voiceState === 'analyzing') return;
  await voiceStartRec();
}

async function voiceAnalyzeText() {
  voiceSync();
  const text = String(voiceTranscript || '').trim();
  if (!text) {
    voiceOpen = true; voiceNote = '확인란에 주문 문장을 먼저 적어 주세요.'; voiceRenderBody(); return;
  }
  voiceAnalyzing = true; voiceState = 'analyzing'; voiceNote = '문장에서 주문을 뽑고 있어요…'; voiceRenderBody();
  try {
    const data = await voiceRequest({text});
    voiceApply(data);
  } catch (error) {
    voiceState = 'idle'; voiceOpen = true;
    voiceNote = '주문을 뽑지 못했어요. ' + ((error && error.message) || '');
    voiceRenderBody();
  } finally {
    voiceAnalyzing = false; voiceState = 'idle';
    voiceRenderBody();
  }
}

function voiceFindMenu(name) {
  const key = normalize(name);
  if (!key) return null;
  const list = sortedMenuList();
  const exact = list.find(m => normalize(m.name) === key);
  if (exact) return exact;
  const loose = list.filter(m => {
    const k = normalize(m.name);
    return k && (k.indexOf(key) >= 0 || key.indexOf(k) >= 0) && Math.abs(k.length - key.length) <= 4;
  });
  if (!loose.length) return null;
  loose.sort((a, b) => normalize(a.name).length - normalize(b.name).length);
  return loose[0];
}

function voiceMenuId(name) {
  const text = normalize(name);
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return 'custom-voice-' + (hash >>> 0).toString(36);
}

async function voiceAddAll() {
  voiceSync();
  const list = voiceCandidates.slice();
  if (!list.length) return;
  const skipped = [];
  let added = 0;
  for (const c of list) {
    const menuName = String(c.menu || '').trim();
    if (!menuName) { skipped.push('메뉴 없음'); continue; }
    const rawBrand = typeof c.brandId === 'string' ? c.brandId : '';
    const brandId = (BRAND_IDS.indexOf(rawBrand) >= 0 || isCustomBrandId(rawBrand)) ? rawBrand : '';
    const brandName = brandId ? brandNameOf(brandId) : '';
    try {
      const match = voiceFindMenu(menuName);
      if (match) {
        const menuBrand = menuBrandId(match.id);
        await mutate({type: 'add', order: {name: String(c.name || '').trim(), menuId: match.id, qty: c.qty, brandId: menuBrand || brandId, brandName: menuBrand ? brandNameOf(menuBrand) : brandName}});
      } else {
        // 메뉴판에 없는 메뉴도 직접 추가로 담는다(공유방 참여자는 수정 키로 담김이 서버에서 확인됩니다).
        await mutate({type: 'addCustomOrder', menuId: voiceMenuId(menuName), menuName, brandId, brandName, brandExplicit: true, order: {name: String(c.name || '').trim(), qty: c.qty}});
      }
      added++;
    } catch (error) {
      skipped.push(menuName + ' (' + friendlyRaw(error) + ')');
    }
  }
  voiceCandidates = [];
  voiceUnresolved = [];
  voiceNote = added
    ? added + '건을 주문표에 담았어요.' + (skipped.length ? ' 담지 못한 항목: ' + skipped.join(', ') : '')
    : '담은 항목이 없어요. ' + skipped.join(', ');
  voiceRenderBody();
  toast(voiceNote);
}

document.addEventListener('input', event => {
  const el = event.target;
  if (!el) return;
  if (el.id === 'voiceTranscript') { voiceTranscript = String(el.value || '').slice(0, 2000); return; }
  if (el.dataset && el.dataset.vfield) voiceSync();
});
function voiceCustomBrandPrompt(i) {
  voiceSync();
  const c = voiceCandidates[i];
  if (!c) return;
  const value = isCustomBrandId(c.brandId) ? customBrandNameOf(c.brandId) : (c.brandSpoken || '');
  modal('기타 카페 이름', '<p class="form-help" style="margin-top:18px">목록에 없는 카페는 이름을 적으면 그 이름으로 주문표에 따로 묶입니다.</p><label for="voiceBrandName">카페 이름</label><input id="voiceBrandName" maxlength="30" placeholder="예: 맨랩커피" value="' + h(value) + '">',
    '<button class="btn" data-action="dismiss">취소</button><button class="btn primary" data-action="voiceBrandApply" data-vindex="' + i + '">이 브랜드로 담기</button>');
  setTimeout(() => { const el = $('voiceBrandName'); if (el) el.focus(); }, 0);
}

function voiceApplyCustomBrand(i) {
  const field = $('voiceBrandName');
  const name = String(field && field.value || '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 30 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('카페 이름을 1~30자로 입력해 주세요.');
  const c = voiceCandidates[i];
  if (c) { c.brandId = CUSTOM_BRAND_PREFIX + name; c.brandSpoken = ''; }
  dismiss();
  voiceRenderBody();
}

document.addEventListener('change', event => {
  const el = event.target;
  if (!el || !el.dataset) return;
  if (el.dataset.vfield === 'brand' && el.value === '__custom__') { voiceCustomBrandPrompt(Number(el.dataset.vindex)); return; }
  if (el.dataset.vfield) voiceSync();
});
const voiceBaseRender = render;
render = function () {
  voiceBaseRender();
  try { voiceRenderBody(); } catch (_) { /* 패널이 없는 화면 */ }
};
