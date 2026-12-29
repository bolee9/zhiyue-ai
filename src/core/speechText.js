'use strict';
/**
 * 朗读文本预处理：数字/日期/时间/单位/缩写等读法规范化（纯逻辑单测）。
 * 云端（buildTtsRequest）与系统语音共用同一规范化，保证两种引擎读法一致。
 * 英文单词原样保留（神经语音可自然读出），仅常见全大写缩写拆字母读。
 */
const DIGITS = '零一二三四五六七八九';

/** 0~9999 四位节读法（万/亿分节用） */
function sectionToChinese(n) {
  const units = ['', '十', '百', '千'];
  const s = String(n);
  let out = '';
  let zeroPending = false;
  for (let i = 0; i < s.length; i++) {
    const d = +s[i];
    const unit = units[s.length - 1 - i];
    if (d === 0) { zeroPending = true; continue; }
    if (zeroPending && out) out += '零';
    zeroPending = false;
    if (!(d === 1 && unit === '十' && out === '')) out += DIGITS[d];
    out += unit;
  }
  return out;
}

function intToChinese(numStr) {
  const raw = String(numStr);
  const n = parseInt(raw, 10);
  if (isNaN(n)) return raw;
  if (n === 0) return '零';
  // 9 位以上多为电话/证件/编号：逐位读，避免读成天文数字
  if (raw.length >= 9) return [...raw].map(c => DIGITS[+c]).join('');
  if (n < 10000) return sectionToChinese(n);
  const yi = Math.floor(n / 100000000);
  const wan = Math.floor((n % 100000000) / 10000);
  const rest = n % 10000;
  let out = '';
  if (yi) out += sectionToChinese(yi) + '亿';
  if (wan) {
    if (yi && wan < 1000) out += '零';
    out += sectionToChinese(wan) + '万';
  }
  if (rest) {
    if ((yi || wan) && rest < 1000) out += '零';
    out += sectionToChinese(rest);
  }
  return out;
}

function numberToChinese(nStr) {
  const [intPart, decPart] = String(nStr).split('.');
  let out = intToChinese(intPart);
  if (decPart) out += '点' + [...decPart].map(c => DIGITS[+c]).join('');
  return out;
}

function digitsOnly(s) { return [...String(s)].map(c => DIGITS[+c]).join(''); }

/** 常见全大写缩写：拆字母读，避免被读成生造单词（可拼读的 NASA/NATO 等不在表内） */
const ABBREVIATIONS = {
  AI: 'A I', API: 'A P I', CEO: 'C E O', CTO: 'C T O', CFO: 'C F O',
  COO: 'C O O', IT: 'I T', HR: 'H R', VIP: 'V I P', URL: 'U R L',
  USB: 'U S B', CPU: 'C P U', GPU: 'G P U', GDP: 'G D P', CPI: 'C P I',
  PPI: 'P P I', PCE: 'P C E', FOMC: 'F O M C', ETF: 'E T F', IPO: 'I P O',
  ID: 'I D', TV: 'T V', PC: 'P C', VR: 'V R', AR: 'A R', MR: 'M R',
  GPS: 'G P S', WiFi: 'Wi Fi', '5G': '五 G', '4G': '四 G',
  OK: 'O K', APP: 'A P P', PDF: 'P D F', MP3: 'M P 三', MP4: 'M P 四',
};

/** 数字后单位读法（仅数字紧跟时转换，英文单词不受影响） */
const UNITS = [
  [/(\d+(?:\.\d+)?)\s*km\/h/gi, '公里每小时'],
  [/(\d+(?:\.\d+)?)\s*km²/gi, '平方公里'],
  [/(\d+(?:\.\d+)?)\s*km/gi, '公里'],
  [/(\d+(?:\.\d+)?)\s*m²/g, '平方米'],
  [/(\d+(?:\.\d+)?)\s*m³/g, '立方米'],
  [/(\d+(?:\.\d+)?)\s*cm/gi, '厘米'],
  [/(\d+(?:\.\d+)?)\s*mm/gi, '毫米'],
  [/(\d+(?:\.\d+)?)\s*m(?![a-zA-Z])/g, '米'],
  [/(\d+(?:\.\d+)?)\s*kg/gi, '公斤'],
  [/(\d+(?:\.\d+)?)\s*mg/gi, '毫克'],
  [/(\d+(?:\.\d+)?)\s*g(?![a-zA-Z])/gi, '克'],
  [/(\d+(?:\.\d+)?)\s*ml/gi, '毫升'],
  [/(\d+(?:\.\d+)?)\s*[lL](?![a-zA-Z])/g, '升'],
  [/(\d+(?:\.\d+)?)\s*℃/g, '摄氏度'],
  [/(\d+(?:\.\d+)?)\s*°C/g, '摄氏度'],
  [/(\d+(?:\.\d+)?)\s*℉/g, '华氏度'],
  [/(\d+(?:\.\d+)?)\s*°F/g, '华氏度'],
  [/(\d+(?:\.\d+)?)\s*°/g, '度'],
];

