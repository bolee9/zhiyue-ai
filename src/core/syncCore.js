'use strict';
/**
 * 知阅 AI — 账号同步纯逻辑（可 node 测试，不依赖 RN）
 *
 * 同步记录模型：{ id, kind, payload, updated_at, deleted_at }
 *  kind: book | progress | note | bookmark | settings
 *  书籍以 fingerprint（内容指纹）为跨设备身份，本地 id 各设备可不同。
 * 删除 = 墓碑记录（deleted_at 非空），传播到其他设备防旧设备复活；
 * 服务端回收站保留 30 天。
 * 冲突：以 updated_at 最新为准；笔记双方都改过且内容不同则保留两份。
 * 密钥类设置（AI Key、语音令牌）不进同步载荷。
 */

const SETTINGS_SYNC_KEYS = [
  'fontSize', 'lineHeight', 'theme', 'fontFamily', 'paraSpacing', 'marginH',
  'fontWeight', 'bgCustom', 'textCustom', 'readMode', 'dailyGoalMin',
  'shelfView', 'shelfSort', 'sleepTimer', 'ttsSpeed', 'ttsVoice', 'ttsSkipTitle', 'ttsParaPauseMs',
  'syncReadListenProgress',
];

function settingsPayload(settings) {
  const out = {};
  for (const k of SETTINGS_SYNC_KEYS) {
    if (settings && settings[k] !== undefined) out[k] = settings[k];
  }
  return out;
}

function bookmarkId(fp, m) {
  return 'bookmark:' + fp + ':' + m.chapter + ':' + m.paragraph + ':' + (m.at || 0);
}

/** 本地状态 -> 同步记录数组。now 仅用于无时间戳字段的兜底 */
const { mergeHistory, normalizeHistory } = require('./playHistory');
function historyUpdatedAt(h) {
  const n = normalizeHistory(h);
  return Math.max(0, ...n.entries.map(e => e.updatedAt || 0),
    ...Object.values(n.deleted).map(t => t || 0));
}
function buildRecords(books, settings, now, extras) {
  const records = [];
  for (const b of books || []) {
    if (!b.fingerprint) continue;
    const fp = b.fingerprint;
    records.push({
      id: 'book:' + fp, kind: 'book',
      payload: {
        fingerprint: fp, title: b.title, author: b.author, format: b.format,
        chapters: b.chapters, chars: b.chars, category: b.category,
        pinned: !!b.pinned, finished: !!b.finished, addedAt: b.addedAt,
        lastReadAt: b.lastReadAt || 0, r2FileKey: b.r2FileKey || null,
      },
      updated_at: b.metaUpdatedAt || b.lastReadAt || b.addedAt || now,
      deleted_at: null,
    });
    if (b.progress || b.listenProgress) {
      // 阅读进度与听书进度独立同步（同一记录两组字段，旧版忽略听书字段）
      records.push({
        id: 'progress:' + fp, kind: 'progress',
        payload: {
          fingerprint: fp,
          chapter: b.progress?.chapter || 0, paragraph: b.progress?.paragraph || 0,
          listenChapter: b.listenProgress?.chapter ?? null,
          listenParagraph: b.listenProgress?.paragraph ?? null,
          lastListenAt: b.lastListenAt || 0,
        },
        updated_at: Math.max(b.progress?.updatedAt || 0, b.listenProgress?.updatedAt || 0) || now,
        deleted_at: null,
      });
    }
    for (const n of b.notes || []) {
      records.push({
        id: 'note:' + fp + ':' + n.id, kind: 'note',
        payload: { ...n, fingerprint: fp },
        updated_at: n.updatedAt || n.at || now, deleted_at: null,
      });
    }
    for (const m of b.bookmarks || []) {
      records.push({
        id: bookmarkId(fp, m), kind: 'bookmark',
        payload: { ...m, fingerprint: fp },
        updated_at: m.at || now, deleted_at: null,
      });
    }
  }
  if (settings) {
    records.push({
      id: 'settings', kind: 'settings', payload: settingsPayload(settings),
      updated_at: settings.settingsUpdatedAt || now, deleted_at: null,
    });
  }
  if (extras && extras.playHistory) {
    const h = normalizeHistory(extras.playHistory);
    if (h.entries.length || Object.keys(h.deleted).length) {
      records.push({
        id: 'playhistory', kind: 'playhistory', payload: h,
        updated_at: historyUpdatedAt(h) || now, deleted_at: null,
      });
    }
  }
  return records;
}

/**
 * 与上次同步基线（base: {id: updated_at}）对比：
 *  - 基线里有、当前没有 -> 生成墓碑（本地删除传播）
 *  - 当前 updated_at 与基线不同 -> 待推送
 * 已知墓碑（knownTombstones: {id: deleted_at}）不重复生成。
 */
