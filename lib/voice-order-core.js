'use strict';

/**
 * 커피모아 음성 주문 — Gemini 요청/응답 코어.
 * Vercel Serverless Function(api/voice-order.js)과 단위 테스트가 함께 사용한다.
 */

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-3.5-flash';
// Vercel 요청 본문 한도(4.5MB)보다 여유 있게 잡은 오디오 base64 길이 상한(약 2.7MB 오디오).
const MAX_AUDIO_BASE64 = 3600000;
const MAX_TEXT_LENGTH = 2000;
const MAX_ITEMS = 40;
const MAX_UNRESOLVED = 20;

const SYSTEM_PROMPT = [
  '너는 한국 카페 "커피모아"의 음성 주문 정리 도우미다.',
  '사용자가 말한 오디오(또는 이미 옮겨 적은 텍스트)에서 음료 주문을 "주문 단위"로 나누어 JSON으로만 답한다.',
  '',
  '[전사]',
  '- transcript에는 들린 말을 한국어로 그대로 적는다. 들리지 않은 말은 지어내지 않는다.',
  '- 숫자는 알아듣기 쉽게 아라비아 숫자로 적어도 된다. 예: "두 잔" → "2잔"',
  '',
  '[주문 분리] — 가장 중요하다',
  '- 한 번에 여러 메뉴를 쉼표·조사·띄어쓰기 없이 붙여 말해도 각각 별도 주문으로 나눈다.',
  '  "아아두잔뜨아하나" → 아이스 아메리카노 2잔 + 따뜻한 아메리카노 1잔',
  '  "민지님아아한잔수현님카페라떼두잔" → 민지: 아이스 아메리카노 1잔, 수현: 라떼 2잔',
  '  "아메리카노 두 잔이랑 카페라떼 한 잔이요" → 아메리카노 2잔 + 라떼 1잔',
  '- 수량 표현(한 잔, 두 잔, 2잔, 하나, 둘, 세 개 …) 뒤에 곧바로 다른 메뉴 이름이 이어지면 그 지점에서 새 주문으로 나눈다.',
  '- 메뉴 이름 안에 수량처럼 들리는 글자가 있어도(예: "아이스티") 수량으로 오해하지 않는다.',
  '- 같은 메뉴를 두 번 말하고 각각 수량이 있으면 별도 주문으로 만든다.',
  '',
  '[브랜드] — 커피모아는 여러 카페를 한 주문표에 모은다',
  '- 발화에 카페 브랜드가 나오면 그 주문의 brandName에 브랜드 이름만 적는다.',
  '  "스타벅스 아아 두 잔, 메가커피 딸바 하나, 민지님 컴포즈 라떼 한 잔" → 스타벅스 / 메가MGC커피 / 컴포즈커피 세 주문',
  '- 알아보는 브랜드: 스타벅스(스벅·별다방), 메가MGC커피(메가·메가커피·MGC), 컴포즈커피(컴포즈), 할리스, 이디야, 투썸플레이스(투썸), 빽다방(백다방), 더벤티(벤티), 매머드커피(매머드), 커피빈, 폴바셋, 파스쿠찌, 엔제리너스, 탐앤탐스, 바나프레소.',
  '- 브랜드가 나오면 menuName에는 브랜드를 빼고 메뉴만 적는다. ("컴포즈 라떼" → menuName "라떼", brandName "컴포즈커피")',
  '- 브랜드를 말하지 않은 주문은 brandName을 빈 문자열로 둔다. 앞 주문의 브랜드를 다음 주문에 물려주지 않는다.',
  '- 목록에 없는 브랜드를 말하면 들린 그대로 brandName에 적고 confidence를 "low"로 둔다.' + '\n' +
  '- 목록에 없는 브랜드라도 메뉴를 알아들었으면 items에 넣는다. 브랜드 이름 때문에 주문을 버리지 않는다.',
  '',
  '[메뉴 이름]',
  '- 브랜드 이름은 menuName에 넣지 않는다. 메뉴 이름만 적는다.',
  '- menuName에는 실제 메뉴 이름을 적고, 온도는 temperature에 따로 적는다.',
  '- 자주 쓰는 줄임말은 반드시 아래처럼 풀어 쓴다.',
  '  아아 → 아메리카노(아이스) / 뜨아·따아 → 아메리카노(따뜻한) / 아라 → 라떼(아이스) / 뜨라·따라 → 라떼(따뜻한)',
  '  아바라 → 바닐라 라떼(아이스) / 뜨바라 → 바닐라 라떼(따뜻한) / 딸바 → 딸기 바나나 / 아샷추 → 아이스티 샷 추가',
  '  자몽허니 → 자몽허니블랙티 / 아메 → 아메리카노 / 카페라떼 → 라떼 / 카페모카·카푸치노·콜드브루·녹차·유자차·레몬차는 그대로',
  '- 모르는 줄임말은 들린 그대로 적고 confidence를 "low"로 둔다.' + '\n' +
  '  메뉴판에 없는 메뉴(예: 딸기에이드, 자몽에이드)도 들린 그대로 적는다.' + '\n' +
  '  브랜드 이름이 메뉴에 섞여 들리면 브랜드는 brandName으로 떼고 메뉴 이름만 남긴다. ("맨랩커피 딸기에이드" → brandName "맨랩커피", menuName "딸기에이드")',
  '',
  '[temperature]',
  '- "아이스/차가운/시원한/얼음/아이스로" → "아이스", "따뜻한/뜨거운/핫/따뜻하게" → "따뜻한".',
  '- 아이스티·콜드브루처럼 온도가 정해진 메뉴는 temperature를 ""로 두고 menuName에 그대로 적는다.',
  '- 온도를 말하지 않았으면 ""로 두고 임의로 정하지 않는다.',
  '',
  '[customerName]',
  '- "민지님", "민지 씨", "민지:"처럼 이름과 호칭이 함께 온 경우에만 이름만 적는다(민지).',
  '- 이름이 없으면 ""로 둔다. 앞 주문의 이름을 다음 주문에 물려주지 않는다.',
  '- "저", "나", "제", "우리"는 이름이 아니다.',
  '',
  '[수량]',
  '- 말하지 않았으면 1로 둔다. "한 잔"→1, "두 잔"→2, "세 잔"→3.',
  '',
  '[확실하지 않을 때]',
  '- 메뉴를 알아듣지 못했거나 수량·온도가 서로 어긋나면 items에 넣지 말고 unresolved에 rawText와 reason을 적는다.',
  '- 인사, 잡담, 주문과 무관한 말은 items에 넣지 않는다.',
  '',
  '[출력]',
  '- JSON만 출력한다. 빈 문자열은 ""로 쓰고 null·undefined를 쓰지 않는다.',
].join('\n');

