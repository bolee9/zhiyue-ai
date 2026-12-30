'use strict';
/** v0.6.8 AI 生成播客界面优化七项单测：摘要条/30秒样片/草稿/预设/队列可视化/
 * 剧本分色统计重估/生成记录参数复用。 */
const assert = require('assert');
const g = require('../src/core/podcastGen068');
const gen = require('../src/core/podcastGen');

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); n++; };

const hosts = gen.normalizeHosts({
  a: { platform: 'siliconflow', voiceId: 'claire', name: '小知', persona: '提问' },
  b: { platform: 'siliconflow', voiceId: 'alex', name: '老阅', persona: '讲解' },
});
const seg = (speaker, len, ch) => ({ speaker, text: (ch || '字').repeat(len) });

/* 1 摘要条：五项齐全、target 可跳转、费用口径随剧本/连续剧切换 */
{
  const s = g.buildConfigSummary({ bookTitle: '三体', scopeLabel: '第一章',
    mode: 'single', hosts, style: 'debate', minutes: 20,
    estimate: { ttsChars: 3600 } });
  eq(s.items.length, 5);
  eq(s.items.map(x => x.key).join(','), 'book,scope,hosts,duration,cost');
  eq(s.items[0].value, '《三体》'); eq(s.items[0].target, 'book');
  eq(s.items[1].value, '第一章'); eq(s.items[1].target, 'scope');
  ok(s.items[2].value.includes('小知 × 老阅') && s.items[2].value.includes('正反辩论'));
  eq(s.items[2].target, 'hosts');
  ok(s.items[3].value.includes('20 分钟'));
  ok(s.items[4].value.includes('3600') && s.items[4].value.includes('估算'),
    '未生成剧本费用标估算');
  const withScript = g.buildConfigSummary({ bookTitle: '三体', scopeLabel: '第一章',
    mode: 'single', hosts, style: 'explain', minutes: 10,
    estimate: { ttsChars: 1800 }, scriptChars: 1750 });
  ok(withScript.items[4].value.includes('1750'), '有剧本按实际字数');
  eq(withScript.items[4].target, 'script', '费用项跳剧本区重估');
  const season = g.buildConfigSummary({ bookTitle: '三体', mode: 'season',
    hosts, minutes: 5, estimate: { ttsChars: 9000 } });
  ok(season.items[4].value.includes('整季') && season.items[4].value.includes('9000'));
  ok(season.items[3].value.includes('每期'));
  const empty = g.buildConfigSummary({});
  eq(empty.items[0].value, '未选书', '未选书如实显示');
  ok(empty.text.includes('·'), '摘要文本可拼一行');
}

/* 2 样片截取：约90字、整段优先、长段句读截断、费用单独口径 */
{
  const script = [seg('A', 50), seg('B', 50), seg('A', 50), seg('B', 50)];
  const s = g.sampleScript(script, 30);
  eq(s.targetChars, 90, '30秒≈90字（180字/分）');
  eq(s.segments.length, 2, '整段取到≥90字停');
  eq(s.chars, 100); eq(s.truncated, false);
  ok(s.estSec >= 30 && s.estSec <= 36, '样片约30秒');
  eq(s.fullChars, 200);
  const hint = g.sampleCostHint(s, 200);
  ok(hint.includes('单独计费') && hint.includes('不是整期费用') &&
     hint.includes('整期合成约 200 字'), '样片/整期费用分开说明');
  ok(hint.includes('命中缓存'), '整段样片说明缓存不重复付费');

  const longFirst = [{ speaker: 'A', text: '开场白先说结论。' + '内'.repeat(200) + '。' },
    seg('B', 60)];
  const s2 = g.sampleScript(longFirst, 30);
  eq(s2.segments.length, 1); eq(s2.truncated, true, '首段过长截断');
  ok(s2.chars <= 95 && s2.chars >= 45, '截断后仍约30秒量级');
  ok(g.sampleCostHint(s2, 268).includes('可能重新计费'), '截断段重复计费如实说明');

  const punct = [{ speaker: 'A', text: '第一句讲背景，'.repeat(4) + '第二句讲结论。' + '续'.repeat(120) }];
  const s3 = g.sampleScript(punct, 30);
  ok(/[。！？；，…]$/.test(s3.segments[0].text), '截断落在句读或省略号');

  eq(g.sampleScript([], 30).segments.length, 0, '空剧本样片为空');
  eq(g.sampleScript(null).chars, 0);
  const tiny = g.sampleScript([seg('A', 30), seg('B', 30)], 30);
  eq(tiny.segments.length, 2, '剧本本身短于30秒全取');
  eq(tiny.chars, 60);
}

