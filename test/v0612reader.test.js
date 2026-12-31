'use strict';
/**
 * v0.6.12 阅读器组守卫测试。
 * 纯逻辑（readerBar 翻页迁移）直接断言；Kotlin 与 RN 渲染层无法在
 * node 运行，用源码断言守住关键不变量（独立空行段间距、防缩守卫、
 * 旧条带/原型/亮度手势/重复入口已剔除、底部卡片统一收起接线）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bar = require('../src/core/readerBar');

let n = 0;
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };
const ok = (v, msg) => { assert.ok(v, msg); n++; };
const src = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const reader = src('src/screens/ReaderScreen.js');
const store = src('src/core/store.js');
const kt = src('modules/native-reader/android/src/main/java/expo/modules/nativereader/NativeReaderView.kt');

/* ---- 1. 安卓行重叠：段间距独立空行 + 防缩守卫（源码断言） ---- */
ok(kt.includes('fun appendSpacing(spacingDp: Float)'), 'appendSpacing 独立空行函数');
ok(kt.includes('sb.append("\\u200B")'), '零宽字符承载间距空行');
ok(kt.includes('AbsoluteSizeSpan(1)'), '空行字号压到 1px 自然高度趋零');
ok(kt.includes('FixedLineHeightSpan(max(dp(spacingDp), 1))'), '间距行高精确撑到间距值');
ok(kt.includes('appendSpacing(16f)'), '标题下间距走独立空行');
ok(kt.includes('appendSpacing(style.paraSpacing)'), '段间距走独立空行');
ok(kt.includes('if (heightPx <= natural) return'), 'FixedLineHeightSpan 防缩守卫：只撑高不缩行');
ok(!kt.includes('val s = sb.length - 1'), '旧版间距 span 作用于段末换行已删除');
ok(/sb\.append\("\\n"\)\s*\n\s*val s = sb\.length\s*\n\s*sb\.append\("\\u200B"\)/.test(kt),
  '间距 span 起点在换行之后的零宽字符上，不污染段末行');

/* ---- 2. 旧 JS 条带翻页剔除 + 迁移 ---- */
eq(bar.FLIP_MODES.map(m => m.key), ['native', 'scroll'], '翻页方式只剩原生+上下滚动');
for (const legacy of ['sim', 'slide', 'none', 'prototype', undefined]) {
  eq(bar.flipModeOf({ readMode: 'page', pageFlipStyle: legacy }), 'native',
    '旧翻页样式迁移原生: ' + legacy);
}
eq(bar.flipModeOf({ readMode: 'scroll', pageFlipStyle: 'sim' }), 'scroll',
  '上下滚动保留不被迁移');
eq(bar.settingsForFlipMode('scroll'), { readMode: 'scroll', pageFlipStyle: 'native' });
eq(bar.settingsForFlipMode('sim'), { readMode: 'page', pageFlipStyle: 'native' },
  '旧模式入参也落原生');
const migrated = bar.migrateFlipSettings(
  { pageFlipStyle: 'slide', fontSize: 19, chapter: 3, paragraph: 7 });
eq(migrated.pageFlipStyle, 'native', 'migrateFlipSettings 迁原生');
eq([migrated.fontSize, migrated.chapter, migrated.paragraph], [19, 3, 7],
  '迁移不动其他设置与进度锚点字段');
ok(store.includes("if (merged.pageFlipStyle !== 'native') merged.pageFlipStyle = 'native';"),
  'store 加载迁移旧翻页');
ok(store.includes('bookReaderSettings') && store.includes("o.pageFlipStyle = 'native'"),
  '单书排版覆盖旧值同样迁移');
ok(reader.includes("flipModeOf(settings) === 'native'"),
  'ReaderScreen 按 flipModeOf 读取，残留旧值也走原生');
