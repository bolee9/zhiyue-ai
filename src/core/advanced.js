'use strict';
/**
 * v0.4 高级功能纯逻辑：生词本复习 / AI 提示词与解析（思维导图/小测/摘要/角色配音/
 * 对照翻译）/ 金句卡片与导图 SVG / 睡前渐弱 / 护眼与每日提醒时刻 / 有声书分集计划 /
 * 书源更新配置。全部可 node 单测；AI 调用走用户自填配置（core/ai.js）。
 */

const { normalizeSourceUrl, autoTagSource } = require('./sources');

/* ---------------- 生词本（SM-2 简化复习） ---------------- */
function addVocab(list, entry, now) {
  const word = String(entry.word || '').trim();
  if (!word || [...word].length > 20) return list; // 超20字长句不入库，用划线笔记
  const exists = (list || []).find(v => v.word.toLowerCase() === word.toLowerCase());
  if (exists) {
    return list.map(v => v === exists
      ? { ...v, meaning: entry.meaning || v.meaning, context: entry.context || v.context,
          phonetic: entry.phonetic || v.phonetic || '', usage: entry.usage || v.usage || '',
          bookId: entry.bookId || v.bookId || '', bookTitle: entry.bookTitle || v.bookTitle || '',
          chapter: entry.chapter != null ? entry.chapter : v.chapter,
          paragraph: entry.paragraph != null ? entry.paragraph : v.paragraph }
      : v);
  }
  return [...(list || []), {
    id: 'vocab_' + (now || Date.now()).toString(36) + '_' + word.length,
    word, meaning: entry.meaning || '', context: entry.context || '',
    phonetic: entry.phonetic || '', usage: entry.usage || '',
    bookTitle: entry.bookTitle || '', bookId: entry.bookId || '',
    chapter: entry.chapter != null ? entry.chapter : null,
    paragraph: entry.paragraph != null ? entry.paragraph : null,
    mastered: false, addedAt: now || Date.now(),
    intervalDays: 0, ease: 2.5, reps: 0, dueAt: now || Date.now(),
  }];
}

/** grade: 0 不认识 / 1 模糊 / 2 认识 */
function reviewVocab(item, grade, now) {
  const t = now || Date.now();
  let { intervalDays, ease, reps } = item;
  if (grade === 0) { reps = 0; intervalDays = 0; ease = Math.max(1.3, ease - 0.2); }
  else if (grade === 1) { reps += 1; intervalDays = Math.max(1, Math.round((intervalDays || 1) * 1.2)); }
  else {
    reps += 1;
    intervalDays = reps === 1 ? 1 : reps === 2 ? 3 : Math.round(intervalDays * ease);
    ease = Math.min(2.8, ease + 0.05);
  }
  return { ...item, intervalDays, ease, reps, dueAt: t + intervalDays * 86400000, lastReviewAt: t };
}

function dueVocab(list, now) {
  const t = now || Date.now();
  return (list || []).filter(v => !v.mastered && (v.dueAt || 0) <= t)
    .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
}

/* ---------------- AI 提示词 ---------------- */
function mindmapPrompt(bookTitle, chapterTitle, text) {
  return '请为《' + bookTitle + '》章节「' + chapterTitle + '」生成思维导图大纲。' +
    '只输出 Markdown 层级列表（用 - 和两个空格缩进表示层级），根节点是章节主题，' +
    '最多 4 层、每层不超过 6 个节点，节点文字简短。不要输出其他解释。\n\n原文：\n' + text;
}
function quizPrompt(bookTitle, chapterTitle, text) {
  return '请根据《' + bookTitle + '》章节「' + chapterTitle + '」原文出 3 道阅读理解选择题。' +
    '只输出 JSON 数组，格式：[{"q":"题干","options":["A选项","B选项","C选项","D选项"],' +
    '"answer":0,"explain":"解析"}]，answer 是正确选项下标。不要输出其他文字。\n\n原文：\n' + text;
}
function summaryHeadPrompt(bookTitle, prevTitle, prevText) {
  return '请为《' + bookTitle + '》上一章「' + prevTitle + '」写一段 30 秒能读完的前情提要' +
    '（约 120 字，口语化，适合朗读），只输出提要正文。\n\n上一章原文：\n' + prevText;
}
function roleAnnotatePrompt(text) {
  return '请把下面小说文本按说话人切分标注。只输出 JSON 数组，格式：' +
    '[{"role":"旁白","text":"..."},{"role":"人物名","text":"..."}]。' +
    '旁白统一用「旁白」，对话用人物名字（判断不出用「人物甲/人物乙」）。' +
    '必须覆盖全部原文、顺序不变、不要改写文字。不要输出其他文字。\n\n原文：\n' + text;
}
function translatePrompt(text) {
  return '请把下面文字翻译成简体中文（若原文是中文则译成英文），只输出译文，保留段落：\n\n' + text;
}

