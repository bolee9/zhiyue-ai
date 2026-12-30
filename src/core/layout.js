'use strict';
/**
 * 全局屏幕几何单一来源（v0.6.7 安卓上下留白修复）。
 * 根因：各 Tab/二级页顶距按 iOS 刘海屏写死 paddingTop 50/54、TabBar
 * 底距 26；安卓 RN 容器本身已在状态栏之下、导航栏之上，再叠一遍即
 * 上下各多一截空白。修复：所有共享容器顶/底距只从这里取，安卓按
 * 容器内坐标收小（底距仍留手势导航区），iOS 保持原值不变。
 * 阅读页几何见 pagination.readerGeometry（同源原则一致）。
 */
function screenGeometry(platform) {
  if (platform === 'android') {
    return {
      rootTopPad: 16,      // Tab 根容器（原写死 50）
      headerTopPad: 14,    // 二级页页眉（原写死 54）
      overlayTopPad: 16,   // 全屏覆盖层（选书等，原 50）
      detailTopPad: 14,    // 听书详情/历史头（原 48）
      bannerTop: 10,       // 公告条（原 marginTop 48）
      tabBarBottomPad: 14, // TabBar 底距：留手势区，不叠 iOS Home 区 26
      sheetBottomPad: 20,  // 底部弹层内容底距
    };
  }
  return {
    rootTopPad: 50,
    headerTopPad: 54,
    overlayTopPad: 50,
    detailTopPad: 48,
    bannerTop: 48,
    tabBarBottomPad: 26,
    sheetBottomPad: 30,
  };
}

/**
 * 阅读容器布局变化是否接受为新几何（v0.6.7 快速翻页卡顿修复之一）。
 * 安卓状态栏显隐（呼出/收起工具栏、翻页自动收栏）会让容器高变化
 * 约一个状态栏高（~24pt）；旧版每次都 setLayout，pages useMemo 依赖
 * layout 对象随即全章重分页+邻章预分页+整树重渲染，且发生在翻页
 * 动画开始帧。规则：宽变化（旋转/分屏）或高差 >48 才接受；
 * 状态栏量级的高差忽略，分页容量按已测几何保持稳定。
 */
function shouldAcceptLayout(prev, next) {
  if (!next || !next.w || !next.h) return false;
  if (!prev || !prev.w || !prev.h) return true;
  if (Math.abs(next.w - prev.w) > 1) return true;
  return Math.abs(next.h - prev.h) > 48;
}

module.exports = { screenGeometry, shouldAcceptLayout };
