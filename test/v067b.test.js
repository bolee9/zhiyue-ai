'use strict';
/** v0.6.7 第二批单测：mini ×停播/开关、双主播/风格 Prompt、时长费用、折叠、
 * 单句替换计划、队列状态机、生成列表映射、逐字稿时间轴、连续剧、封面。 */
const assert = require('assert');
const mini = require('../src/core/miniPlayer');
const gen = require('../src/core/podcastGen');

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); n++; };

// --- 6 mini 播放器 ---
eq(mini.shouldShowMini({ enabled: true, hasSession: true, fullscreenOpen: false, onPrimaryTab: true }), true);
eq(mini.shouldShowMini({ enabled: false, hasSession: true, fullscreenOpen: false, onPrimaryTab: true }), false, '设置彻底关闭不显示');
eq(mini.shouldShowMini({ enabled: true, hasSession: false, fullscreenOpen: false, onPrimaryTab: true }), false);
eq(mini.shouldShowMini({ enabled: true, hasSession: true, fullscreenOpen: true, onPrimaryTab: true }), false, '全屏页不叠小窗');
eq(mini.shouldShowMini({ enabled: true, hasSession: true, fullscreenOpen: false, onPrimaryTab: false }), false, '二级页不浮窗');
const close = mini.decideMiniClose('podcast');
eq(close.stopPlayback, true, '×停播（覆盖旧只隐藏规矩）');
eq(close.clearSession, true);
eq(close.keepProgress, true, '停播不清进度');
eq(mini.nextSpeed(1), 1.25); eq(mini.nextSpeed(2), 0.8); eq(mini.nextSpeed(0.8), 1);
eq(mini.clampSeek(100, 15, 110), 110); eq(mini.clampSeek(5, -15, 110), 0);
const pl = mini.podcastPlaylistRows([{ id: 'a', title: '一' }, { id: 'b', title: '二' }], 'b');
eq(pl[1].current, true); eq(pl[0].current, false);
const ll = mini.listenPlaylistRows([{ title: '第一章' }, {}], 0);
eq(ll[0].current, true); eq(ll[1].title, '第2章');

// --- 7 双主播/风格/时长 Prompt ---
eq(gen.HOST_VOICES.length, 13, '硅基8+Azure5');
eq(gen.HOST_VOICES.filter(v => v.platform === 'siliconflow').length, 8);
eq(gen.HOST_VOICES.filter(v => v.platform === 'azure').length, 5);
const hosts = gen.normalizeHosts({ a: { platform: 'azure', voiceId: 'zh-CN-YunxiNeural', name: '云希', persona: '爱提问' } });
eq(hosts.a.name, '云希'); eq(hosts.b.voiceId, 'alex', 'B 默认 alex');
eq(gen.normalizeHosts(null).a.voiceId, 'claire');
eq(gen.targetCharsForMinutes(5), 900);
eq(gen.targetCharsForMinutes(10), 1800);
eq(gen.targetCharsForMinutes(20), 3600);
eq(gen.targetCharsForMinutes(7), 1800, '非法时长回落10分钟');
for (const style of ['explain', 'academic', 'casual', 'debate']) {
  const p = gen.buildScriptPrompt('书', '章', '正文内容', { hosts, style, minutes: 20 });
  ok(p.includes('云希') && p.includes('爱提问'), style + ' Prompt 含主播人设');
  ok(p.includes('3600'), style + ' Prompt 含时长字数目标');
}
ok(gen.buildScriptPrompt('书', '章', '正文', { style: 'debate' }).includes('正反辩论'));
ok(gen.buildScriptPrompt('书', '章', '正文', { nextPreview: '下一章讲成本' }).includes('预告下一期'));
ok(gen.buildWholeBookPrompt('书', ['要点'], { minutes: 5 }).includes('900'));
ok(gen.buildMultiChapterPrompt('书', [{ title: '一', text: 'x' }], { minutes: 5 }).includes('900'));

