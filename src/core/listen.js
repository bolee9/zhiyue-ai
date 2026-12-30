'use strict';
/**
 * 知阅 AI — 听书独立进度纯逻辑（可 node 测试，不依赖 RN）
 *
 * 语音播报独立成块：听书进度（book.listenProgress）与阅读进度
 * （book.progress）分开保存，互不覆盖；仅当用户开启
 * settings.syncReadListenProgress 时才互相跟随（默认关）。
 * 旧书无 listenProgress 时，首次听书从阅读进度起步（迁移兼容），
 * 此后两条进度各自独立推进。
 */

function normPos(pos) {
  if (!pos) return null;
  const chapter = Math.max(0, Math.floor(Number(pos.chapter) || 0));
  const paragraph = Math.max(0, Math.floor(Number(pos.paragraph) || 0));
  return { chapter, paragraph };
}

function samePos(a, b) {
  const x = normPos(a); const y = normPos(b);
  return !!x && !!y && x.chapter === y.chapter && x.paragraph === y.paragraph;
}

/** 阅读打开位置：永远是阅读进度，不受听书影响（同步开关开时由 App 层跟随听书） */
function resolveReadStart(book) {
  return normPos(book && book.progress) || { chapter: 0, paragraph: 0 };
}

/**
 * 听书开始位置：
 * - 同步开关开：跟随阅读进度
 * - 关：用独立听书进度；旧书无听书进度则从阅读进度起步
 */
function resolveListenStart(book, syncOn) {
  if (syncOn) return resolveReadStart(book);
  return normPos(book && book.listenProgress) || resolveReadStart(book);
}

/** 听书推进 -> 书元数据补丁。同步关时绝不碰 progress。 */
function listenProgressPatch(pos, syncOn, now) {
  const p = normPos(pos) || { chapter: 0, paragraph: 0 };
  const at = now || Date.now();
  const patch = {
    listenProgress: { ...p, updatedAt: at },
    lastListenAt: at,
  };
  if (syncOn) {
    patch.progress = { ...p, updatedAt: at };
    patch.lastReadAt = at;
  }
  return patch;
}

/** 阅读翻页 -> 书元数据补丁。同步关时绝不碰 listenProgress。 */
function readProgressPatch(pos, syncOn, now) {
  const p = normPos(pos) || { chapter: 0, paragraph: 0 };
  const at = now || Date.now();
  const patch = {
    progress: { ...p, updatedAt: at },
    lastReadAt: at,
  };
  if (syncOn) {
    patch.listenProgress = { ...p, updatedAt: at };
    patch.lastListenAt = at;
  }
  return patch;
}

/** 听书进度百分比 0~1（按每章段落数；无数据退化按章） */
function listenProgressRatio(book) {
  if (!book) return 0;
  const pos = normPos(book.listenProgress) || normPos(book.progress);
  if (!pos) return 0;
  if (Array.isArray(book.chapterParas) && book.totalParas > 0) {
    let done = pos.paragraph;
    for (let i = 0; i < Math.min(pos.chapter, book.chapterParas.length); i++) {
      done += book.chapterParas[i];
    }
    return Math.min(1, done / book.totalParas);
  }
  if (book.chapters > 0) return Math.min(1, pos.chapter / book.chapters);
  return 0;
}

function listenProgressText(book) {
  if (!book) return '';
  if (!book.listenProgress && !book.lastListenAt) return '未听过';
  const pct = Math.round(listenProgressRatio(book) * 100);
  const ch = (normPos(book.listenProgress) || normPos(book.progress) || { chapter: 0 }).chapter;
  return '听至第 ' + (ch + 1) + ' 章 · ' + pct + '%';
}

/** 最近收听：有听书记录的书按 lastListenAt 倒序 */
function recentListenBooks(books, limit) {
  return (books || [])
    .filter(b => b && !b.syncedOnly && (b.lastListenAt || b.listenProgress))
    .sort((a, b) => (b.lastListenAt || 0) - (a.lastListenAt || 0))
    .slice(0, limit || 10);
}

/** 听书书架：本机有正文的书，最近听的在前，其余按最近阅读/添加 */
function listenShelfBooks(books) {
  return (books || [])
    .filter(b => b && !b.syncedOnly)
    .sort((a, b) => {
      const la = a.lastListenAt || 0; const lb = b.lastListenAt || 0;
      if (la !== lb) return lb - la;
      return (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0);
    });
}

/**
 * 迷你播放器显示状态（旧版逻辑，v0.6.7 起由 core/miniPlayer 取代，保留兼容旧单测）：
 * - 旧规矩 × 只隐藏（已被新规矩 ×停播覆盖，App 不再调用本函数）
 * - 切底部导航/分类不自动重现（hidden 不随 tab 变化清除）
 * - 用户主动进阅读/播放器页时清除 hidden 重新显示，恢复原章节进度
 * - 常驻开关开：忽略 hidden 始终显示（用户自选）
 */
function shouldShowMiniPlayer({ hasSession, hidden, alwaysShow, fullscreenOpen }) {
  if (!hasSession || fullscreenOpen) return false;
  if (alwaysShow) return true;
  return !hidden;
}


/** v0.6.8 章节收听状态：heard 已听（当前章之前）| current | todo */
function chapterListenState(book, chapterIndex) {
  const pos = normPos(book && book.listenProgress) || normPos(book && book.progress);
  const cur = pos ? pos.chapter : 0;
  if (chapterIndex < cur) return 'heard';
  if (chapterIndex === cur) return 'current';
  return 'todo';
}

module.exports = {
  chapterListenState,
  normPos, samePos, resolveReadStart, resolveListenStart,
  listenProgressPatch, readProgressPatch,
  listenProgressRatio, listenProgressText,
  recentListenBooks, listenShelfBooks, shouldShowMiniPlayer,
};