const ORDER_SCHEMA = {
  type: 'object',
  properties: {
    transcript: {type: 'string', description: '들린 말을 한국어로 옮긴 전체 전사'},
    items: {
      type: 'array',
      description: '분리된 주문 목록',
      items: {
        type: 'object',
        properties: {
          customerName: {type: 'string', description: '이름만. 없으면 빈 문자열'},
          brandName: {type: 'string', description: '말한 카페 브랜드 이름. 없으면 빈 문자열'},
          menuName: {type: 'string', description: '온도를 뺀 실제 메뉴 이름'},
          temperature: {type: 'string', enum: ['아이스', '따뜻한', '']},
          quantity: {type: 'integer', minimum: 1, maximum: 99},
          rawText: {type: 'string', description: '이 주문에 해당하는 전사 구간'},
          confidence: {type: 'string', enum: ['high', 'medium', 'low']},
        },
        required: ['customerName', 'brandName', 'menuName', 'temperature', 'quantity', 'rawText', 'confidence'],
      },
    },
    unresolved: {
      type: 'array',
      description: '확인이 필요한 구간',
      items: {
        type: 'object',
        properties: {
          rawText: {type: 'string'},
          reason: {type: 'string'},
        },
        required: ['rawText', 'reason'],
      },
    },
  },
  required: ['transcript', 'items'],
};

