'use strict';
/**
 * 底部弹层收起判定（v0.6.7）：顶部横线点按、空白 backdrop 点按由
 * 组件直接 onClose；横线/头部下拉手势走本判定：下拉位移够大或
 * 快速下甩才收起，小位移/上滑不误关（防表单编辑中误触丢失）。
 */
function shouldDismissSheet(g) {
  const { dy = 0, vy = 0 } = g || {};
  if (dy > 70) return true;
  return dy > 24 && vy > 0.55;
}

module.exports = { shouldDismissSheet };
