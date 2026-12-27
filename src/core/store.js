import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { parseBook, bookStats } from './parsers';

const META_KEY = 'zhiyue.books.v1';
const SETTINGS_KEY = 'zhiyue.settings.v1';
const BOOK_DIR = FileSystem.documentDirectory + 'books/';

async function ensureDir() {
  const info = await FileSystem.getInfoAsync(BOOK_DIR);
  if (!info.exists) await FileSystem.makeDirectoryAsync(BOOK_DIR, { intermediates: true });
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
  const raw = await AsyncStorage.getItem(META_KEY);
  return raw ? JSON.parse(raw) : [];
}

async function saveMeta(books) {
  await AsyncStorage.setItem(META_KEY, JSON.stringify(books));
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
  if (dup) return { book: dup, duplicate: true };

  const id = 'book_' + Date.now().toString(36);
  const contentPath = BOOK_DIR + id + '.json';
  await FileSystem.writeAsStringAsync(contentPath, JSON.stringify(parsed));

  const book = {
    id, fingerprint,
    title: parsed.title, author: parsed.author, format: parsed.format,
    chapters: stats.chapters, chars: stats.chars,
    chapterParas: parsed.chapters.map(c => c.paragraphs.length),
    totalParas: stats.paragraphs,
    category: '未分类', addedAt: Date.now(),
    progress: { chapter: 0, paragraph: 0, updatedAt: Date.now() },
    bookmarks: [],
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
  const books = (await listBooks()).filter(b => b.id !== id);
  await saveMeta(books);
  await FileSystem.deleteAsync(BOOK_DIR + id + '.json', { idempotent: true });
}

export async function updateBook(id, patch) {
  const books = await listBooks();
  const i = books.findIndex(b => b.id === id);
  if (i < 0) return null;
  books[i] = { ...books[i], ...patch };
  await saveMeta(books);
  return books[i];
}

export async function saveProgress(id, chapter, paragraph) {
  return updateBook(id, { progress: { chapter, paragraph, updatedAt: Date.now() } });
}

export const DEFAULT_SETTINGS = {
  fontSize: 19, lineHeight: 1.9, theme: 'paper', // paper | night | eye
  ttsEngine: 'system', // system | cloud
  ttsProxyUrl: '', opdsUrl: '', ttsVoice: 'zh-CN-XiaoxiaoNeural', ttsSpeed: 1.0,
};

export async function loadSettings() {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(raw ? JSON.parse(raw) : {}) };
}

export async function saveSettings(settings) {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