// 한국 카페에서 자주 쓰는 줄임말을 실제 메뉴로 편다. [메뉴, 끼워 넣을 온도]
const MENU_ALIASES = {
  '아아': ['아메리카노', '아이스'],
  '아라': ['라떼', '아이스'],
  '뜨아': ['아메리카노', '따뜻한'],
  '따아': ['아메리카노', '따뜻한'],
  '뜨라': ['라떼', '따뜻한'],
  '따라': ['라떼', '따뜻한'],
  '아바라': ['바닐라 라떼', '아이스'],
  '뜨바라': ['바닐라 라떼', '따뜻한'],
  '아바라떼': ['바닐라 라떼', '아이스'],
  '딸바': ['딸기 바나나', ''],
  '딸바주스': ['딸기 바나나', ''],
  '아샷추': ['아이스티 샷 추가', ''],
  '자몽허니': ['자몽허니블랙티', ''],
  '아메': ['아메리카노', ''],
  '카페라떼': ['라떼', ''],
};

// 커피모아가 주문표에서 쓰는 브랜드 목록(서버 Code.gs의 BRAND_IDS_와 같다).
const BRANDS = [
  {id: 'starbucks', name: '스타벅스', aliases: ['스벅', '별다방', '스타벅스코리아', 'starbucks']},
  {id: 'mega', name: '메가MGC커피', aliases: ['메가', '메가커피', '메가mgc', '메가엠지씨', '메가엠지씨커피', 'mgc', 'mgc커피']},
  {id: 'compose', name: '컴포즈커피', aliases: ['컴포즈', 'compose']},
  {id: 'hollys', name: '할리스', aliases: ['할리스커피', 'hollys']},
  {id: 'ediya', name: '이디야', aliases: ['이디야커피', 'ediya']},
  {id: 'twosome', name: '투썸플레이스', aliases: ['투썸', 'twosome']},
  {id: 'paik', name: '빽다방', aliases: ['백다방', '빽커피', 'paik']},
  {id: 'theventi', name: '더벤티', aliases: ['벤티', '더벤티커피', 'theventi']},
  {id: 'mammoth', name: '매머드커피', aliases: ['매머드', 'mammoth']},
  {id: 'coffeebean', name: '커피빈', aliases: ['coffeebean']},
  {id: 'paulbassett', name: '폴바셋', aliases: ['paulbassett']},
  {id: 'pascucci', name: '파스쿠찌', aliases: ['pascucci']},
  {id: 'angelinus', name: '엔제리너스', aliases: ['angelinus']},
  {id: 'tomntoms', name: '탐앤탐스', aliases: ['탐앤', 'tomntoms']},
  {id: 'banapresso', name: '바나프레소', aliases: ['banapresso']},
];

const TEMPERATURES = {
  '아이스': '아이스',
  '아이스로': '아이스',
  '차가운': '아이스',
  '시원한': '아이스',
  'ice': '아이스',
  'iced': '아이스',
  'cold': '아이스',
  '따뜻한': '따뜻한',
  '따뜻하게': '따뜻한',
  '따뜻': '따뜻한',
  '뜨거운': '따뜻한',
  '핫': '따뜻한',
  'hot': '따뜻한',
  'warm': '따뜻한',
};

const EMPTY_WORDS = /^(?:null|undefined|none|n\/a|na|-|없음|미지정|빈값)$/i;

function makeError(code, message, status, extra) {
  const error = new Error(message);
  error.code = code;
  error.status = status || 500;
  if (extra && typeof extra === 'object') Object.assign(error, extra);
  return error;
}

