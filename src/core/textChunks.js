'use strict';
/**
 * 朗读文本切分（纯逻辑，player / 预取 / 离线缓存 / 导出共用，保证缓存键与播放一致）。
 *
 * 首片段切短（约 120 字）：每段的第一片段合成耗时约减半，点播/跳转/段间衔接
 * 都更快出声；后续片段仍约 280 字，减少请求数与拼接点。
 * 一致性：splitLongParagraph 默认即带首片段上限，chapterChunks 逐段调用同一函数，
 * 因此离线缓存、预取、正式播放切出的片段逐字相同，缓存必命中。
 */
const CHUNK_MAX = 280;
const FIRST_CHUNK_MAX = 120;

/** 按标点后切分（连续标点与闭引号归前段），拼接恒等于原文，不丢字 */
function splitAfter(t, puncts) {
  const closers = '”’」』）)]';
  const out = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    if (!puncts.includes(t[i])) continue;
    let j = i + 1;
    while (j < t.length && (puncts.includes(t[j]) || closers.includes(t[j]))) j++;
    out.push(t.slice(start, j));
    start = j;
    i = j - 1;
  }
  if (start < t.length) out.push(t.slice(start));
  return out.length ? out : [t];
}

/** 把文本拆成不可再分的原子单元（句 -> 分句 -> 硬切），拼接恒等于原文 */
function atomicUnits(t, hardMax) {
  let units = splitAfter(t, '。！？；…');
  units = units.flatMap(u => u.length > hardMax ? splitAfter(u, '，,、：:') : [u]);
  const out = [];
  for (const u of units) {
    if (u.length <= hardMax) { out.push(u); continue; }
    // 无标点的超长串：硬切（优先在上限附近的空格处断，避免切碎英文单词）
    let rest = u;
    while (rest.length > hardMax) {
      let cut = hardMax;
      const sp = rest.lastIndexOf(' ', hardMax);
      if (sp > hardMax * 0.6) cut = sp + 1;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) out.push(rest);
  }
  return out;
}

/**
 * 长段切分：第一片段 <= firstMaxLen（默认 120，传 0 关闭切短），其余 <= maxLen。
 * 切分不丢字：chunks.join('') === text。
 */
function splitLongParagraph(text, maxLen = CHUNK_MAX, firstMaxLen = FIRST_CHUNK_MAX) {
  const t = String(text || '');
  const firstMax = firstMaxLen && firstMaxLen > 0 && firstMaxLen < maxLen
    ? firstMaxLen : maxLen;
  if (t.length <= firstMax) return [t];
  const units = atomicUnits(t, firstMax);
  const chunks = [];
  let cur = '';
  for (const u of units) {
    const limit = chunks.length === 0 ? firstMax : maxLen;
    if (cur && (cur + u).length > limit) { chunks.push(cur); cur = u; }
    else cur += u;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** 一章全部朗读片段（段落顺序、长段切分，与播放队列完全一致） */
function chapterChunks(chapter) {
  const out = [];
  for (const p of (chapter && chapter.paragraphs) || []) {
    if (typeof p === 'string' && p.startsWith('\u0001IMG:')) continue; // 朗读跳过图片段
    for (const c of splitLongParagraph(p)) if (c.trim()) out.push(c);
  }
  return out;
}

module.exports = { splitLongParagraph, chapterChunks, CHUNK_MAX, FIRST_CHUNK_MAX };
