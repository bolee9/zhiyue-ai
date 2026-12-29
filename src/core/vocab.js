'use strict';
/**
 * 知阅 AI — 生词本纯逻辑（v0.5.7 重构，可 node 测试）
 * 长句拦截、筛选、闪卡队列、AI 补全解析、CSV/Anki 导出。
 */

const VOCAB_MAX_CHARS = 20;

/** 超 20 字视为长句：不入生词本，提示用划线笔记 */
function isTooLongForVocab(text) {
  return [...String(text || '').trim()].length > VOCAB_MAX_CHARS;
}

function vocabStatus(item, now) {
  if (item && item.mastered) return 'mastered';
  return (item && (item.dueAt || 0) <= (now || Date.now())) ? 'due' : 'learning';
}

/** 搜索 + 状态（all/due/mastered）+ 按书筛选 */
function filterVocab(list, opts) {
  const { query = '', status = 'all', bookTitle = '', now } = opts || {};
  const q = String(query).trim().toLowerCase();
  return (list || []).filter(v => {
    if (status === 'due' && vocabStatus(v, now) !== 'due') return false;
    if (status === 'mastered' && !v.mastered) return false;
    if (bookTitle && v.bookTitle !== bookTitle) return false;
    if (!q) return true;
    return [v.word, v.meaning, v.phonetic, v.usage, v.context, v.bookTitle]
      .some(x => String(x || '').toLowerCase().includes(q));
  });
}

function vocabBooks(list) {
  return [...new Set((list || []).map(v => v.bookTitle).filter(Boolean))];
}

/**
 * 闪卡队列：到期且未掌握、且本轮未出现过（不重复两行/同一词）。
 * seenIds 为本轮已评过的 id 集合。
 */
function flashcardQueue(list, seenIds, now) {
  const seen = new Set(seenIds || []);
  return (list || [])
    .filter(v => !v.mastered && (v.dueAt || 0) <= (now || Date.now()) && !seen.has(v.id))
    .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
}

/** AI 补全提示：音标/拼音 + 释义 + 语境用法，只输出 JSON */
function vocabAiPrompt(item) {
  return '请为生词「' + (item.word || '') + '」补全词条，只输出 JSON 对象，不要其他文字：' +
    '{"phonetic":"英文给音标（/…/），中文给拼音（带声调）",' +
    '"meaning":"简洁释义（词性+义项）",' +
    '"usage":"结合下面语境说明用法，并给一个例句"}' +
    (item.context ? '\n语境原文：' + item.context : '') +
    (item.bookTitle ? '\n出处：《' + item.bookTitle + '》' : '');
}

function parseAiVocab(raw) {
  const s = String(raw || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 返回格式异常：未找到 JSON');
  let obj;
  try { obj = JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('AI 返回 JSON 解析失败：' + e.message); }
  const out = {
    phonetic: String(obj.phonetic || '').trim(),
    meaning: String(obj.meaning || '').trim(),
    usage: String(obj.usage || '').trim(),
  };
  if (!out.meaning && !out.phonetic && !out.usage) {
    throw new Error('AI 未生成有效词条内容');
  }
  return out;
}

const csvCell = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';

/** CSV 导出（带表头，Excel/Numbers 可开） */
function vocabToCsv(list) {
  const head = ['单词', '音标/拼音', '释义', '语境用法', '原文语境', '出处书籍', '状态'];
  const rows = (list || []).map(v => [
    v.word, v.phonetic || '', v.meaning || '', v.usage || '',
    v.context || '', v.bookTitle || '', v.mastered ? '已掌握' : '学习中',
  ].map(csvCell).join(','));
  return [head.map(csvCell).join(','), ...rows].join('\n');
}

const tsvCell = v => String(v == null ? '' : v)
  .replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');

/** Anki 导入 tsv：正面=词+音标，背面=释义+用法+语境，标签=书名 */
function vocabToAnkiTsv(list) {
  return (list || []).map(v => {
    const front = v.word + (v.phonetic ? '<br>' + v.phonetic : '');
    const back = [v.meaning, v.usage, v.context ? '语境：' + v.context : '']
      .filter(Boolean).join('<br>');
    const tag = String(v.bookTitle || '知阅AI').replace(/\s+/g, '_');
    return [tsvCell(front), tsvCell(back), tsvCell(tag)].join('\t');
  }).join('\n');
}

module.exports = {
  VOCAB_MAX_CHARS, isTooLongForVocab, vocabStatus, filterVocab, vocabBooks,
  flashcardQueue, vocabAiPrompt, parseAiVocab, vocabToCsv, vocabToAnkiTsv,
};
