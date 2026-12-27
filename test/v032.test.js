'use strict';
/** v0.3.2 单测：OPDS rel=search 解析 / OpenSearch 模板 / 搜索 URL 构造 */
const assert = require('assert');
const {
  parseOpds, parseOpenSearchTemplate, opdsSearchUrl, knownOpdsSearchTemplate,
} = require('../src/core/discover');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }

// Gutenberg 根目录真实片段（2026-12-27 实测）：rel=search 指向 osd-books.xml
const GUTENBERG_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
<id>http://www.gutenberg.org/ebooks.opds/</id><title>Project Gutenberg</title>
<link rel="search" type="application/opensearchdescription+xml" title="Project Gutenberg Catalog Search" href="https://www.gutenberg.org/catalog/osd-books.xml"/>
<link rel="self" type="application/atom+xml;profile=opds-catalog" href="/ebooks.opds/"/>
<entry><title>Popular</title>
<link type="application/atom+xml;profile=opds-catalog" rel="subsection" href="/ebooks/search.opds/?sort_order=downloads"/>
</entry></feed>`;

check('parseOpds 提取 feed 级 rel=search', () => {
  const feed = parseOpds(GUTENBERG_FEED, 'https://www.gutenberg.org/ebooks.opds/');
  assert.strictEqual(feed.searchLink.href, 'https://www.gutenberg.org/catalog/osd-books.xml');
  assert.ok(feed.searchLink.type.includes('opensearchdescription'));
  assert.strictEqual(feed.entries.length, 1);
});

check('parseOpds 相对 search href 补全、entry 内 link 不误判为搜索', () => {
  const xml = `<feed><title>我的书库</title>
    <link rel="search" type="application/atom+xml" href="/opds/search?q={searchTerms}"/>
    <entry><title>某书</title><link rel="search" href="/should-not-win"/></entry></feed>`;
  const feed = parseOpds(xml, 'https://nas.local/opds/');
  assert.strictEqual(feed.searchLink.href, 'https://nas.local/opds/search?q={searchTerms}');
});

check('无 rel=search 时 searchLink 为 null', () => {
  const feed = parseOpds('<feed><title>x</title><entry><title>a</title></entry></feed>', 'https://a.b/');
  assert.strictEqual(feed.searchLink, null);
});

check('parseOpenSearchTemplate 优先 atom/opds 类型的 Url', () => {
  const osd = `<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
    <Url type="text/html" template="https://x.example/search?q={searchTerms}"/>
    <Url type="application/atom+xml;profile=opds-catalog" template="https://x.example/opds/search?q={searchTerms}&amp;count={count?}"/>
    </OpenSearchDescription>`;
  assert.strictEqual(parseOpenSearchTemplate(osd),
    'https://x.example/opds/search?q={searchTerms}&count={count?}');
});

check('parseOpenSearchTemplate 无可用模板返回空', () => {
  assert.strictEqual(parseOpenSearchTemplate('<OpenSearchDescription/>'), '');
  assert.strictEqual(parseOpenSearchTemplate('<html>404</html>'), '');
});

check('opdsSearchUrl 填词并去掉可选参数', () => {
  assert.strictEqual(
    opdsSearchUrl('https://x.example/opds/search?q={searchTerms}&count={count?}&lang={language?}', '红楼梦'),
    'https://x.example/opds/search?q=' + encodeURIComponent('红楼梦'));
  assert.strictEqual(
    opdsSearchUrl('https://x.example/search/{searchTerms}', 'pride & prejudice'),
    'https://x.example/search/pride%20%26%20prejudice');
  assert.strictEqual(opdsSearchUrl('https://x.example/no-template', 'a'), '');
  assert.strictEqual(opdsSearchUrl('', 'a'), '');
});

check('knownOpdsSearchTemplate: Gutenberg 回退、其他域名不臆测', () => {
  assert.strictEqual(knownOpdsSearchTemplate('https://www.gutenberg.org/ebooks.opds/'),
    'https://www.gutenberg.org/ebooks/search.opds/?query={searchTerms}');
  assert.strictEqual(knownOpdsSearchTemplate('https://nas.local/opds/'), '');
  assert.strictEqual(knownOpdsSearchTemplate(''), '');
});

console.log(`\nv032: ${passed} checks passed`);
