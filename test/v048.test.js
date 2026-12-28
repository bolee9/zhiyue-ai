'use strict';
/** v0.4.8：语音播报独立成块——听书/阅读进度独立保存、同步开关、听书书架排序 */
const assert = require('assert');
const {
  resolveReadStart, resolveListenStart, listenProgressPatch, readProgressPatch,
  listenProgressRatio, listenProgressText, recentListenBooks, listenShelfBooks, samePos,
} = require('../src/core/listen');
const { buildRecords, applyRemoteToBooks } = require('../src/core/syncCore');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

const book = {
  id: 'b1', fingerprint: 'fp1', title: '测试书', chapters: 10,
  chapterParas: [10, 10, 10], totalParas: 30,
  progress: { chapter: 1, paragraph: 3, updatedAt: 100 },
  listenProgress: { chapter: 2, paragraph: 5, updatedAt: 200 },
  lastListenAt: 200, lastReadAt: 100,
};

// 起步位置：阅读永远读 progress；听书默认读 listenProgress，同步开跟随阅读
eq(resolveReadStart(book), { chapter: 1, paragraph: 3 }, '阅读从阅读进度起步');
eq(resolveListenStart(book, false), { chapter: 2, paragraph: 5 }, '听书从独立听书进度起步');
eq(resolveListenStart(book, true), { chapter: 1, paragraph: 3 }, '同步开听书跟随阅读');
// 旧书无 listenProgress：首次听书从阅读进度起步（迁移兼容）
const old = { progress: { chapter: 4, paragraph: 2 } };
eq(resolveListenStart(old, false), { chapter: 4, paragraph: 2 }, '旧书首次听书接阅读进度');
eq(resolveListenStart({}, false), { chapter: 0, paragraph: 0 }, '新书从头听');
eq(resolveReadStart(null), { chapter: 0, paragraph: 0 }, '空书阅读从头');

// 互不覆盖：同步关时听书补丁不含 progress，阅读补丁不含 listenProgress
const lp = listenProgressPatch({ chapter: 3, paragraph: 1 }, false, 300);
eq(lp.listenProgress, { chapter: 3, paragraph: 1, updatedAt: 300 }, '听书补丁写听书进度');
ok(!('progress' in lp), '同步关：听书不覆盖阅读进度');
ok(lp.lastListenAt === 300 && !('lastReadAt' in lp), '同步关：听书不动 lastReadAt');
const rp = readProgressPatch({ chapter: 0, paragraph: 7 }, false, 400);
eq(rp.progress, { chapter: 0, paragraph: 7, updatedAt: 400 }, '阅读补丁写阅读进度');
ok(!('listenProgress' in rp), '同步关：阅读不覆盖听书进度');

// 同步开：双写
const lpSync = listenProgressPatch({ chapter: 3, paragraph: 1 }, true, 300);
eq(lpSync.progress, { chapter: 3, paragraph: 1, updatedAt: 300 }, '同步开：听书同步写阅读');
const rpSync = readProgressPatch({ chapter: 0, paragraph: 7 }, true, 400);
eq(rpSync.listenProgress, { chapter: 0, paragraph: 7, updatedAt: 400 }, '同步开：阅读同步写听书');

// 模拟独立推进：听书前进后阅读位置不变，反之亦然
let sim = { ...book };
sim = { ...sim, ...listenProgressPatch({ chapter: 2, paragraph: 9 }, false, 500) };
eq(resolveReadStart(sim), { chapter: 1, paragraph: 3 }, '听书推进后阅读位置不变');
sim = { ...sim, ...readProgressPatch({ chapter: 1, paragraph: 8 }, false, 600) };
eq(resolveListenStart(sim, false), { chapter: 2, paragraph: 9 }, '阅读翻页后听书位置不变');

// 百分比/文案
ok(Math.abs(listenProgressRatio(book) - 25 / 30) < 1e-9, '听书百分比按段落精确');
ok(listenProgressText(book).includes('第 3 章'), '听书文案含章节');
ok(listenProgressText({}) === '未听过', '未听过文案');

