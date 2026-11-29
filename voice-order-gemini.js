/*!
 * 커피모아 음성 주문 — Gemini API 클라이언트 도우미
 * 브라우저(voice-order.html)와 단위 테스트(node)에서 함께 쓴다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CoffeeVoiceGemini = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEPLOYED_ORIGIN = 'https://coffee-moa-voice.vercel.app';
  const API_PATH = '/api/voice-order';
  const RECORDER_TYPES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  const TEMP_FIXED = /^(?:아이스티|아이스티샷추가|콜드브루|콜드브루라떼|딸기바나나|스무디|에이드|주스|병음료|생수|탄산수)$/;

  function makeError(code, message, status) {
    const error = new Error(message || '음성 분석에 실패했어요.');
    error.code = code || 'client_error';
    error.status = status || 0;
    return error;
  }

  /**
   * GitHub Pages·Android WebView에서는 배포된 Vercel 함수를 부르고,
   * Vercel에 배포된 페이지(또는 로컬 개발 서버)에서는 같은 출처의 /api를 부른다.
   */
  function apiUrl(locationLike) {
    const host = locationLike && typeof locationLike.hostname === 'string' ? locationLike.hostname : '';
    if (!host) return DEPLOYED_ORIGIN + API_PATH;
    if (/(^|\.)vercel\.app$/i.test(host)) return API_PATH;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]') return API_PATH;
    return DEPLOYED_ORIGIN + API_PATH;
  }

  /** iOS Safari는 audio/mp4, Chromium 계열은 audio/webm을 주로 지원한다. */
  function pickRecorderMime(isSupported) {
    const check = typeof isSupported === 'function'
      ? isSupported
      : function (type) {
        return typeof MediaRecorder !== 'undefined'
          && typeof MediaRecorder.isTypeSupported === 'function'
          && MediaRecorder.isTypeSupported(type);
      };
    for (const type of RECORDER_TYPES) {
      try {
        if (check(type)) return type;
      } catch (_) { /* 다음 형식 시도 */ }
    }
    return '';
  }

  function bytesToBase64(bytes) {
    if (typeof btoa === 'function') {
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    }
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    throw makeError('encode_failed', '녹음 파일을 읽지 못했어요.');
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      if (!blob) { reject(makeError('encode_failed', '녹음 파일이 비어 있어요.')); return; }
      if (typeof FileReader === 'function' && typeof blob.slice === 'function' && typeof FileReader.prototype.readAsDataURL === 'function') {
        const reader = new FileReader();
        reader.onerror = function () { reject(makeError('encode_failed', '녹음 파일을 읽지 못했어요.')); };
        reader.onload = function () {
          const result = String(reader.result || '');
          const comma = result.indexOf(',');
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        try { reader.readAsDataURL(blob); } catch (_) { reject(makeError('encode_failed', '녹음 파일을 읽지 못했어요.')); }
        return;
      }
      if (typeof blob.arrayBuffer === 'function') {
        blob.arrayBuffer().then(function (buffer) {
          try { resolve(bytesToBase64(new Uint8Array(buffer))); } catch (error) { reject(error); }
        }, function () { reject(makeError('encode_failed', '녹음 파일을 읽지 못했어요.')); });
        return;
      }
      reject(makeError('encode_failed', '녹음 파일을 읽지 못했어요.'));
    });
  }

  function cleanText(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value !== 'string') return '';
    const text = value.replace(/^[:：\s"']+/, '').replace(/["'\s]+$/, '').trim();
    if (!text || /^(?:null|undefined|none|없음)$/i.test(text)) return '';
    return text;
  }

  function canonicalMenu(parser, value) {
    if (!parser || typeof parser.canonicalMenu !== 'function') return null;
    try {
      const result = parser.canonicalMenu(value);
      return typeof result === 'string' && result.trim() ? result.trim() : null;
    } catch (_) { return null; }
  }

  /** 메뉴 이름 + 온도를 앱 주문표가 쓰는 메뉴 문자열로 만든다. (예: '아이스'+'아메리카노' → '아이스아메리카노') */
  function menuLabel(item, parser) {
    const name = cleanText(item && item.menuName).replace(/\s+/g, ' ').trim();
    if (!name) return '';
    const temperature = cleanText(item && item.temperature);
    const startsWithTemp = /^(?:아이스|따뜻한|따뜻하게|뜨거운|핫)/.test(name.replace(/\s+/g, ''));
    if ((temperature === '아이스' || temperature === '따뜻한') && !startsWithTemp) {
      const joined = temperature + name.replace(/\s+/g, '');
      const canon = canonicalMenu(parser, joined);
      if (canon) return canon;
    }
    const direct = canonicalMenu(parser, name.replace(/\s+/g, ''));
    if (direct) return direct;
    const alias = canonicalMenu(parser, name);
    if (alias) return alias;
    return name.slice(0, 60);
  }

  function needsTemperature(menu) {
    const compact = String(menu || '').replace(/\s+/g, '');
    if (!compact) return false;
    if (/^(?:아이스|따뜻한)/.test(compact)) return false;
    return !TEMP_FIXED.test(compact);
  }

  function clampQuantity(value) {
    const text = String(value === undefined || value === null ? '' : value).replace(/[^0-9]/g, '');
    if (!text) return 1;
    const quantity = Number(text);
    if (!Number.isSafeInteger(quantity) || quantity < 1) return 0;
    return Math.min(quantity, 99);
  }

  /**
   * Gemini 응답 → 기존 앱의 CoffeeVoiceParser 결과 구조({orders, unresolved}).
   * orders의 각 항목은 {menu, quantity, person, reviewWarning?} 형태다.
   */
  function toParserResult(data, parser) {
    const resolver = parser || (typeof globalThis !== 'undefined' ? globalThis.CoffeeVoiceParser : null);
    const items = data && Array.isArray(data.items) ? data.items : [];
    const issues = data && Array.isArray(data.unresolved) ? data.unresolved : [];
    const orders = [];
    const unresolved = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const menu = menuLabel(item, resolver);
      const rawText = cleanText(item.rawText) || menu;
      if (!menu) {
        unresolved.push({text: rawText || '(메뉴 없음)', reason: '메뉴를 확인하지 못했어요.'});
        continue;
      }
      const quantity = clampQuantity(item.quantity);
      if (!quantity) {
        unresolved.push({text: rawText || menu, reason: '수량을 확인하지 못했어요.'});
        continue;
      }
      const warnings = [];
      const confidence = String(item.confidence || '').toLowerCase();
      if (confidence === 'low') warnings.push('인식 신뢰도가 낮아요. 메뉴와 수량을 확인해 주세요.');
      if (!cleanText(item.temperature) && needsTemperature(menu)) warnings.push('온도(아이스/따뜻한)가 확인되지 않았어요.');
      const order = {menu, quantity, person: cleanText(item.customerName), original: rawText};
      if (warnings.length) order.reviewWarning = warnings.join(' ');
      orders.push(order);
    }
    for (const issue of issues) {
      if (!issue || typeof issue !== 'object') continue;
      const text = cleanText(issue.rawText);
      if (!text) continue;
      unresolved.push({text: text.slice(0, 200), reason: cleanText(issue.reason).slice(0, 120) || '확인이 필요해요.'});
    }
    return {orders, unresolved};
  }

  function describeError(error) {
    if (!error) return '알 수 없는 오류가 났어요.';
    if (error.code === 'timeout') return '분석 응답이 늦어 요청을 취소했어요.';
    if (error.code === 'network') return '분석 서버에 연결하지 못했어요. 네트워크를 확인해 주세요.';
    if (error.status === 413) return error.message || '음성이 너무 길어요. 짧게 나눠 말씀해 주세요.';
    if (error.status >= 500) return '분석 서버가 잠시 응답하지 못했어요.';
    return error.message || '음성 분석에 실패했어요.';
  }

  async function requestVoiceOrder(payload, options) {
    const settings = options || {};
    const fetchImpl = settings.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw makeError('fetch_unavailable', '이 브라우저에서는 서버 분석을 쓸 수 없어요.');
    const url = settings.url || apiUrl(settings.location || (typeof location !== 'undefined' ? location : null));
    const timeoutMs = Number(settings.timeoutMs) > 0 ? Number(settings.timeoutMs) : 45000;
    const Controller = typeof AbortController === 'function' ? AbortController : null;
    const controller = Controller ? new Controller() : null;
    let timer = null;
    if (controller && typeof setTimeout === 'function') {
      timer = setTimeout(function () { try { controller.abort(); } catch (_) {} }, timeoutMs);
    }
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload || {}),
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      if (timer) clearTimeout(timer);
      if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) throw makeError('timeout', '분석 응답이 늦어 요청을 취소했어요.', 504);
      throw makeError('network', '분석 서버에 연결하지 못했어요.', 0);
    }
    if (timer) clearTimeout(timer);
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok || !data || data.ok === false) {
      const message = data && typeof data.message === 'string' && data.message.trim()
        ? data.message.trim()
        : '분석 서버가 응답하지 않았어요. (HTTP ' + (response.status || 0) + ')';
      throw makeError((data && data.error) || 'api_error', message, response.status || 502);
    }
    return data;
  }

  return Object.freeze({
    DEPLOYED_ORIGIN,
    API_PATH,
    RECORDER_TYPES,
    apiUrl,
    pickRecorderMime,
    blobToBase64,
    bytesToBase64,
    menuLabel,
    needsTemperature,
    toParserResult,
    describeError,
    requestVoiceOrder,
  });
});