// 合成音色分配
const settings = { ttsConfigs: [
  { id: 's1', platform: 'siliconflow', url: 'https://api.siliconflow.cn/v1', token: 'k', voice: 'claire', model: 'FunAudioLLM/CosyVoice2-0.5B' },
  { id: 'a1', platform: 'azure', url: 'https://proxy.example', token: '', voice: 'zh-CN-XiaoxiaoNeural', model: '' },
], ttsActiveConfigId: 's1' };
const plan = gen.chooseHostTtsPlan(settings, hosts, 'dual');
eq(plan.mode, 'dual');
eq(gen.segmentSynthConfig(plan, { speaker: 'A', text: '你好' }).config.voice, 'zh-CN-YunxiNeural', 'A 用 Azure 音色');
eq(gen.segmentSynthConfig(plan, { speaker: 'B', text: '你好' }).config.voice, 'alex', 'B 用硅基音色');
eq(gen.chooseHostTtsPlan(settings, hosts, 'moss').mode, 'moss');
const noCfg = gen.chooseHostTtsPlan({ ttsConfigs: [] }, hosts, 'dual');
eq(noCfg.mode, 'none'); ok(noCfg.reason.includes('缺少对应语音配置'), '缺配置如实说明');
eq(gen.chooseHostTtsPlan({ ttsConfigs: [] }, hosts, 'moss').mode, 'none');

// 费用预估/实际
const est = gen.estimateGenCostV2({ mode: 'single', minutes: 10, inputChars: 8000 });
eq(est.aiCalls, 1); eq(est.ttsChars, 1800); ok(est.hint.includes('价格以官网为准'));
eq(gen.estimateGenCostV2({ mode: 'whole', minutes: 5, digestBatches: 4 }).aiCalls, 5);
const total = gen.sumEstimates([est, est]);
eq(total.episodes, 2); eq(total.ttsChars, 3600);
ok(gen.actualCostText({ aiCalls: 1, aiInputChars: 8000, ttsChars: 1750 }).includes('合成 1750 字'));

// 折叠
eq(gen.nextScriptFold({ folded: false }, 'toggle').folded, true);
eq(gen.nextScriptFold({ folded: true }, 'unfold').folded, false);

// 单句重录计划
const epNew = { script: [{ speaker: 'A', text: '第一句' }, { speaker: 'B', text: '第二句长一点' }],
  segmentFiles: ['f0', 'f1'], synthMode: 'dual' };
eq(gen.rerecordPlan(epNew, 1).ok, true);
eq(gen.rerecordPlan(epNew, 1).chars, 6);
const epOld = { script: epNew.script, segmentFiles: [] };
eq(gen.rerecordPlan(epOld, 0).ok, false);
eq(gen.rerecordPlan(epOld, 0).needsRegenerate, true, '旧节目如实提示整期重生成');
eq(gen.rerecordPlan(epNew, 9).ok, false);

// 逐字稿时间轴/点句跳转
const script = [{ speaker: 'A', text: '一二三四五六七八九十', source: '第一章' },
  { speaker: 'B', text: '一二三四五', source: '第一章' }];
const tl = gen.buildTimeline(script, 90);
eq(tl[0].startSec, 0); eq(tl[0].endSec, 60); eq(tl[1].endSec, 90);
eq(tl[0].source, '第一章');
eq(gen.segmentIndexAtTime(tl, 30, 90), 0);
eq(gen.segmentIndexAtTime(tl, 70, 90), 1);
eq(gen.segmentIndexAtTime(tl, 35, 45), 1, '实际时长不同等比缩放');
ok(Math.abs(gen.segmentSeekRatio(tl, 1) - 60 / 90) < 1e-9);
const tlActual = gen.buildTimeline(script, 100, [80, 20]);
eq(tlActual[0].endSec, 80, '实际段时长优先');