// 最近收听 / 听书书架排序（syncedOnly 排除）
const books = [
  { id: 'a', lastListenAt: 10, listenProgress: { chapter: 0, paragraph: 1 } },
  { id: 'b', lastListenAt: 30, listenProgress: { chapter: 1, paragraph: 0 } },
  { id: 'c', lastReadAt: 99 },
  { id: 'd', lastListenAt: 50, syncedOnly: true },
];
eq(recentListenBooks(books).map(b => b.id), ['b', 'a'], '最近收听倒序且排除占位书');
eq(listenShelfBooks(books).map(b => b.id), ['b', 'a', 'c'], '听书书架最近听优先');

// 云同步：progress 记录带听书字段，远端应用后两条进度各自还原
const records = buildRecords([book], { syncReadListenProgress: true }, 1000);
const prog = records.find(r => r.kind === 'progress');
ok(prog && prog.payload.listenChapter === 2 && prog.payload.listenParagraph === 5,
  '同步记录含听书进度');
ok(prog.payload.chapter === 1 && prog.payload.paragraph === 3, '同步记录含阅读进度');
const local = [{ ...book, progress: { chapter: 0, paragraph: 0 }, listenProgress: null, notes: [], bookmarks: [] }];
const applied = applyRemoteToBooks(local, records, {}, {});
eq(applied.books[0].progress.chapter, 1, '远端阅读进度还原');
eq(applied.books[0].listenProgress, { chapter: 2, paragraph: 5, updatedAt: prog.updated_at },
  '远端听书进度独立还原');

ok(samePos({ chapter: 1, paragraph: 2 }, { chapter: 1, paragraph: 2 }), 'samePos 相等');
ok(!samePos({ chapter: 1, paragraph: 2 }, { chapter: 1, paragraph: 3 }), 'samePos 不等');

console.log('v048 listen tests passed:', n);

/* ===== v0.4.8 选区重构专项：字形片段真实帧引擎 ===== */
const {
  segmentText, snapToClusterBoundary, buildSegmentIndex, pointToSegmentOffset,
  rangeRectsFromSegments, selectionText, expandSelection, normalizeSelection,
  normalizeLayoutLines, pointToOffsetLayout, glyphWidth,
} = require('../src/core/selection');

// 模拟真实布局：每簇真实宽（与估算模型故意不一致，模拟真实字体），flexWrap 换行
function trueWidth(segText, fontSize) {
  let w = 0;
  for (const ch of segText) {
    const code = ch.codePointAt(0);
    if (code >= 0x1100) w += fontSize; // CJK/Emoji 全角
    else if ('ilj.,:;!|\''.includes(ch)) w += fontSize * 0.18;
    else if ('mwMW'.includes(ch)) w += fontSize * 1.05;
    else if (ch === ' ') w += fontSize * 0.26;
    else if (code >= 0x30 && code <= 0x39) w += fontSize * 0.62;
    else w += fontSize * (code >= 0x41 && code <= 0x5a ? 0.78 : 0.47);
  }
  return w;
}
function layoutParagraphs(paragraphs, opts = {}) {
  const fontSize = opts.fontSize || 19;
  const linePx = fontSize * (opts.lineHeight || 1.75);
  const maxW = opts.maxW || 331;
  const marginH = 22;
  let y = opts.topPad != null ? opts.topPad : 76;
  const segments = [];
  paragraphs.forEach((text, para) => {
    let x = marginH;
    for (const seg of segmentText(text)) {
      const w = trueWidth(seg.text, fontSize);
      if (x + w > marginH + maxW && x > marginH) { x = marginH; y += linePx; }
      segments.push({ para, start: seg.start, end: seg.end, rect: { x, y, w, h: linePx } });
      x += w;
    }
    y += linePx + 14; // 段间距
  });
  return { index: buildSegmentIndex(segments), segments, linePx, fontSize };
}
const center = seg => ({ x: seg.rect.x + seg.rect.w / 2, y: seg.rect.y + seg.rect.h / 2 });
function copyByDrag(paragraphs, index, fromSeg, toSeg) {
  const a = pointToSegmentOffset(index, center(fromSeg).x, center(fromSeg).y);
  const b = pointToSegmentOffset(index, center(toSeg).x, center(toSeg).y);
  // 中心点左/右半语义：起点取簇首、终点取簇尾时用边界点模拟手柄拖到字界
  const start = pointToSegmentOffset(index, fromSeg.rect.x + 1, center(fromSeg).y);
  const end = pointToSegmentOffset(index, toSeg.rect.x + toSeg.rect.w - 1, center(toSeg).y);
  void a; void b;
  return selectionText(paragraphs, normalizeSelection(start, end));
}

