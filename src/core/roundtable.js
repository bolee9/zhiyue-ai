'use strict';
/** 书架圆桌会 + 反方律师纯逻辑（可单测） */

const TOPIC_SUGGESTIONS = [
  '普通人如何应对不确定性？',
  '消费是自由还是束缚？',
  '成功主要靠努力还是运气？',
  '技术进步让生活更好了吗？',
  '人应该追求稳定还是冒险？',
];

const COUNTER_PROMPT = [
  '请扮演「反方律师」，对本章观点做批判性审查，用 Markdown 输出四部分：',
  '## 一、核心假设（作者默认成立但未证明的前提）',
  '## 二、逻辑漏洞（推理跳跃、以偏概全、因果倒置等，指出具体论证）',
  '## 三、反例与边界（什么情况下结论不成立，给具体反例）',
  '## 四、公允度评估（哪些批评成立、哪些是苛求，给总体评分与理由）',
  '基于原文论证，不要编造；语气犀利但公允。',
].join('\n');

function buildDebatePrompt(books, topic, round, history) {
  const parts = [
    '请主持一场「书架圆桌会」辩论。辩题：' + topic,
    '每本书派一位代表，只能基于该书的观点发言，并引用或化用书中章节原话支撑（标注章节名）。不要编造书中没有的观点；观点冲突时正面交锋、互相反驳。',
    '本轮是第 ' + round + ' 轮，' + (round === 1 ? '各书先亮明立场' : '针对上一轮对方观点反驳并深化') + '，每本书发言 1 次，每次 80~160 字。',
    '只输出 JSON 数组，不要解释或代码块，格式：[{"bookId":"书id","speaker":"《书名》代表","argument":"发言"}]',
  ];
  for (const b of books) {
    parts.push('--- 书 id=' + b.id + ' 《' + b.title + '》' + (b.author ? ' 作者 ' + b.author : '') +
      '\n节选：\n' + String(b.excerpt || '').slice(0, 4000));
  }
  if (history && history.length) {
    parts.push('上一轮发言：\n' + history.map(h => h.speaker + '：' + h.argument).join('\n'));
  }
  return parts.join('\n');
}

function parseDebate(raw, books) {
  let s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 没有返回可解析的辩论，请重试');
  let arr;
  try { arr = JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('辩论 JSON 解析失败，请重新生成'); }
  const ids = new Set((books || []).map(b => b.id));
  const out = (Array.isArray(arr) ? arr : []).map(item => ({
    bookId: ids.has(item && item.bookId) ? item.bookId : ((books || [])[0] || {}).id || '',
    speaker: String((item && item.speaker) || '代表').trim(),
    argument: String((item && (item.argument || item.text)) || '').trim(),
  })).filter(x => x.argument);
  if (out.length < 2) throw new Error('辩论发言太少，请重新生成');
  return out;
}

const BOOK_COLORS = ['#1F3D33', '#8A683C', '#5B4A8A', '#9C4A2F'];
function bookColor(index) { return BOOK_COLORS[index % BOOK_COLORS.length]; }

module.exports = {
  TOPIC_SUGGESTIONS, COUNTER_PROMPT, buildDebatePrompt, parseDebate, bookColor,
};