// 队列状态机
const job = gen.createGenJob({ bookId: 'b1', bookTitle: '书', mode: 'single' }, 1000);
eq(job.status, 'queued');
eq(gen.transitionGenJob(job, 'start').status, 'running');
eq(gen.transitionGenJob(job, 'done').status, 'queued', '未运行不能直接完成');
const running = gen.transitionGenJob(job, 'start');
eq(gen.transitionGenJob(running, 'pause').status, 'paused');
eq(gen.transitionGenJob(gen.transitionGenJob(running, 'pause'), 'resume').status, 'queued');
eq(gen.transitionGenJob(running, 'cancel').status, 'cancelled');
eq(gen.transitionGenJob(gen.transitionGenJob(running, 'done'), 'cancel').status, 'done', '终态不被取消改活');
eq(gen.nextQueuedJob([running, job]).id, job.id);
const sum = gen.queueSummary([job, running]);
eq(sum.active, 2);
const restored = gen.restoreGenQueue([running, gen.transitionGenJob(running, 'done'),
  gen.transitionGenJob(running, 'pause')]);
eq(restored.length, 2, '恢复只留未完成');
eq(restored[0].status, 'queued', '重启 running 回排队');

// 连续剧计划（过滤前置页+下期预告）
const chapters = [
  { title: '版权页', paragraphs: ['版权信息'.repeat(20)] },
  { title: '第一章 开始', paragraphs: ['正文'.repeat(100)] },
  { title: '第二章 继续', paragraphs: ['正文'.repeat(100)] },
];
const season = gen.planSeason('书', chapters, { minutes: 5 });
eq(season.length, 2);
ok(season[0].nextPreview.includes('第二章'), '结尾预告下期');
eq(season[1].nextPreview, '');
eq(season[0].estimate.ttsChars, 900);

// 封面/片头片尾
const spec = gen.coverSpecFor('书', '第一章', hosts);
eq(spec.hostsLabel, '云希 × 沉稳男声');
eq(gen.coverSpecFor('书', '第一章', hosts).bg, spec.bg, '封面色稳定');
eq(gen.introOutroPlan(true).kind, 'chime-sequence');
ok(gen.introOutroPlan(true).label.includes('非背景音乐混音'), '不假装混音');
eq(gen.introOutroPlan(false).enabled, false);

// --- 8 生成列表映射/旧数据兼容 ---
const oldEp = { id: 'gen-1', title: '《书》第一章', url: 'file:///x.mp3',
  script: script, bookTitle: '书', chapterTitle: '第一章', modeLabel: 'MOSS-TTSD 双人对话',
  createdAt: new Date(2026, 0, 2).getTime(), durationSec: 600 };
const norm = gen.normalizeGeneratedEpisode(oldEp);
eq(norm.synthMode, 'moss', '旧节目按 modeLabel 补 synthMode');
eq(norm.hosts.a.voiceId, 'claire');
ok(norm.coverSpec.bg, '旧节目补封面规格');
eq(norm.segmentFiles.length, 0);
const rows = gen.generatedEpisodeRows([oldEp,
  { ...oldEp, id: 'gen-2', title: '《书》第二章' }],
  { 'gen-1': { posSec: 300, durSec: 600 } }, 'gen-2');
eq(rows[0].progressRatio, 0.5);
eq(rows[0].unplayed, false);
eq(rows[1].unplayed, true, '未听圆点');
eq(rows[1].current, true);
ok(rows[0].hostsLabel.includes('×'));
ok(rows[0].dateLabel.includes('1月2日'));
ok(rows[0].durationLabel.includes('10 分钟'));

// 选书搜索
eq(gen.filterBooksByQuery([{ title: '经济学原理', author: '曼昆' }, { title: '小说', author: '某' }], '曼昆').length, 1);
eq(gen.filterBooksByQuery([{ title: 'a' }], '').length, 1);

console.log('v067b ok (' + n + ' assertions)');
