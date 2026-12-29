'use strict';
/**
 * 知阅 AI — 阅读颜色自定义（纯逻辑，可 node 测试）
 * 预设色板 + 十六进制自定义（背景色/文字颜色），与主题预设共存：
 * 选了自定义色即覆盖主题对应颜色（夜间主题同样生效），清空则跟随主题。
 */

/** 背景预设色板 */
const BG_PRESETS = [
  { key: '', label: '跟随主题', bg: null },
  { key: '#FFFFFF', label: '纯白', bg: '#FFFFFF' },
  { key: '#F7F3EA', label: '米白', bg: '#F7F3EA' },
  { key: '#F3E9D2', label: '羊皮纸', bg: '#F3E9D2' },
  { key: '#EDE0C8', label: '暖黄', bg: '#EDE0C8' },
  { key: '#E8EFE3', label: '浅绿', bg: '#E8EFE3' },
  { key: '#DCE8D4', label: '护眼绿', bg: '#DCE8D4' },
  { key: '#E3EAF2', label: '浅蓝', bg: '#E3EAF2' },
  { key: '#F2E3E3', label: '浅粉', bg: '#F2E3E3' },
  { key: '#E8E4DA', label: '浅灰', bg: '#E8E4DA' },
  { key: '#2B2620', label: '深棕', bg: '#2B2620' },
  { key: '#14181A', label: '纯黑', bg: '#14181A' },
];

/** 文字预设色板 */
const TEXT_PRESETS = [
  { key: '', label: '跟随主题', color: null },
  { key: '#26221C', label: '墨黑', color: '#26221C' },
  { key: '#3A352C', label: '深灰', color: '#3A352C' },
  { key: '#5A4A32', label: '深棕', color: '#5A4A32' },
  { key: '#1A3C34', label: '深绿', color: '#1A3C34' },
  { key: '#2C3E50', label: '藏青', color: '#2C3E50' },
  { key: '#6B5B73', label: '灰紫', color: '#6B5B73' },
  { key: '#C9CFD1', label: '浅灰', color: '#C9CFD1' },
  { key: '#F7F3EA', label: '米白', color: '#F7F3EA' },
];

/**
 * 规范化十六进制颜色：支持 #RGB / RGB / #RRGGBB / RRGGBB，返回 #RRGGBB 大写；
 * 空字符串返回 ''（表示跟随主题）；非法返回 null。
 */
function normalizeHex(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return '';
  const m = raw.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!m) return null;
  let hex = m[1].toUpperCase();
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  return '#' + hex;
}

function isValidHex(input) {
  return normalizeHex(input) !== null;
}

/** 相对亮度 0~1（sRGB），非法颜色返回 null */
function luminance(hex) {
  const norm = normalizeHex(hex);
  if (!norm) return null;
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(norm.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 对比度 1~21（WCAG），任一非法返回 null */
function contrastRatio(hexA, hexB) {
  const la = luminance(hexA);
  const lb = luminance(hexB);
  if (la == null || lb == null) return null;
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * 把自定义色叠加到主题上：bgCustom 覆盖 bg/bar，textCustom 覆盖 text。
 * 非法/为空的自定义值忽略（跟随主题），不抛错。
 * v0.5.6 对比度兜底：自定义浅色背景叠在夜间主题上时，夜间浅色字会落在
 * 浅底上看不见（录屏实测）。按背景明暗派生整套可读配色：
 * 文字对比度 <4.5 自动换深/浅字，sub/line/accent/onAccent 同步派生，
 * 保证任意主题×自定义组合正文/面板/选中态都可读。
 */
function applyCustomColors(baseTheme, settings) {
  const theme = { ...(baseTheme || {}) };
  const bg = settings ? normalizeHex(settings.bgCustom) : '';
  const text = settings ? normalizeHex(settings.textCustom) : '';
  if (bg) {
    theme.bg = bg; theme.bar = bg;
    const dark = luminance(bg) < 0.18;
    if (contrastRatio(bg, theme.text) < 4.5) theme.text = dark ? '#E8EDED' : '#2B2620';
    if (contrastRatio(bg, theme.sub) < 3) theme.sub = dark ? '#9AA5A8' : '#7A7264';
    theme.line = dark ? '#3A4347' : '#DDD5C2';
    if (contrastRatio(bg, theme.accent) < 3) {
      theme.accent = dark ? '#8FD0B4' : '#1A3C34';
      theme.onAccent = dark ? '#10201A' : '#FFFFFF';
    }
  }
  if (text && contrastRatio(theme.bg, text) >= 3) theme.text = text;
  return theme;
}

module.exports = {
  BG_PRESETS, TEXT_PRESETS, normalizeHex, isValidHex,
  luminance, contrastRatio, applyCustomColors,
};
