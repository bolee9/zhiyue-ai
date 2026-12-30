'use strict';
/**
 * 知阅 AI v0.6.8 — 阅读页纯逻辑（可 node 测试，不依赖 RN）
 * 前情回顾提示/费用口径、在读预计剩余、今日目标/连续日历、
 * 每日回顾种子随机、生词到期、阅读队列/下一本推荐、历史分组/墓碑。
 */
const { progressRatio, bookStatus, lastReadTime } = require('./library');
const { dayKey, summarize } = require('./stats');

/* ---------------- 稳定种子随机（同一天同一结果） ---------------- */
function hashSeed(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
/** mulberry32：同种子同序列 */
function seededRandom(seedStr) {
  let a = hashSeed(seedStr);
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 按种子从列表稳定取 count 个不重复元素（不改原数组） */
function seededPick(list, seedStr, count) {
  const arr = [...(list || [])];
  const rnd = seededRandom(seedStr);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.max(0, count == null ? 1 : count));
}

/* ---------------- 阅读速度与预计剩余 ---------------- */
const DEFAULT_CPM = 400; // 无实测数据时的中文阅读速度假设（字/分钟），界面须标注「按约400字/分估算」
/**
 * 由 stats 实测推导阅读速度：累计阅读秒数 vs 各书已读字数（chars×进度）。
 * 数据太少（<10 分钟或已读<5000字）回落默认值并标 source:'default'，不假装实测。
 */
function readingSpeed(stats, books) {
  const readDays = (stats && stats.readDays) || {};
  let readSec = Object.values(readDays).reduce((a, b) => a + (Number(b) || 0), 0);
  if (!readSec) { // 旧数据未拆分：days 里含听书，只能作上限参考，仍可用但标注
    readSec = Object.values((stats && stats.days) || {})
      .reduce((a, b) => a + (Number(b) || 0), 0);
  }
  let readChars = 0;
  for (const b of books || []) {
    if (b && b.chars > 0) readChars += b.chars * progressRatio(b);
  }
  if (readSec >= 600 && readChars >= 5000) {
    const cpm = Math.round(readChars / (readSec / 60));
    if (cpm >= 80 && cpm <= 2000) return { cpm, source: 'measured', readSec, readChars: Math.round(readChars) };
  }
  return { cpm: DEFAULT_CPM, source: 'default', readSec, readChars: Math.round(readChars) };
}

function formatRemaining(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m <= 0) return '已读完';
  if (m < 60) return '约剩 ' + m + ' 分钟';
  const h = Math.floor(m / 60);
  return '约剩 ' + h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}

/** 单本预计剩余：有字数按速度算；无字数退化为剩余章节，不编造时长 */
function estimateRemaining(book, speed) {
  const ratio = progressRatio(book);
  const cpm = (speed && speed.cpm) || DEFAULT_CPM;
  if (book && book.chars > 0) {
    const remainingChars = Math.max(0, Math.round(book.chars * (1 - ratio)));
    const minutes = remainingChars / cpm;
    return {
      ratio, remainingChars, minutes,
      text: ratio >= 0.995 ? '已读完' : formatRemaining(minutes),
      basis: speed && speed.source === 'measured'
        ? '按你的阅读速度约 ' + cpm + ' 字/分估算'
        : '按约 ' + cpm + ' 字/分估算（读得越多越准）',
    };
  }
  const totalCh = (book && book.chapters) || 0;
  const curCh = (book && book.progress && book.progress.chapter) || 0;
  const leftCh = Math.max(0, totalCh - curCh - (ratio > 0 ? 1 : 0));
  return {
    ratio, remainingChars: null, minutes: null,
    text: ratio >= 0.995 ? '已读完' : (totalCh ? '还剩约 ' + leftCh + ' 章' : ''),
    basis: '本书无字数数据，按章节估算',
  };
}

/** 在读多本（阅读中状态，最近读的在前，上限 8） */
function inReadingBooks(books, limit) {
  return (books || [])
    .filter(b => b && !b.syncedOnly && bookStatus(b) === 'reading')
    .sort((a, b) => lastReadTime(b) - lastReadTime(a))
    .slice(0, limit || 8);
}

/* ---------------- 今日目标 + 连续天数小日历 ---------------- */
function goalProgress(todaySec, goalMin) {
  const goal = Math.max(1, Number(goalMin) || 30);
  const doneMin = Math.floor((Number(todaySec) || 0) / 60);
  const ratio = Math.min(1, (Number(todaySec) || 0) / (goal * 60));
  return {
    goalMin: goal, doneMin, ratio,
    leftMin: Math.max(0, goal - doneMin),
    reached: ratio >= 1,
    text: ratio >= 1 ? '今日目标已达成'
      : '今日已读 ' + doneMin + ' / ' + goal + ' 分钟，还差 ' + Math.max(0, goal - doneMin) + ' 分钟',
  };
}

