'use strict';
/**
 * 听书/播客历史记录纯逻辑（v0.6.0，可单测）。
 * 条目：{ key, type:'book'|'podcast', title, subtitle, updatedAt,
 *         bookId, fingerprint, chapter, paragraph, chapterTitle,
 *         epId, epUrl, subName, posSec, durSec }
 * 同一本书/同一期只留一条（续播位置随播放更新），最近在前，上限 50。
 * 删除墓碑 deleted:{key:deletedAt} 防同步时旧设备复活。
 */
const MAX_HISTORY = 50;

function historyKey(entry) {
  if (!entry) return '';
  if (entry.key) return entry.key;
  if (entry.type === 'podcast') return 'podcast:' + (entry.epId || entry.epUrl || '');
  return 'book:' + (entry.fingerprint || entry.bookId || '');
}
function normalizeHistory(state) {
  const s = state || {};
  const entries = Array.isArray(s) ? s : (s.entries || []);
  const deleted = (s && !Array.isArray(s) && s.deleted) || {};
  const seen = new Set();
  const clean = [];
  for (const e of entries) {
    if (!e || !e.title) continue;
    const key = historyKey(e);
    if (!key || seen.has(key)) continue;
    if (deleted[key] && deleted[key] >= (e.updatedAt || 0)) continue;
    seen.add(key);
    clean.push({ ...e, key });
  }
  clean.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return { entries: clean.slice(0, MAX_HISTORY), deleted: { ...deleted } };
}
/** 记录/更新一条（同 key 覆盖续播位置并置顶）；重新播放清掉该 key 墓碑 */
function upsertHistory(state, entry, now) {
  const cur = normalizeHistory(state);
  const key = historyKey(entry);
  if (!key || !entry.title) return cur;
  const deleted = { ...cur.deleted };
  delete deleted[key];
  const next = { ...entry, key, updatedAt: now || entry.updatedAt || Date.now() };
  return normalizeHistory({
    entries: [next, ...cur.entries.filter(e => e.key !== key)],
    deleted,
  });
}
function removeHistory(state, key, now) {
  const cur = normalizeHistory(state);
  return normalizeHistory({
    entries: cur.entries.filter(e => e.key !== key),
    deleted: { ...cur.deleted, [key]: now || Date.now() },
  });
}
function clearHistory(state, now) {
  const cur = normalizeHistory(state);
  const deleted = { ...cur.deleted };
  for (const e of cur.entries) deleted[e.key] = now || Date.now();
  return { entries: [], deleted };
}
/** 双端合并：条目按 key 取 updatedAt 新者；墓碑取新者且压过旧条目 */
function mergeHistory(a, b) {
  const ha = normalizeHistory(a);
  const hb = normalizeHistory(b);
  const deleted = { ...ha.deleted };
  for (const [k, t] of Object.entries(hb.deleted)) {
    deleted[k] = Math.max(deleted[k] || 0, t || 0);
  }
  const byKey = new Map();
  for (const e of [...ha.entries, ...hb.entries]) {
    const prev = byKey.get(e.key);
    if (!prev || (e.updatedAt || 0) > (prev.updatedAt || 0)) byKey.set(e.key, e);
  }
  return normalizeHistory({ entries: [...byKey.values()], deleted });
}
function historySubtitle(e) {
  if (!e) return '';
  if (e.type === 'podcast') {
    const pos = Math.floor(e.posSec || 0);
    const mm = Math.floor(pos / 60), ss = String(pos % 60).padStart(2, '0');
    return (e.subName ? e.subName + ' · ' : '') + '听到 ' + mm + ':' + ss;
  }
  return e.chapterTitle || ('第 ' + ((e.chapter || 0) + 1) + ' 章');
}

/** v0.6.8 条目进度比例（播客按时长；听书有 ratio/totalChapters 才有值，否则 null 不编造） */
function entryRatio(e) {
  if (!e) return null;
  if (e.finished) return 1;
  if (e.type === 'podcast' || e.type === 'generated') {
    return e.durSec > 0 ? Math.min(1, Math.max(0, (e.posSec || 0) / e.durSec)) : null;
  }
  if (e.ratio != null) return Math.min(1, Math.max(0, e.ratio));
  if (e.totalChapters > 0) return Math.min(1, ((e.chapter || 0) + 0.5) / e.totalChapters);
  return null;
}
function isFinishedEntry(e) {
  if (!e) return false;
  if (e.finished) return true;
  const r = entryRatio(e);
  return r != null && r >= 0.995;
}

module.exports = {
  entryRatio, isFinishedEntry,
  MAX_HISTORY, historyKey, normalizeHistory, upsertHistory,
  removeHistory, clearHistory, mergeHistory, historySubtitle,
};