// 1. 单行
{
  const paras = ['山重水复疑无路，柳暗花明又一村。'];
  const { index, segments } = layoutParagraphs(paras);
  ok(copyByDrag(paras, index, segments[8], segments[14]) === '柳暗花明又一村', '单行复制逐字一致');
}
// 2. 多行 + 3. 跨段
{
  const paras = ['第一段文字比较长，需要跨越多行显示出来继续写下去直到换行再换行。',
    '第二段开始了，包含标点符号！还有问号？以及省略号……'];
  const { index, segments } = layoutParagraphs(paras);
  const from = segments.find(s => s.para === 0 && s.start === 5);
  const to = segments.filter(s => s.para === 1)[6];
  const expected = paras[0].slice(5) + '\n' + paras[1].slice(0, to.end);
  ok(copyByDrag(paras, index, from, to) === expected, '多行跨段复制逐字一致');
}
// 4. 跨页（两页片段合并索引，锚点在前页、终点在后页）
{
  const paras = ['跨页选择的第一页内容在这里结束', '第二页继续的内容从这里开始写'];
  const p1 = layoutParagraphs([paras[0]]);
  const p2segs = layoutParagraphs([paras[1]]).segments
    .map(s => ({ ...s, para: 1, rect: { ...s.rect, y: s.rect.y + 800 } }));
  const index = buildSegmentIndex([...p1.segments, ...p2segs]);
  const expected = paras[0].slice(3) + '\n' + paras[1].slice(0, 5);
  ok(copyByDrag(paras, index, p1.segments[3], p2segs[4]) === expected, '跨页复制逐字一致');
}
// 5. 中英混合 + 6. 标点 + 数字
{
  const paras = ['AI时代的iPhone与Windows系统在2026年完成了第3次迭代，价格¥1,299.50元，占比38.5%！真的吗？'];
  const { index, segments } = layoutParagraphs(paras);
  let allExact = true;
  for (let i = 0; i < segments.length; i++) {
    for (let j = i; j < Math.min(segments.length, i + 6); j++) {
      const got = copyByDrag(paras, index, segments[i], segments[j]);
      const exp = paras[0].slice(segments[i].start, segments[j].end);
      if (got !== exp) allExact = false;
    }
  }
  ok(allExact, '中英数字标点混合任意区间复制逐字一致');
}
// 7. Emoji / 组合字符 / 国旗 / ZWJ 不切开
{
  const paras = ['家庭👨‍👩‍👧‍👦和国旗🇨🇳还有é组合字与👍🏽肤色'];
  const { index, segments } = layoutParagraphs(paras);
  ok(segmentText(paras[0]).some(s => s.text === '👨‍👩‍👧‍👦'), 'ZWJ 家庭 Emoji 为一簇');
  ok(segmentText(paras[0]).some(s => s.text === '🇨🇳'), '国旗为一簇');
  ok(copyByDrag(paras, index, segments[2], segments[2]) === '👨‍👩‍👧‍👦', 'Emoji 复制完整不拆');
  ok(selectionText(paras, { startPara: 0, startOffset: 3, endPara: 0, endOffset: 5 }) === '👨‍👩‍👧‍👦',
    '偏移落在簇内时吸附边界不切开');
  ok(snapToClusterBoundary(paras[0], 3, -1) === 2, '簇内偏移向前吸附');
}
// 8. 长篇（2000 字）任意区间
{
  const long = '长篇测试文字，包含标点。'.repeat(160);
  const paras = [long];
  const { index, segments } = layoutParagraphs(paras);
  ok(copyByDrag(paras, index, segments[500], segments[900]) ===
    long.slice(segments[500].start, segments[900].end), '长篇区间复制逐字一致');
  const rects = rangeRectsFromSegments(index,
    { startPara: 0, startOffset: segments[500].start, endPara: 0, endOffset: segments[900].end });
  ok(rects.length > 10, '长篇选区高亮矩形按行生成');
}
// 9. 快速拖手柄（高频点序列单调、终点准确）
{
  const paras = ['快速拖动手柄测试文字一二三四五六七八九十继续继续继续'];
  const { index, segments } = layoutParagraphs(paras);
  let last = -1; let monotonic = true;
  for (let t = 0; t <= 100; t++) {
    const seg = segments[Math.floor(t / 100 * (segments.length - 1))];
    const pos = pointToSegmentOffset(index, center(seg).x, center(seg).y);
    if (pos.offset < last) monotonic = false;
    last = pos.offset;
  }
  ok(monotonic, '快速拖动偏移单调不乱跳');
}
// 10. 滚动中选择（内容坐标 + scrollOffset 换算）
{
  const paras = ['滚动模式第一段文字内容', '滚动模式第二段文字内容继续'];
  const { index, segments } = layoutParagraphs(paras);
  const scrollY = 320;
  const from = segments[3];
  const to = segments.filter(s => s.para === 1)[4];
  // 显示坐标 -> 内容坐标（与 ReaderScreen scrollPoint 同公式）
  const disp = seg => ({ x: center(seg).x, y: center(seg).y - scrollY });
  const a = pointToSegmentOffset(index, disp(from).x, disp(from).y + scrollY);
  const b = pointToSegmentOffset(index, to.rect.x + to.rect.w - 1, disp(to).y + scrollY);
  const start = pointToSegmentOffset(index, from.rect.x + 1, disp(from).y + scrollY);
  void a;
  ok(selectionText(paras, normalizeSelection(start, b)) ===
    paras[0].slice(3) + '\n' + paras[1].slice(0, to.end), '滚动偏移换算后复制逐字一致');
}
// 11. 改字号 / 12. 改行距后同一选区文本不变、落点仍准
{
  const paras = ['字号行距变化后选区不丢失也不错位，复制仍然完全一致。'];
  for (const opts of [{ fontSize: 15, lineHeight: 1.6 }, { fontSize: 24, lineHeight: 1.9 },
                      { fontSize: 28, lineHeight: 1.75 }]) {
    const { index, segments } = layoutParagraphs(paras, opts);
    ok(copyByDrag(paras, index, segments[4], segments[12]) ===
      paras[0].slice(segments[4].start, segments[12].end),
      '字号' + opts.fontSize + '/行距' + opts.lineHeight + ' 复制逐字一致');
  }
}
// 13. 连续多次选择复制互不干扰
{
  const paras = ['连续选择第一次的内容，第二次选择别的内容，第三次再选回来。'];
  const { index, segments } = layoutParagraphs(paras);
  const r1 = copyByDrag(paras, index, segments[0], segments[5]);
  const r2 = copyByDrag(paras, index, segments[10], segments[16]);
  const r3 = copyByDrag(paras, index, segments[0], segments[5]);
  ok(r1 === paras[0].slice(0, segments[5].end) && r3 === r1 && r2 !== r1,
    '连续多次选择复制稳定一致');
}
// 长按分句扩展（簇边界）
{
  const paras = ['山重水复疑无路，柳暗花明又一村。'];
  const sel = expandSelection(paras, { para: 0, offset: 10 });
  ok(selectionText(paras, sel) === '柳暗花明又一村', '长按分句扩展准确');
}
// 修复前后对比：旧估算机制在真实字宽与模型不一致时落点误差（量化）
{
  const para = 'WiWiWiWiWiWiWiWiWiWi中文mimimimimimimi中文llllmmmmWWWWiiii';
  const fontSize = 19, linePx = 33, marginH = 22, topPad = 76, maxW = 331;
  // 旧机制：原生行矩形 + 字宽估算推列
  const rawLines = [];
  let x = 0, y = 0, start = 0;
  const segs = segmentText(para);
  let lineStart = 0;
  segs.forEach((seg, i) => {
    const w = trueWidth(seg.text, fontSize);
    if (x + w > maxW && x > 0) {
      rawLines.push({ text: para.slice(lineStart, seg.start), x: 0, y, width: x, height: linePx });
      lineStart = seg.start; x = 0; y += linePx;
    }
    x += w;
    if (i === segs.length - 1) {
      rawLines.push({ text: para.slice(lineStart), x: 0, y, width: x, height: linePx });
    }
  });
  void start;
  const lines = normalizeLayoutLines(rawLines, para);
  const item = { para: 0, text: para, start: 0, end: para.length };
  const frame = { x: marginH, y: topPad, w: maxW, h: rawLines.length * linePx };
  const metrics = { fontSize, linePx, charsPerLine: 17, capacity: 17.4, marginH };
  const { index, segments } = layoutParagraphs([para], { fontSize, lineHeight: linePx / fontSize, maxW, topPad });
  let oldErr = 0, newErr = 0;
  for (const seg of segments) {
    const cx = center(seg).x, cy = center(seg).y;
    const oldPos = pointToOffsetLayout([item], [frame], [lines], metrics, cx, cy);
    if (oldPos.offset !== seg.start && oldPos.offset !== seg.end) oldErr++;
    const newPos = pointToSegmentOffset(index, cx, cy);
    if (newPos.offset !== seg.start && newPos.offset !== seg.end) newErr++;
  }
  console.log('选区落点误差对比（混排逐簇中心点）：旧估算机制误差簇数=' + oldErr +
    '/' + segments.length + '，新真实帧机制误差簇数=' + newErr);
  ok(newErr === 0, '新机制落点误差为 0');
  ok(oldErr > 0, '旧机制确有落点误差（故障复现）');
  void glyphWidth;
}
console.log('v048 selection tests passed, cumulative:', n);

