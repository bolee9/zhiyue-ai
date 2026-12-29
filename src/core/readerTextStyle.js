'use strict';
/**
 * 阅读正文锁定样式（v0.6.1 翻页排版抖动消除）。
 * 根因：邻页/翻页中当前页是「整段单 Text + justify 两端对齐」，落定后
 * 当前页换成「逐字形簇 flexWrap 左对齐」，且标题行高倍率、首行缩进
 * 实现（全角空格 vs 占位 View）、行宽（segRow paddingRight:2）三处
 * 不一致——同一页在动画前后用两套几何排版，切页瞬间文字跳动重排。
 * 修复：所有页（邻页预渲染/翻页中/落定选区页/双页右页）共用本模块
 * 唯一一份锁定样式与同一字形簇渲染结构，分页后像素位置恒定；
 * 动画完成不再动态调整字号/行高/边距。无 adjustsFontSizeToFit、
 * 无每页异步测量回写（onLayout 只登记选区帧、不改样式）。
 */
const HEADING_SCALE = [1, 1.35, 1.2, 1.1];

/** 按标题层级 0..3 生成锁定正文样式（纯函数，同输入同输出）。 */
function readerTextStyles({ fontSize, lineHeight, fontWeight, fontFamily, color }) {
  return HEADING_SCALE.map((scale, hl) => Object.freeze({
    color,
    fontSize: fontSize * scale,
    lineHeight: fontSize * lineHeight * (hl ? 1.25 : 1),
    fontFamily,
    fontWeight: hl ? '700' : (fontWeight || '400'),
    textAlign: 'left',
    includeFontPadding: false,
  }));
}

module.exports = { HEADING_SCALE, readerTextStyles };
