// 知阅 AI 设计语言：米白底、深绿点缀、墨色文字、克制阴影（参照微信读书的气质）
export const COLORS = {
  paper: '#F7F3EA',
  card: '#FFFFFF',
  ink: '#26221C',
  sub: '#8A8378',
  faint: '#B9B2A4',
  line: '#E9E2D2',
  accent: '#1A3C34',
  accentSoft: '#E3EDE7',
  gold: '#C49A4C',
  danger: '#B3402E',
};

export const THEMES = {
  paper: { key: 'paper', name: '米白', bg: '#F7F3EA', text: '#2B2620', sub: '#8A8378',
           bar: '#FFFDF7', accent: '#1A3C34', highlight: 'rgba(196,154,76,0.22)', line: '#E9E2D2' },
  eye: { key: 'eye', name: '护眼', bg: '#DCE8D4', text: '#2E3B2E', sub: '#71806E',
         bar: '#EDF3E6', accent: '#2F5D3A', highlight: 'rgba(47,93,58,0.16)', line: '#C4D6BC' },
  night: { key: 'night', name: '夜间', bg: '#14181A', text: '#C9CFD1', sub: '#6B7478',
           bar: '#1E2427', accent: '#7FB69E', highlight: 'rgba(127,182,158,0.20)', line: '#2A3134' },
};

// 封面配色：[深色, 浅色]，用分层色块模拟渐变（不引入新原生依赖）
export const COVER_PALETTES = [
  ['#17352E', '#2C5A4C'], ['#4A3A22', '#7A5F36'], ['#27364F', '#43597E'],
  ['#552A2A', '#7E4242'], ['#2F4A38', '#4C7257'], ['#3B3050', '#5D4E7A'],
  ['#5C4326', '#8A683C'], ['#1F3A44', '#35606E'],
];

export function coverPalette(book) {
  const s = String(book?.id || book?.title || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return COVER_PALETTES[h % COVER_PALETTES.length];
}

/** 阅读进度百分比 0~1。优先用每章段落数精确计算，旧书退化为按章估算。 */
export function bookProgressRatio(book) {
  if (!book) return 0;
  const { chapter = 0, paragraph = 0 } = book.progress || {};
  if (Array.isArray(book.chapterParas) && book.totalParas > 0) {
    let done = paragraph;
    for (let i = 0; i < Math.min(chapter, book.chapterParas.length); i++) done += book.chapterParas[i];
    return Math.min(1, done / book.totalParas);
  }
  if (book.chapters > 0) return Math.min(1, chapter / book.chapters);
  return 0;
}

export function formatChars(n) {
  if (!n) return '';
  return n >= 10000 ? (n / 10000).toFixed(1) + ' 万字' : n + ' 字';
}

/** 字体档位：系统字体名（iOS/Android 通用族名），不打包字体文件 */
export const FONT_OPTIONS = [
  { key: 'default', label: '默认', family: undefined },
  { key: 'serif', label: '宋体风格', family: 'serif' },
  { key: 'sans', label: '黑体风格', family: 'sans-serif' },
];

export function fontFamilyOf(settings) {
  const opt = FONT_OPTIONS.find(o => o.key === (settings && settings.fontFamily));
  return opt ? opt.family : undefined;
}

/** 自定义背景色板（预设）；夜间主题下不生效 */
export const BG_PRESETS = [
  { key: '', label: '跟随主题', bg: null },
  { key: '#FFFFFF', label: '纯白', bg: '#FFFFFF' },
  { key: '#F7F3EA', label: '米白', bg: '#F7F3EA' },
  { key: '#F3E9D2', label: '羊皮纸', bg: '#F3E9D2' },
  { key: '#E8EFE3', label: '浅绿', bg: '#E8EFE3' },
  { key: '#E3EAF2', label: '浅蓝', bg: '#E3EAF2' },
  { key: '#F2E3E3', label: '浅粉', bg: '#F2E3E3' },
];

/** 解析阅读主题：主题 + 自定义背景覆盖（夜间除外） */
export function resolveTheme(settings) {
  const base = THEMES[(settings && settings.theme)] || THEMES.paper;
  if (settings && settings.bgCustom && base.key !== 'night') {
    return { ...base, bg: settings.bgCustom, bar: settings.bgCustom };
  }
  return base;
}