/* ===== v0.4.8 播放器 UI 规范 + AI 导航 ===== */
const {
  PLAYER_UI, safeInsets, coverSize, coreControlCenters,
  progressRatioFromTouch, formatPlayerTime, seekBySeconds, positionFromRatio,
} = require('../src/core/playerLayout');
const ai = require('../src/core/ai');

// 不同 iPhone 尺寸：封面原比例、安全区、五键对称
for (const [name, w, h] of [['iPhone SE', 375, 667], ['iPhone 11', 414, 896],
                            ['iPhone 15', 393, 852], ['Pro Max', 430, 932]]) {
  const book = coverSize(w, 'book');
  ok(Math.abs(book.width / book.height - 0.72) < 0.02, name + ' 书封原比例不拉伸');
  ok(book.radius === PLAYER_UI.coverRadius, name + ' 封面圆角统一');
  const pod = coverSize(w, 'podcast');
  ok(pod.width === pod.height, name + ' 播客封面方形原比例');
  const centers = coreControlCenters(w - PLAYER_UI.pagePaddingH * 2);
  const contentW = w - PLAYER_UI.pagePaddingH * 2;
  ok(Math.abs(centers.play - contentW / 2) < 0.01, name + ' 播放钮严格居中');
  ok(Math.abs((centers.play - centers.seekBack) - (centers.seekForward - centers.play)) < 0.01 &&
     Math.abs((centers.play - centers.prevChapter) - (centers.nextChapter - centers.play)) < 0.01,
     name + ' 核心控制左右对称');
  ok(PLAYER_UI.playButtonSize > PLAYER_UI.coreTouchSize, name + ' 播放钮明显更大');
  const ins = safeInsets(w, h, 'ios');
  ok(ins.top >= 36 && ins.bottom >= 24, name + ' 安全区内边距合理');
}
ok(safeInsets(414, 896, 'ios').top > safeInsets(375, 667, 'ios').top, '刘海屏顶部安全区更大');
// 进度拖动比例钳制 + 时间格式稳定
ok(progressRatioFromTouch(-10, 300) === 0 && progressRatioFromTouch(400, 300) === 1 &&
   progressRatioFromTouch(150, 300) === 0.5, '进度触摸比例钳制准确');
