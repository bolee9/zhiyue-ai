'use strict';
/**
 * 知阅 AI v0.6.8 — 播放历史优化纯逻辑（可 node 测试，不依赖 RN）
 * 三源统一时间线（听书/订阅播客/AI生成播客）、日期分组、筛选、搜索、
 * 同期去重合并、续播信息、批量清理、本周收听时长、未听完自动接队列。
 * 基础条目形状见 core/playHistory.js；AI 生成播客条目由 App 层经可选 prop
 * 传入（{id,title,updatedAt,posSec,durSec,finished}），本模块负责归一。
 */
const { historyKey } = require('./playHistory');
const { dayKey } = require('./stats');

const KIND_LABEL = { book: '听书', podcast: '订阅播客', generated: 'AI播客' };
const HISTORY_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'book', label: '听书' },
  { key: 'podcast', label: '播客' },
  { key: 'unfinished', label: '未听完' },
];

/** 条目类型归一：type:'book'|'podcast'|'generated'（旧数据无 generated） */
function entryKind(e) {
  if (!e) return 'book';
  if (e.type === 'generated' || e.kind === 'generated') return 'generated';
  if (e.type === 'podcast' && /AI\s*生成/.test(e.subName || '')) return 'generated';
  if (e.type === 'podcast') return 'podcast';
  return 'book';
}
function unifiedKey(e) {
  if (entryKind(e) === 'generated') return 'generated:' + (e.epId || e.id || e.key || '');
  return historyKey(e);
}
/** AI 生成播客条目 -> 统一历史条目 */
function normalizeGeneratedEntry(g) {
  if (!g || !g.title) return null;
  const e = {
    type: 'generated', kind: 'generated',
    epId: g.epId || g.id || '',
    title: g.title,
    subtitle: g.subtitle || '',
    subName: g.subName || 'AI 生成',
    posSec: g.posSec || 0, durSec: g.durSec || 0,
    finished: !!g.finished,
    updatedAt: g.updatedAt || g.at || 0,
    playCount: g.playCount || 1,
  };
  e.key = unifiedKey(e);
  return e;
}

/**
 * 三源统一时间线：playHistory 条目（听书+订阅播客）+ AI生成播客条目，
 * 同期去重合并（同 key 只留最近一条，playCount 累加、保留最近时间），
 * 按最近收听倒序。墓碑（deleted）压过旧条目，与 playHistory 口径一致。
 */
function unifyHistory({ playHistory, generated, deleted } = {}) {
  // 不走 normalizeHistory 的先到去重：三源合并要保留最近一条并累加次数
  const baseEntries = Array.isArray(playHistory)
    ? playHistory : ((playHistory && playHistory.entries) || []);
  const tomb = { ...((playHistory && playHistory.deleted) || {}), ...(deleted || {}) };
  const raw = [
    ...baseEntries.filter(e => e && e.title)
      .map(e => ({ ...e, kind: entryKind(e), key: unifiedKey(e) })),
    ...(generated || []).map(normalizeGeneratedEntry).filter(Boolean),
  ];
  const byKey = new Map();
  for (const e of raw) {
    if (!e.key) continue;
    if (tomb[e.key] && tomb[e.key] >= (e.updatedAt || 0)) continue;
    const prev = byKey.get(e.key);
    if (!prev) {
      byKey.set(e.key, { ...e, playCount: e.playCount || 1 });
    } else {
      const newer = (e.updatedAt || 0) >= (prev.updatedAt || 0) ? e : prev;
      byKey.set(e.key, {
        ...newer,
        playCount: (prev.playCount || 1) + (e.playCount || 1),
        updatedAt: Math.max(prev.updatedAt || 0, e.updatedAt || 0),
      });
    }
  }
  return [...byKey.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/* ---------------- 续播信息 ---------------- */
/** 进度比例 0~1；听书无总时长数据时返回 null（不编造） */
function entryRatio(e) {
  if (!e) return null;
  if (e.finished) return 1;
  if (entryKind(e) === 'book') {
    if (e.ratio != null) return Math.min(1, Math.max(0, e.ratio));
    if (e.totalChapters > 0) {
      return Math.min(1, ((e.chapter || 0) + 0.5) / e.totalChapters);
    }
    return null;
  }
  if (e.durSec > 0) return Math.min(1, Math.max(0, (e.posSec || 0) / e.durSec));
  return null;
}
function isUnfinished(e) {
  if (!e || e.finished) return false;
  const r = entryRatio(e);
  if (r != null) return r < 0.995;
  return true; // 无进度数据但有收听记录，视为未听完（可断点续）
}
function fmtClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss
    : m + ':' + ss;
}
function fmtRemaining(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return '剩不到 1 分钟';
  if (s < 3600) return '剩约 ' + Math.round(s / 60) + ' 分钟';
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return '剩约 ' + h + ' 小时' + (m ? ' ' + m + ' 分' : '');
}
/** 续播信息：{label, ratio, remainingSec, remainingText, finished} */
function resumeInfo(e) {
  const kind = entryKind(e);
  const ratio = entryRatio(e);
  if (kind === 'book') {
    const label = e.chapterTitle
      ? '第 ' + ((e.chapter || 0) + 1) + ' 章 · ' + e.chapterTitle
      : '第 ' + ((e.chapter || 0) + 1) + ' 章';
    return {
      label, ratio, finished: !!e.finished,
      remainingSec: e.remainingSec != null ? e.remainingSec : null,
      remainingText: e.finished ? '已听完'
        : (e.remainingSec != null ? fmtRemaining(e.remainingSec)
          : (ratio != null ? '已听 ' + Math.round(ratio * 100) + '%' : '断点续听')),
    };
  }
  const remainingSec = e.durSec > 0 ? Math.max(0, e.durSec - (e.posSec || 0)) : null;
  return {
    label: '听到 ' + fmtClock(e.posSec || 0) +
      (e.durSec > 0 ? ' / ' + fmtClock(e.durSec) : ''),
    ratio, finished: !!e.finished, remainingSec,
    remainingText: e.finished || (ratio != null && ratio >= 0.995)
      ? '已听完'
      : (remainingSec != null ? fmtRemaining(remainingSec) : '断点续听'),
  };
}

/* ---------------- 筛选 / 搜索 / 分组 ---------------- */
function filterHistory(entries, filter) {
  const list = entries || [];
  if (filter === 'book') return list.filter(e => entryKind(e) === 'book');
  if (filter === 'podcast') return list.filter(e => entryKind(e) !== 'book');
  if (filter === 'unfinished') return list.filter(isUnfinished);
  return [...list];
}
function searchHistory(entries, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [...(entries || [])];
  return (entries || []).filter(e =>
    [e.title, e.subtitle, e.subName, e.chapterTitle]
      .some(x => String(x || '').toLowerCase().includes(q)));
}
/** 日期分组：今天 / 昨天 / 本周（周一起，含本周内更早）/ 更早 */
function historyGroupLabel(at, now) {
  const d = new Date(at || 0); const n = new Date(now || Date.now());
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(n) - startOf(d)) / 86400000);
  if (diffDays <= 0) return '今天';
  if (diffDays === 1) return '昨天';
  const dow = (n.getDay() + 6) % 7; // 周一=0
  if (diffDays <= dow) return '本周';
  return '更早';
}
const GROUP_ORDER = ['今天', '昨天', '本周', '更早'];
function groupHistory(entries, now) {
  const buckets = new Map(GROUP_ORDER.map(l => [l, []]));
  for (const e of [...(entries || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))) {
    buckets.get(historyGroupLabel(e.updatedAt, now)).push(e);
  }
  return GROUP_ORDER
    .filter(l => buckets.get(l).length)
    .map(l => ({ label: l, items: buckets.get(l) }));
}

