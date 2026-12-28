'use strict';
/** 轻量 Markdown 解析（纯逻辑可单测）：标题/加粗/斜体/代码/列表/引用/链接/分隔线 */
function parseInline(text) {
  const src = String(text || '');
  const out = [];
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\n]+)\*|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\))/g;
  let last = 0, m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) out.push({ type: 'text', text: src.slice(last, m.index) });
    if (m[2] || m[3]) out.push({ type: 'bold', text: m[2] || m[3] });
    else if (m[4]) out.push({ type: 'italic', text: m[4] });
    else if (m[5]) out.push({ type: 'code', text: m[5] });
    else if (m[6]) out.push({ type: 'link', text: m[6], url: m[7] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ type: 'text', text: src.slice(last) });
  return out.length ? out : [{ type: 'text', text: '' }];
}
function parseMarkdown(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let para = [], code = null;
  const flush = () => { if (para.length) { blocks.push({ type: 'paragraph', inline: parseInline(para.join(' ')) }); para = []; } };
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      if (code === null) { flush(); code = []; }
      else { blocks.push({ type: 'codeblock', text: code.join('\n') }); code = null; }
      continue;
    }
    if (code !== null) { code.push(line); continue; }
    const t = line.trim();
    if (!t) { flush(); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) { flush(); blocks.push({ type: 'heading', level: h[1].length, inline: parseInline(h[2]) }); continue; }
    if (/^(-{3,}|\*{3,})$/.test(t)) { flush(); blocks.push({ type: 'hr' }); continue; }
    const indent = line.match(/^[ \t]*/)[0].replace(/\t/g, '  ').length;
    const level = Math.min(4, Math.floor(indent / 2));
    const ul = /^[-*•]\s+(.*)$/.exec(t);
    if (ul) { flush(); blocks.push({ type: 'listItem', marker: '•', level, inline: parseInline(ul[1]) }); continue; }
    const ol = /^(\d+)[.、)]\s*(.*)$/.exec(t);
    if (ol) { flush(); blocks.push({ type: 'listItem', marker: ol[1] + '.', level, inline: parseInline(ol[2]) }); continue; }
    if (/^>\s?/.test(t)) { flush(); blocks.push({ type: 'quote', inline: parseInline(t.replace(/^>\s?/, '')) }); continue; }
    para.push(t);
  }
  if (code !== null) blocks.push({ type: 'codeblock', text: code.join('\n') });
  flush();
  return blocks;
}
module.exports = { parseMarkdown, parseInline };
