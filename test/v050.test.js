'use strict';
/** v0.5 脑洞版：人物/关系/辩论 JSON 容错、场景分类、WAV 合成头、年度报告聚合、图谱布局、提示词 */
const assert = require('assert');
const {
  BRAIN_FEATURES, BRAIN_KEYS, brainChatKey, VOICE_CLONE_NOTE,
  extractJson, parseCharacters, parseRelationGraph, parseDebate,
  charactersPrompt, characterChatSystem, buildCharacterMessages,
  relationGraphPrompt, rewritePrompt, debatePrompt,
  classifyScene, AMBIENCE_KINDS, generateAmbienceWav, bytesToBase64,
  layoutGraph, edgeGeometry, relationGraphSvg,
  addRewrite, removeRewrite, annualReport, annualReportText,
} = require('../src/core/brain');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };
const throws = (fn, msg) => { assert.throws(fn, undefined, msg); n++; };

// 模块清单：6 个可选模块，键名 featBrain*（默认关由 store DEFAULT_SETTINGS 保证）
eq(BRAIN_FEATURES.length, 6, '六个脑洞模块');
ok(BRAIN_FEATURES.every(f => f.key.startsWith('featBrain')), '开关键名 featBrain*');
eq(BRAIN_FEATURES.filter(f => !f.needsBook).map(f => f.key),
  ['featBrainDebate', 'featBrainReport'], '辩论/年度报告无书可用');
ok(VOICE_CLONE_NOTE.includes('本版不做') && VOICE_CLONE_NOTE.includes('授权'),
  '家人音色克隆说明含合规结论');
eq(brainChatKey('b1', ' 林黛玉 '), 'b1::林黛玉', '聊天历史键按书+人物');
ok(BRAIN_KEYS.chats && BRAIN_KEYS.rewrites, '本地存储键齐全');

/* ---------- JSON 容错解析 ---------- */
eq(extractJson('```json\n[{"a":1}]\n```'), [{ a: 1 }], '代码围栏');
eq(extractJson('好的，结果如下：{"a":2} 以上。'), { a: 2 }, '前后说明文字');
eq(extractJson('[{"a":1,},]'), [{ a: 1 }], '尾随逗号修复');
eq(extractJson('[{“name”:“张三”}]'), [{ name: '张三' }], '中文弯引号修复');
throws(() => extractJson('没有 JSON'), '无 JSON 抛错不编造');
throws(() => extractJson(''), '空返回抛错');

// 人物解析
const chars = parseCharacters('```json\n[{"name":"林黛玉","desc":"寄居贾府","chapter":"第三回"},' +
  '{"name":"贾宝玉","desc":"贾府公子"},{"name":"林黛玉","desc":"重复"}]\n```');
eq(chars.length, 2, '人物去重');
eq(chars[0], { name: '林黛玉', desc: '寄居贾府', chapter: '第三回' }, '人物字段');
eq(parseCharacters('{"characters":["张三","李四"]}').map(c => c.name),
  ['张三', '李四'], '对象包裹+字符串元素');
eq(parseCharacters('{"人物":[{"姓名":"王五","简介":"侠客"}]}')[0].name, '王五', '中文键名');
throws(() => parseCharacters('[]'), '空人物列表抛错');
throws(() => parseCharacters('这章没有人物'), '非 JSON 抛错');

// 关系图谱解析
const graph = parseRelationGraph('结果：{"nodes":[{"name":"林黛玉","desc":"女主"},' +
  '{"name":"贾宝玉"}],"edges":[{"from":"贾宝玉","to":"林黛玉","label":"表兄妹"},' +
  '{"from":"贾宝玉","to":"薛宝钗","label":"金玉良缘"},' +
  '{"from":"贾宝玉","to":"贾宝玉","label":"自环"}]}');