/* ---------------- 批量清理 ---------------- */
/**
 * 按时间批量清理计划：删 beforeDays 天前（不含）的条目；
 * keepUnfinished=true 时未听完的保留。返回 {keep, remove}（remove 为条目数组，
 * 调用方逐条写墓碑）。beforeDays<=0 表示清理全部（仍受 keepUnfinished 约束）。
 */
function batchCleanupPlan(entries, { beforeDays, now, keepUnfinished } = {}) {
  const t = now || Date.now();
  const cutoff = beforeDays > 0 ? t - beforeDays * 86400000 : Infinity;
  const keep = []; const remove = [];
  for (const e of entries || []) {
    const old = (e.updatedAt || 0) < cutoff;
    if (old && !(keepUnfinished && isUnfinished(e))) remove.push(e);
    else keep.push(e);
  }
  return { keep, remove };
}

/* ---------------- 本周收听时长（与听书统计打通） ---------------- */
/** 本周（周一起）收听秒数：stats.listenDays 口径，与 mergedListenStats 一致 */
function weekListenSeconds(stats, now) {
  const n = now ? new Date(now) : new Date();
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const dow = (today.getDay() + 6) % 7;
  const listen = (stats && stats.listenDays) || {};
  let total = 0;
  for (let i = 0; i <= dow; i++) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    total += listen[dayKey(d)] || 0;
  }
  return total;
}
function todayListenSeconds(stats, now) {
  const n = now ? new Date(now) : new Date();
  return ((stats && stats.listenDays) || {})[dayKey(n)] || 0;
}

/* ---------------- 未听完继续收听队列（自动接下一期） ---------------- */
/**
 * 继续收听队列：未听完条目按最近收听排序（最近的先接）。
 * enabled=false 时返回空队列——开关关即真不自动接。
 */
function continueQueue(entries, enabled) {
  if (!enabled) return [];
  return (entries || []).filter(isUnfinished)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
/**
 * 当前条目播完后自动接的下一期：队列中排在 currentKey 之后的第一条；
 * current 不在队列（如刚听完）则取队列第一条；无则 null。
 */
function nextInQueue(entries, currentKey, enabled) {
  const queue = continueQueue(entries, enabled)
    .filter(e => unifiedKey(e) !== currentKey);
  return queue[0] || null;
}

module.exports = {
  KIND_LABEL, HISTORY_FILTERS,
  entryKind, unifiedKey, normalizeGeneratedEntry, unifyHistory,
  entryRatio, isUnfinished, fmtClock, fmtRemaining, resumeInfo,
  filterHistory, searchHistory,
  historyGroupLabel, groupHistory, batchCleanupPlan,
  weekListenSeconds, todayListenSeconds,
  continueQueue, nextInQueue,
};
