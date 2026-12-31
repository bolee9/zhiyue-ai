import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { parseBook, bookStats } from './parsers';
import { addSeconds } from './stats';
import { migrateSettings } from './sources';
import { migrateTtsSettings } from './ttsConfig';
import { migrateReaderLayout } from './pagination';
import { listenProgressPatch, readProgressPatch } from './listen';
import { splitSettingsSecrets, mergeSettingsSecrets, hasPlainSecrets } from './secureSecrets';
import { secureGetJson, secureSetJson, SETTINGS_SECRETS_KEY } from './secureStore';

const META_KEY = 'zhiyue.books.v1';
const SETTINGS_KEY = 'zhiyue.settings.v1';
const WISHLIST_KEY = 'zhiyue.wishlist.v1';
const SEARCH_HISTORY_KEY = 'zhiyue.searchHistory.v1';
const AI_CHATS_KEY = 'zhiyue.aiChats.v1';
const STATS_KEY = 'zhiyue.stats.v1';
const VOCAB_KEY = 'zhiyue.vocab.v1';
const PODCAST_SUBS_KEY = 'zhiyue.podcastSubs.v1';
const PODCAST_PROGRESS_KEY = 'zhiyue.podcastProgress.v1';
const GENERATED_PODCASTS_KEY = 'zhiyue.generatedPodcasts.v1';
const PLAY_HISTORY_KEY = 'zhiyue.playHistory.v1';
const PODCAST_EPISODES_CACHE_KEY = 'zhiyue.podcastEpisodesCache.v1';
const GEN_QUEUE_KEY = 'zhiyue.podcastGenQueue.v1';
const BOOK_DIR = FileSystem.documentDirectory + 'books/';
const COVER_DIR = FileSystem.documentDirectory + 'covers/';
const IMAGE_DIR = FileSystem.documentDirectory + 'images/';

async function ensureDir() {
  const info = await FileSystem.getInfoAsync(BOOK_DIR);
  if (!info.exists) await FileSystem.makeDirectoryAsync(BOOK_DIR, { intermediates: true });
  const cinfo = await FileSystem.getInfoAsync(COVER_DIR);
  if (!cinfo.exists) await FileSystem.makeDirectoryAsync(COVER_DIR, { intermediates: true });
}

/** 保存 EPUB 真实封面到本地，返回封面文件名（无封面返回 ''） */
/** 保存 EPUB 内嵌图片到 images/<bookId>/，返回图片名列表 */
async function saveImages(bookId, images) {
  const names = [];
  for (const img of images || []) {
    if (!img.base64) continue;
    const dir = IMAGE_DIR + bookId + '/';
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    await FileSystem.writeAsStringAsync(dir + img.name, img.base64,
      { encoding: FileSystem.EncodingType.Base64 });
    names.push(img.name);
  }
  return names;
}

async function saveCover(bookId, cover) {
  if (!cover || !cover.base64) return '';
  await ensureDir();
  const name = bookId + '.' + (cover.ext || 'jpg');
  await FileSystem.writeAsStringAsync(COVER_DIR + name, cover.base64,
    { encoding: FileSystem.EncodingType.Base64 });
  return name;
}