eq(graph.nodes.map(x => x.name), ['林黛玉', '贾宝玉', '薛宝钗'], '边引用未知节点自动补齐');
eq(graph.edges.length, 2, '自环边丢弃');
eq(graph.edges[0].label, '表兄妹', '关系标签');
const graph2 = parseRelationGraph('{"人物":["甲","乙"],"关系":[{"source":"甲","target":"乙","relation":"师徒"}]}');
eq(graph2.edges, [{ from: '甲', to: '乙', label: '师徒' }], '中文键+source/target 写法');
throws(() => parseRelationGraph('{"nodes":[{"name":"独苗"}],"edges":[]}'), '少于2人抛错');

// 辩论解析
const debate = parseDebate('{"topic":"读书求实用还是愉悦","turns":[' +
  '{"side":"pro","text":"正方一辩"},{"side":"con","text":"反方一辩"},' +
  '{"side":"反方","text":"反方二辩"}]}');
eq(debate.topic, '读书求实用还是愉悦', '辩论论题');
eq(debate.turns.map(t => t.side), ['pro', 'con', 'con'], '辩论立场归一');
const debateText = parseDebate('正方：先说观点\n反方：我不同意\n无关行');
eq(debateText.turns.length, 2, '纯文本逐行兜底');
eq(debateText.turns[1].side, 'con', '文本反方识别');
throws(() => parseDebate('没有辩论内容'), '无效辩论抛错');

/* ---------- 提示词构建 ---------- */
ok(charactersPrompt('红楼梦', '第三回', '原文…', 'chapter').includes('不要编造'),
  '人物抽取提示词防编造');
ok(charactersPrompt('红楼梦', '', '节选', 'book').includes('全书节选'), '全书范围提示词');
const sys = characterChatSystem({ title: '红楼梦' }, { name: '林黛玉', desc: '寄居贾府' }, '第三回');
ok(sys.includes('林黛玉') && sys.includes('基于原著') && sys.includes('章节依据') &&
  sys.includes('原著未提及') && sys.includes('不要编造'), '人物聊天 system 约束齐全');
const msgs = buildCharacterMessages({
  book: { title: '红楼梦' }, character: { name: '林黛玉' }, chapterTitle: '第三回',
  contextText: '原文节选', history: [{ role: 'user', content: '你好' },
    { role: 'system', content: '应被过滤' }],
  userText: '你为何进贾府？',
});
eq(msgs.map(m => m.role), ['system', 'system', 'user', 'user'], '消息组装过滤非法历史');
eq(msgs[msgs.length - 1].content, '你为何进贾府？', '末条为用户输入');
ok(relationGraphPrompt('红楼梦', '第三回', '原文', 'chapter').includes('"nodes"'),
  '图谱提示词要求 nodes/edges JSON');
ok(rewritePrompt('红楼梦', '第九十七回', '黛玉出走', '原文').includes('不是原著结局') &&
  rewritePrompt('红楼梦', '第九十七回', '黛玉出走', '原文').includes('黛玉出走'),
  '改写提示词含方向与非原著标注');
ok(debatePrompt('论题X', '书', '章', '原文').includes('论题X'), '辩论提示词含论题');
ok(debatePrompt('', '红楼梦', '第三回', '原文').includes('提炼'), '无论题时从本章提炼');

/* ---------- 场景分类（本地规则） ---------- */
eq(classifyScene('雨夜里他撑着伞走过屋檐，暴雨淋湿了衣衫，雷声阵阵。').key, 'rain', '雨夜分类');
eq(classifyScene('江湖之中，侠客仗剑行走武林，各大门派恩怨难了。').key, 'jianghu', '江湖分类');
eq(classifyScene('都市的写字楼里，地铁口霓虹闪烁，办公室灯火通明。').key, 'city', '都市分类');
eq(classifyScene('战场上炮火连天，士兵冲锋，硝烟弥漫阵地。').key, 'battle', '战场分类');
eq(classifyScene('海边沙滩上潮汐涨落，海浪拍打着灯塔下的礁石。').key, 'sea', '海边分类');
eq(classifyScene('山林深处鸟鸣清脆，溪流穿过田野，山风拂面。').key, 'nature', '自然分类');
eq(classifyScene('书房里他坐在书桌前研墨，藏书满架，烛光摇曳。').key, 'study', '书房分类');
const calm = classifyScene('他想了想，决定明天再说。');
eq(calm.key, 'calm', '无命中回退静谧');
eq(calm.score, 0, '静谧得分0');
const rain = classifyScene('雨雨雨');
ok(rain.score >= 9 && rain.colors.length === 3 && rain.sound === 'rain',
  '场景含渐变三色与音效种类');
