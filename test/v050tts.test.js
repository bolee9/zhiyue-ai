'use strict';
/** v0.5.0 语音朗读智能化：延迟修复（去重/预取/首段切短/超时降级）+ 自然度 + 智能音色语速 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { normalizeSpeechText } = require('../src/core/speechText');
const { buildSsml, punctuatedSsml, EMPHASIS_KEYWORDS } = require('../src/core/ssml');
const { splitLongParagraph, chapterChunks, FIRST_CHUNK_MAX, CHUNK_MAX } =
  require('../src/core/textChunks');
const {
  analyzeChunk, chooseDialogueVoice, adaptiveSpeed, titlePlan, planChunk,
} = require('../src/core/smartSpeech');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// ---------- 规范化：日期/时间 ----------
eq(normalizeSpeechText('2026-12-28'), '二零二六年十二月二十八日', '完整日期');
eq(normalizeSpeechText('2026/1/5 出发'), '二零二六年一月五日 出发', '斜杠日期');
eq(normalizeSpeechText('12月28日'), '十二月二十八日', '月日');
eq(normalizeSpeechText('2026-2027年'), '二零二六至二零二七年', '年份区间逐位');
eq(normalizeSpeechText('下午14:30开会'), '下午十四点三十分开会', '时间');
eq(normalizeSpeechText('8:05出发'), '八点零五分出发', '时间零分');
eq(normalizeSpeechText('14:00整'), '十四点整', '整点不重复整');
eq(normalizeSpeechText('0:30'), '零点三十分', '零点');

// ---------- 规范化：单位/货币 ----------
eq(normalizeSpeechText('跑了5km'), '跑了五公里', 'km');
eq(normalizeSpeechText('时速60km/h'), '时速六十公里每小时', 'km/h');
eq(normalizeSpeechText('体重60kg'), '体重六十公斤', 'kg');
eq(normalizeSpeechText('气温-3℃'), '气温零下三摄氏度', '零下温度');
eq(normalizeSpeechText('体温36.5℃'), '体温三十六点五摄氏度', '小数温度');
eq(normalizeSpeechText('花了¥100'), '花了一百元', '人民币符号');
eq(normalizeSpeechText('售价$50'), '售价五十美元', '美元');
eq(normalizeSpeechText('面积80m²'), '面积八十平方米', '平方米');
eq(normalizeSpeechText('身高180cm'), '身高一百八十厘米', 'cm');
eq(normalizeSpeechText('100元'), '一百元', '元');
eq(normalizeSpeechText('共123456人'), '共十二万三千四百五十六人', '万级数字');
eq(normalizeSpeechText('1,234,567元'), '一百二十三万四千五百六十七元', '千分位');
eq(normalizeSpeechText('电话13800138000'), '电话一三八零零一三八零零零', '长号逐位');

// ---------- 规范化：分数/区间/比例/百分比 ----------
eq(normalizeSpeechText('完成了1/2'), '完成了二分之一', '分数');
eq(normalizeSpeechText('还剩3-5天'), '还剩三至五天', '数值区间');
eq(normalizeSpeechText('增长10-20%'), '增长百分之十至百分之二十', '百分比区间');
eq(normalizeSpeechText('增长15.5%'), '增长百分之十五点五', '百分比');
eq(normalizeSpeechText('比分3:2'), '比分三比二', '比例');
eq(normalizeSpeechText('2026年增长了15.5%，共1234人'),
  '二零二六年增长了百分之十五点五，共一千二百三十四人', '旧用例不回归');

// ---------- 规范化：英文缩写与单词保留 ----------
eq(normalizeSpeechText('AI和API'), 'A I和A P I', 'AI/API 拆字母');
eq(normalizeSpeechText('CEO说hello world'), 'C E O说hello world', 'CEO 拆字母+英文单词保留');
ok(normalizeSpeechText('他用iPhone看WeChat').includes('iPhone'), '英文产品名保留');

// ---------- SSML：语气/停顿/重音/标题 ----------
const dlg = buildSsml({ text: '他说：“走吧。”然后出发了，好吗？',
  voice: 'zh-CN-XiaoxiaoNeural', speed: 1.25, style: 'narration-relaxed' });
ok(dlg.includes('pitch="+4%" rate="+2%"'), '对话陈述升调稍快');
ok(dlg.includes('pitch="+5%"'), '旁白疑问升调');
ok(dlg.includes('rate="+25%"'), '语速');
ok((dlg.match(/break time=/g) || []).length >= 3, '标点停顿');
ok(buildSsml({ text: '她问：“你去吗？”', voice: 'zh-CN-XiaoxiaoNeural', speed: 1 })
  .includes('pitch="+9%"'), '对话疑问再升调');
ok(buildSsml({ text: '她喊道：“快跑！”', voice: 'zh-CN-XiaoxiaoNeural', speed: 1 })
  .includes('pitch="+7%" rate="+5%"'), '对话感叹提速');
ok(buildSsml({ text: '他来了！', voice: 'zh-CN-YunxiNeural', speed: 1 })
  .includes('pitch="+4%" rate="+3%"'), '旁白感叹');
ok(punctuatedSsml('他突然停下，竟然笑了。').includes('pitch="+6%" rate="-4%"'),
  '关键词重音 prosody');
ok(EMPHASIS_KEYWORDS.includes('突然'), '重音词表');
const longNoPunct = '他走在一条没有尽头的路上心里想着远方的人和事不知道什么时候' +
  '才能走到终点也不知道前方等待着他的究竟是什么样的命运和结局啊';
ok(punctuatedSsml(longNoPunct).includes('<break time="180ms"/>'), '长句呼吸停顿');
const titleSsml = buildSsml({ text: '第三章 决战', voice: 'zh-CN-YunxiNeural',
  speed: 1, isTitle: true });
ok(titleSsml.includes('rate="-12%"') && titleSsml.includes('<break time="600ms"/>'),
  '标题慢速+停顿');
ok(!buildSsml({ text: '测试', voice: 'zh-CN-YunjianNeural', speed: 1, style: 'lyrical' })
  .includes('express-as'), '不支持的风格不下发（不回归）');

// ---------- SSML 与 worker 同步 ----------
const workerSrc = fs.readFileSync(path.join(__dirname, '..', 'tts-proxy', 'worker.js'), 'utf8');
const ssmlSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'ssml.js'), 'utf8');
for (const marker of ['pitch="+9%"', 'pitch="+7%" rate="+5%"', 'pitch="+6%" rate="-4%"',
  'break time="180ms"', 'break time="600ms"', 'EMPHASIS_KEYWORDS', 'moodSsml']) {
  ok(workerSrc.includes(marker) && ssmlSrc.includes(marker), 'worker 同步: ' + marker);
}
ok(workerSrc.includes('body.title'), 'worker 支持 title 标志');

// ---------- 对话识别 ----------
ok(analyzeChunk('“你来了。”她笑着说。').isDialogue, '引号占比高=对话');
ok(analyzeChunk('他走进房间，看了看窗外，天已经黑了。').isDialogue === false, '旁白非对话');
ok(analyzeChunk('她说：“走吧。”').isDialogue, '说话动词+引号=对话');
ok(analyzeChunk('他把“梦想”挂在嘴边，却从不行动，日子一天天过去。').isDialogue === false,
  '短引用词不误判对话');
ok(analyzeChunk('我们明天就出发，再也不回来了。', '她说：“').isDialogue,
  '上文引号未闭合=对白延续');
ok(analyzeChunk('“你去吗？”').isQuestion, '疑问识别');
ok(analyzeChunk('“快跑！”').isExclaim, '感叹识别');

// ---------- 性别线索与音色选择 ----------
eq(analyzeChunk('她笑着说：“走吧。”').speakerGender, 'female', '她说=女');
eq(analyzeChunk('他沉声道：“坐下。”').speakerGender, 'male', '他道=男');
eq(analyzeChunk('姑娘轻声说：“谢谢你。”').speakerGender, 'female', '姑娘=女');
eq(analyzeChunk('老者缓缓开口：“年轻人。”').speakerGender, 'male', '老者=男');
eq(analyzeChunk('“走吧。”', '她回过头说：').speakerGender, 'female', '借上文线索');
eq(analyzeChunk('“走吧。”').speakerGender, null, '无线索不猜');
eq(chooseDialogueVoice({ text: '她说：“走吧。”', currentVoice: 'zh-CN-YunxiNeural',
  enabled: true }), 'zh-CN-XiaoxiaoNeural', '男声当前->女对话切晓晓');
eq(chooseDialogueVoice({ text: '他说：“坐下。”', currentVoice: 'zh-CN-XiaoxiaoNeural',
  enabled: true }), 'zh-CN-YunxiNeural', '女声当前->男对话切云希');
eq(chooseDialogueVoice({ text: '她说：“走吧。”', currentVoice: 'zh-CN-XiaoyiNeural',
  enabled: true }), null, '已是女声保留用户所选');
eq(chooseDialogueVoice({ text: '她说：“走吧。”', currentVoice: 'zh-CN-YunxiNeural',
  enabled: false }), null, '开关关不切换');
eq(chooseDialogueVoice({ text: '她说：“走吧。”', currentVoice: 'alloy',
  enabled: true }), null, 'OpenAI 音色不切 Azure 音色');
eq(chooseDialogueVoice({ text: '他走进房间。', currentVoice: 'zh-CN-XiaoxiaoNeural',
  enabled: true }), null, '旁白不切换');

// ---------- 语速自适应与标题 ----------
eq(adaptiveSpeed(1, { isDialogue: true, enabled: true }), 1.05, '对话+5%');
eq(adaptiveSpeed(1, { isDialogue: false, enabled: true }), 0.97, '旁白-3%');
eq(adaptiveSpeed(1.25, { isDialogue: true, enabled: false }), 1.25, '开关关不变速');
eq(adaptiveSpeed(2.5, { isDialogue: true, enabled: true }), 2.5, '语速上限');
eq(titlePlan(1, true), { speed: 0.88, pauseAfterMs: 600 }, '标题慢速+停顿');
eq(titlePlan(1, false), { speed: 1, pauseAfterMs: 0 }, '标题开关关与旧版一致');
const planOff = planChunk('她说：“走吧。”', { baseSpeed: 1,
  currentVoice: 'zh-CN-YunxiNeural' });
eq([planOff.voiceId, planOff.speed], [null, 1], '双开关默认关=旧行为');
const planOn = planChunk('她说：“走吧。”', { baseSpeed: 1,
  currentVoice: 'zh-CN-YunxiNeural', dialogueVoice: true, adaptiveSpeed: true });
eq([planOn.voiceId, planOn.speed], ['zh-CN-XiaoxiaoNeural', 1.05], '双开关开=切音色+加速');

// ---------- 切分：首段切短与缓存一致性 ----------
const para = '山重水复疑无路，柳暗花明又一村。'.repeat(40); // 640 字
const chunks = splitLongParagraph(para);
ok(chunks[0].length <= FIRST_CHUNK_MAX, '首片段<=120: ' + chunks[0].length);
ok(chunks.slice(1).every(c => c.length <= CHUNK_MAX), '后续片段<=280');
eq(chunks.join(''), para, '切分不丢字');
const midPara = '他走进房间，看了看窗外。'.repeat(15); // 180 字，旧版一整段
const midChunks = splitLongParagraph(midPara);
ok(midChunks.length >= 2 && midChunks[0].length <= FIRST_CHUNK_MAX,
  '中长段首片段切短快速出声');
eq(midChunks.join(''), midPara, '中长段不丢字');
eq(splitLongParagraph('短段。'), ['短段。'], '短段不切');
const noPunct = '啊'.repeat(500);
const npChunks = splitLongParagraph(noPunct);
ok(npChunks[0].length <= FIRST_CHUNK_MAX && npChunks.join('') === noPunct,
  '无标点超长硬切不丢字');
eq(splitLongParagraph('你好。。世界').join(''), '你好。。世界', '连续标点不丢字');
// chapterChunks 与逐段 splitLongParagraph 完全一致 => 离线缓存/预取/播放缓存键一致
const chapter = { paragraphs: ['短段。', para, '\u0001IMG:x', midPara, '尾段。'] };
const expected = ['短段。', ...splitLongParagraph(para),
  ...splitLongParagraph(midPara), '尾段。'];
eq(chapterChunks(chapter), expected, '整章片段与播放切分一致（跳图片段）');

// ---------- 延迟修复接线（源码校验：expo 依赖模块无法 node 直接加载） ----------
const ttsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'tts.js'), 'utf8');
const playerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'player.js'), 'utf8');
ok(ttsSrc.includes('inflightSynth'), 'tts 合成去重 in-flight 共享');
ok(ttsSrc.includes('TTS_TIMEOUT_MS = 12000'), 'tts 合成超时 12 秒');
ok(ttsSrc.includes('TTS_TIMEOUT') && ttsSrc.includes('onFallback') &&
  ttsSrc.includes('speakSystem()'), '超时降级系统语音并继续队列');
ok(ttsSrc.includes('res.arrayBuffer()') && ttsSrc.includes('arrayBufferToBase64'),
  'blob->base64 改 arrayBuffer 快速转换');
ok(ttsSrc.includes('PREFETCH_CONCURRENCY = 2'), '预取限并发不抢首声带宽');
ok(playerSrc.includes('PREFETCH_DEPTH = 5'), 'player 预取下 5 个片段');
ok(playerSrc.includes('ttsDialogueVoice') && playerSrc.includes('ttsAdaptiveSpeed'),
  'player 接入两个智能开关');
ok(playerSrc.indexOf('speakParagraph(text') < playerSrc.indexOf('prefetchAhead(text)'),
  '先启动当前段再预取（首声优先）');
const settingsSrc = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'screens', 'SettingsScreen.js'), 'utf8');
ok(settingsSrc.includes('ttsDialogueVoice') && settingsSrc.includes('ttsAdaptiveSpeed') &&
  settingsSrc.includes('对话自动切换音色') && settingsSrc.includes('语速自适应'),
  '设置页两个开关 UI');

console.log('v050tts tests passed:', n, 'assertions');
