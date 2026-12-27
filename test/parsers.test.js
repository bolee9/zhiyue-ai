'use strict';
/* 解析器真实测试：用《认知觉醒》epub + 合成 txt/md/html 样例 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { parseBook, bookStats } = require('../src/core/parsers');

(async () => {
  // 1) EPUB 真实书籍
  const epubPath = path.join(__dirname, '../../audiobook/renzhi-juexing/book.epub');
  const book = await parseBook(fs.readFileSync(epubPath), '认知觉醒.epub');
  const st = bookStats(book);
  console.log('EPUB:', book.title.slice(0, 30), '| 作者', book.author,
              '| 章节', st.chapters, '| 段落', st.paragraphs, '| 字数', st.chars);
  assert(book.author.includes('周岭'));
  assert(st.chapters >= 10 && st.chars > 100000);
  assert(book.chapters.some(c => c.title.includes('自序')));

  // 2) TXT 章节识别
  const txt = '第一章 开始\n这是第一段。\n这是第二段。\n第二章 继续\n新的内容在这里。';
  const b2 = await parseBook(Buffer.from(txt), '小说.txt');
  console.log('TXT 章节:', b2.chapters.map(c => c.title).join(' / '));
  assert.strictEqual(b2.chapters.length, 2);

  // 3) Markdown
  const b3 = await parseBook(Buffer.from('# 我的书\n\n## 第一章\n\n正文**加粗**内容。'), '书.md');
  assert.strictEqual(b3.title, '我的书');
  assert(b3.chapters.map(c => c.paragraphs.join('')).join('').includes('正文加粗内容'));

  // 4) HTML
  const b4 = await parseBook(Buffer.from('<html><head><title>网页书</title></head><body><h1>第一章</h1><p>你好&amp;世界</p></body></html>'), 'a.html');
  assert.strictEqual(b4.title, '网页书');
  assert(b4.chapters[0].paragraphs.join('').includes('你好&世界'));

  // 5) 不支持格式如实报错
  await assert.rejects(parseBook(Buffer.from('x'), 'a.doc'), /DOCX/);
  await assert.rejects(parseBook(Buffer.from('x'), 'a.pdf'), /PDF/);

  console.log('全部解析测试通过 ✅');
})().catch(e => { console.error('测试失败:', e.message); process.exit(1); });