/* 3 草稿序列化/恢复：往返、损坏容错、指纹 */
{
  const state = { bookId: 'b1', bookTitle: '三体', mode: 'multi', chapterIdx: 2,
    selected: [3, 1, 1], hosts, style: 'casual', minutes: 20,
    synthMode: 'moss', introOutro: false,
    script: [{ speaker: 'B', text: '你好', source: '第一章' }, { speaker: 'X', text: '' }],
    aiActual: { aiCalls: 1 } };
  const draft = g.serializeDraft(state, 12345);
  eq(draft.savedAt, 12345);
  eq(draft.selected.join(','), '1,3', '选中章节去重排序');
  eq(draft.script.length, 1, '空段过滤');
  eq(draft.script[0].speaker, 'B');
  const back = g.parseDraft(JSON.stringify(draft));
  eq(back.bookId, 'b1'); eq(back.mode, 'multi'); eq(back.minutes, 20);
  eq(back.hosts.a.name, '小知'); eq(back.synthMode, 'moss');
  eq(back.introOutro, false);
  ok(g.draftSummaryText(back).includes('三体') &&
     g.draftSummaryText(back).includes('含已生成剧本 1 段'), '恢复提示含剧本信息');
  eq(g.parseDraft('不是JSON'), null, '损坏草稿不抛错');
  eq(g.parseDraft('{"version":99}'), null, '未知版本不恢复');
  eq(g.parseDraft(JSON.stringify(g.serializeDraft({}, 1))), null, '空草稿无恢复价值');
  eq(g.parseDraft(null), null);
  eq(g.isDraftMeaningful(back), true);
  eq(g.draftFingerprint(state), g.draftFingerprint({ ...state }),
    '指纹与保存时间无关');
  ok(g.draftFingerprint(state) !==
     g.draftFingerprint({ ...state, minutes: 5 }), '配置改动指纹变化');
  const bad = g.serializeDraft({ bookId: 'b', mode: '乱写', minutes: 7, style: 'x' }, 1);
  eq(bad.mode, 'single'); eq(bad.minutes, 10); eq(bad.style, 'explain',
    '非法枚举回落默认');
}

/* 4 预设：创建/同名覆盖/删除/套用/解析容错 */
{
  const cfg = { hosts, style: 'academic', minutes: 20, synthMode: 'dual',
    introOutro: true, mode: 'whole' };
  const p1 = g.createPreset('睡前精华', cfg, 1000);
  eq(p1.name, '睡前精华'); eq(p1.minutes, 20); eq(p1.mode, 'whole');
  const auto = g.createPreset('', cfg, 2000);
  ok(auto.name.includes('严肃学术') && auto.name.includes('20分钟'),
    '空名自动命名');
  let list = g.addPreset([], p1);
  list = g.addPreset(list, g.createPreset('通勤', { ...cfg, minutes: 5 }, 3000));
  eq(list.length, 2); eq(list[0].name, '通勤', '新预设在前');
  list = g.addPreset(list, g.createPreset('睡前精华', { ...cfg, minutes: 10 }, 4000));
  eq(list.length, 2, '同名覆盖不新增');
  eq(list.find(x => x.name === '睡前精华').minutes, 10, '同名覆盖更新组合');
  ok(g.presetLabel(p1).includes('小知 × 老阅') &&
     g.presetLabel(p1).includes('整本精华'), '预设标签含组合参数');
  const patch = g.applyPreset(p1);
  eq(patch.style, 'academic'); eq(patch.mode, 'whole');
  eq(patch.hosts.b.name, '老阅');
  eq(g.applyPreset(null), null);
  const removed = g.removePreset(list, list[0].id);
  eq(removed.length, 1);
  eq(g.parsePresets(JSON.stringify(list)).length, 2, '持久化往返');
  eq(g.parsePresets('坏数据').length, 0);
  eq(g.parsePresets(null).length, 0);
  let many = [];
  for (let i = 0; i < 25; i++) many = g.addPreset(many, g.createPreset('预设' + i, cfg, i));
  eq(many.length, 20, '预设上限20');
}