function cleanString(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return '';
  let text = value.replace(/\u0000/g, '').trim();
  // 모델이 간혹 '":null"' 처럼 따옴표·콜론을 붙여 빈 값을 흉내 내는 경우를 걷어낸다.
  text = text.replace(/^[:：\s"']+/, '').replace(/["'\s]+$/, '').trim();
  if (!text || EMPTY_WORDS.test(text)) return '';
  return text;
}

function normalizeTemperature(value) {
  const text = cleanString(value).toLowerCase().replace(/\s+/g, '');
  if (!text) return '';
  return TEMPERATURES[text] || '';
}

function normalizeQuantity(value) {
  const text = cleanString(value).replace(/[^0-9]/g, '');
  if (!text) return 1;
  const quantity = Number(text);
  if (!Number.isFinite(quantity) || quantity < 1) return 1;
  return Math.min(Math.round(quantity), 99);
}

function normalizeName(value) {
  let name = cleanString(value).replace(/["']/g, '');
  if (!name) return '';
  if (/^(?:저|제|나|우리|저희|본인|손님)$/.test(name)) return '';
  name = name.replace(/\s*(?:님|씨|사장님)\s*$/,'').replace(/[:：]\s*$/,'').trim();
  if (name.length > 12) name = name.slice(0, 12);
  return name;
}

const TEMP_PREFIX = /^(아이스|따뜻한|따뜻하게|뜨거운|핫)(.+)$/;
// 커피모아 15개 브랜드 목록에 없는 카페는 `custom:브랜드명`으로 주문표에 그대로 묶는다.
const CUSTOM_BRAND_PREFIX = 'custom:';

function compactBrand(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s()\[\]{}·.,\-_/]/g, '');
}

/**
 * 발화에서 들은 카페 브랜드를 커피모아 브랜드 id로 맞춘다.
 * 목록에 없는 브랜드는 `custom:이름` id와 들린 이름을 그대로 돌려준다(주문표에서 브랜드별로 묶기 위해).
 */
function normalizeBrand(value) {
  const text = cleanString(value).replace(/\s+/g, ' ');
  if (!text) return {id: '', name: ''};
  const key = compactBrand(text);
  if (!key) return {id: '', name: ''};
  for (const brand of BRANDS) {
    if (key === compactBrand(brand.id) || key === compactBrand(brand.name)) return {id: brand.id, name: brand.name};
    for (const alias of brand.aliases) {
      if (key === compactBrand(alias)) return {id: brand.id, name: brand.name};
    }
  }
  for (const brand of BRANDS) {
    const tokens = [brand.name].concat(brand.aliases);
    for (const token of tokens) {
      const alias = compactBrand(token);
      if (alias.length >= 2 && key.indexOf(alias) === 0) return {id: brand.id, name: brand.name};
    }
  }
  const name = text.replace(/\s+/g, ' ').slice(0, 30);
  if (!name) return {id: '', name: ''};
  return {id: CUSTOM_BRAND_PREFIX + name, name};
}

function isCustomBrandId(value) {
  return typeof value === 'string' && value.indexOf(CUSTOM_BRAND_PREFIX) === 0 && value.length > CUSTOM_BRAND_PREFIX.length;
}

function customBrandName(value) {
  return isCustomBrandId(value) ? value.slice(CUSTOM_BRAND_PREFIX.length) : '';
}

/** "컴포즈 라떼" 처럼 메뉴 이름 앞에 붙은 브랜드 이름만 떼어 낸다. */
function stripBrandFromMenu(rawName, brand) {
  let name = cleanString(rawName);
  if (!name || !brand || !brand.name) return name;
  const tokens = [brand.name].concat((BRANDS.find(b => b.id === brand.id) || {aliases: []}).aliases, brand.name);
  for (const token of tokens) {
    const text = String(token || '').trim();
    if (!text) continue;
    const head = name.slice(0, text.length);
    if (compactBrand(head) === compactBrand(text) && /\s/.test(name.charAt(text.length))) {
      name = name.slice(text.length).trim();
      break;
    }
  }
  return name;
}

/**
 * 모델이 준 메뉴 이름과 온도를 앱이 쓰는 형태로 정리한다.
 * 예: {menuName:'아이스 아메리카노'} → {name:'아메리카노', temperature:'아이스'}
 */
function splitMenu(rawName, rawTemperature) {
  let name = cleanString(rawName);
  if (!name) return null;
  let temperature = normalizeTemperature(rawTemperature);
  const applyAlias = () => {
    const key = name.replace(/\s+/g, '');
    const alias = MENU_ALIASES[key];
    if (!alias) return false;
    name = alias[0];
    if (!temperature && alias[1]) temperature = alias[1];
    return true;
  };
  applyAlias();
  const compact = name.replace(/\s+/g, '');
  const prefixed = compact.match(TEMP_PREFIX);
  if (prefixed) {
    const rest = prefixed[2];
    const implied = prefixed[1] === '아이스' ? '아이스' : '따뜻한';
    if (/^(?:티|티샷추가|크림)$/.test(rest)) {
      // '아이스티'처럼 온도가 이름에 붙어 있는 메뉴는 이름 그대로 둔다.
      name = compact;
      temperature = '';
    } else if (TEMP_PREFIX.test(rest)) {
      // '아이스 아이스티'처럼 온도가 겹치면 이름 쪽을 살린다.
      name = rest;
      temperature = '';
    } else {
      name = rest;
      if (!temperature) temperature = implied;
      applyAlias();
    }
  }
  name = name.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  if (temperature === '따뜻한' && name.replace(/\s+/g, '') === '콜드브루') {
    return {name, temperature, conflict: '콜드브루는 아이스 메뉴예요. 온도를 확인해 주세요.'};
  }
  return {name, temperature};
}

function normalizeConfidence(value) {
  const text = cleanString(value).toLowerCase();
  return text === 'high' || text === 'medium' || text === 'low' ? text : 'medium';
}

/** Gemini가 돌려준 JSON(파싱된 객체)을 앱이 믿고 쓸 수 있는 형태로 정리한다. */
function normalizeResult(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const transcript = cleanString(source.transcript).slice(0, 4000);
  const items = [];
  const unresolved = [];
  const rawItems = Array.isArray(source.items) ? source.items.slice(0, MAX_ITEMS) : [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const rawText = cleanString(raw.rawText).slice(0, 300) || transcript.slice(0, 300);
    const brand = normalizeBrand(raw.brandName !== undefined ? raw.brandName : raw.brand);
    const menuInput = stripBrandFromMenu(raw.menuName, brand);
    const split = splitMenu(menuInput, raw.temperature);
    if (!split) {
      unresolved.push({rawText: rawText || '(메뉴 없음)', reason: '메뉴를 확인하지 못했어요.'});
      continue;
    }
    if (split.conflict) {
      unresolved.push({rawText: rawText || split.name, reason: split.conflict});
      continue;
    }
    items.push({
      customerName: normalizeName(raw.customerName),
      brandId: brand.id,
      brandName: brand.name,
      menuName: split.name,
      temperature: split.temperature,
      quantity: normalizeQuantity(raw.quantity),
      rawText: rawText || split.name,
      confidence: normalizeConfidence(raw.confidence),
    });
  }
  const rawUnresolved = Array.isArray(source.unresolved) ? source.unresolved.slice(0, MAX_UNRESOLVED) : [];
  for (const entry of rawUnresolved) {
    if (!entry || typeof entry !== 'object') continue;
    const rawText = cleanString(entry.rawText);
    if (!rawText) continue;
    unresolved.push({
      rawText: rawText.slice(0, 300),
      reason: cleanString(entry.reason).slice(0, 160) || '확인이 필요해요.',
    });
  }
  return {transcript, items, unresolved: unresolved.slice(0, MAX_UNRESOLVED + MAX_ITEMS)};
}

function buildRequestBody({text, audioBase64, mimeType}) {
  const parts = [];
  if (audioBase64) {
    parts.push({text: '아래 오디오는 한국 카페에서 주문을 말한 녹음입니다. 전사하고 주문 단위로 나눠 주세요.'});
    parts.push({
      inlineData: {
        mimeType: String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase(),
        data: audioBase64,
      },
    });
  } else {
    parts.push({
      text: '아래는 카페 주문을 옮겨 적은 텍스트입니다. 주문 단위로 나눠 주세요.\n"""' + String(text || '') + '"""',
    });
  }
  return {
    systemInstruction: {parts: [{text: SYSTEM_PROMPT}]},
    contents: [{role: 'user', parts}],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseJsonSchema: ORDER_SCHEMA,
    },
  };
}

/** responseJsonSchema를 모르는 API 버전을 위한 OpenAPI 스타일 스키마 변환. */
function toOpenApiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toOpenApiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') out.type = value.toUpperCase();
    else if (key === 'properties') {
      out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toOpenApiSchema(v)]));
    } else if (key === 'items') out.items = toOpenApiSchema(value);
    else if (key === 'enum') out.enum = value.map(String);
    else out[key] = value;
  }
  return out;
}