/* ---------------- AI 结果解析 ---------------- */
function extractJsonArray(raw) {
  const s = String(raw || '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 返回格式异常：未找到 JSON 数组');
  try { return JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('AI 返回 JSON 解析失败：' + e.message); }
}

function parseQuiz(raw) {
  const arr = extractJsonArray(raw);
  const quiz = arr.filter(q => q && q.q && Array.isArray(q.options) && q.options.length >= 2)
    .map(q => ({
      q: String(q.q), options: q.options.map(String),
      answer: Math.min(Math.max(0, q.answer | 0), q.options.length - 1),
      explain: String(q.explain || ''),
    }));
  if (!quiz.length) throw new Error('AI 未生成有效题目');
  return quiz;
}

function parseRoleSegments(raw) {
  const arr = extractJsonArray(raw);
  const segs = arr.filter(s => s && s.text && String(s.text).trim())
    .map(s => ({ role: String(s.role || '旁白').trim() || '旁白', text: String(s.text) }));
  if (!segs.length) throw new Error('AI 未生成有效角色标注');
  return segs;
}

/** 角色 -> 音色分配：旁白用当前音色，其他角色轮换平台音色 */
function assignRoleVoices(segments, voices, narratorVoice) {
  const roles = [...new Set(segments.map(s => s.role))];
  const others = (voices || []).filter(v => v.id !== narratorVoice);
  const map = {};
  let i = 0;
  for (const r of roles) {
    if (r === '旁白' || !others.length) map[r] = narratorVoice;
    else { map[r] = others[i % others.length].id; i++; }
  }
  return map;
}

/** Markdown 大纲 -> 树 {label, children} */
function parseOutline(raw, rootLabel) {
  const lines = String(raw || '').split('\n')
    .map(l => {
      const m = /^(\s*)[-*+]\s+(.*)$/.exec(l) || /^(\s*)#{1,6}\s+(.*)$/.exec(l);
      if (!m) return null;
      return { depth: Math.floor(m[1].length / 2), label: m[2].replace(/\*\*/g, '').trim() };
    }).filter(x => x && x.label);
  const root = { label: rootLabel || '思维导图', children: [] };
  if (!lines.length) return root;
  const stack = [{ depth: -1, node: root }];
  for (const line of lines) {
    const node = { label: line.label, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].depth >= line.depth) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ depth: line.depth, node });
  }
  return root;
}

function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 思维导图树 -> SVG 字符串（可分享/保存） */
function mindmapSvg(root) {
  const rows = [];
  const walk = (node, depth) => {
    rows.push({ label: node.label, depth });
    (node.children || []).forEach(c => walk(c, depth + 1));
  };
  walk(root, 0);
  const rowH = 34, pad = 24;
  const width = 900, height = pad * 2 + rows.length * rowH;
  const colors = ['#1A3C34', '#2E6B5E', '#8A6D3B', '#6B7F76', '#999'];
  const items = rows.map((r, i) => {
    const x = pad + r.depth * 150;
    const y = pad + i * rowH + 22;
    const line = r.depth > 0
      ? `<line x1="${x - 18}" y1="${y - 6}" x2="${x - 4}" y2="${y - 6}" stroke="#C9BFA5" stroke-width="1.5"/>` : '';
    return line + `<circle cx="${x}" cy="${y - 6}" r="4" fill="${colors[Math.min(r.depth, 4)]}"/>` +
      `<text x="${x + 12}" y="${y}" font-size="${r.depth === 0 ? 22 : 17}" ` +
      `font-weight="${r.depth === 0 ? 'bold' : 'normal'}" fill="#2B2620" ` +
      `font-family="PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(r.label.slice(0, 42))}</text>`;
  }).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#F7F3EA"/>${items}</svg>`;
}