ok(classifyScene('').key === 'calm', '空文本不崩');

/* ---------- WAV 合成 ---------- */
for (const kind of AMBIENCE_KINDS) {
  const wav = generateAmbienceWav(kind, 2, 22050, 42);
  eq(wav.length, 44 + 2 * 22050 * 2, kind + ' WAV 总长');
  eq(String.fromCharCode(...wav.slice(0, 4)), 'RIFF', kind + ' RIFF 头');
  eq(String.fromCharCode(...wav.slice(8, 12)), 'WAVE', kind + ' WAVE 头');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  eq(view.getUint16(20, true), 1, kind + ' PCM 格式');
  eq(view.getUint16(22, true), 1, kind + ' 单声道');
  eq(view.getUint32(24, 22050, true), 22050, kind + ' 采样率');
  eq(view.getUint16(34, true), 16, kind + ' 16位深');
  eq(view.getUint32(40, true), 2 * 22050 * 2, kind + ' data 块大小');
  // 非全静音且不削波溢出
  let peak = 0;
  for (let i = 0; i < 2 * 22050; i++) peak = Math.max(peak, Math.abs(view.getInt16(44 + i * 2, true)));
  ok(peak > 1000 && peak <= 32767, kind + ' 有实际波形且不溢出');
}
// 确定性：同种子同字节，不同种子不同
const a1 = generateAmbienceWav('rain', 1, 8000, 7);
const a2 = generateAmbienceWav('rain', 1, 8000, 7);
const a3 = generateAmbienceWav('rain', 1, 8000, 8);
ok(Buffer.from(a1).equals(Buffer.from(a2)), '同种子 WAV 确定性');
ok(!Buffer.from(a1).equals(Buffer.from(a3)), '不同种子 WAV 不同');
// base64 往返（与 Node Buffer 对照）
eq(bytesToBase64(a1), Buffer.from(a1).toString('base64'), 'base64 编码正确');
eq(bytesToBase64(new Uint8Array([255])), '/w==', 'base64 补位');
eq(bytesToBase64(new Uint8Array([])), '', 'base64 空输入');

/* ---------- 图谱布局与 SVG ---------- */
const gNodes = [{ name: '宝玉' }, { name: '黛玉' }, { name: '宝钗' }, { name: '凤姐' }];
const gEdges = [
  { from: '宝玉', to: '黛玉', label: '表兄妹' },
  { from: '宝玉', to: '宝钗', label: '金玉良缘' },
  { from: '宝玉', to: '凤姐', label: '堂嫂' },
];
const placed = layoutGraph(gNodes, gEdges, 320, 300);
eq(placed.length, 4, '布局节点数');
eq(placed.map(p => p.name), ['宝玉', '黛玉', '宝钗', '凤姐'], '布局保持原始顺序');
const center = placed[0];
eq([center.x, center.y], [160, 150], '关系最多者居中');
eq(center.degree, 3, '度数计算');
ok(placed.every(p => p.x >= 0 && p.x <= 320 && p.y >= 0 && p.y <= 300), '坐标不越界');
eq(layoutGraph([{ name: '独' }], [], 320, 300)[0].x, 160, '单节点居中');
const two = layoutGraph([{ name: '甲' }, { name: '乙' }], [{ from: '甲', to: '乙', label: 'x' }], 320, 300);
ok(two[0].x < two[1].x && two[0].y === two[1].y, '双节点左右排布');
const geo = edgeGeometry({ x: 0, y: 0 }, { x: 30, y: 40 });
eq([geo.length, geo.midX, geo.midY], [50, 15, 20], '连线长度与中点');
ok(Math.abs(geo.angleDeg - 53.13) < 0.01, '连线角度');
const svg = relationGraphSvg({ nodes: gNodes, edges: gEdges }, '《红楼梦》人物关系图谱');
ok(svg.startsWith('<svg') && svg.includes('宝玉') && svg.includes('表兄妹') &&
  svg.includes('AI 抽取自原著'), 'SVG 含节点/关系/来源标注');