async function getJson(key, fallback) {
  const raw = await AsyncStorage.getItem(key);
  return raw ? JSON.parse(raw) : fallback;
}
async function setJson(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

function hashContent(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
}

export async function listBooks() {
  return getJson(META_KEY, []);
}

async function saveMeta(books) {
  await setJson(META_KEY, books);
}

/** 同步层写回书架元数据 */
export async function saveBooksMeta(books) {
  await saveMeta(books);
}

/** 导入：读取文件 -> 解析 -> 去重 -> 落盘。返回 {book, duplicate} */
export async function importBook(uri, fileName) {
  await ensureDir();
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  const parsed = await parseBook(bytes.buffer, fileName);
  const stats = bookStats(parsed);
  const fingerprint = hashContent(parsed.title + parsed.author + stats.chars +
    (parsed.chapters[0]?.paragraphs[0] || ''));

  const books = await listBooks();
  const dup = books.find(b => b.fingerprint === fingerprint);
  if (dup && !dup.syncedOnly) return { book: dup, duplicate: true };
  if (dup && dup.syncedOnly) {
    // 同步占位书：写入正文并接上已同步的进度/笔记/书签
    const { cover: fillCover, images: fillImages, ...fillContent } = parsed;
    await saveImages(dup.id, fillImages);
    await FileSystem.writeAsStringAsync(BOOK_DIR + dup.id + '.json', JSON.stringify(fillContent));
    const filled = {
      ...dup, syncedOnly: false, coverFile: await saveCover(dup.id, fillCover),
      chapterParas: parsed.chapters.map(c => c.paragraphs.length),
      totalParas: stats.paragraphs, chapters: stats.chapters, chars: stats.chars,
    };
    await saveMeta(books.map(b => (b.id === dup.id ? filled : b)));
    return { book: filled, duplicate: false };
  }

  const id = 'book_' + Date.now().toString(36);
  const contentPath = BOOK_DIR + id + '.json';
  const { cover, images, ...content } = parsed;
  await saveImages(id, images);
  await FileSystem.writeAsStringAsync(contentPath, JSON.stringify(content));
  const coverFile = await saveCover(id, cover);

  const book = {
    id, fingerprint,
    title: parsed.title, author: parsed.author, format: parsed.format,
    chapters: stats.chapters, chars: stats.chars,
    chapterParas: parsed.chapters.map(c => c.paragraphs.length),
    totalParas: stats.paragraphs,
    category: '未分类', addedAt: Date.now(), lastReadAt: 0, coverFile,
    pinned: false, finished: false,
    progress: { chapter: 0, paragraph: 0, updatedAt: Date.now() },
    listenProgress: null, lastListenAt: 0, // 听书独立进度（与阅读分开，v0.4.8）
    bookmarks: [], notes: [],
  };
  books.unshift(book);
  await saveMeta(books);
  return { book, duplicate: false };
}

export async function loadBookContent(id) {
  const raw = await FileSystem.readAsStringAsync(BOOK_DIR + id + '.json');
  return JSON.parse(raw);
}

export async function deleteBook(id) {
  return deleteBooks([id]);
}

export async function deleteBooks(ids) {
  const set = new Set(ids);
  const all = await listBooks();
  const books = all.filter(b => !set.has(b.id));
  await saveMeta(books);
  for (const id of ids) {
    await FileSystem.deleteAsync(BOOK_DIR + id + '.json', { idempotent: true });
    const victim = all.find(b => b.id === id);
    if (victim && victim.coverFile) {
      await FileSystem.deleteAsync(COVER_DIR + victim.coverFile, { idempotent: true });
    }
    await FileSystem.deleteAsync(IMAGE_DIR + id, { idempotent: true });
  }
}

export async function updateBook(id, patch) {
  const books = await listBooks();
  const i = books.findIndex(b => b.id === id);
  if (i < 0) return null;
  books[i] = { ...books[i], ...patch };
  await saveMeta(books);
  return books[i];
}

/** 批量更新（移动分类 / 标记已读完等） */
export async function updateBooks(ids, patch) {
  const set = new Set(ids);
  const books = (await listBooks()).map(b => (set.has(b.id) ? { ...b, ...patch } : b));
  await saveMeta(books);
  return books;
}

/** 阅读进度落盘。syncOn（同步进度开关）开时才同时写听书进度，默认互不覆盖。 */
export async function saveProgress(id, chapter, paragraph, syncOn) {
  return updateBook(id, readProgressPatch({ chapter, paragraph }, !!syncOn));
}

/** 听书进度落盘（独立于阅读）。syncOn 开时才同时写阅读进度。 */
export async function saveListenProgress(id, chapter, paragraph, syncOn) {
  return updateBook(id, listenProgressPatch({ chapter, paragraph }, !!syncOn));
}

/* ---------------- 笔记 / 划线（存书元数据 notes[]） ---------------- */
/** note: {id, kind:'highlight'|'note'|'ai', chapter, paragraph, excerpt, text, at} */
export async function addNote(bookId, note) {
  const books = await listBooks();
  const book = books.find(b => b.id === bookId);
  if (!book) return null;
  const notes = [...(book.notes || []),
    { id: 'note_' + Date.now().toString(36), at: Date.now(), ...note }];
  return updateBook(bookId, { notes });
}

/** 更新一条笔记/划线（如改色、补笔记），patch 合并 */
export async function updateNote(bookId, noteId, patch) {
  const books = await listBooks();
  const book = books.find(b => b.id === bookId);
  if (!book) return null;
  const notes = (book.notes || []).map(n => (n.id === noteId ? { ...n, ...patch } : n));
  return updateBook(bookId, { notes });
}

export async function deleteNote(bookId, noteId) {
  const books = await listBooks();
  const book = books.find(b => b.id === bookId);
  if (!book) return null;
  return updateBook(bookId, { notes: (book.notes || []).filter(n => n.id !== noteId) });
}

/* ---------------- 想读收藏 / 搜索历史 / AI 对话 / 阅读统计 ---------------- */
export const loadWishlist = () => getJson(WISHLIST_KEY, []);
export const saveWishlist = list => setJson(WISHLIST_KEY, list);
export const loadSearchHistory = () => getJson(SEARCH_HISTORY_KEY, []);
export const saveSearchHistory = list => setJson(SEARCH_HISTORY_KEY, list);
export const loadAiChats = () => getJson(AI_CHATS_KEY, {});
export const saveAiChats = chats => setJson(AI_CHATS_KEY, chats);
/** 清空某本书 AI 对话：删键并落盘（旧版只写空数组且异步竞态会复活） */
export async function clearAiChat(bookId) {
  const chats = await loadAiChats();
  delete chats[bookId];
  await saveAiChats(chats);
}
export const loadPodcastSubs = () => getJson(PODCAST_SUBS_KEY, null);
export const savePodcastSubs = subs => setJson(PODCAST_SUBS_KEY, subs);
export const loadGeneratedPodcasts = () => getJson(GENERATED_PODCASTS_KEY, []);
export const saveGeneratedPodcasts = list => setJson(GENERATED_PODCASTS_KEY, list);
export const loadPodcastProgress = () => getJson(PODCAST_PROGRESS_KEY, {});
export const savePodcastProgress = p => setJson(PODCAST_PROGRESS_KEY, p);
export const loadStats = () => getJson(STATS_KEY, { days: {} });
export const loadVocab = () => getJson(VOCAB_KEY, []);
export const saveVocab = list => setJson(VOCAB_KEY, list);
export const saveStats = stats => setJson(STATS_KEY, stats);
export const loadPlayHistory = () => getJson(PLAY_HISTORY_KEY, { entries: [], deleted: {} });
export const savePlayHistory = h => setJson(PLAY_HISTORY_KEY, h);
/** 播客节目本地缓存（subId -> {episodes, fetchedAt}）：进页先显缓存防闪烁消失 */
export const loadPodcastEpisodesCache = () => getJson(PODCAST_EPISODES_CACHE_KEY, {});
export const savePodcastEpisodesCache = c => setJson(PODCAST_EPISODES_CACHE_KEY, c);
/** 双人播客后台生成队列（持久化状态，重启恢复排队） */
export const loadGenQueue = () => getJson(GEN_QUEUE_KEY, []);
export const saveGenQueue = q => setJson(GEN_QUEUE_KEY, q);

export async function recordReadingSeconds(seconds, mode) {
  const stats = addSeconds(await loadStats(), seconds, Date.now(), mode);
  await saveStats(stats);
  return stats;
}

/* ---------------- 设置 ---------------- */
export const DEFAULT_SETTINGS = {
  fontSize: 19, lineHeight: 1.75, theme: 'paper', // paper | night | eye（行距微信读书式 1.75）
  fontFamily: 'default', // default | serif | sans
  paraSpacing: 14, marginH: 22, fontWeight: '400',
  bgCustom: '', textCustom: '', // 自定义背景/文字颜色（空=跟随主题）
  // readerLayoutV2 由 migrateReaderLayout 写入，不放默认值，否则旧用户迁移不触发
  ttsEngine: 'system', // system | cloud（旧字段，与当前语音配置同步）
  ttsProxyUrl: '', ttsVoice: 'zh-CN-XiaoxiaoNeural', ttsSpeed: 1.0,
  // ttsConfigs/ttsActiveConfigId 由 migrateTtsSettings 生成（旧单代理自动迁移），
  // 不放默认值，否则会掩盖旧配置导致迁移不触发
  sleepTimer: 'off', // off | 15 | 30 | 60 | chapter
  syncReadListenProgress: false, // 听书/阅读进度同步开关（默认关：独立保存互不覆盖）
  miniPlayerAlwaysShow: false, // 旧字段保留兼容（v0.6.7 起 mini 改 B 站式悬浮窗，×停播）
  miniPlayerEnabled: true, // mini 播放器总开关（关=彻底不显示小窗，全屏播放页仍可用）
  podcastHosts: null, // 双人播客主播 {a,b:{platform,voiceId,name,persona}}，空=默认 claire×alex
  podcastStyle: 'explain', // explain|academic|casual|debate
  podcastMinutes: 10, // 5|10|20
  podcastSynthMode: 'dual', // dual=双音色逐段（音色生效/可单句重录）| moss=MOSS 双人模型
  podcastIntroOutro: true, // 片头片尾提示音（顺序播放）
  ttsSkipTitle: true, // 跳过章节标题朗读（默认跳过=旧行为，关掉则先读标题）
  ttsParaPauseMs: 0, // 段落间停顿毫秒（0/300/600/1000）
  // v0.5.3 拆工具箱按场景归位：场景功能默认开、直接可用，开关收进对应设置分区；
  // 护眼提醒/每日提醒涉及打扰，仍默认关；脑洞实验模块仍默认关。
  featDict: true, featVocab: true, featAudiobook: true, featSleep: true,
  featEyeCare: false, eyeCareMin: 30, featDualPage: true, featMindmap: true,
  featSummaryHead: true, featQuiz: true, featRoleVoicing: true,
  featVoiceCompanion: true, featQuoteCard: true, featTranslation: true,
  featDailyReminder: false, reminderHour: 21, reminderMinute: 0,
  featSourceAuto: true,
  // v0.5 脑洞版可选模块（默认关，用户在脑洞版页内逐个开启；AI 按次手动触发）
  featBrainChat: false, featBrainScene: false, featBrainGraph: false,
  featBrainRewrite: false, featBrainDebate: false, featBrainReport: false,
  // 智能语音开关默认值（默认关，播放器侧接入时读取）
  ttsDialogueVoice: false, ttsAdaptiveSpeed: false,
  aiBaseUrl: '', aiApiKey: '', aiModel: '',
  readMode: 'page', // page 原生分页 | scroll 上下滚动
  pageFlipStyle: 'native', // v0.6.12 起仅原生阅读，旧 sim/slide/none 加载时迁移
  firstLineIndent: 0, // 首行缩进字数 0 | 2（v0.5.7）
  readerBrightness: 1, // 阅读页亮度 0.3~1（页内遮罩，不改系统亮度）
  paperTexture: 'none', // 纸张纹理预设 key（core/readerChrome）
  readerPerBook: false, // 排版仅应用到当前书籍
  bookReaderSettings: {}, // bookId -> 排版覆盖（readerPerBook 开时生效）
  autoFlipSec: 0, // 自动翻页间隔秒 0=关
  readerBrightnessFollowSystem: false, // 亮度跟随系统（关遮罩，不调暗）
  readerCustomPreset: null, // 用户保存的 Aa 预设 {fontSize,lineHeight,marginH}
  sourcesEnabled: {}, // 无内置书源：全部由用户在书源中心手动添加
  customSources: [], sourceStatus: {}, sourceOrder: [],
  dailyGoalMin: 30,
  shelfView: 'grid', shelfSort: 'recentRead',
  driveAutoBackup: false, // Google Drive 自动备份（默认关，v0.6.0）
  driveAutoWifiOnly: true, // 自动备份仅 Wi-Fi（默认开）
};

export async function loadSettings() {
  const saved = await getJson(SETTINGS_KEY, {});
  // v0.5.2 密钥迁移：旧明文密钥迁入 Keychain 并清除明文（幂等）
  let secrets = await secureGetJson(SETTINGS_SECRETS_KEY);
  if (hasPlainSecrets(saved)) {
    const split = splitSettingsSecrets(saved);
    const ok = await secureSetJson(SETTINGS_SECRETS_KEY, { ...(secrets || {}), ...split.secrets });
    if (ok) { await setJson(SETTINGS_KEY, split.plain); secrets = { ...(secrets || {}), ...split.secrets }; }
  }
  const mergedSaved = mergeSettingsSecrets(saved, secrets);
  // v0.3.3 迁移：清除旧内置源记录，保留用户手动源（幂等）
  // v0.3.4 迁移：旧单语音代理 -> 多平台语音配置（幂等）
  // v0.3.5 迁移：旧默认版式 -> 微信读书式行距/边距/段距（幂等，用户改过的不动）
  const merged = { ...DEFAULT_SETTINGS, ...mergedSaved };
  // v0.5.3 一次性迁移：旧版工具箱功能默认关导致场景入口不可见，首次升级统一开启
  // 场景功能（之后用户在各设置分区关掉会保留，不再被迁移覆盖）。
  if (saved.sceneFeaturesV053 !== true) {
    Object.assign(merged, {
      sceneFeaturesV053: true,
      featDict: true, featVocab: true, featAudiobook: true, featSleep: true,
      featDualPage: true, featMindmap: true, featSummaryHead: true,
      featQuiz: true, featRoleVoicing: true, featVoiceCompanion: true,
      featQuoteCard: true, featTranslation: true, featSourceAuto: true,
    });
    delete merged.featIntel; // 简报中心已删除，播客只在听书→播客
  }
  // v0.6.12 迁移：旧版翻页（仿真/滑动/无动画）已剔除，存量值迁原生，
  // 阅读进度锚点（章/段）不动；单书排版覆盖里的旧值同样迁。
  if (merged.pageFlipStyle !== 'native') merged.pageFlipStyle = 'native';
  delete merged.readerBrightnessGesture; // v0.6.12 左侧上下滑调亮度已删
  if (merged.bookReaderSettings) {
    Object.values(merged.bookReaderSettings).forEach(o => {
      if (o && o.pageFlipStyle && o.pageFlipStyle !== 'native') o.pageFlipStyle = 'native';
    });
  }
  return migrateReaderLayout(migrateTtsSettings(migrateSettings(merged)));
}

export async function saveSettings(settings) {
  const { plain, secrets } = splitSettingsSecrets(settings);
  const ok = await secureSetJson(SETTINGS_SECRETS_KEY, secrets);
  // Keychain 不可用时降级明文保存，避免密钥丢失（正常设备走 Keychain）
  await setJson(SETTINGS_KEY, ok ? plain : settings);
}

/* ---------------- 备份 / 恢复 / 缓存 ---------------- */
/** 导出完整备份（含书籍正文），返回 JSON 字符串 */
export async function exportBackup() {
  const books = await listBooks();
  const contents = {};
  const covers = {};
  const bookImages = {};
  for (const b of books) {
    try { contents[b.id] = await loadBookContent(b.id); } catch (e) { /* 正文缺失则跳过 */ }
    try {
      const dir = IMAGE_DIR + b.id + '/';
      const names = await FileSystem.readDirectoryAsync(dir);
      bookImages[b.id] = {};
      for (const name of names) {
        bookImages[b.id][name] = await FileSystem.readAsStringAsync(dir + name,
          { encoding: FileSystem.EncodingType.Base64 });
      }
    } catch (e) { /* 无内嵌图片 */ }
    if (b.coverFile) {
      try {
        covers[b.id] = await FileSystem.readAsStringAsync(COVER_DIR + b.coverFile,
          { encoding: FileSystem.EncodingType.Base64 });
      } catch (e) { /* 封面缺失则跳过 */ }
    }
  }
  return JSON.stringify({
    app: 'zhiyue-ai', version: 4, exportedAt: new Date().toISOString(),
    books, contents, covers, bookImages,
    settings: splitSettingsSecrets(await loadSettings()).plain, // 备份不含密钥
    wishlist: await loadWishlist(),
    searchHistory: await loadSearchHistory(),
    aiChats: await loadAiChats(),
    stats: await loadStats(),
    vocab: await loadVocab(), // v0.6.0 补：生词本进备份
    podcastSubs: await loadPodcastSubs(),
    podcastProgress: await loadPodcastProgress(),
    generatedPodcasts: await loadGeneratedPodcasts(),
    playHistory: await loadPlayHistory(),
  });
}

/** 从备份 JSON 恢复（覆盖现有数据）。返回恢复的书籍数 */
export async function importBackup(jsonText) {
  let data;
  try { data = JSON.parse(jsonText); } catch (e) { throw new Error('备份文件不是有效的 JSON'); }
  if (!data || data.app !== 'zhiyue-ai' || !Array.isArray(data.books)) {
    throw new Error('不是知阅 AI 的备份文件');
  }
  await ensureDir();
  for (const b of data.books) {
    const content = data.contents && data.contents[b.id];
    if (content) {
      await FileSystem.writeAsStringAsync(BOOK_DIR + b.id + '.json', JSON.stringify(content));
    }
    const imgs = data.bookImages && data.bookImages[b.id];
    if (imgs) {
      const dir = IMAGE_DIR + b.id + '/';
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      for (const [name, b64] of Object.entries(imgs)) {
        await FileSystem.writeAsStringAsync(dir + name, b64,
          { encoding: FileSystem.EncodingType.Base64 });
      }
    }
    const coverB64 = data.covers && data.covers[b.id];
    if (coverB64 && b.coverFile) {
      await FileSystem.writeAsStringAsync(COVER_DIR + b.coverFile, coverB64,
        { encoding: FileSystem.EncodingType.Base64 });
    }
  }
  await saveMeta(data.books);
  if (data.settings) await saveSettings(migrateTtsSettings(migrateSettings({ ...DEFAULT_SETTINGS, ...data.settings })));
  if (data.wishlist) await saveWishlist(data.wishlist);
  if (data.searchHistory) await saveSearchHistory(data.searchHistory);
  if (data.aiChats) await saveAiChats(data.aiChats);
  if (data.stats) await saveStats(data.stats);
  if (Array.isArray(data.vocab)) await saveVocab(data.vocab);
  if (data.podcastSubs) await savePodcastSubs(data.podcastSubs);
  if (data.podcastProgress) await savePodcastProgress(data.podcastProgress);
  if (Array.isArray(data.generatedPodcasts)) await saveGeneratedPodcasts(data.generatedPodcasts);
  if (data.playHistory) await savePlayHistory(data.playHistory);
  return data.books.length;
}

/** 缓存占用（字节）：cacheDirectory 下文件总大小 */
export async function cacheSize() {
  try {
    const names = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
    let total = 0;
    for (const n of names) {
      const info = await FileSystem.getInfoAsync(FileSystem.cacheDirectory + n);
      if (info.exists && !info.isDirectory) total += info.size || 0;
    }
    return total;
  } catch (e) { return 0; }
}

export async function clearCache() {
  const names = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
  for (const n of names) {
    await FileSystem.deleteAsync(FileSystem.cacheDirectory + n, { idempotent: true });
  }
}
