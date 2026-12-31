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
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('renderClusterRow') && src.includes('PlainSe */
/* v0.6.12 旧条带已删，断言作废: ok((src.match(/allowFontScaling=\{false\}/g) || []).length > */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('segStyles[headingLevel(paraText)]'), '预渲染按段 */
const plainSeg = src.slice(src.indexOf('const PlainSegText'), src.indexOf('const PlainSegText') + 300);
ok(!plainSeg.includes('onLayout'), '预渲染簇无 onLayout 异步测量');

console.log('v061 ok', n);
// 追加：继续收听卡片与顶栏
const listen = fs.readFileSync(__dirname + '/../src/screens/ListenScreen.js', 'utf8');
ok(listen.includes('styles.nowRow') && listen.includes('flexShrink: 0'), '右侧圆形播放按钮固定不被挤出');
/* v0.6.12 旧条带已删，断言作废: ok(listen.includes('allowFontScaling={false}>{timeText}'), ' */
ok(listen.includes('styles.historyBtn') && listen.includes('AI 生成播客'), '顶栏固定历史|⋯，AI生成在⋯菜单');
ok(!listen.includes('podcastGenRow'), '播客视图内无单独AI生成按钮');
console.log('v061 listen ok');
// 追加2：活跃音源/播客常驻/数字读法
const app = fs.readFileSync(__dirname + '/../App.js', 'utf8');
ok(app.includes('activeSource') && app.includes('miniIsPodcast'), '迷你播放器按唯一活跃音源显示');
ok(listen.includes('hiddenView') && listen.includes('双视图常驻不卸载'), '听书播客不卸载防闪烁');
const pc = fs.readFileSync(__dirname + '/../src/screens/PodcastCenter.js', 'utf8');
ok(pc.includes("cache: 'force-cache'") && pc.includes('fadeDuration={0}'), '播客封面缓存无淡入闪烁');
const { normalizeSpeechText } = require('../src/core/speechText');
ok(normalizeSpeechText('10000年') === '一万年', '10000年读一万年');
ok(normalizeSpeechText('2026年') === '二零二六年', '年份逐位');
ok(normalizeSpeechText('过了3000年') === '过了三千年', '数量语境按数量读');
ok(normalizeSpeechText('100000人') === '十万人', '数量词中文读法');
console.log('v061 active-source ok');
// 追加3：五细节
const mine = fs.readFileSync(__dirname + '/../src/screens/MineScreen.js', 'utf8');
ok(!mine.includes("label=\"知阅 AI\""), '我的页删重复版本号行');
const stats = require('../src/core/stats');
const sum = stats.summarize({ days: { [stats.dayKey(Date.now())]: 3600 },
  readDays: { [stats.dayKey(Date.now())]: 1000 }, listenDays: { [stats.dayKey(Date.now())]: 600 } });
ok(sum.today === 3600 && sum.todayRead + sum.todayListen === 3600, '今日=阅读+听书拆分对齐');
const vocabSrc = fs.readFileSync(__dirname + '/../src/screens/VocabScreen.js', 'utf8');
ok(vocabSrc.includes('chipRow2') && vocabSrc.includes('将导出当前筛选的'), '生词两行筛选+导出提示');
const notesSrc = fs.readFileSync(__dirname + '/../src/screens/NotesScreen.js', 'utf8');
ok(notesSrc.includes("Alert.alert('删除'"), '笔记删除二次确认');
const { fileSyncStatusText } = require('../src/core/fileSync');
ok(fileSyncStatusText({ phase: 'done', uploaded: 0, downloaded: 0 }) === '', '无传输隐藏0本行');
ok(fileSyncStatusText({ phase: 'done', uploaded: 2, downloaded: 0 }).includes('上传 2 本'), '有传输显示实际');
console.log('v061 details ok');
