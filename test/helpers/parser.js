'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML_PATH = path.join(__dirname, '..', '..', 'voice-order-standalone.html');

/** voice-order.html 안에 들어 있는 UMD 파서 모듈 소스를 그대로 꺼낸다. */
function extractParserSource(html) {
  const source = html || fs.readFileSync(HTML_PATH, 'utf8');
  const start = source.indexOf('(function (root, factory) {');
  if (start < 0) throw new Error('voice-order.html에서 파서 모듈을 찾지 못했습니다.');
  const end = source.indexOf('});</script>', start);
  if (end < 0) throw new Error('voice-order.html에서 파서 모듈의 끝을 찾지 못했습니다.');
  return source.slice(start, end + 3);
}

let cached = null;
function loadParser() {
  if (cached) return cached;
  const context = vm.createContext({});
  vm.runInContext(extractParserSource(), context, {filename: 'voice-order-parser.js'});
  const api = context.CoffeeVoiceParser;
  if (!api || typeof api.parseTranscript !== 'function') throw new Error('CoffeeVoiceParser를 불러오지 못했습니다.');
  cached = api;
  return api;
}

module.exports = {HTML_PATH, extractParserSource, loadParser};
