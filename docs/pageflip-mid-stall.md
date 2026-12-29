# 翻页滑到中间卡顿定位（v0.6.3）

## 现象
横向翻页每次滑到中间（松手吸附阶段）卡顿一下。

## 根因（拖动中途/交接帧触发了什么）
1. **松手交接帧同步挂载三页**：旧版 `executeTurn` 在松手帧先 `setPage(目标页)`
   再 `setFlip`。页码一变，prev/cur/next 三个快照全部生成新对象，
   PlainPage memo 全部失效；当前交互页（数百 SegmentText）卸载、
   目标页与下下页（各数百 PlainSegText）同步挂载/ diff。
   这批 JS 工作与动画第一帧同帧执行，JS 线程被占满，动画起步即丢帧，
   视觉上正是「滑到中间顿一下」。
2. **双 Animated.Value 交接**：拖动用 pageAnim、动画用 flipAnim，
   交接时 transform 数据源切换并重建 interpolate，须等 React 提交后
   原生动画才真正接管，交接帧条带停在拖动偏移处。
3. 拖动本身无 setState（v0.6.2 已确认），阈值判定只在松手 classify，
   不是拖动中途的 JS 重活；卡顿点在手势→动画交接帧。

## 修复
- 单一 stripAnim：拖动 setValue(-w+off)，松手对同一值起 native timing
  到 -2w/0，不切换数据源、不重建 interpolate。
- 换页延后：动画开始不 setPage、不换槽位、不挂载任何页面；
  setPage/跨章 jump 延后到落定回调与条带归位同批提交。
- 槽位按 snap.key 绝对定位 + 快照身份缓存：落定后目标页组件不卸载
  （left 2w→w 与 strip -2w→-w 净位移为零），快照同引用 memo 跳过重渲染。
- 邻页/选区片段挂载推迟到落定后 idle（70/130ms），队列在邻页就绪后
  推进，连翻目标页必然已预挂载；动画全程 native driver、零 JS 重活。

## 验证
单测 test/v063.test.js 锁定几何/缓存/源码结构；帧率待真机录屏复验
（正向/反向/连续快速/跨章）。