/** 近 N 天小日历格（默认 14 天，含今天）：[{key,day,seconds,active,isToday}] + 连续天数 */
function streakCalendar(stats, now, days) {
  const n = now ? new Date(now) : new Date();
  const count = Math.max(7, Math.min(31, days || 14));
  const dayMap = (stats && stats.days) || {};
  const cells = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() - i);
    const k = dayKey(d);
    cells.push({
      key: k, day: d.getDate(), weekday: d.getDay(),
      seconds: dayMap[k] || 0, active: (dayMap[k] || 0) > 0, isToday: i === 0,
    });
  }
  return { cells, streak: summarize(stats, n).streak };
}

/* ---------------- 每日回顾：随机划线 + 生词 + 到期提醒 ---------------- */
/** 汇总全部划线（books[].notes 中 kind=highlight 或有 excerpt 者） */
function collectHighlights(books) {
  const out = [];
  for (const b of books || []) {
    for (const note of (b && b.notes) || []) {
      const excerpt = String((note && (note.excerpt || note.text)) || '').trim();
      if (!excerpt) continue;
      out.push({
        bookId: b.id, bookTitle: b.title, noteId: note.id || '',
        chapter: note.chapter || 0, paragraph: note.paragraph || 0,
        excerpt, at: note.at || 0,
      });
    }
  }
  return out;
}

function dueVocabList(vocab, now) {
  const t = now || Date.now();
  return (vocab || [])
    .filter(v => v && !v.mastered && (v.dueAt || 0) <= t)
    .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
}

/**
 * 每日回顾：以日期为种子稳定随机——同一天打开多次是同一条划线/同一个生词，
 * 次日自动换。生词优先从未掌握中抽；到期数单独提醒。
 */
function dailyReview({ books, vocab, date, now } = {}) {
  const key = typeof date === 'string' ? date : dayKey(date || now || Date.now());
  const highlights = collectHighlights(books);
  const highlight = seededPick(highlights, 'hl:' + key, 1)[0] || null;
  const pool = (vocab || []).filter(v => v && !v.mastered);
  const vocabItem = seededPick(pool.length ? pool : (vocab || []), 'vocab:' + key, 1)[0] || null;
  const due = dueVocabList(vocab, now);
  return {
    dateKey: key, highlight, vocabItem,
    highlightCount: highlights.length,
    vocabCount: (vocab || []).length,
    dueCount: due.length, dueList: due.slice(0, 5),
  };
}

/* ---------------- 阅读队列与下一本推荐 ---------------- */
/** 队列候选：本机未读完的书（待读优先入队，在读也可排队续读顺序） */
function queueCandidates(books) {
  return (books || []).filter(b => b && !b.syncedOnly && bookStatus(b) !== 'finished');
}
/**
 * 按已保存顺序排队列：savedIds 里仍有效的按其顺序在前，
 * 新书按添加时间（早的在前）补在后面。返回书对象数组。
 */
function orderQueue(books, savedIds) {
  const cand = queueCandidates(books);
  const byId = new Map(cand.map(b => [b.id, b]));
  const out = [];
  const seen = new Set();
  for (const id of savedIds || []) {
    if (byId.has(id) && !seen.has(id)) { out.push(byId.get(id)); seen.add(id); }
  }
  const rest = cand.filter(b => !seen.has(b.id))
    .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  return [...out, ...rest];
}
/** 队列内上移/下移（dir=-1/1），返回新 id 数组；越界原样返回 */
function moveInQueue(ids, id, dir) {
  const arr = [...(ids || [])];
  const i = arr.indexOf(id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= arr.length) return arr;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  return arr;
}
/**
 * 读完推荐下一本：队列里第一本待读；队列全在读则推荐进度最靠前的一本续读；
 * 无候选返回 null。excludeId 为刚读完那本。
 */
function nextBookRecommendation(books, savedIds, excludeId) {
  const queue = orderQueue(books, savedIds).filter(b => b.id !== excludeId);
  if (!queue.length) return null;
  const todo = queue.find(b => bookStatus(b) === 'todo');
  if (todo) return { book: todo, reason: '阅读队列下一本' };
  const byProgress = [...queue].sort((a, b) => progressRatio(b) - progressRatio(a));
  return { book: byProgress[0], reason: '在读中进度最靠前，先读完它' };
}

/* ---------------- 阅读历史分组与删除墓碑 ---------------- */
/**
 * 历史条目形状：{id/bookId, title, at, seconds?, pages?, ratio?}
 * 墓碑 deleted:{key:deletedAt}——条目时间晚于墓碑（后来又读了）则重新出现。
 */