ok(formatPlayerTime(65) === '1:05' && formatPlayerTime(3661) === '1:01:01' &&
   formatPlayerTime(0) === '0:00', '播放时间格式稳定');
// 听书快进/快退 15 秒跨段跨章
{
  const content = { chapters: [
    { title: '一', paragraphs: ['短'.repeat(30), '短'.repeat(30)] },
    { title: '二', paragraphs: ['短'.repeat(30), '短'.repeat(30)] },
  ] };
  const fwd = seekBySeconds(content, { chapter: 0, paragraph: 0 }, 15, 4.5);
  ok(fwd.chapter === 1, '快进15秒可跨章定位');
  const back = seekBySeconds(content, { chapter: 1, paragraph: 1 }, -15, 4.5);
  ok(back.chapter === 0, '快退15秒可跨章定位');
  const end = seekBySeconds(content, { chapter: 1, paragraph: 1 }, 9999, 4.5);
  ok(end.chapter === 1 && end.paragraph === 1, '快进不越全书末尾');
  const pos = positionFromRatio(content, 0.5);
  ok(pos.chapter === 1 && pos.paragraph === 0, '进度条比例跳转定位准确');
}
// AI 导航动作集与单例
ok(ai.READER_ACTIONS.length === 6 &&
   ai.READER_ACTIONS.map(a => a.label).join() === '章节总结,解释词汇,分析观点,联系实际举例,问答,生成笔记',
   '阅读页 AI 动作六项齐全');
