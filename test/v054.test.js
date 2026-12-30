/** v0.5.5：设置分组列表/底部留白/朗读单行选项/AI 空状态选书+通用问答 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const readSrc = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { buildSystemPrompt, buildMessages, GENERAL_ACTIONS } = require('../src/core/ai');

// 无书通用问答系统提示不假装有书
const general = buildSystemPrompt(null, '');
ok(general.includes('通用阅读问题') && !general.includes('正在阅读'), '无书通用提示');
ok(buildSystemPrompt({ title: '小岛经济学' }, '第一章').includes('小岛经济学'), '有书提示带书名');
const msgs = buildMessages({ book: null, chapterTitle: '', contextText: '', history: [], userText: '推荐一本书' });
ok(msgs.length === 2 && msgs[1].content === '推荐一本书', '无书消息无原文上下文');
ok(GENERAL_ACTIONS.length >= 3 && GENERAL_ACTIONS.every(a => a.label && a.prompt), '通用快捷动作');

const settings = readSrc('src/screens/SettingsScreen.js');
ok(!settings.includes('sectionChip') && !settings.includes('sectionMenu'), '去掉胶囊 Tab');
ok(settings.includes('menuGroup') && settings.includes('menuChevron'), '分组列表+右箭头');
for (const label of ['阅读偏好','朗读与音色','AI 服务','书源管理','提醒与通知','实验性功能','数据与备份','隐私说明','关于']) {
  ok(settings.includes(label), '主列表含 ' + label);
}
ok(settings.includes("k === 'sources' ? onOpenSources"), '书源管理直跳书源中心');
ok(!settings.includes("section === 'sources'"), '无书源空壳页');
ok(settings.indexOf('隐私说明') > settings.indexOf('数据与备份'), '隐私/关于在主列表底部');
ok(/paddingBottom: 2[0-9][0-9]/.test(settings), '底部足够留白防 TabBar/迷你条遮挡');
ok(settings.includes('ScrollChips') && settings.includes('horizontal'), '语速/定时单行横滑');
ok(settings.includes('label="迷你播放器"') && !settings.includes('迷你播放器常驻显示'), '迷你播放器文案精简');
ok(settings.includes("section ? '设置' : '我的'"), '子页返回设置主列表');

const ai = readSrc('src/screens/AiScreen.js');
ok(ai.includes('选择一本书') && ai.includes('listBooks') && ai.includes('loadBookContent'), 'AI 空状态选书入口');
ok(ai.includes('通用阅读问答') && ai.includes('GENERAL_ACTIONS'), '无书通用问答');
ok(ai.includes('换一本书') && ai.includes('改为通用问答'), '选书后可换/退回通用');

const app = JSON.parse(readSrc('app.json')).expo;
ok(app.version === '0.6.6', 'version 0.5.7');

const brain = readSrc('src/screens/BrainScreen.js');
ok(!brain.includes('家人音色克隆') && !brain.includes('本版不做'), '删家人音色克隆评估文案');
ok(brain.includes('>脑洞版<') && !brain.includes('脑洞版 v0.5'), '脑洞版标题去写死版本');
ok(brain.includes('模块开关') && brain.includes('visibleFeatures.map'), '六模块页内直接开关');
ok(ai.includes('messages.length > 0') && ai.includes('清空对话'), '无对话隐藏清空');
ok(ai.includes('brainCard') && ai.includes("flexBasis: quickActions.length <= 4 ? '48%' : '31.5%'"), 'AI 网格整齐列+脑洞独立卡');
ok(ai.includes('onVoiceCompanion(book)'), '语音陪读带当前书跳转');
const appSrc = readSrc('App.js');
ok(appSrc.includes('pickedBook') && appSrc.includes('setTimeout'), '语音陪读等 Modal 收起再开播放页');

const { voiceFingerprint, playbackFingerprint, voicesForPlatform } = require('../src/core/ttsConfig');
const base = { ttsSpeed: 1, ttsConfigs: [{ id: 'c1', platform: 'siliconflow', url: 'https://api.siliconflow.cn/v1', token: 'k', voice: 'claire', model: 'FunAudioLLM/CosyVoice2-0.5B' }], ttsActiveConfigId: 'c1' };
ok(voiceFingerprint(base) === voiceFingerprint({ ...base, ttsSpeed: 2 }), '只切倍速音色指纹不变');
ok(playbackFingerprint(base) !== playbackFingerprint({ ...base, ttsSpeed: 2 }), '含速指纹随倍速变');
ok(voicesForPlatform('siliconflow').find(v => v.id === 'claire').name === '温柔女声 claire', '音色名精简');
ok(voicesForPlatform('azure').every(v => !v.name.includes('推荐')), 'Azure 音色名去推荐后缀');
const player = readSrc('src/core/player.js');
ok(player.includes('setCloudRate') && player.includes('_chunkBaseSpeed'), '切倍速平滑调速保持位置');
const ps = readSrc('src/screens/PlayerScreen.js');
ok(ps.includes('prevChapterRef') && ps.includes('setAdvScript(null)'), '切章清提要残留');
ok(ps.includes("label: '前情提要'") && ps.includes("'角色配音 · '"), '提要/角色文稿同步');
ok(ps.includes("onAsk={() => setPanel('ask')}") && !ps.includes("onMore={() => setPanel('more')}"), '右上改提问入口');
ok(ps.includes("flexBasis: '31.5%'"), '倍速 3x2 网格');
ok(!ps.includes('activeConfig.name'), '音色名去配置前缀');

const { parseOpds } = require('../src/core/discover');
const { normalizeOpdsEntry, availabilityOf: avail } = require('../src/core/sources');
const feed = parseOpds(`<feed><title>Unglue.it</title>
<entry><title>Popular</title><link rel="subsection" type="application/atom+xml;profile=opds-catalog;kind=navigation" href="/popular"/></entry>
<entry><title>某书</title><author><name>作者</name></author><link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/b.epub"/></entry>
<entry><title>Partial书</title><author><name>作者</name></author><link rel="http://opds-spec.org/acquisition" type="application/atom+xml;profile=opds-catalog;kind=acquisition" href="/entry/1"/></entry>
</feed>`, 'https://unglue.it/opds/');
ok(feed.entries[0].kind === 'catalog' && !feed.entries[0].download, 'Popular 目录 entry 分类为 catalog');
ok(feed.entries[1].kind === 'book' && !!feed.entries[1].download, '单本下载 entry 分类为 book');
ok(feed.entries[2].kind === 'partial', 'partial entry 分类');
ok(normalizeOpdsEntry(feed.entries[0], 's1', '我').kind === 'catalog', 'normalize 透传 kind');
ok(avail(normalizeOpdsEntry(feed.entries[0], 's1', '我')).label === '目录', '目录徽章');
const disc = readSrc('src/screens/DiscoverScreen.js');
ok(disc.includes("item.kind === 'catalog'") && disc.includes('只浏览导航，绝不探下载'), '目录点击只浏览');
ok(disc.includes('resultsMap') && disc.includes('loadingMap'), '按书源独立列表/加载状态');
ok(disc.includes("item.kind !== 'catalog'") && disc.includes('♡ 想读'), '目录项隐藏想读');
ok(disc.includes('当前目录内筛选') && disc.includes('opdsNoSearch'), '不支持搜索改目录内筛选');
ok(disc.includes('functionRow') && disc.includes('sourceSegments'), '顶栏功能Tab与书源条分开');
ok(disc.includes("'书源·' + item.sourceName"), '单字徽章改书源·我');

const cont = readSrc('src/screens/ContinueScreen.js');
ok(cont.includes('b.id !== current.id'), '阅读历史过滤主卡书');
ok(cont.includes('上次读到') && cont.includes('>继续阅读<'), '小标题上次读到/按钮保留');
ok(cont.includes('progressTrack') && cont.includes('height: 3'), '细绿进度条');
ok(cont.includes('marginRight: 10') && cont.includes('marginRight: 6'), '历史长书名避箭头');
ok(cont.includes('今日已读') && cont.includes('goalMin'), '今日已读单行');
// 书源中心优化
const { maskSourceUrl } = require('../src/core/sources');
ok(maskSourceUrl('https://h/opds?token=abcdef123456') === 'https://h/opds?token=****3456', 'token 脱敏 ****后4位');
ok(maskSourceUrl('https://h/s?api_key=xyz98765&q=1').includes('api_key=****8765'), 'api_key 脱敏');
ok(maskSourceUrl('https://h/opds') === 'https://h/opds', '无敏感参数不变');
const srcScreen = fs.readFileSync(path.join(__dirname, '..', 'src/screens/SourcesScreen.js'), 'utf8');
ok(srcScreen.includes('maskSourceUrl(item.desc)'), '卡片 URL 脱敏显示');
ok(srcScreen.includes('ListHeaderComponent') && srcScreen.includes('autoOpen'), '自动搜集/导出导入进滚动区折叠');
ok(srcScreen.includes("k !== 'kind'"), '未保存仅实际修改显示');
ok(srcScreen.includes('我的网页导入') && srcScreen.includes('高级选项（授权 Header）'), '占位按类型动态/Header 折叠');
ok(srcScreen.includes('⋯') && srcScreen.includes("text: '上移'"), '上移下移复制删除收菜单');
// 阅读正文优化
const { adjustCut, headingLevel, isDupTitle, paginateChapter } = require('../src/core/pagination');
ok(headingLevel('第一章 开始') === 1 && headingLevel('第二节 方法') === 2 &&
   headingLevel('一、背景') === 2 && headingLevel('1.1 细节') === 3 &&
   headingLevel('这是普通正文段落，比较长的一句话。') === 0, '标题层级识别');
ok(isDupTitle('第一章 开始', '第一章 开始') && !isDupTitle('正文', '第一章'), '标题重复判定');
const en = 'hello world this is internationalization test';
const cutEn = adjustCut(en, 30, 18);
ok(!/[A-Za-z]/.test(en[cutEn - 1]) || !/[A-Za-z]/.test(en[cutEn]), '英文不硬断词');
const punct = '一二三四五六七八九十。后续内容继续';
const cutP = adjustCut(punct, 10, 18);
ok(punct[cutP] !== '。', '标点不落页首');
const widow = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子';
const pagesW = paginateChapter([widow], { charsPerLine: 10, linesPerPage: 2, firstPageLines: 2 });
const lastFrag = pagesW[pagesW.length - 1].items.map(i => i.text).join('');
ok(pagesW.length === 1 || lastFrag.length >= 3, '减少孤字掉页首: ' + lastFrag);
const reader = fs.readFileSync(path.join(__dirname, '..', 'src/screens/ReaderScreen.js'), 'utf8');
ok(reader.includes('<AiFab') && reader.includes('aiFabPos'), 'AI悬浮球可拖动位置记忆(v0.5.6)');
ok(!reader.includes("textAlign: 'justify'"), 'v0.6.1 去 justify 防翻页重排抖动');
ok(reader.includes('isDupTitle(it.text, snap.title)'), '分页标题去重');
// 边缘右滑返回
const { isEdgeSwipeBack, shouldCaptureEdge, EDGE_WIDTH } = require('../src/core/edgeSwipe');
ok(EDGE_WIDTH === 28, '边缘热区 28px');
ok(isEdgeSwipeBack({ x0: 10, dx: 90, dy: 10, vx: 0.2 }), '左边缘右滑返回');
ok(!isEdgeSwipeBack({ x0: 120, dx: 90, dy: 10, vx: 0.2 }), '非边缘不返回（翻页）');
ok(!isEdgeSwipeBack({ x0: 10, dx: 80, dy: 90, vx: 0.2 }), '纵向占优不返回');
ok(isEdgeSwipeBack({ x0: 5, dx: 40, dy: 5, vx: 0.6 }), '快速甩动返回');
ok(shouldCaptureEdge({ x0: 10, dx: 20, dy: 5 }) && !shouldCaptureEdge({ x0: 100, dx: 20, dy: 5 }), 'capture 抢占判定');
// v0.6.7 推翻：边缘返回热区仅阅读页，非阅读页靠系统返回逐级 pop 不退出
ok(reader.includes('EdgeSwipeBack'), 'ReaderScreen 接入边缘返回');
for (const f of ['PlayerScreen', 'SettingsScreen']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/screens', f + '.js'), 'utf8');
  ok(!src.includes('EdgeSwipeBack'), f + ' 非阅读页不装边缘热区(v0.6.7)');
}
// 划词菜单 Bug 修复
const { buildSelectionAction } = require('../src/core/ai');
const act = buildSelectionAction({ title: '书' }, '第一章', '一段文字', 'explain');
ok(act.display === '解释：「一段文字」' && act.prompt.includes('请解释'), 'AI解释简洁气泡+内部Prompt分离');
const tr = buildSelectionAction({ title: '书' }, '', 'hello world', 'translate');
ok(tr.display.startsWith('对照翻译') && tr.prompt.includes('原文 / 译文'), '对照翻译简洁气泡');
const { lookupWord } = require('../src/core/dict');
ok(lookupWord('之乎者也矣焉哉兮曰云谓盖夫故') === null || lookupWord('之乎者也矣焉哉兮曰云谓盖夫故').meaning.length < 80, '整句不逐字查词典');
const aiScreen = fs.readFileSync(path.join(__dirname, '..', 'src/screens/AiScreen.js'), 'utf8');
ok(aiScreen.includes('pendingExplain.display') && !aiScreen.includes('setInput(pendingExplain)'), '自动发送不塞输入框');
ok(appSrc.includes('aiVisible') && appSrc.includes('closeAiPanel'), '关AI弹窗不清空书籍状态');
ok(reader.includes("captureRef") && reader.includes("format: 'png'") && reader.includes('width: 1080'), '金句卡片 PNG 1080 导出');
ok(reader.includes('选区太长') && reader.includes('showSelMore'), '词典超长提示/菜单更多折叠');
ok(!reader.includes('dragPoint && selection'), '去重复黑气泡');
// Aa 面板优化
ok(reader.includes("aaSub === 'more'") && reader.includes('更多排版'), 'Aa 更多排版二级(v0.5.7 aaSub)');
ok(require('../src/core/readerChrome').PANEL_RATIO === 0.44, 'Aa 主面板 44% 屏高');
ok(!reader.includes('saveColors') && reader.includes('confirmHex'), '色块实时保存/Hex确认');
ok(reader.includes('dragHandle') && reader.includes('定位当前章'), 'drag handle/目录定位');
const themeSrc = fs.readFileSync(path.join(__dirname, '..', 'src/theme.js'), 'utf8');
ok(themeSrc.includes("onAccent: '#10201A'") && themeSrc.includes("sub: '#9AA5A8'"), '夜间对比度修复');
// 翻页体验/分页锚定
const { anchorOfPage, pageOfAnchor, classifyPageGesture } = require('../src/core/pagination');
ok(classifyPageGesture({ dx: 0, dy: 0, x0: 50, width: 400 }) === 'prev', '左30%上页');
ok(classifyPageGesture({ dx: 0, dy: 0, x0: 200, width: 400 }) === 'bars', '中40%工具栏');
ok(classifyPageGesture({ dx: 0, dy: 0, x0: 350, width: 400 }) === 'next', '右30%下页');
const paras = Array.from({ length: 30 }, (_, i) => '第' + i + '段' + '字'.repeat(80));
const pagesA = paginateChapter(paras, { charsPerLine: 18, linesPerPage: 20, firstPageLines: 18 });
const anchor = anchorOfPage(pagesA, 2);
const pagesB = paginateChapter(paras, { charsPerLine: 14, linesPerPage: 14, firstPageLines: 12 });
const restored = pageOfAnchor(pagesB, anchor.para, anchor.offset);
ok(pagesB[restored].items.some(it => it.para === anchor.para &&
   anchor.offset >= it.start && anchor.offset < it.end), '改字号重分页按偏移锚定不跳章首');
ok(reader.includes('pageCacheRef') && reader.includes('预加载上下章'), '上下章分页预加载');
ok(reader.includes('nextChapterCard'), '滚动章末下一章卡片');
ok(reader.includes('dragOffset(g.dx, w'), '横滑1:1跟手(v0.5.6)');
// 书源自动搜集升级
const srcCore = require('../src/core/sources');
ok(srcCore.normalizeSourceUrl('https://EXAMPLE.com:443/opds/?token=x&b=2&a=1') ===
   'https://example.com/opds?a=1&b=2', '规范化URL去重键');
const { mergeSourceUpdates } = require('../src/core/advanced');
const merged = mergeSourceUpdates(
  [{ id: 'a', name: '旧名', kind: 'opds', url: 'https://example.com/opds/' }],
  [{ name: '新名', url: 'https://EXAMPLE.com/opds?token=y' },
   { name: 'B', url: 'https://b.com/opds' },
   { name: 'B', url: 'https://b.com/opds/' }]);
ok(merged.added === 1 && merged.updated === 1 && merged.skipped === 1, '新增/更新/跳过计数');
ok(srcCore.autoTagSource({ name: 'Gutenberg 中文公版', url: 'https://g.org/search.opds/?query=l.zh', kind: 'opds' })
  .join(',').includes('中文') , '自动打标语言');
ok(srcCore.classifySourceError(401, '').kind === 'auth' &&
   srcCore.classifySourceError(404, '').kind === 'notfound' &&
   srcCore.classifySourceError(null, 'timeout').kind === 'timeout' &&
   srcCore.classifySourceError(null, '解析异常').kind === 'parse', '失败原因分类');
let st = { customSources: [{ id: 's1', name: 'S', url: 'https://s/opds' }] };
for (let i = 0; i < 3; i++) st = srcCore.recordSourceStatus(st, 's1', false, 100, 'HTTP 404');
ok(st.sourcesEnabled.s1 === false && st.sourceStatus.s1.failStreak === 3, '连败3次自动关闭');
st = srcCore.recordSourceStatus(st, 's1', true, 50, 'HTTP 200');
ok(st.sourceStatus.s1.failStreak === 0, '成功重置连败');
ok(srcCore.parseSourceManifest('{"sources":[{"name":"A","url":"https://a/opds"}]}').length === 1, 'JSON清单解析');
ok(srcCore.parseSourceManifest('<opml><outline text="B" xmlUrl="https://b/opds"/></opml>')[0].name === 'B', 'OPML清单解析');
const sorted = srcCore.sortByPriority(
  [{ source: 'slow', title: 'x' }, { source: 'fast', title: 'y' }],
  { customSources: [{ id: 'slow', name: '慢', url: 'https://slow' }, { id: 'fast', name: '快', url: 'https://fast' }],
    sourceStatus: { slow: { ok: true, ms: 3000 }, fast: { ok: true, ms: 200 } } });
ok(sorted[0].source === 'fast', '统一搜索优先快源');
// 手动添加书源优化
const srcScreen2 = fs.readFileSync(path.join(__dirname, '..', 'src/screens/SourcesScreen.js'), 'utf8');
ok(!srcScreen2.includes("{ key: 'web', label: '网页导入' }"), '手动添加移出网页导入Tab');
ok(srcScreen2.includes('REST API（进阶）') && srcScreen2.includes('不懂 JSON 就用 OPDS'), 'REST通俗说明');
ok(srcScreen2.includes('ListHeaderComponent') && !srcScreen2.includes('marginHorizontal: 20, marginTop: 16'), '自动搜集进滚动防裁切');
// AI助手修复
const playerSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/PlayerScreen.js'), 'utf8');
ok(!playerSrc.includes('<Modal visible={!!panel}'), '播放面板去Modal叠Modal');
ok(playerSrc.includes('withTimeout') && playerSrc.includes('未获得麦克风权限'), '录音超时/权限友好提示');
const appJson = fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8');
ok(appJson.includes('NSMicrophoneUsageDescription'), '麦克风权限描述已配置');
ok(aiScreen.includes('aiFuncOpen') && aiScreen.includes('messages.length > 0'), '有对话自动折叠AI功能');
ok(aiScreen.includes('fontSize: 16, lineHeight: 26'), 'AI正文16px行高1.6');
// 思维导图修复
const { parseMarkdown } = require('../src/core/markdown');
const outline = parseMarkdown('- 根节点\n  - 子一\n    - 孙节点文字\n  - 子二');
ok(outline.map(b => b.level).join(',') === '0,1,2,1', '嵌套列表层级保留');
ok(outline[2].inline[0].text === '孙节点文字', '子节点文字不丢失');
const mdSrc = fs.readFileSync(path.join(__dirname, '..', 'src/components/MarkdownText.js'), 'utf8');
ok(mdSrc.includes('outlineCard') && mdSrc.includes('minWidth: 520') && mdSrc.includes('listNested'), '横滑导图卡片+竖线大纲');
ok(aiScreen.includes('send(a.prompt, a.bookLevel, a.label)'), '快捷按钮气泡只显示动作名');
// 语音配置修复
const settingsSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/SettingsScreen.js'), 'utf8');
ok(settingsSrc.includes('voiceDrafts') && settingsSrc.includes('switchVoicePlatform'), '切类型独立草稿不串数据');
ok(settingsSrc.includes('textContentType="none"') && settingsSrc.includes('autoComplete="off"'), 'Key输入防保存密码弹窗');
ok(settingsSrc.includes('validateVoiceUrl') && settingsSrc.includes('zhiyue-sync'), 'URL校验拦截同步地址误填');
// 阅读数据页
const statsCore = require('../src/core/stats');
let stx = statsCore.addSeconds({ days: {} }, 600, Date.now(), 'read');
stx = statsCore.addSeconds(stx, 300, Date.now(), 'listen');
ok(statsCore.splitTotals(stx).read === 600 && statsCore.splitTotals(stx).listen === 300, '阅读听书时长分开');
ok(statsCore.last7Days(stx).length === 7 && statsCore.last7Days(stx)[6].seconds === 900, '近7天数据');
const statsSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/StatsScreen.js'), 'utf8');
ok(statsSrc.includes('paddingBottom: 240') && statsSrc.includes('本月/今年/累计') &&
   statsSrc.includes('showCustomGoal') && statsSrc.includes('chartBar'), '数据页遮挡/合并/自定义收起/柱状图');
// 账号同步页
const acctSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/AccountScreen.js'), 'utf8');
ok(acctSrc.indexOf("'已登录'") < acctSrc.indexOf('高级 / 自建服务'), '已登录卡片在服务地址之前');
ok(acctSrc.includes("true: '#1F3D33'") && acctSrc.includes('logoutBtn'), '开关深绿+底部轻量退出');
// 双人对话播客生成
const pg = require('../src/core/podcastGen');
const parsed = pg.parseScript('```json\n[{"speaker":"A","text":"开场白"},{"speaker":"B","text":"讲解"},{"speaker":"A","text":"追问"},{"speaker":"B","text":"收束"}]\n```');
ok(parsed.length === 4 && parsed[1].speaker === 'B', '剧本JSON容错解析');
ok(pg.buildScriptPrompt('书', '章', '原文').includes('1800'), '剧本Prompt字数要求（v0.6.7 时长目标，默认10分钟）');
const planMoss = pg.chooseTtsPlan({ ttsConfigs: [{ id: '1', platform: 'siliconflow', token: 'k', url: 'https://api.siliconflow.cn/v1' }] });
ok(planMoss.mode === 'moss' && planMoss.fallback.voiceA === 'claire' && planMoss.fallback.voiceB === 'alex', '优先MOSS降级双音色');
ok(pg.chooseTtsPlan({ ttsConfigs: [] }).mode === 'none', '未配置TTS引导');
ok(pg.currentSegmentIndex(parsed, 90, 100) === 3, '文稿同步定位');
const genSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/PodcastGenScreen.js'), 'utf8');
ok(!genSrc.includes('<Modal') && genSrc.includes('生成队列') && genSrc.includes('stickyBar'), '生成页非Modal+后台队列+底部固定操作（v0.6.7）');
// 圆桌会+反方律师
const rt = require('../src/core/roundtable');
const debate = rt.parseDebate('[{"bookId":"b1","speaker":"《甲》代表","argument":"观点一"},{"bookId":"b2","speaker":"《乙》代表","argument":"反驳"}]',
  [{ id: 'b1' }, { id: 'b2' }]);
ok(debate.length === 2 && debate[0].bookId === 'b1', '辩论JSON解析');
ok(rt.buildDebatePrompt([{ id: 'b1', title: '甲', excerpt: '原文' }], '辩题', 1, []).includes('章节原话'), '辩论Prompt带原话要求');
ok(rt.COUNTER_PROMPT.includes('核心假设') && rt.COUNTER_PROMPT.includes('公允度评估'), '反方律师四部分');
const counterAction = buildSelectionAction({ title: '甲' }, '第一章', '选段文字', 'counter');
ok(counterAction.display.startsWith('反方律师') && counterAction.prompt.includes('逻辑漏洞'), '划词反方律师简洁气泡');
const rtSrc = fs.readFileSync(path.join(__dirname, '..', 'src/screens/RoundtableScreen.js'), 'utf8');
ok(!rtSrc.includes('<Modal') && rtSrc.includes('转成播客') && rtSrc.includes('再辩一轮'), '圆桌会页非Modal可转播客');
console.log('v054 ok -', n, 'assertions');