function normalizeSpeechText(text) {
  let s = String(text || '');
  // 链接/邮箱先处理，避免其中的符号被逐个读出
  s = s.replace(/https?:\/\/\S+/g, '链接')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '邮箱地址');
  // 完整日期 2026-12-28 / 2026/12/28 / 2026.12.28
  s = s.replace(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g,
    (m, y, mo, d) => digitsOnly(y) + '年' + intToChinese(mo) + '月' + intToChinese(d) + '日');
  // 年份区间与年份（逐位读）
  s = s.replace(/(?<!\d)(\d{4})\s*[-~～]\s*(\d{4})\s*年/g,
    (m, a, b) => digitsOnly(a) + '至' + digitsOnly(b) + '年');
  // 数量年：5位以上（10000年=一万年）或数量语境（过了3000年）按数量读；
  // 4位年份（2026年）逐位读。旧正则无左边界，10000年误匹配后4位逐位。
  s = s.replace(/(过了|持续|长达|经历|整整|超过|近|约)\s*(\d+)\s*年/g,
    (m, pre, n) => pre + intToChinese(n) + '年');
  s = s.replace(/(\d{5,})\s*年/g, (m, n) => intToChinese(n) + '年');
  s = s.replace(/(?<!\d)(\d{4})\s*年/g, (m, y) => digitsOnly(y) + '年');
  // 时间 14:30 / 8:05:09（分钟须两位数，避免误伤比分 3:2）
  s = s.replace(/(^|[^\d])([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?!\d)/g,
    (m, pre, h, mi, sec) => pre + intToChinese(h) + '点' +
      (mi === '00' ? '整' : (mi[0] === '0' ? '零' + intToChinese(mi) : intToChinese(mi)) + '分') +
      (sec ? (sec[0] === '0' && sec !== '00' ? '零' : '') + intToChinese(sec) + '秒' : ''));
  s = s.replace(/点整整/g, '点整'); // 原文自带「整」时去重
  // 千分位逗号
  s = s.replace(/\d{1,3}(?:,\d{3})+(?:\.\d+)?/g, m => numberToChinese(m.replace(/,/g, '')));
  // 百分比区间 / 百分比 / 千分比
  s = s.replace(/(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*%/g,
    (m, a, b) => '百分之' + numberToChinese(a) + '至百分之' + numberToChinese(b));
  s = s.replace(/(\d+(?:\.\d+)?)\s*‰/g, (m, n) => '千分之' + numberToChinese(n));
  s = s.replace(/(\d+(?:\.\d+)?)\s*%/g, (m, n) => '百分之' + numberToChinese(n));
  // 分数 1/2 -> 二分之一（完整日期已在上面处理）
  s = s.replace(/(^|[^\d])(\d+)\s*\/\s*(\d+)(?!\d)/g,
    (m, pre, a, b) => pre + intToChinese(b) + '分之' + intToChinese(a));
  // 零下温度 / 负数（区间之前处理行首与标点后的负号）
  s = s.replace(/-\s*(\d+(?:\.\d+)?)\s*(?:℃|°C)/g,
    (m, n) => '零下' + numberToChinese(n) + '摄氏度');
  s = s.replace(/(^|[，。；：、\s（(])-\s*(\d+(?:\.\d+)?)/g,
    (m, pre, n) => pre + '负' + numberToChinese(n));
  // 数值区间 3-5 / 3~5（年份区间已处理；负数已处理）
  s = s.replace(/(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)/g,
    (m, a, b) => numberToChinese(a) + '至' + numberToChinese(b));
  // 货币符号 ¥100 / $100 / €100 / £100
  s = s.replace(/[¥￥]\s*(\d+(?:\.\d+)?)/g, (m, n) => numberToChinese(n) + '元')
    .replace(/\$\s*(\d+(?:\.\d+)?)/g, (m, n) => numberToChinese(n) + '美元')
    .replace(/€\s*(\d+(?:\.\d+)?)/g, (m, n) => numberToChinese(n) + '欧元')
    .replace(/£\s*(\d+(?:\.\d+)?)/g, (m, n) => numberToChinese(n) + '英镑');
  // 单位
  for (const [re, label] of UNITS) {
    s = s.replace(re, (m, n) => numberToChinese(n) + label);
  }
  // 比分/比例 3:2
  s = s.replace(/(^|[^\d])(\d+)\s*:\s*(\d+)(?!\d)/g,
    (m, pre, a, b) => pre + intToChinese(a) + '比' + intToChinese(b));
  // 其余小数与整数（含 12月28日、第3章、100元等中文单位场景）
  s = s.replace(/\d+\.\d+/g, m => numberToChinese(m));
  s = s.replace(/\d+/g, m => intToChinese(m));
  // 英文缩写（全大写词边界；普通英文单词保留原样）
  s = s.replace(/\b[A-Z]{2,5}\b/g, m => ABBREVIATIONS[m] || m);
  s = s.replace(/\bWiFi\b/g, ABBREVIATIONS.WiFi);
  // 符号
  s = s.replace(/&/g, '和').replace(/\+/g, '加').replace(/=/g, '等于')
    .replace(/@/g, '艾特').replace(/#/g, '井号').replace(/\*/g, '')
    .replace(/×/g, '乘').replace(/÷/g, '除以')
    .replace(/≤/g, '小于等于').replace(/≥/g, '大于等于')
    .replace(/≠/g, '不等于').replace(/≈/g, '约等于')
    .replace(/~/g, '至').replace(/_/g, ' ').replace(/\|/g, '，')
    .replace(/\s+/g, ' ');
  return s.trim();
}

module.exports = { normalizeSpeechText, intToChinese, numberToChinese, ABBREVIATIONS };
