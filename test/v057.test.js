'use strict';
const assert = require('assert');
const rc = require('../src/core/readerChrome');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// 面板高度 40~45% / 上拉展开
ok(rc.PANEL_RATIO >= 0.40 && rc.PANEL_RATIO <= 0.45, '面板40-45%屏高');
ok(rc.panelHeight(800, false) === 352, '默认面板高');
ok(rc.panelHeight(800, true) > rc.panelHeight(800, false), '上拉展开更高');
ok(rc.READER_TABS.length === 5, '底部5图标');
ok(rc.READER_TABS.map(t => t.key).join() === 'toc,book,progress,brightness,aa', '五栏顺序');

// 滑杆映射
ok(rc.sliderValue(0, 14, 28, 1) === 14 && rc.sliderValue(1, 14, 28, 1) === 28, '字号滑杆两端');
ok(rc.sliderValue(0.5, 14, 28, 1) === 21, '字号滑杆中点');
ok(rc.sliderValue(0.5, 1.5, 2.1, 0.05) === 1.8, '行距浮点步长无尾差');
ok(rc.sliderValue(-1, 14, 28, 1) === 14 && rc.sliderValue(2, 14, 28, 1) === 28, '滑杆clamp');
ok(Math.abs(rc.sliderRatio(21, 14, 28) - 0.5) < 1e-9, '值转比例');
ok(rc.sliderRatio(0.3, 0.3, 1) === 0 && rc.sliderRatio(1, 0.3, 1) === 1, '亮度比例两端');

// 剩余时长
ok(rc.remainingMinutes(40000, 0) === 100, '剩余分钟估算');
ok(rc.remainingMinutes(40000, 1) === 0, '读完剩余0');
ok(rc.formatRemaining(40000, 0.5).includes('50 分钟'), '剩余文案分钟');
ok(rc.formatRemaining(400000, 0).includes('小时'), '剩余文案小时');
ok(rc.formatRemaining(1000, 1) === '已读完', '读完文案');

// 目录层级
ok(rc.tocLevel('第一卷 风起') === 0, '卷层级');
ok(rc.tocLevel('第12章 转折') === 1, '章层级');
ok(rc.tocLevel('第3节 细节') === 2, '节层级');
ok(rc.tocLevel('一、背景') === 2, '中文序号层级');
ok(rc.tocLevel('1.2 方法') === 2, '数字小节层级');
ok(rc.tocLevel('随便一个标题') === 1, '未知按章不误缩');

// 纸张纹理
ok(rc.PAPER_TEXTURES.length >= 5, '纹理预设数');
ok(rc.paperTexture('rice').bg === '#F7F3EA', '米纸底色');
ok(rc.paperTexture('不存在').key === 'none', '未知纹理退纯色');

// 单书排版合并/拆分
const base = { fontSize: 19, theme: 'paper', readerPerBook: true,
  bookReaderSettings: { b1: { fontSize: 22 } } };
ok(rc.effectiveSettings(base, 'b1').fontSize === 22, '单书覆盖生效');
ok(rc.effectiveSettings(base, 'b2').fontSize === 19, '他书不受覆盖');
ok(rc.effectiveSettings({ ...base, readerPerBook: false }, 'b1').fontSize === 19, '开关关走全局');
// 单书模式改字号：只写覆盖，不动全局；改主题写全局
const eff = rc.effectiveSettings(base, 'b1');
const next = rc.applyReaderSettings(base, 'b1', { ...eff, fontSize: 24, theme: 'night' });
ok(next.fontSize === 19 && next.bookReaderSettings.b1.fontSize === 24, '单书字号只入覆盖');
ok(next.theme === 'night', '主题仍全局');
// 全局模式改字号：写全局并清旧覆盖
const g = rc.applyReaderSettings({ ...base, readerPerBook: false }, 'b1',
  { ...base, readerPerBook: false, fontSize: 20 });