/* 5 队列可视化：状态标签/进度/可操作性/排序/排队位 */
{
  const mk = (id, status, extra) => ({ id, status, bookTitle: '三体',
    scopeLabel: '第一章', hosts, style: 'explain', minutes: 10,
    createdAt: 100, ...(extra || {}) });
  const queue = [
    mk('done1', 'done', { episodeId: 'ep1', createdAt: 1 }),
    mk('q2', 'queued', { createdAt: 3 }),
    mk('run1', 'running', { progress: '合成 3/20', progressRatio: 0.57, createdAt: 2 }),
    mk('q1', 'queued', { createdAt: 2 }),
    mk('fail1', 'failed', { error: '语音服务超时', createdAt: 4 }),
    mk('pause1', 'paused', { createdAt: 5 }),
    mk('cancel1', 'cancelled', { createdAt: 6 }),
  ];
  const rows = g.queueRows(queue);
  eq(rows[0].id, 'run1', '生成中排最前');
  eq(rows[0].statusLabel, '生成中');
  ok(rows[0].progressText.includes('合成 3/20'));
  eq(rows[0].progressRatio, 0.57); eq(rows[0].showProgress, true);
  eq(rows[0].canPause, true); eq(rows[0].canCancel, true);
  eq(rows[0].canRetry, false);
  const qRows = rows.filter(r => r.status === 'queued');
  ok(qRows[0].progressText.includes('第 1 位') &&
     qRows[1].progressText.includes('第 2 位'), '排队位置按队列顺序');
  const fail = rows.find(r => r.id === 'fail1');
  ok(fail.progressText.includes('语音服务超时'), '失败原因展示');
  eq(fail.canRetry, true); eq(fail.canCancel, false);
  const paused = rows.find(r => r.id === 'pause1');
  eq(paused.canResume, true); eq(paused.canCancel, true);
  const done = rows.find(r => r.id === 'done1');
  eq(done.progressRatio, 1); eq(done.episodeId, 'ep1');
  eq(done.canCancel, false, '终态不可取消');
  ok(done.paramsLabel.includes('小知 × 老阅'));
  eq(g.queueRows([]).length, 0);
  eq(g.queueSummaryText([]), '暂无生成任务');
  const sum = g.queueSummaryText(queue);
  ok(sum.includes('生成中 1') && sum.includes('排队 2') &&
     sum.includes('失败 1') && sum.includes('已生成 1'), '队列汇总计数');
  const restored = g.queueRows([mk('r', 'queued',
    { progress: '上次生成中断，已重新排队' })]);
  ok(restored[0].progressText.includes('中断'), '重启恢复提示保留');
}