function historyEntryKey(e) {
  return String((e && (e.key || e.bookId || e.id)) || '');
}
function applyHistoryTombstones(entries, deleted) {
  const map = deleted || {};
  return (entries || []).filter(e => {
    const t = map[historyEntryKey(e)];
    return !(t && t >= (e.at || 0));
  });
}
/** 从书架派生历史条目（无逐日明细时的默认口径：最后阅读时间 + 已读比例） */
function deriveReadingHistory(books) {
  return (books || [])
    .filter(b => b && !b.syncedOnly && lastReadTime(b) > 0 && bookStatus(b) !== 'todo')
    .map(b => ({
      key: b.id, bookId: b.id, title: b.title, author: b.author || '',
      at: lastReadTime(b), ratio: progressRatio(b),
      status: bookStatus(b), seconds: null, pages: null, book: b,
    }))
    .sort((a, b) => b.at - a.at);
}
function dateGroupLabel(at, now) {
  const d = new Date(at); const n = new Date(now || Date.now());
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(n) - startOf(d)) / 86400000);
  if (diffDays <= 0) return '今天';
  if (diffDays === 1) return '昨天';
  if (d.getFullYear() === n.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
/** 按日期分组（新到旧），组内汇总已知时长/页数（未知不编造，记 null） */
function groupReadingHistory(entries, now) {
  const sorted = [...(entries || [])].sort((a, b) => (b.at || 0) - (a.at || 0));
  const groups = [];
  const byLabel = new Map();
  for (const e of sorted) {
    const label = dateGroupLabel(e.at || 0, now);
    if (!byLabel.has(label)) {
      const g = { label, items: [], totalSeconds: null, totalPages: null };
      byLabel.set(label, g); groups.push(g);
    }
    const g = byLabel.get(label);
    g.items.push(e);
    if (e.seconds != null) g.totalSeconds = (g.totalSeconds || 0) + e.seconds;
    if (e.pages != null) g.totalPages = (g.totalPages || 0) + e.pages;
  }
  return groups;
}

/* ---------------- AI 前情回顾（默认关、点按才生成、费用先确认） ---------------- */
const RECAP_MAX_INPUT_CHARS = 6000;
/**
 * 组装前情回顾输入：当前章之前最近两章节选（或当前章已读部分）。
 * content 为 loadBookContent 形状 {chapters:[{title,paragraphs}]}。
 * 无可回顾内容返回 null（第一章开头）。
 */
function buildRecapInput(book, content) {
  if (!book || !content || !Array.isArray(content.chapters)) return null;
  const pos = book.progress || { chapter: 0, paragraph: 0 };
  const chapter = Math.max(0, pos.chapter || 0);
  const parts = [];
  for (let i = Math.max(0, chapter - 2); i < chapter; i++) {
    const ch = content.chapters[i];
    if (ch) parts.push('【' + (ch.title || ('第' + (i + 1) + '章')) + '】\n' +
      (ch.paragraphs || []).filter(p => !String(p).startsWith('\u0001IMG:')).join('\n'));
  }
  const cur = content.chapters[chapter];
  if (cur && (pos.paragraph || 0) > 0) {
    parts.push('【' + (cur.title || ('第' + (chapter + 1) + '章')) + '（已读部分）】\n' +
      (cur.paragraphs || []).slice(0, pos.paragraph)
        .filter(p => !String(p).startsWith('\u0001IMG:')).join('\n'));
  }
  const text = parts.join('\n\n').slice(-RECAP_MAX_INPUT_CHARS);
  if (!text.trim()) return null;
  return { text, chars: text.length, chapter };
}
function recapPrompt(book, input) {
  return '请为《' + (book && book.title || '') + '》写一段「前情回顾」，帮读者接上上次读到的地方：' +
    '用 150 字以内概括此前剧情/论点进展与关键人物或概念，结尾一句点明接下来读到哪里。' +
    '只依据下面原文，不要剧透原文之后的内容，不要输出标题和解释。\n\n原文节选：\n' + input.text;
}
/** 费用口径文案（确认弹窗用）：如实说明调用用户自配 AI、按服务商计费 */
function recapCostNote(input) {
  return '将把约 ' + (input ? input.chars : 0) + ' 字原文节选发送给你配置的 AI 服务生成回顾，' +
    '按该服务商的 token 价格计费（通常一次几分钱以内，以服务商账单为准）。继续？';
}

module.exports = {
  hashSeed, seededRandom, seededPick,
  DEFAULT_CPM, readingSpeed, estimateRemaining, formatRemaining, inReadingBooks,
  goalProgress, streakCalendar,
  collectHighlights, dueVocabList, dailyReview,
  queueCandidates, orderQueue, moveInQueue, nextBookRecommendation,
  historyEntryKey, applyHistoryTombstones, deriveReadingHistory,
  dateGroupLabel, groupReadingHistory,
  RECAP_MAX_INPUT_CHARS, buildRecapInput, recapPrompt, recapCostNote,
};
