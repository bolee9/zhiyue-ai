'use strict';
const assert = require('assert');
const {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, addSubscription, removeSubscription,
  saveProgress, resumePosition, formatTime,
} = require('../src/core/podcast');
const { pointToOffset, rangeRects, toLocalPoint, handleDragPoint } = require('../src/core/selection');

let n = 0;
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// ---- 播客 RSS 解析 ----
const xml = `<?xml version="1.0"?><rss><channel><title><![CDATA[情报中心]]></title>
<item><title>日报 2026-12-28</title><guid>intel-2026-12-28</guid>
<pubDate>Mon, 28 Dec 2026 08:00:00 +0800</pubDate>
<enclosure url="https://example.com/a.mp3" type="audio/mpeg"/>
<itunes:duration>06:12</itunes:duration><description>今日 &amp; 要点</description></item>
<item><title>无音频条目</title><guid>x</guid></item>
<item><title>周报</title><enclosure url='https://example.com/b.mp3'/>
<itunes:duration>3723</itunes:duration></item>
</channel></rss>`;
const feed = parsePodcastFeed(xml);
eq(feed.title, '情报中心');
eq(feed.episodes.length, 2, '无 enclosure 条目应过滤');
eq(feed.episodes[0].url, 'https://example.com/a.mp3');
eq(feed.episodes[0].durationSec, 372);
eq(feed.episodes[0].desc, '今日 & 要点');
eq(feed.episodes[1].durationSec, 3723);
eq(feed.episodes[1].id, 'https://example.com/b.mp3', '无 guid 用 url');

// ---- 订阅管理 ----
eq(DEFAULT_PODCAST_SUBS.length, 1);
let r = addSubscription(DEFAULT_PODCAST_SUBS, 'https://example.com/feed.xml', '我的播客');
eq(r.added, true); eq(r.subs.length, 2);
r = addSubscription(r.subs, 'https://example.com/feed.xml');
eq(r.added, false, '重复 URL 去重');
r = addSubscription(r.subs, '不是网址');
eq(r.added, false, '非法 URL 拒绝');
eq(removeSubscription(r.subs, 'intel').length, 1, '默认订阅可删');

// ---- 进度记忆 ----
let prog = saveProgress({}, 'ep1', 123.7, 600);
eq(resumePosition(prog, 'ep1'), 123);
prog = saveProgress(prog, 'ep1', 590, 600);
eq(resumePosition(prog, 'ep1'), 0, '播完清零不续播');
eq(prog.ep1.done, true);
eq(formatTime(3723), '1:02:03'); eq(formatTime(65), '1:05');

// ---- 选区坐标校准 ----
// 容器原点偏移（状态栏/安全区）：页面坐标减原点
eq(toLocalPoint(122, 220, { x: 0, y: 44 }), { x: 122, y: 176 });
eq(toLocalPoint(50, 60, null), { x: 50, y: 60 });
// 手柄增量拖动：基准文字点 + 位移，不受圆点偏移影响
eq(handleDragPoint({ x: 100, y: 200 }, 19, 0), { x: 119, y: 200 });
eq(handleDragPoint({ x: 100, y: 200 }, 0, -33), { x: 100, y: 167 });

// 坐标往返：rects 中心点 -> pointToOffset 应回到同一偏移（各字号）
const para = '阅读模式点击复制存在乱跳不精准问题，需要逐字校准坐标映射关系。'.repeat(3);
for (const fontSize of [16, 19, 22, 26]) {
  const marginH = 22, linePx = fontSize * 1.75;
  const capacity = (390 - marginH * 2) / fontSize;
  const items = [{ para: 0, text: para, start: 0, end: para.length }];
  const lines = Math.ceil(para.length / Math.floor(capacity));
  const frames = [{ x: marginH, y: 76, w: 390 - marginH * 2, h: lines * linePx }];
  const metrics = { fontSize, linePx, charsPerLine: Math.floor(capacity), capacity, marginH };
  for (const off of [0, 5, 17, 40, 80]) {
    const rects = rangeRects(items, frames, metrics,
      { startPara: 0, startOffset: off, endPara: 0, endOffset: off + 1 });
    assert.ok(rects.length >= 1, 'rect exists');
    const cx = rects[0].x + rects[0].w / 2, cy = rects[0].y + rects[0].h / 2;
    const back = pointToOffset(items, frames, metrics, cx, cy);
    assert.ok(Math.abs(back.offset - off) <= 1,
      `往返偏移 fontSize=${fontSize} off=${off} back=${back.offset}`);
    n++;
    // 带容器原点偏移时：页面坐标先转本地再映射，结果一致
    const origin = { x: 0, y: 47 };
    const lp = toLocalPoint(cx + origin.x, cy + origin.y, origin);
    const back2 = pointToOffset(items, frames, metrics, lp.x, lp.y);
    eq(back2.offset, back.offset, '原点校准后一致');
  }
}

console.log('v046 tests passed:', n, 'assertions');
