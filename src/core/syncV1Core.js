'use strict';
/**
 * 知阅 AI — v1 结构化同步纯逻辑（可 node 测试，与 syncCore 并存）
 * 本地状态 ⇄ v1 changes（{table,id,updated_at,deleted_at,...列}），
 * 本地存储结构不变，只换同步翻译层。密钥永不进载荷（settings 白名单）。
 * 见 docs/client-sync-migration.md 步骤 1。
 */
const { settingsPayload, bookmarkId } = require('./syncCore');
const { mergeHistory, normalizeHistory } = require('./playHistory');

const changeKey = c => c.table + ':' + c.id;

/** 确定性短哈希（播客 feed/guid 跨设备同 id） */
function hashId(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h1 = Math.imul(h1 ^ str.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ str.charCodeAt(str.length - 1 - i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function percentOf(book, prog) {
  const paras = book.chapterParas || [];
  const total = book.totalParas || paras.reduce((a, b) => a + b, 0);
  if (!total || !prog) return 0;
  let done = 0;
  for (let i = 0; i < Math.min(prog.chapter || 0, paras.length); i++) done += paras[i];
  done += prog.paragraph || 0;
  return Math.max(0, Math.min(1, done / total));
}

/**
 * 本地状态 -> v1 changes。
 * extras: { vocab, podcastSubs, podcastProgress, stats, aiChats, aiChatSync }
 * （均可选；aiChats 只同步近 200 条/书，aiChatSync=false 时整表跳过）
 */
function buildChanges(books, settings, extras, now) {
  const ex = extras || {};
  const changes = [];
  for (const b of books || []) {
    if (!b.fingerprint) continue;
    const fp = b.fingerprint;
    const bookId = 'book:' + fp;
    changes.push({
      table: 'books', id: bookId,
      title: b.title, author: b.author, format: b.format,
      file_hash: fp, r2_file_key: b.r2FileKey || null, shelf_category: b.category,
      chapters: b.chapters || 0, chars: b.chars || 0,
      pinned: b.pinned ? 1 : 0, finished: b.finished ? 1 : 0,
      added_at: b.addedAt || 0, last_read_at: b.lastReadAt || 0,
      extra: { fingerprint: fp, lastListenAt: b.lastListenAt || 0 },
      updated_at: b.metaUpdatedAt || b.lastReadAt || b.addedAt || now,
      deleted_at: null,
    });
    const prog = (mode, p) => {
      if (!p) return;
      changes.push({
        table: 'reading_progress', id: 'progress:' + bookId + ':' + mode,
        book_id: bookId, mode,
        chapter_index: p.chapter || 0, offset: p.paragraph || 0,
        percent: percentOf(b, p),
        updated_at: p.updatedAt || now, deleted_at: null,
      });
    };
    prog('read', b.progress);
    prog('listen', b.listenProgress);
    for (const n of b.notes || []) {
      changes.push({
        table: 'notes', id: 'note:' + fp + ':' + n.id, book_id: bookId,
        type: n.kind === 'highlight' ? 'highlight' : 'note',
        chapter_index: n.chapter || 0, paragraph: n.paragraph || 0,
        quote: n.excerpt || '', content: n.text || '', color: n.color || null,
        start_offset: n.startOffset ?? null, end_offset: n.endOffset ?? null,
        extra: { ...n, fingerprint: fp },
        updated_at: n.updatedAt || n.at || now, deleted_at: null,
      });
    }
    for (const m of b.bookmarks || []) {
      changes.push({
        table: 'notes', id: bookmarkId(fp, m), book_id: bookId, type: 'bookmark',
        chapter_index: m.chapter || 0, paragraph: m.paragraph || 0,
        quote: m.excerpt || '', content: '', color: null,
        start_offset: null, end_offset: null,
        extra: { ...m, fingerprint: fp },
        updated_at: m.at || now, deleted_at: null,
      });
    }
  }
  if (settings) {
    const payload = settingsPayload(settings);
    let updatedAt = settings.settingsUpdatedAt || now;
    if (ex.playHistory) {
      const h = normalizeHistory(ex.playHistory);
      if (h.entries.length || Object.keys(h.deleted).length) {
        payload.playHistory = h;
        updatedAt = Math.max(updatedAt, ...h.entries.map(e => e.updatedAt || 0),
          ...Object.values(h.deleted).map(t => t || 0));
      }
    }
    changes.push({
      table: 'user_settings', id: 'settings', payload,
      updated_at: updatedAt, deleted_at: null,
    });
  }
  for (const v of ex.vocab || []) {
    changes.push({
      table: 'vocab', id: 'vocab:' + (v.id || hashId(v.word)),
      word: v.word, definition: v.meaning || v.definition || '',
      context: v.context || '', book_id: v.bookId || null,
      review_stage: v.reps || 0, next_review_at: v.dueAt || 0,
      extra: { ...v },
      updated_at: v.updatedAt || v.lastReviewAt || v.at || now, deleted_at: null,
    });
  }
  for (const s of ex.podcastSubs || []) {
    const url = s.url || s.feedUrl;
    if (!url) continue;
    changes.push({
      table: 'podcast_subs', id: 'podcast:' + hashId(url),
      feed_url: url, title: s.name || s.title || '', author: s.author || '',
      cover_url: s.coverUrl || '', extra: { ...s },
      updated_at: s.updatedAt || s.addedAt || now, deleted_at: null,
    });
  }
  for (const [guid, p] of Object.entries(ex.podcastProgress || {})) {
    if (!p) continue;
    changes.push({
      table: 'podcast_progress', id: 'podcast-progress:' + hashId(guid),
      sub_id: p.subId || null, episode_guid: guid,
      episode_title: p.title || '', position_sec: p.posSec || 0,
      duration_sec: p.durSec || 0, finished: p.done ? 1 : 0,
      updated_at: p.updatedAt || now, deleted_at: null,
    });
  }
  const days = (ex.stats && ex.stats.days) || {};
  for (const [date, sec] of Object.entries(days)) {
    changes.push({
      table: 'reading_stats', id: 'stats:' + date, date,
      read_seconds: Math.round(sec) || 0, listen_seconds: 0, chars_read: 0,
      updated_at: now, deleted_at: null,
    });
  }
  if (ex.aiChatSync !== false) {
    for (const [bookId, msgs] of Object.entries(ex.aiChats || {})) {
      (msgs || []).slice(-200).forEach((m, i) => {
        if (!m || !m.content) return;
        const at = m.at || 0;
        changes.push({
          table: 'ai_chats',
          id: 'ai:' + hashId(bookId + '|' + at + '|' + i + '|' + String(m.content).slice(0, 64)),
          book_id: bookId === '__general__' ? null : bookId,
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content, chapter_index: m.chapter ?? null,
          created_at: at, updated_at: at || now, deleted_at: null,
        });
      });
    }
  }
  return changes;
}

/**
 * 与基线对比（base: {'<table>:<id>': updated_at}）：
 * 本地消失 -> 墓碑 change；updated_at 或载荷变化 -> 待推送。
 */
function diffChanges(base, current, knownTombstones, now, knownPayloads) {
  const cur = new Map(current.map(c => [changeKey(c), c]));
  const toPush = [];
  const tombstones = [];
  for (const c of current) {
    const k = changeKey(c);
    const payloadChanged = knownPayloads &&
      JSON.stringify(knownPayloads[k] || null) !== JSON.stringify(c);
    if (base[k] === undefined || base[k] !== c.updated_at || payloadChanged) toPush.push(c);
  }
  for (const k of Object.keys(base)) {
    if (!cur.has(k) && !(knownTombstones && knownTombstones[k])) {
      const sep = k.indexOf(':');
      const known = (knownPayloads && knownPayloads[k]) || {};
      tombstones.push({
        ...known, table: k.slice(0, sep), id: k.slice(sep + 1),
        updated_at: now, deleted_at: now,
      });
    }
  }
  return { toPush, tombstones };
}

/** 单条合并判定（复用 mergeRecord 思路）：apply / keep / keepBoth（笔记双改） */
function mergeChange(local, remote, baseUpdatedAt) {
  if (!local) return remote.deleted_at ? { action: 'keep' } : { action: 'apply', change: remote };
  if (remote.deleted_at) {
    return remote.deleted_at >= local.updated_at
      ? { action: 'apply', change: remote } : { action: 'keep' };
  }
  if (local.deleted_at) {
    return remote.updated_at > local.deleted_at
      ? { action: 'apply', change: remote } : { action: 'keep' };
  }
  const localChanged = baseUpdatedAt === undefined || local.updated_at !== baseUpdatedAt;
  const remoteChanged = baseUpdatedAt === undefined || remote.updated_at !== baseUpdatedAt;
  if (remote.table === 'notes' && remote.type !== 'bookmark' &&
      localChanged && remoteChanged && local.updated_at !== remote.updated_at &&
      JSON.stringify(local) !== JSON.stringify(remote)) {
    const extra = {
      ...remote,
      id: remote.id + ':conflict:' + remote.updated_at,
      extra: {
        ...(remote.extra || {}),
        id: ((remote.extra && remote.extra.id) || 'note') + '_conflict_' + remote.updated_at,
      },
    };
    return { action: 'keepBoth', extra };
  }
  // reading_stats 取大合并：远端更大才应用
  if (remote.table === 'reading_stats') {
    return (remote.read_seconds || 0) > (local.read_seconds || 0)
      ? { action: 'apply', change: remote } : { action: 'keep' };
  }
  return remote.updated_at > local.updated_at
    ? { action: 'apply', change: remote } : { action: 'keep' };
}

const fpOf = c => (c.extra && c.extra.fingerprint) ||
  (c.book_id && c.book_id.startsWith('book:') ? c.book_id.slice(5) : null) ||
  (c.id.includes(':') ? c.id.split(':')[1] : null);

/**
 * 远端 changes 应用回本地。
 * 返回 { books, settingsPatch, orphans, deletedBookFps, extrasPatch }
 * extrasPatch 只含被远端改动的表（stats/vocab/podcastSubs/podcastProgress/aiChats），
 * 调用方按需落盘；找不到书的 progress/notes 进 orphans 待导入后应用。
 */
function applyChangesToBooks(books, changes, localByKey, base, localExtras) {
  let result = (books || []).map(b => ({ ...b, notes: [...(b.notes || [])], bookmarks: [...(b.bookmarks || [])] }));
  const byFp = () => new Map(result.map(b => [b.fingerprint, b]));
  let settingsPatch = null;
  const orphans = [];
  const deletedBookFps = [];
  const ex = localExtras || {};
  const extrasPatch = {};
  const statsDays = { ...((ex.stats && ex.stats.days) || {}) };
  let vocab = [...(ex.vocab || [])];
  let subs = [...(ex.podcastSubs || [])];
  const podProg = { ...(ex.podcastProgress || {}) };
  const aiChats = { ...(ex.aiChats || {}) };

  const sorted = [...changes].sort((a, b) =>
    (a.table === 'books' ? 0 : 1) - (b.table === 'books' ? 0 : 1));

  for (const remote of sorted) {
    const local = localByKey[changeKey(remote)] || null;
    const merged = mergeChange(local, remote, base[changeKey(remote)]);
    if (merged.action === 'keep') continue;
    const c = merged.action === 'keepBoth' ? merged.extra : merged.change;

    if (c.table === 'user_settings') {
      if (!c.deleted_at && c.payload) {
        const { playHistory, ...rest } = c.payload;
        settingsPatch = { ...rest, settingsUpdatedAt: c.updated_at };
        if (playHistory) extrasPatch.playHistory = mergeHistory(ex.playHistory, playHistory);
      }
      continue;
    }
    if (c.table === 'reading_stats') {
      if (!c.deleted_at && c.date) {
        statsDays[c.date] = Math.max(statsDays[c.date] || 0, c.read_seconds || 0);
        extrasPatch.stats = { days: statsDays };
      }
      continue;
    }
    if (c.table === 'vocab') {
      const vid = (c.extra && c.extra.id) || c.id.slice('vocab:'.length);
      vocab = vocab.filter(v => (v.id || hashId(v.word)) !== vid && 'vocab:' + (v.id || hashId(v.word)) !== c.id);
      if (!c.deleted_at) {
        vocab.push(c.extra && c.extra.word ? { ...c.extra } : {
          id: vid, word: c.word, meaning: c.definition, context: c.context,
          reps: c.review_stage || 0, dueAt: c.next_review_at || 0, at: c.updated_at,
        });
      }
      extrasPatch.vocab = vocab;
      continue;
    }
    if (c.table === 'podcast_subs') {
      subs = subs.filter(s => 'podcast:' + hashId(s.url || s.feedUrl) !== c.id);
      if (!c.deleted_at) {
        subs.push(c.extra && (c.extra.url || c.extra.feedUrl) ? { ...c.extra }
          : { url: c.feed_url, name: c.title, coverUrl: c.cover_url });
      }
      extrasPatch.podcastSubs = subs;
      continue;
    }
    if (c.table === 'podcast_progress') {
      if (!c.deleted_at && c.episode_guid) {
        podProg[c.episode_guid] = {
          posSec: c.position_sec || 0, durSec: c.duration_sec || 0,
          done: !!c.finished, updatedAt: c.updated_at,
        };
        extrasPatch.podcastProgress = podProg;
      }
      continue;
    }
    if (c.table === 'ai_chats') {
      if (!c.deleted_at) {
        const key = c.book_id || '__general__';
        const list = [...(aiChats[key] || [])];
        if (!list.some(m => m.at === c.created_at && m.content === c.content)) {
          list.push({ role: c.role, content: c.content, at: c.created_at });
          list.sort((a, b) => (a.at || 0) - (b.at || 0));
          aiChats[key] = list.slice(-200);
          extrasPatch.aiChats = aiChats;
        }
      }
      continue;
    }
    if (c.table === 'books') {
      const bookFp = c.id.slice('book:'.length);
      if (c.deleted_at) {
        result = result.filter(b => b.fingerprint !== bookFp);
        deletedBookFps.push(bookFp);
      } else {
        const existing = byFp().get(bookFp);
        if (existing) {
          Object.assign(existing, {
            title: c.title, author: c.author, category: c.shelf_category,
            pinned: !!c.pinned, finished: !!c.finished, metaUpdatedAt: c.updated_at,
            r2FileKey: c.r2_file_key || existing.r2FileKey || null,
          });
        } else {
          result.unshift({
            id: 'book_sync_' + bookFp, fingerprint: bookFp,
            title: c.title, author: c.author, format: c.format,
            chapters: c.chapters, chars: c.chars, chapterParas: [], totalParas: 0,
            category: c.shelf_category || '未分类',
            addedAt: c.added_at || c.updated_at, lastReadAt: c.last_read_at || 0,
            pinned: !!c.pinned, finished: !!c.finished,
            progress: { chapter: 0, paragraph: 0, updatedAt: c.updated_at },
            bookmarks: [], notes: [], syncedOnly: true, metaUpdatedAt: c.updated_at,
            r2FileKey: c.r2_file_key || null,
          });
        }
      }
      continue;
    }
    const fp = fpOf(c);
    const book = fp ? byFp().get(fp) : null;
    if (!book) { if (!c.deleted_at) orphans.push(c); continue; }
    if (c.table === 'reading_progress' && !c.deleted_at) {
      const p = { chapter: c.chapter_index || 0, paragraph: c.offset || 0, updatedAt: c.updated_at };
      if (c.mode === 'listen') {
        book.listenProgress = p;
        book.lastListenAt = Math.max(book.lastListenAt || 0, c.updated_at);
      } else {
        book.progress = p;
        book.lastReadAt = Math.max(book.lastReadAt || 0, c.updated_at);
      }
    } else if (c.table === 'notes' && c.type === 'bookmark') {
      book.bookmarks = book.bookmarks.filter(m => bookmarkId(fp, m) !== c.id);
      if (!c.deleted_at) {
        const { fingerprint, ...mark } = c.extra || {};
        book.bookmarks.push(Object.keys(mark).length ? mark
          : { chapter: c.chapter_index, paragraph: c.paragraph, excerpt: c.quote, at: c.updated_at });
      }
    } else if (c.table === 'notes') {
      const noteId = (c.extra && c.extra.id) || c.id.split(':').slice(2).join(':');
      book.notes = book.notes.filter(n => n.id !== noteId);
      if (!c.deleted_at) {
        const { fingerprint, ...note } = c.extra || {};
        book.notes.push(Object.keys(note).length
          ? { ...note, updatedAt: c.updated_at }
          : {
            id: noteId, kind: c.type, chapter: c.chapter_index, paragraph: c.paragraph,
            excerpt: c.quote, text: c.content, color: c.color, at: c.updated_at,
            updatedAt: c.updated_at,
          });
      }
    }
  }
  return { books: result, settingsPatch, orphans, deletedBookFps, extrasPatch };
}

/**
 * 同步引擎解析：后台 featureFlags.syncV1 明确 true/false 时以它为准
 * （灰度开启 / 远程回退），未配置时用本地状态（默认 legacy）。
 */
function resolveSyncEngine(state, remoteConfig) {
  const flags = (remoteConfig && remoteConfig.featureFlags) || {};
  if (flags.syncV1 === true) return 'v1';
  if (flags.syncV1 === false) return 'legacy';
  return state && state.syncEngine === 'v1' ? 'v1' : 'legacy';
}

module.exports = {
  buildChanges, diffChanges, mergeChange, applyChangesToBooks,
  resolveSyncEngine, changeKey, hashId, percentOf,
};