function diffLocal(base, currentRecords, knownTombstones, now, knownPayloads) {
  const cur = new Map(currentRecords.map(r => [r.id, r]));
  const toPush = [];
  const tombstones = [];
  for (const r of currentRecords) {
    // updated_at 变化或载荷变化（如改分类/置顶未 bump 时间）都推送
    const payloadChanged = knownPayloads &&
      JSON.stringify(knownPayloads[r.id] || null) !== JSON.stringify(r.payload || null);
    if (base[r.id] === undefined || base[r.id] !== r.updated_at || payloadChanged) toPush.push(r);
  }
  for (const id of Object.keys(base)) {
    if (!cur.has(id) && !(knownTombstones && knownTombstones[id])) {
      const kind = id === 'settings' ? 'settings' : id.split(':')[0];
      // 墓碑保留最后已知 payload，回收站恢复时可还原元数据
      tombstones.push({
        id, kind, payload: (knownPayloads && knownPayloads[id]) || null,
        updated_at: now, deleted_at: now,
      });
    }
  }
  return { toPush, tombstones };
}

/**
 * 合并一条远端记录与本地记录。
 * 返回 { action: 'apply'|'keep'|'keepBoth', record?, extra? }
 *  - 远端是墓碑且不旧于本地 -> apply（删除）
 *  - 本地不存在 -> apply（墓碑则 keep，无需建）
 *  - 笔记双方相对基线都改过且文本不同 -> keepBoth（远端另存一份）
 *  - 其余 updated_at 新者胜
 */
function mergeRecord(local, remote, baseUpdatedAt) {
  if (!local) {
    return remote.deleted_at ? { action: 'keep' } : { action: 'apply', record: remote };
  }
  if (remote.deleted_at) {
    return remote.deleted_at >= local.updated_at
      ? { action: 'apply', record: remote } : { action: 'keep' };
  }
  if (local.deleted_at) {
    return remote.updated_at > local.deleted_at
      ? { action: 'apply', record: remote } : { action: 'keep' };
  }
  const localChanged = baseUpdatedAt === undefined || local.updated_at !== baseUpdatedAt;
  const remoteChanged = baseUpdatedAt === undefined || remote.updated_at !== baseUpdatedAt;
  if (remote.kind === 'note' && localChanged && remoteChanged &&
      local.updated_at !== remote.updated_at &&
      JSON.stringify(local.payload) !== JSON.stringify(remote.payload)) {
    const extra = {
      ...remote,
      id: remote.id + ':conflict:' + remote.updated_at,
      payload: { ...remote.payload, id: (remote.payload.id || 'note') + '_conflict_' + remote.updated_at },
    };
    return { action: 'keepBoth', extra };
  }
  return remote.updated_at > local.updated_at
    ? { action: 'apply', record: remote } : { action: 'keep' };
}

/**
 * 把远端记录应用到本地书架。
 * 返回 { books, settingsPatch, orphans, deletedBookFps }
 *  - book 记录：本地有则更新元数据；没有则建 syncedOnly 占位（正文未同步）
 *  - progress/note/bookmark：按 fingerprint 找书；找不到进 orphans 待导入后应用
 *  - 墓碑：删除对应书/笔记/书签；settings 墓碑忽略（设置不可删）
 */