ok(g.fontSize === 20 && !('fontSize' in g.bookReaderSettings.b1), '全局改字号清覆盖');
// 无变更不产生覆盖
const same = rc.applyReaderSettings({ fontSize: 19 }, 'b1', { fontSize: 19 });
ok(!same.bookReaderSettings, '无变更不写覆盖');

// 进度滑杆章节映射
ok(rc.chapterAtRatio(0, 100) === 0 && rc.chapterAtRatio(1, 100) === 99, '进度章节两端');
ok(rc.chapterAtRatio(0.5, 100) === 50, '进度章节中点');
ok(rc.chapterAtRatio(0.5, 0) === 0, '无章节安全');

console.log('v057 ok', n);

// ---- 生词本重构 ----
const vocab = require('../src/core/vocab');
ok(!vocab.isTooLongForVocab('字'.repeat(20)), '20字可入生词本');
ok(vocab.isTooLongForVocab('字'.repeat(21)), '超20字长句拦截');
const vlist = [
  { id: '1', word: 'apple', meaning: '苹果', bookTitle: '甲书', dueAt: 0 },
  { id: '2', word: 'banana', meaning: '香蕉', bookTitle: '乙书', dueAt: 9999999999999 },
  { id: '3', word: 'cat', meaning: '猫', bookTitle: '甲书', dueAt: 0, mastered: true },
];
ok(vocab.filterVocab(vlist, { status: 'due', now: 1000 }).length === 1, '待复习筛选排除已掌握');
ok(vocab.filterVocab(vlist, { status: 'mastered' }).length === 1, '已掌握筛选');
ok(vocab.filterVocab(vlist, { bookTitle: '甲书' }).length === 2, '按书筛选');
ok(vocab.filterVocab(vlist, { query: '香蕉' }).length === 1, '搜索释义');
ok(vocab.vocabBooks(vlist).join() === '甲书,乙书', '书籍清单去重');
ok(vocab.flashcardQueue(vlist, [], 1000).map(v => v.id).join() === '1', '闪卡只出到期未掌握');
ok(vocab.flashcardQueue(vlist, ['1'], 1000).length === 0, '闪卡本轮不重复');
const aiParsed = vocab.parseAiVocab('好的 {"phonetic":"/ˈæpl/","meaning":"n. 苹果","usage":"例句"}');
ok(aiParsed.phonetic.includes('æpl') && aiParsed.meaning.includes('苹果'), 'AI词条解析');
let aiThrew = false;
try { vocab.parseAiVocab('没有JSON'); } catch (e) { aiThrew = true; }
ok(aiThrew, 'AI格式异常抛错不假装');
ok(vocab.vocabAiPrompt(vlist[0]).includes('apple'), 'AI提示带生词');
const csv = vocab.vocabToCsv([{ word: 'a"b', meaning: 'x,y', bookTitle: '甲书' }]);
ok(csv.includes('"a""b"') && csv.split('\n').length === 2, 'CSV转义与表头');
const tsv = vocab.vocabToAnkiTsv([{ word: 'apple', phonetic: '/ˈæpl/', meaning: '苹果',
  usage: 'eat\napple', bookTitle: '甲 书' }]);
ok(tsv.split('\t').length === 3 && tsv.includes('<br>') && tsv.endsWith('甲_书'), 'Anki tsv三列');
const { addVocab, dueVocab } = require('../src/core/advanced');
ok(addVocab([], { word: '字'.repeat(21) }).length === 0, 'addVocab长句不入库');
const added = addVocab([], { word: 'apple', bookId: 'b1', chapter: 2, paragraph: 3 });
ok(added[0].bookId === 'b1' && added[0].chapter === 2 && added[0].mastered === false,
  '生词带出处定位');
ok(dueVocab([{ dueAt: 0, mastered: true }], 1000).length === 0, '已掌握不进待复习');
console.log('v057 vocab ok');