/** 金句卡片 SVG（分享图） */
function quoteCardSvg(quote, bookTitle, author) {
  const text = String(quote || '').trim();
  const lines = [];
  for (let i = 0; i < text.length; i += 16) lines.push(text.slice(i, i + 16));
  const shown = lines.slice(0, 8);
  const height = 420 + shown.length * 44;
  const body = shown.map((l, i) =>
    `<text x="400" y="${210 + i * 44}" font-size="30" fill="#2B2620" text-anchor="middle" ` +
    `font-family="Songti SC, SimSun, serif">${escapeXml(l)}</text>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${height}" viewBox="0 0 800 ${height}">` +
    `<rect width="100%" height="100%" fill="#F7F3EA"/>` +
    `<rect x="36" y="36" width="728" height="${height - 72}" fill="none" stroke="#C9BFA5" stroke-width="2"/>` +
    `<text x="400" y="140" font-size="64" fill="#C49A4C" text-anchor="middle" font-family="serif">“</text>` +
    body +
    `<text x="400" y="${height - 110}" font-size="22" fill="#6B7F76" text-anchor="middle" ` +
    `font-family="PingFang SC, sans-serif">《${escapeXml(bookTitle)}》${author ? ' · ' + escapeXml(author) : ''}</text>` +
    `<text x="400" y="${height - 72}" font-size="17" fill="#A39B8A" text-anchor="middle" ` +
    `font-family="PingFang SC, sans-serif">知阅 AI</text></svg>`;
}

/* ---------------- 睡前模式 / 护眼 / 每日提醒 ---------------- */
/** 睡前渐弱：progress 0..1 -> {volume, speedFactor, dim} */
function sleepFade(progress) {
  const p = Math.min(1, Math.max(0, progress));
  return {
    volume: Math.max(0.05, 1 - p * 0.9),
    speedFactor: Math.max(0.7, 1 - p * 0.3),
    dim: p * 0.65,
  };
}

function eyeCareDue(startedAt, intervalMin, now) {
  if (!intervalMin || intervalMin <= 0) return false;
  return (now - startedAt) >= intervalMin * 60000;
}

/** 下一次每日提醒时间戳（本地时区 HH:MM） */
function nextReminderAt(hour, minute, now) {
  const d = new Date(now || Date.now());
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 0);
  if (target.getTime() <= d.getTime()) target.setDate(target.getDate() + 1);
  return target.getTime();
}

/* ---------------- 整本导出有声书分集计划 ---------------- */
function audiobookPlan(content, maxCharsPerEpisode) {
  const limit = maxCharsPerEpisode || 6000;
  const episodes = [];
  (content.chapters || []).forEach((ch, ci) => {
    let part = [], chars = 0, partNo = 1;
    const flush = () => {
      if (!part.length) return;
      episodes.push({
        chapter: ci, part: partNo++,
        title: ch.title + (partNo > 2 || part.length < ch.paragraphs.length ? '（' + (partNo - 1) + '）' : ''),
        paragraphs: part, chars,
      });
      part = []; chars = 0;
    };
    for (const p of ch.paragraphs) {
      if (chars + p.length > limit && part.length) flush();
      part.push(p); chars += p.length;
    }
    flush();
  });
  // 单集章节去掉多余的（1）后缀
  const byChapter = {};
  episodes.forEach(e => { byChapter[e.chapter] = (byChapter[e.chapter] || 0) + 1; });
  episodes.forEach(e => {
    if (byChapter[e.chapter] === 1) e.title = content.chapters[e.chapter].title;
  });
  return episodes;
}

/* ---------------- 书源自动搜集（合法源配置更新） ---------------- */
const BUILTIN_SOURCE_UPDATES = [
  { id: 'custom-gutenberg-zh', name: 'Gutenberg 中文公版', kind: 'opds',
    url: 'https://www.gutenberg.org/ebooks/search.opds/?query=l.zh' },
  { id: 'custom-gutenberg-all', name: 'Project Gutenberg 全库', kind: 'opds',
    url: 'https://www.gutenberg.org/ebooks.opds/' },
  { id: 'custom-unglue', name: 'Unglue.it 免费书', kind: 'opds',
    url: 'https://unglue.it/api/opds/' },
];
const SOURCE_UPDATE_URL =
  'https://raw.githubusercontent.com/bolee9/zhiyue-ai/main/sources-update.json';

/** 合并更新源：规范化 URL 去重；同源名称/类型变化计更新；其余跳过 */
function mergeSourceUpdates(existing, updates) {
  const list = (existing || []).map(s => ({ ...s }));
  const byKey = new Map(list.map(s => [normalizeSourceUrl(s.url), s]));
  let added = 0, updated = 0, skipped = 0;
  for (const u of updates || []) {
    if (!u || !u.url) { skipped++; continue; }
    const key = normalizeSourceUrl(u.url);
    const found = byKey.get(key) || list.find(s => u.id && s.id === u.id);
    if (found) {
      const name = u.name || found.name;
      const kind = u.kind || found.kind;
      if (name !== found.name || kind !== found.kind) {
        found.name = name; found.kind = kind;
        found.tags = autoTagSource(found);
        updated++;
      } else skipped++;
      continue;
    }
    const item = { id: u.id || ('custom-' + Date.now().toString(36) + added),
      name: u.name || u.url, kind: u.kind || 'opds', url: u.url };
    item.tags = autoTagSource(item);
    list.push(item);
    byKey.set(key, item);
    added++;
  }
  return { sources: list, added, updated, skipped };
}

module.exports = {
  addVocab, reviewVocab, dueVocab,
  mindmapPrompt, quizPrompt, summaryHeadPrompt, roleAnnotatePrompt, translatePrompt,
  extractJsonArray, parseQuiz, parseRoleSegments, assignRoleVoices,
  parseOutline, mindmapSvg, quoteCardSvg, escapeXml,
  sleepFade, eyeCareDue, nextReminderAt, audiobookPlan,
  BUILTIN_SOURCE_UPDATES, SOURCE_UPDATE_URL, mergeSourceUpdates,
};