ok(ai.BOOK_ACTIONS.length === 5 &&
   ai.BOOK_ACTIONS.map(a => a.label).join() === '全书导读,核心观点,章节总结,阅读计划,书籍分析',
   '详情页 AI 辅助五项齐全');
{
  const prompt = ai.buildSelectionExplainPrompt({ title: '认知觉醒' }, '第一章', '选区原文');
  ok(prompt.includes('认知觉醒') && prompt.includes('第一章') && prompt.includes('选区原文'),
    '选区 AI 解释带书名章节与原文');
  const ctx = ai.bookContext({ chapters: [
    { title: '甲章', paragraphs: ['甲内容'] }, { title: '乙章', paragraphs: ['乙内容'] }] });
  ok(ctx.includes('甲章') && ctx.includes('乙章'), '跨章节上下文含全书目录');
  const s1 = ai.getAiService({ aiBaseUrl: 'https://x', aiModel: 'm' });
  const s2 = ai.getAiService({ aiBaseUrl: 'https://x', aiModel: 'm' });
  ok(s1 === s2, 'AI 服务单例不重复创建');
  const msgs = ai.buildMessages({ book: { title: '书' }, chapterTitle: '章',
    contextText: '本章', extraContext: '全书', history: [], userText: '问' });
  ok(msgs.some(m => m.content.includes('全书')), '跨章节提问消息含全书上下文');
}
console.log('v048 player/ai tests passed, cumulative:', n);

/* ===== 迷你播放器显示逻辑 ===== */
const { shouldShowMiniPlayer } = require('../src/core/listen');
ok(shouldShowMiniPlayer({ hasSession: true, hidden: false, alwaysShow: false, fullscreenOpen: false }),
  '有会话未隐藏时迷你条显示');
ok(!shouldShowMiniPlayer({ hasSession: true, hidden: true, alwaysShow: false, fullscreenOpen: false }),
  '点×真关闭后不显示（切导航不重现）');
ok(shouldShowMiniPlayer({ hasSession: true, hidden: true, alwaysShow: true, fullscreenOpen: false }),
  '常驻开关开时始终显示');
ok(!shouldShowMiniPlayer({ hasSession: true, hidden: false, alwaysShow: true, fullscreenOpen: true }),
  '全屏播放器打开时迷你条不重复显示');
ok(!shouldShowMiniPlayer({ hasSession: false, hidden: false, alwaysShow: true, fullscreenOpen: false }),
  '无播放会话不显示');
console.log('v048 mini player tests passed, cumulative:', n);
