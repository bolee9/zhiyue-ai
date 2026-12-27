'use strict';
/** 朗读文本预处理：数字/符号读法规范化（纯逻辑单测） */
const DIGITS = '零一二三四五六七八九';
function intToChinese(numStr) {
  const n = parseInt(numStr, 10);
  if (isNaN(n)) return numStr;
  if (n === 0) return '零';
  if (numStr.length >= 5) return [...numStr].map(c => DIGITS[+c]).join(''); // 年份/长号逐位读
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
    if (!(d === 1 && unit === '十' && i === 0)) out += DIGITS[d];
    out += unit;
  }
  return out;
}

function normalizeSpeechText(text) {
  let s = String(text || '');
  s = s.replace(/(\d+(?:\.\d+)?)\s*%/g, (m, n) => '百分之' + numberToChinese(n));
  s = s.replace(/(\d{4})\s*年/g, (m, y) => [...y].map(c => DIGITS[+c]).join('') + '年');
  s = s.replace(/\d+\.\d+/g, m => numberToChinese(m));
  s = s.replace(/\d+/g, m => intToChinese(m));
  s = s.replace(/&/g, '和').replace(/\+/g, '加').replace(/=/g, '等于')
    .replace(/@/g, '艾特').replace(/#/g, '井号').replace(/\*/g, '')
    .replace(/~/g, '至').replace(/_/g, ' ').replace(/\|/g, '，')
    .replace(/https?:\/\/\S+/g, '链接').replace(/\s+/g, ' ');
  return s.trim();
}

function numberToChinese(nStr) {
  const [intPart, decPart] = String(nStr).split('.');
  let out = intToChinese(intPart);
  if (decPart) out += '点' + [...decPart].map(c => DIGITS[+c]).join('');
  return out;
}

module.exports = { normalizeSpeechText, intToChinese, numberToChinese };
