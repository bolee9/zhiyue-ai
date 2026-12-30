# 双端快速翻页卡顿定位（v0.6.7 第一批）

对象：`src/screens/ReaderScreen.js`、`src/core/pageFlip.js`、`src/core/layout.js`。
现象：快速连翻（连点/连滑）时卡顿、跟不上手、停手后还继续翻。

## 帧预算审计（每翻一页发生了什么）

| 环节 | 旧版行为 | 结论 |
|---|---|---|
| 分页 `paginateChapter` | `pages` useMemo 依赖 `[layout 对象, chapter, 排版设置]`，翻页只改 `page`，不重分页；邻章分页有 `pageCacheRef` 缓存 | 不是根因（但见下条 layout） |
| 容器布局 | 安卓翻页自动收工具栏→状态栏显隐→容器高变化约 24pt→`onLayout setLayout`→`layout` 对象换新→全章+邻章重分页+整树重渲染，发生在动画开始帧 | **根因之一（安卓）** |
| `segmentText` | 有字符串缓存（>600 条整表清空）；新页挂载时逐字形簇建 `PlainSegText`，每页数百节点 | 挂载成本本身不可免，问题在挂载时机/次数 |
| 邻页挂载 | 落定帧 `setNeighborsReady(false)` **卸载左右两邻页**，70ms 后 `setNeighborsReady(true)` 与 `advanceFlipQueue()` **同帧重挂两页**并启动下一翻 | **根因之二（双端）**：每翻卸载 2 页+重挂 2 页，且重挂与动画启动同帧 |
| 队列推进 | 每翻恒 280ms + 落定后等 70ms idle 才推进队列 ≈350ms/页；连点积压（上限 4）缓慢排空，停手后继续翻 | **根因之三（双端）**：吞吐与积压手感 |
| 进度落盘 | 每翻落定 `flushPendingJump`→App `setReadPosition`+`saveProgress` 存储写+整树重渲染 | 连翻中途逐翻提交，放大重渲染 |
| 工具栏状态 | `startFlip` 每翻 `setShowBars(false)/setPanel(null)`，同值 React bail out；`barAnim.setValue(0)` 原生值 | 不是根因 |
| 图片 prefetch | effect 依赖三页快照，每翻落定对同一批 uri 重复 `Image.prefetch` | 图片页时抢线程，已去重 |
| 每渲染计算 | `chapterExcerpt` 全章 join、`noteItems` 过滤在每次 Reader 渲染执行 | 已 memo 化 |

## 修复（不关动画、不换渲染模型）

1. **邻页全程保持挂载**：删除落定卸载/重挂；远邻页（目标页的下一页）
   在本翻动画进行中以 `extraSnap` 预挂在条带外槽位（left 3w/-w，
   不可见），落定后同 key 移入邻页槽，零同步挂载。跨章远邻页低频，
   落定后挂载（不预挂错章页）。
2. **队列落定立即推进**：不再等 70ms idle；选区片段仍推迟到队列
   排空后 130ms idle 挂载，不挤占动画帧。
3. **积压加速**：`pageFlip.flipDurationForQueue` 单翻 280ms 不变，
   积压 1/2/≥3 时 210/170/140ms 排空；动画始终保留。
4. **进度排空只提交一次**：连翻中途不落盘、不触发 App 重渲染；
   队列排空才 `flushPendingJump`（卸载补刷仍在，不丢进度）。
   跨章需换章渲染，仍即时提交。
5. **布局守卫**：`core/layout.shouldAcceptLayout` 忽略状态栏量级
   （≤48pt）容器高差，宽变化/大高差（旋转）才接受；`pages` 依赖
   改 `layout.w/layout.h` 原语。状态栏显隐不再重分页。
6. **prefetch 去重**：`prefetchedRef` 跨翻页记录已预取 uri。

## 为什么仍不换原生分页

证据而非取舍：卡顿可定位到 JS 侧每翻的卸载/重挂两页（数百字形簇
节点）、70ms 队列空等、安卓状态栏引发布局重分页三处，均为现有
三页条带模型内的实现问题，与分页容器类型无关；动画本身是
native driver `stripAnim` 单值驱动，拖动/松手/落定交接已在
v0.6.3 收敛。换原生分页（FlatList paging）会与逐字形簇选区帧、
边缘返回、双页模式重新冲突，且不能消除新页挂载成本。先修上述
三处并以单测锁定（队列有界、时长分级、落定只提交一次、源码守卫
禁止落定卸载邻页），真机连翻手感待用户验证；若仍卡，再以帧率
录屏定位剩余成本（新页数百节点挂载）并评估邻页预挂深度。

## 验证

`test/v067a.test.js`：连点 10 次队列 1 执行+4 排队+5 丢弃有界、
时长分级、几何/布局守卫、源码级禁止 `setNeighborsReady(false)` 与
70ms 队列推进。帧率与手感待真机（连续快速点按/横滑、跨章、图片页）。