for (const gone of ['stripAnim', 'createFlipQueue', 'startFlip', 'resetPageAnim',
  'panResponder', 'renderPageBody', 'PageBody', '原生分页原型',
  "pageFlipStyle === 'sim'", "pageFlipStyle || 'slide'", 'dualItems']) {
  ok(!reader.includes(gone), '旧条带/原型已删: ' + gone);
}
ok(reader.includes('原生阅读组件未随当前安装包提供'), '原生模块缺失明确降级说明');
ok(reader.includes('切换上下滚动阅读'), '降级态可切上下滚动继续读');
ok(reader.includes('横屏时原生阅读为单页显示，双页暂不支持'),
  '双页横屏明确降级不假装');
ok(!reader.includes('featDualPage'), 'ReaderScreen 不再读双页开关分页');

/* ---- 3. 「自定义翻页」改名「自定义」：全仓阅读相关处已无该词 ---- */
ok(!reader.includes('自定义翻页'), 'ReaderScreen 无「自定义翻页」');
ok(reader.includes('当前自定义'), 'Aa 预设标识为「当前自定义」');

/* ---- 4. 亮度面板去重 ---- */
const brightPanel = reader.slice(reader.indexOf("{panel === 'brightness'"),
  reader.indexOf("{panel === 'aa'"));
ok(brightPanel.includes('跟随系统亮度'), '亮度面板保留跟随系统');
ok(brightPanel.includes('readerBrightness'), '亮度面板保留滑杆');
ok(!brightPanel.includes('>颜色<') && !brightPanel.includes('>背景<') &&
   !brightPanel.includes('PAPER_TEXTURES'),
  '亮度面板删颜色/背景区');
ok(reader.includes('主题') && reader.includes('纸张'), 'Aa 主题/纸张保留');
ok(!reader.includes('readerBrightnessGesture'), '左侧上下滑开关已删');
ok(!reader.includes('classifyBrightnessGesture') &&
   !reader.includes('brightnessFromDrag'), '亮度手势处理已删');
ok(!('classifyBrightnessGesture' in bar) && !('brightnessFromDrag' in bar),
  'readerBar 亮度手势判定已删');
ok(store.includes('delete merged.readerBrightnessGesture'),
  '存量亮度手势开关加载时清除');

/* ---- 10. 底部卡片统一收起：点横线/下拉/点空白 ---- */
ok(reader.includes('panelHandleResponder'), '统一横线手柄 responder');
ok(reader.includes('g.dy > 36'), '下拉横线收起');
ok(reader.includes('点横线收起'), '点横线收起');
ok(reader.includes('onPress={closePanel}'), '点空白遮罩收起');
ok(reader.includes('const closePanel = () =>'), '统一 closePanel 复位展开态');
eq((reader.match(/panelHandleResponder\.panHandlers/g) || []).length, 1,
  '所有底部弹层共用同一横线手柄');

/* ---- 11. 功能去重：右下 AI/听保留，顶栏与菜单重复项删 ---- */
ok(reader.includes('styles.fabPair'), '右下 AI/听悬浮球保留');
ok(reader.includes("onOpenAi && onOpenAi()"), 'AI 悬浮球接线保留');
ok(reader.includes('search-outline'), '搜索留顶栏');
ok(reader.includes('addBookmark'), '书签留顶栏');
ok(!reader.includes('ellipsis-horizontal'), '「…」菜单按钮已撤');
ok(!reader.includes('moreMenu'), '「…」菜单已删（无不重复项）');
ok(!reader.includes('headset'), '顶栏听书重复项已删');

/* ---- 回归：选区/划线/听读/图片/跨章/边缘返回接线仍在 ---- */
for (const keep of ['onNativeSelection', 'onNativeHighlightTap', 'listenPara',
  'onImageTap', 'onPageSettled', 'EdgeSwipeBack', 'onSelectionEdge',
  'createHighlight', 'jump(chapter - 1', 'jump(chapter + 1']) {
  ok(reader.includes(keep), '回归接线保留: ' + keep);
}

console.log(`v0612 reader tests passed (${n} assertions)`);
