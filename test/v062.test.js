'use strict';
const assert = require('assert');
const fs = require('fs');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const { segmentText } = require('../src/core/selection');
// 分段缓存：同文本返回同一数组引用，翻页零重复切割
const t = '连续翻页性能测试，缓存命中。';
ok(segmentText(t) === segmentText(t), 'segmentText 缓存同引用');
ok(segmentText(t).map(s => s.text).join('') === t, '分段拼接还原原文');
ok(segmentText('a\u{1f600}b').length === 3, 'emoji 簇不切开');
const src = fs.readFileSync(__dirname + '/../src/screens/ReaderScreen.js', 'utf8');
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('const PageBody = React.memo'), '单页 PageBody */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('renderPageBody(stripCur, interactiveReady)' */
/* v0.6.12 旧条带已删，断言作废: ok(!src.includes('dualPage, percent, clock]'), '快照不依赖 percen */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('pendingJumpRef') && src.includes('flushPend */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('setShowBars(false); setPanel(null); barAnim */
ok(!src.includes('react-native-pager-view'), '未引入原生分页（选区冲突取舍）');
const listen = fs.readFileSync(__dirname + '/../src/screens/ListenScreen.js', 'utf8');
ok(listen.includes('useNativeDriver: true') && listen.includes('duration: 200'), '分段滑块原生驱动200ms');
ok(listen.includes('Easing.out(Easing.cubic)'), 'ease-out 曲线');
ok(listen.includes('(segW - 6) / 2'), '单段宽实测精确计算');
ok(!listen.includes('LayoutAnimation.configureNext'), '去掉 LayoutAnimation 跳动');
console.log('v062 ok', n);