/* 6 分色统计 + 编辑重估 */
{
  const script = [seg('A', 90), seg('B', 60), seg('A', 30)];
  const st = g.speakerStats(script, hosts);
  eq(st.a.name, '小知'); eq(st.a.segments, 2); eq(st.a.chars, 120);
  eq(st.b.chars, 60); eq(st.a.share, 67); eq(st.b.share, 33);
  eq(st.total.chars, 180); eq(st.total.estMin, 1);
  eq(g.speakerColorKey('A'), 'a'); eq(g.speakerColorKey('B'), 'b');
  const row = g.segmentRowModel(script[1], 1, hosts);
  eq(row.name, '老阅'); eq(row.colorKey, 'b'); eq(row.chars, 60);
  eq(row.estSec, 20);
  const re = g.reestimateScript(script, 10);
  eq(re.ttsChars, 180, '重估以实际字数为合成口径');
  eq(re.targetChars, 1800); eq(re.diffChars, -1620);
  ok(re.hint.includes('合成约 180 字') && re.hint.includes('少 1620 字') &&
     re.hint.includes('实时更新'), '重估文案含目标对照');
  const edited = g.reestimateScript([seg('A', 1800)], 10);
  eq(edited.diffChars, 0); ok(edited.hint.includes('刚好'));
  eq(g.speakerStats([], hosts).total.chars, 0, '空剧本统计为零');
  eq(g.speakerStats(null, hosts).a.share, 0, '空剧本占比不除零');
}

/* 7 生成记录参数复用：提取/范围反解/行模型/旧记录兼容 */
{
  const ep = { id: 'gen-1', title: '《三体》第一章 往事', bookId: 'b1',
    bookTitle: '三体', chapterTitle: '第一章 往事', genMode: 'single',
    hosts, style: 'debate', minutes: 20, synthMode: 'moss', introOutro: true,
    script: [seg('A', 10)], createdAt: new Date(2026, 0, 2).getTime() };
  const reuse = g.reuseConfigFromEpisode(ep);
  eq(reuse.bookId, 'b1'); eq(reuse.style, 'debate'); eq(reuse.minutes, 20);
  eq(reuse.synthMode, 'moss'); eq(reuse.hosts.a.name, '小知');
  const chapters = [{ title: '版权页' }, { title: '第一章 往事' }, { title: '第二章' }];
  const scope = g.resolveReuseScope(reuse, chapters);
  eq(scope.matched, true); eq(scope.chapterIdx, 1, '单章按章标题定位');
  eq(scope.selected.join(','), '1');

  const multi = { ...reuse, mode: 'multi', scopeLabel: '第1～3章' };
  eq(g.parseScopeLabelIndices('第1～3章').join(','), '0,1,2');
  eq(g.parseScopeLabelIndices('第1、3、5章').join(','), '0,2,4');
  eq(g.parseScopeLabelIndices('第一章 往事').length, 0, '非序号标签不误解');
  const ms = g.resolveReuseScope(multi, chapters);
  eq(ms.matched, true); eq(ms.selected.join(','), '0,1,2');
  const whole = g.resolveReuseScope({ ...reuse, mode: 'whole', scopeLabel: '全书精华' }, chapters);
  eq(whole.mode, 'whole'); eq(whole.matched, true);
  const lost = g.resolveReuseScope({ ...reuse, scopeLabel: '不存在的章' }, chapters);
  eq(lost.matched, false, '定位失败如实标记');
  ok(lost.note.includes('重新勾选'), '定位失败给出下一步');

  const rows = g.historyRows([ep,
    { ...ep, id: 'gen-2', title: '《三体》第二章', chapterTitle: '第二章',
      createdAt: ep.createdAt + 86400000 }], 1);
  eq(rows.length, 1, '历史列表可限量');
  eq(rows[0].id, 'gen-2', '最新记录在前');
  ok(rows[0].paramsLabel.includes('三体') &&
     rows[0].paramsLabel.includes('正反辩论') &&
     rows[0].paramsLabel.includes('20 分钟'), '记录行显示完整参数');
  const old = g.reuseConfigFromEpisode({ id: 'old', title: '旧节目' });
  eq(old.minutes, 10); eq(old.style, 'explain', '旧记录缺字段补默认');
  ok(old.hosts.a.voiceId, '旧记录补默认主播');
}

console.log('v068d ok (' + n + ' assertions)');
