# 翻页问题定位报告（v0.5.9，修复前）

对象：`src/screens/ReaderScreen.js`（v0.5.8 三页条带）、`src/core/pageFlip.js`。
用户现象：①横向翻页相邻页同屏；②底部页码/进度重影；③旧页退出/新页进入重复渲染、状态不同步；④连续快速翻页多动画并行；⑤跨章页码从 1 开始、章节页码与全书进度混淆。
原则：不关动画、不只隐藏重影，从渲染层级与状态同步根源修。

## 1. 相邻页同屏 —— 容器无 clipping（根因）
- 三页条带 `Animated.View` 宽 `3w`、静止 `translateX=-w`，父容器只有 `{flex:1}`，
  **没有 `overflow:'hidden'`**；三个页槽也没有 `overflow:'hidden'`/`flexShrink:0`。
- RN 默认 `overflow:visible`（Android 尤其），条带超出视口的邻页部分不被裁切，
  拖动/动画/仿真 `rotateY` 时邻页边缘直接画到屏幕上，看起来"两页同屏"。
- 拖动偏移用 `SCREEN_W`（模块级 `Dimensions.get('window').width`），条带/页槽用
  `layout.w`（根容器实测宽），两者不一致（旋转/分屏/安全区）时单页宽≠视口宽，
  静止位也不严格整页对齐。

## 2. 页码/进度重影 —— 页脚三层重复渲染（根因）
同一时刻页脚被画多份：
1. `renderPlainPage` 每张纯文本页（prev/current/next）内部各渲染一份 `pageFooter`
   （`snap.footerLeft/footerRight`）；
2. 条带外还有一份绝对定位的 `Animated.View` 页脚（`全书 {percent}%` + `{page+1}/{pages.length}`），
   只随工具栏 `barAnim` 淡出，翻页时不隐藏、不跟随条带移动。
翻页中：旧页页脚随条带滑出、新页页脚滑入、外层页脚静止压在中间，三份文字叠加=重影。
且外层页脚读的是已更新的目标 `page/percent`，与仍在滑出的旧页正文不同步。

## 3. 重复渲染/状态不同步 —— 多数据源 + 动画中途重算快照
- `turnPage` 先 `setPage(目标)` + `jump()`（父级 position/percent 更新）再 `startFlip`；
  `prevSnap/curSnap/nextSnap` 是依赖 `[page, chapter, pages, percent, clock]` 的 `useMemo`，
  翻页动画 280ms 内 percent/clock/paragraph 任一变化都会重算三张快照并重渲染条带，
  动画图层内容中途被换。
- `snapshotOf` 给所有快照（含邻章页）填**当前章**的 `percent`，邻页页脚进度本身就是错的。
- `flip.snap` 存了旧页快照但渲染根本不用（用 `curSnap`），是死状态，误导维护。
- 跨章更严重：`nextChapter()/jump(上一章,末段)` 只改 chapter/paragraph，`page` 仍是旧章页码，
  要等位置同步 `useEffect`（渲染后）才纠正；首帧条带用"新章 pages + 旧章 page 索引"
  算 `curSnap`，页码越界时正文为空/错页，动画起始帧即错。

## 4. 快速连翻多动画并行 —— 无动画锁
- `startFlip` 不检查是否已有翻页动画：每次点按都新建 `Animated.timing(flipAnim)`，
  旧动画靠 `flipKeyRef` 在回调里被忽略，但**动画本身没被 stop**，多个 timing 同时写
  同一个 `flipAnim`；同时 `pageAnim`（拖动/回正）与 `flipAnim` 两条动画通道并行，
  拖动中触发翻页、翻页中继续拖动都会互相打架，终点偏移不可预测。
- 没有队列：连点 N 次 = 立刻跳 N 页 + N 条动画竞争，而不是串行逐页翻。

## 5. 跨章页码/全书进度混淆 —— 显示模型缺失
- 页脚右下 `{page+1}/{pages.length} 页` 是**本章**页码，跨章自然从 1 开始，
  但文案没写"本章"，用户以为全书页码重置；左下 `全书 {percent}%` 是按段落数算的
  全书进度，两者并排无标签区分。
- 跨章目标页没有显式落点（见 §3），页码显示与正文短暂不一致。

## 修复方案（v0.5.9）
1. **Clipping**：页容器+条带页槽+纯文本页全部 `overflow:'hidden'`、页槽 `flexShrink:0`
   宽严格=`layout.w`；手势拖动/判定统一用实测宽 ref，不再用 `SCREEN_W`。
2. **页脚单层**：删除纯文本页内页脚，只保留外层一份；显示值来自单一
   `displayFooter` 状态，翻页中保持旧值并淡出，动画完成才切到新页并淡入；
   文案区分 `全书 x%` 与 `本章 p/t 页`（`pageFlip.footerModel` 纯逻辑）。
3. **快照冻结**：翻页开始那一帧捕获三页快照并按 `flip.key` 冻结，动画中
   percent/clock/paragraph 变化不重算条带；删死状态 `flip.snap` 与快照页脚字段。
4. **动画锁+队列**：`pageFlip.createFlipQueue` 串行化——动画中点按只入队（上限 4，
   超出丢弃），当前动画完成才执行下一翻；翻页中拖动忽略，`flipAnim` 单一所有者
   可 stop；边界（书首/书尾）也要推进队列不卡死。
5. **跨章显式落点**：跨章翻页先用邻章分页算目标页（下一章 0 页/上一章末页，
   双页对齐），`setPage(目标)` 与 `jump` 同批提交，首帧条带即正确。

## 验证方式（如实说明）
无真机，无法提供测试录屏。替代证明：`test/v059.test.js` 状态序列单测
（正向/反向/连翻队列串行/跨章落点/页脚模型/源码级 clipping 与单层页脚锁定），
`npm test` 全过 + 云编译双平台。手感与录屏待用户真机确认。

## 附：听筒模式播放根因（v0.5.9 追加）
iOS `allowsRecordingIOS=true`（PlayAndRecord）默认输出路由到听筒 receiver，
expo-av 文档明示录音后须设回 false 才恢复扬声器。旧代码 `PlayerScreen.toggleRecording`
停止录音后只在 askCompanion 成功路径 `initAudioMode`，识别失败/超时/异常不恢复，
且播客恢复播放、脑洞氛围音播放前不重置会话，听筒模式残留到后续所有播放。
修复：`core/audioMode` 集中播放/录音模式（播放：allowsRecordingIOS=false、
playsInSilentModeIOS、staysActiveInBackground、playThroughEarpieceAndroid=false、
Android ducking）；录音停止立即恢复、catch 也恢复；播客恢复/氛围音播放前 init。
不强制路由：蓝牙/耳机连接时系统仍走外设。真机验证待用户（录音陪读后听书音量）。

## 附2：锁屏正在播放不显示根因（v0.5.9 追加）
expo-av 只负责播放，不写 iOS MPNowPlayingInfoCenter、不注册 MPRemoteCommandCenter，
Android 也不建 MediaSession/媒体通知；旧代码从未设置标题/封面/进度/远程命令，
故锁屏与控制中心无正在播放（后台音频模式与 UIBackgroundModes 本身已配）。
修复：本地 Expo 原生模块 modules/now-playing（iOS NowPlaying+远程命令、
Android 前台服务+MediaSession+媒体通知），JS 桥 core/nowPlaying 旧包静默降级；
App 统一上报听书（书名/章节/段落进度）与播客（节目/时长/进度），远程命令回接。
真机验证待用户：锁屏标题封面、播放暂停、上下段、拖动进度。
