'use strict';
/** 朗读文本切分（纯逻辑，player 与离线缓存共用，保证缓存键与播放一致） */
function splitLongParagraph(text, maxLen = 280) {
  const t = String(text || '');
  if (t.length <= maxLen) return [t];
  const sentences = t.match(/[^。！？；…]+[。！？；…]?/g) || [t];
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > maxLen && cur) { chunks.push(cur); cur = s; }
    else cur += s;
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

module.exports = { splitLongParagraph, chapterChunks };
