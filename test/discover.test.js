'use strict';
/* 找书逻辑测试：Gutendex 响应形状（按公开 API 文档）+ OPDS Atom 解析 */
const assert = require('assert');
const { gutendexUrl, normalizeGutenbergBook, parseOpds } = require('../src/core/discover');

// 1) Gutendex URL 构造
assert.strictEqual(gutendexUrl('', 'zh'), 'https://gutendex.com/books?languages=zh');
assert(gutendexUrl('红楼梦', 'zh,en').includes('search=%E7%BA%A2%E6%A5%BC%E6%A2%A6'));

// 2) Gutendex 书目归一化：优先 epub
const book = normalizeGutenbergBook({
  id: 24264, title: '紅樓夢', authors: [{ name: 'Cao, Xueqin' }],
  languages: ['zh'], download_count: 1234,
  formats: {
    'application/epub+zip': 'https://www.gutenberg.org/ebooks/24264.epub3.images',
    'text/plain; charset=utf-8': 'https://www.gutenberg.org/files/24264/24264-0.txt',
    'text/html': 'https://www.gutenberg.org/files/24264/24264-h/24264-h.htm',
  },
});
assert.strictEqual(book.download.ext, 'epub');
assert.strictEqual(book.author, 'Cao, Xueqin');
const txtOnly = normalizeGutenbergBook({ id: 1, title: 'T', authors: [], languages: ['en'],
  formats: { 'text/plain; charset=us-ascii': 'https://x/y.txt' } });
assert.strictEqual(txtOnly.download.ext, 'txt');
const none = normalizeGutenbergBook({ id: 2, title: 'T', authors: [], languages: [], formats: {} });
assert.strictEqual(none.download, null);

// 3) OPDS 解析：acquisition epub、相对链接、子目录导航、实体解码
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
<title>我的书源 &amp; 目录</title>
<entry>
  <title>三体 &amp; 地球往事</title>
  <author><name>刘慈欣</name></author>
  <summary>科幻小说</summary>
  <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/books/santi.epub"/>
  <link rel="http://opds-spec.org/image" type="image/jpeg" href="/covers/santi.jpg"/>
</entry>
<entry>
  <title>古典文学</title>
  <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="catalog/classic.xml"/>
</entry>
<entry>
  <title>纯文本书</title>
  <link rel="http://opds-spec.org/acquisition/open-access" type="text/plain" href="https://example.com/a.txt"/>
</entry>
</feed>`;
const feed = parseOpds(xml, 'https://example.com/opds/root.xml');
assert.strictEqual(feed.title, '我的书源 & 目录');
assert.strictEqual(feed.entries.length, 3);
assert.strictEqual(feed.entries[0].title, '三体 & 地球往事');
assert.strictEqual(feed.entries[0].author, '刘慈欣');
assert.strictEqual(feed.entries[0].download.url, 'https://example.com/books/santi.epub');
assert.strictEqual(feed.entries[0].download.ext, 'epub');
assert.strictEqual(feed.entries[1].download, null);
assert.strictEqual(feed.entries[1].navUrl, 'https://example.com/opds/catalog/classic.xml');
assert.strictEqual(feed.entries[2].download.ext, 'txt');

console.log('找书逻辑测试通过 ✅');
