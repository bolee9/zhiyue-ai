'use strict';
const assert = require('assert');
const fs = require('fs');
const { HEADING_SCALE, readerTextStyles } = require('../src/core/readerTextStyle');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// 锁定样式：同输入同输出，字段齐全且冻结
const input = { fontSize: 19, lineHeight: 1.75, fontWeight: '400', fontFamily: 'serif', color: '#222' };
const a = readerTextStyles(input); const b = readerTextStyles({ ...input });
assert.deepStrictEqual(a, b); n++;
ok(a.length === 4 && HEADING_SCALE.length === 4, '四级标题样式');
ok(a.every(s => Object.isFrozen(s)), '样式冻结不可动画后改');
ok(a[0].fontSize === 19 && a[0].lineHeight === 19 * 1.75, '正文字号行高锁定');
ok(a[1].fontSize === 19 * 1.35 && a[1].lineHeight === 19 * 1.75 * 1.25 && a[1].fontWeight === '700', '标题缩放与行高倍率统一');
ok(a.every(s => s.fontFamily === 'serif' && s.textAlign === 'left' && s.includeFontPadding === false), '字体/对齐/内边距锁定，无 justify');
ok(readerTextStyles({ ...input, fontWeight: '600' })[0].fontWeight === '600', '字重锁定');
ok(readerTextStyles({ ...input, fontWeight: undefined })[0].fontWeight === '400', '字重默认400');

// 源码级锁定：单一来源、同簇结构、无异步测量回写
const src = fs.readFileSync(__dirname + '/../src/screens/ReaderScreen.js', 'utf8');
ok(src.includes("from '../core/readerTextStyle'"), 'ReaderScreen 用锁定样式模块');
ok(!src.includes("textAlign: 'justify'"), '正文无 justify 两端对齐');
ok(!src.includes('adjustsFontSizeToFit'), '无 adjustsFontSizeToFit');
ok(!src.includes('onTextLayout'), '无 onTextLayout 重排');
ok(!src.includes('\\u3000'), '首行缩进不再用全角空格（与占位View统一）');
ok(!src.includes('paddingRight: 2'), 'segRow 行宽不再少2px');
ok(src.includes('renderClusterRow') && src.includes('PlainSegText'), '邻页与当前页同字形簇结构');
ok((src.match(/allowFontScaling=\{false\}/g) || []).length >= 2, '簇文本锁定系统字号缩放');
ok(src.includes('plainSegStyle(paraText)'), '预渲染按段落原文判标题层级');
const plainSeg = src.slice(src.indexOf('const PlainSegText'), src.indexOf('const PlainSegText') + 300);
ok(!plainSeg.includes('onLayout'), '预渲染簇无 onLayout 异步测量');

console.log('v061 ok', n);
// 追加：继续收听卡片与顶栏
const listen = fs.readFileSync(__dirname + '/../src/screens/ListenScreen.js', 'utf8');
ok(listen.includes('styles.nowRow') && listen.includes('flexShrink: 0'), '右侧圆形播放按钮固定不被挤出');
ok(listen.includes('allowFontScaling={false}>{timeText}'), '已听/剩余完整文案整行显示不截断');
ok(listen.includes('styles.historyBtn') && listen.includes('podcastGenRow'), '顶栏固定历史|⋯，AI生成移入播客视图');
ok(listen.indexOf('AI 生成') > listen.indexOf('podcastGenRow'), 'AI生成不在标题栏');
console.log('v061 listen ok');