ok(relationGraphSvg({ nodes: [{ name: '<甲>' }, { name: '乙' }], edges: [] }, 't')
  .includes('&lt;甲&gt;'), 'SVG 转义防注入');

/* ---------- 结局改写列表 ---------- */
let rewrites = addRewrite([], { bookId: 'b1', bookTitle: '红楼梦', direction: '黛玉出走', text: '正文', at: 1000 });
eq(rewrites.length, 1, '改写新增');
rewrites = addRewrite(rewrites, { bookId: 'b1', bookTitle: '红楼梦', direction: '宝玉出家', text: '正文2', at: 2000 });
eq(rewrites[0].direction, '宝玉出家', '改写最新在前');
eq(removeRewrite(rewrites, rewrites[0].id).length, 1, '改写删除');

/* ---------- 年度报告聚合 ---------- */
const stats = { days: {
  '2026-01-01': 1800, '2026-01-02': 3600, '2026-01-03': 900, // 连续3天
  '2026-01-05': 600,
  '2026-03-10': 7200, // 单日最高
  '2025-12-31': 9999, // 其他年份不计
  '2026-06-01': 0,    // 零秒不计活跃
} };
const books = [
  { id: 'b1', finished: true, addedAt: new Date(2026, 0, 15).getTime(), notes: [{}, {}] },
  { id: 'b2', finished: false, addedAt: new Date(2025, 5, 1).getTime(), notes: [{}] },
  { id: 'b3', finished: true, addedAt: new Date(2026, 10, 1).getTime() },
];
const report = annualReport(stats, books, 2026, new Date(2026, 2, 11).getTime());
eq(report.totalSeconds, 1800 + 3600 + 900 + 600 + 7200, '年度总时长只计当年');
eq(report.activeDays, 5, '活跃天数');
eq(report.longestStreak, 3, '年内最长连续');
eq(report.currentStreak, 1, '当前连续（昨日读过）');
eq(report.months[0], { month: 1, seconds: 6900, days: 4 }, '1月聚合');
eq(report.months[2].seconds, 7200, '3月聚合');
eq(report.months.length, 12, '12个月齐全');
eq(report.bestMonth.month, 3, '最佳月份');
eq(report.bestDay, { key: '2026-03-10', seconds: 7200 }, '最佳单日');
eq(report.avgPerActiveDay, Math.round(14100 / 5), '活跃日均时长');
eq([report.bookCount, report.finishedCount, report.addedThisYear, report.notesCount],
  [3, 2, 2, 3], '书架/读完/新增/笔记聚合');
const empty = annualReport({ days: {} }, [], 2026);
eq([empty.totalSeconds, empty.activeDays, empty.longestStreak, empty.bestDay],
  [0, 0, 0, null], '空数据报告全零不编造');
eq(annualReport(stats, books, 2025).currentStreak, null, '往年报告无当前连续');
const reportText = annualReportText(report);
ok(reportText.includes('2026 年度阅读报告') && reportText.includes('月度分布'),
  '报告分享文本');

console.log('v050 tests passed:', n, 'assertions');
