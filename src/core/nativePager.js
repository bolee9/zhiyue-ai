'use strict';
/** 原生分页原型纯逻辑：偏移→页码、边界跨章判定、点按分区（可单测） */
function pageFromOffset(offsetX, pageWidth, pageCount) {
  if (!pageWidth || pageWidth <= 0 || !pageCount) return 0;
  const p = Math.round((offsetX || 0) / pageWidth);
  return Math.min(pageCount - 1, Math.max(0, p));
}
/** 拖动结束时越界多少判定跨章：末页继续左拖>18%屏宽→下一章，首页右拖同理 */
function boundaryChapter(offsetX, pageWidth, pageCount, chapter, chapterCount) {
  if (!pageWidth) return 0;
  const maxOffset = (pageCount - 1) * pageWidth;
  if (offsetX > maxOffset + pageWidth * 0.18 && chapter < chapterCount - 1) return 1;
  if (offsetX < -pageWidth * 0.18 && chapter > 0) return -1;
  return 0;
}
/** 点按分区：左30%上一页 / 右30%下一页 / 中间工具栏 */
function tapZone(x, width) {
  if (!width) return 'bars';
  if (x < width * 0.3) return 'prev';
  if (x > width * 0.7) return 'next';
  return 'bars';
}
module.exports = { pageFromOffset, boundaryChapter, tapZone };