function extractCandidateText(payload) {
  const parts = payload && payload.candidates && payload.candidates[0] && payload.candidates[0].content
    && payload.candidates[0].content.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('').trim();
}

function parseModelJson(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) throw makeError('empty_response', 'Gemini가 빈 응답을 보냈습니다.', 502);
  const attempts = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) attempts.push(fenced[1].trim());
  const brace = raw.match(/\{[\s\S]*\}/);
  if (brace) attempts.push(brace[0]);
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) { /* 다음 후보 시도 */ }
  }
  throw makeError('bad_json', 'Gemini 응답을 JSON으로 읽지 못했습니다.', 502);
}

async function readJsonResponse(response) {
  try {
    if (typeof response.json === 'function') return await response.json();
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return {};
  }
}

function upstreamMessage(payload) {
  const message = payload && payload.error && typeof payload.error.message === 'string' ? payload.error.message : '';
  return message.replace(/\s+/g, ' ').slice(0, 240);
}

/**
 * Gemini generateContent 호출. fetch를 주입할 수 있어 테스트에서 네트워크 없이 검증한다.
 */
async function callGemini(options, deps) {
  const settings = options || {};
  const helpers = deps || {};
  const apiKey = typeof settings.apiKey === 'string' ? settings.apiKey.trim() : '';
  if (!apiKey) throw makeError('missing_api_key', 'GEMINI_API_KEY 환경변수가 설정되지 않았습니다.', 500);
  const fetchImpl = helpers.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw makeError('fetch_unavailable', 'fetch를 사용할 수 없습니다.', 500);
  const model = String(settings.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const text = typeof settings.text === 'string' ? settings.text : '';
  const audioBase64 = typeof settings.audioBase64 === 'string' ? settings.audioBase64.replace(/\s+/g, '') : '';
  if (!text.trim() && !audioBase64) throw makeError('empty_request', '분석할 음성이나 텍스트가 없습니다.', 400);
  const url = GEMINI_ENDPOINT + '/' + encodeURIComponent(model) + ':generateContent';
  const send = async (body) => {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw makeError('network', 'Gemini에 연결하지 못했습니다. 네트워크를 확인해 주세요.', 502);
    }
    return {response, payload: await readJsonResponse(response)};
  };

  let {response, payload} = await send(buildRequestBody({text, audioBase64, mimeType: settings.mimeType}));
  if (!response.ok && response.status === 400) {
    const message = upstreamMessage(payload);
    if (/responseJsonSchema|response_json_schema/i.test(message)) {
      const fallbackBody = buildRequestBody({text, audioBase64, mimeType: settings.mimeType});
      fallbackBody.generationConfig.responseSchema = toOpenApiSchema(ORDER_SCHEMA);
      delete fallbackBody.generationConfig.responseJsonSchema;
      ({response, payload} = await send(fallbackBody));
    }
  }
  if (!response.ok) {
    const detail = upstreamMessage(payload);
    throw makeError('gemini_error',
      'Gemini 요청이 실패했습니다' + (detail ? ': ' + detail : ' (HTTP ' + response.status + ').'),
      502,
      {upstreamStatus: response.status});
  }
  const candidateText = extractCandidateText(payload);
  const parsed = parseModelJson(candidateText);
  const normalized = normalizeResult(parsed);
  const usageMetadata = (payload && payload.usageMetadata) || {};
  return Object.assign({model}, normalized, {
    finishReason: (payload.candidates && payload.candidates[0] && payload.candidates[0].finishReason) || null,
    usage: {
      input: Number(usageMetadata.promptTokenCount) || 0,
      output: Number(usageMetadata.candidatesTokenCount) || 0,
    },
  });
}

module.exports = {
  GEMINI_ENDPOINT,
  DEFAULT_MODEL,
  MAX_AUDIO_BASE64,
  MAX_TEXT_LENGTH,
  SYSTEM_PROMPT,
  ORDER_SCHEMA,
  MENU_ALIASES,
  BRANDS,
  CUSTOM_BRAND_PREFIX,
  isCustomBrandId,
  customBrandName,
  makeError,
  cleanString,
  compactBrand,
  normalizeBrand,
  stripBrandFromMenu,
  normalizeTemperature,
  normalizeQuantity,
  normalizeName,
  splitMenu,
  normalizeResult,
  buildRequestBody,
  toOpenApiSchema,
  extractCandidateText,
  parseModelJson,
  callGemini,
};
