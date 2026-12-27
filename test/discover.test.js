'use strict';
/* 找书逻辑测试：OPDS Atom 解析（用户手动添加的书源） */
const assert = require('assert');
const { parseOpds } = require('../src/core/discover');

// OPDS 解析：acquisition epub、相对链接、子目录导航、实体解码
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