function applyRemoteToBooks(books, remoteRecords, localRecordsById, base) {
  let result = (books || []).map(b => ({ ...b, notes: [...(b.notes || [])], bookmarks: [...(b.bookmarks || [])] }));
  const byFp = () => new Map(result.map(b => [b.fingerprint, b]));
  let settingsPatch = null;
  let playHistoryPatch = null;
  const orphans = [];
  const deletedBookFps = [];

  // 先处理 book 记录，保证后续 progress/note 能找到书
  const sorted = [...remoteRecords].sort((a, b) =>
    (a.kind === 'book' ? 0 : 1) - (b.kind === 'book' ? 0 : 1));

  for (const remote of sorted) {
    const local = localRecordsById[remote.id] || null;
    const merged = mergeRecord(local, remote, base[remote.id]);
    if (merged.action === 'keep') continue;
    const rec = merged.action === 'keepBoth' ? merged.extra : merged.record;
    // 墓碑 payload 为空，fingerprint 从记录 id 解析（note:<fp>:<id> / bookmark:<fp>:...）
    const fp = (rec.payload && rec.payload.fingerprint) ||
      (rec.id.includes(':') ? rec.id.split(':')[1] : null);

    if (rec.kind === 'settings') {
      if (!rec.deleted_at) settingsPatch = { ...rec.payload, settingsUpdatedAt: rec.updated_at };
      continue;
    }
    if (rec.kind === 'playhistory') {
      if (!rec.deleted_at && rec.payload) {
        playHistoryPatch = mergeHistory(local && local.payload, rec.payload);
      }
      continue;
    }
    if (rec.kind === 'book') {
      if (!rec.deleted_at && !rec.payload) continue; // 无载荷的恢复记录，等持有数据的设备补齐
      const bookFp = rec.id.slice('book:'.length);
      if (rec.deleted_at) {
        result = result.filter(b => b.fingerprint !== bookFp);
        deletedBookFps.push(bookFp);
      } else {
        const existing = byFp().get(bookFp);
        if (existing) {
          Object.assign(existing, {
            title: rec.payload.title, author: rec.payload.author,
            category: rec.payload.category, pinned: rec.payload.pinned,
            finished: rec.payload.finished, metaUpdatedAt: rec.updated_at,
            r2FileKey: rec.payload.r2FileKey || existing.r2FileKey || null,
          });
        } else {
          result.unshift({
            id: 'book_sync_' + bookFp, fingerprint: bookFp,
            title: rec.payload.title, author: rec.payload.author,
            format: rec.payload.format, chapters: rec.payload.chapters,
            chars: rec.payload.chars, chapterParas: [], totalParas: 0,
            category: rec.payload.category || '未分类',
            addedAt: rec.payload.addedAt || rec.updated_at,
            lastReadAt: rec.payload.lastReadAt || 0,
            pinned: !!rec.payload.pinned, finished: !!rec.payload.finished,
            r2FileKey: rec.payload.r2FileKey || null,
            progress: { chapter: 0, paragraph: 0, updatedAt: rec.updated_at },
            bookmarks: [], notes: [], syncedOnly: true, metaUpdatedAt: rec.updated_at,
          });
        }
      }
      continue;
    }
    const book = fp ? byFp().get(fp) : null;
    if (!book) { if (!rec.deleted_at) orphans.push(rec); continue; }
    if (rec.kind === 'progress' && !rec.deleted_at) {
      book.progress = { chapter: rec.payload.chapter, paragraph: rec.payload.paragraph, updatedAt: rec.updated_at };
      book.lastReadAt = Math.max(book.lastReadAt || 0, rec.updated_at);
      if (rec.payload.listenChapter != null) {
        book.listenProgress = {
          chapter: rec.payload.listenChapter,
          paragraph: rec.payload.listenParagraph || 0,
          updatedAt: rec.updated_at,
        };
        book.lastListenAt = Math.max(book.lastListenAt || 0, rec.payload.lastListenAt || 0);
      }
    } else if (rec.kind === 'note') {
      const noteId = rec.payload ? rec.payload.id : rec.id.split(':').slice(2).join(':');
      book.notes = book.notes.filter(n => n.id !== noteId);
      if (!rec.deleted_at) {
        const { fingerprint, ...note } = rec.payload;
        book.notes.push({ ...note, updatedAt: rec.updated_at });
      }
    } else if (rec.kind === 'bookmark') {
      const match = m => bookmarkId(fp, m) === rec.id;
      book.bookmarks = book.bookmarks.filter(m => !match(m));
      if (!rec.deleted_at) {
        const { fingerprint, ...mark } = rec.payload;
        book.bookmarks.push(mark);
      }
    }
  }
  return { books: result, settingsPatch, orphans, deletedBookFps, playHistoryPatch };
}

const TRASH_RETENTION_MS = 30 * 24 * 3600 * 1000;
const isTrashExpired = (deletedAt, now) => !!deletedAt && now - deletedAt > TRASH_RETENTION_MS;

/** 回收站可见项：只显书籍/笔记/书签/生词，过滤 progress/settings 等内部记录 */
const TRASH_VISIBLE_KINDS = ['book', 'note', 'bookmark', 'vocab'];
const TRASH_VISIBLE_TABLES = ['books', 'notes', 'vocab'];
function visibleTrashItems(items) {
  return (items || []).filter(it => it &&
    (it.table ? TRASH_VISIBLE_TABLES.includes(it.table)
              : TRASH_VISIBLE_KINDS.includes(it.kind)));
}
function trashTypeLabel(item) {
  const k = (item && (item.table || item.kind)) || '';
  return { book: '书籍', books: '书籍', note: '笔记', notes: '笔记',
    bookmark: '书签', vocab: '生词' }[k] || '记录';
}

module.exports = {
  visibleTrashItems, trashTypeLabel,
  SETTINGS_SYNC_KEYS, settingsPayload, bookmarkId, buildRecords,
  diffLocal, mergeRecord, applyRemoteToBooks, TRASH_RETENTION_MS, isTrashExpired,
};
