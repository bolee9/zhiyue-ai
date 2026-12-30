'use strict';
/**
 * 知阅 AI v0.6.8 — AI 生成播客界面优化七项纯逻辑（可 node 测试，不依赖 RN）：
 * 1 配置摘要条组装 2 约30秒样片截取与单独费用口径 3 草稿序列化/恢复校验
 * 4 常用组合预设 5 后台队列可视化行模型 6 剧本分色统计与费用/时长重估
 * 7 生成记录参数复用（含范围标签反解章节序号）。
 * 实际合成/播放/AsyncStorage 读写在 PodcastGenScreen，队列执行在 podcastGenRunner。
 */
const {
  normalizeHosts, normalizeGeneratedEpisode, PODCAST_STYLES,
  DURATION_OPTIONS, CHARS_PER_MIN, queueSummary,
} = require('./podcastGen');

const DRAFT_KEY = 'zhiyue.podcastGen.draft.v1';
const PRESETS_KEY = 'zhiyue.podcastGen.presets.v1';
const SAMPLE_SECONDS = 30;
const GEN_MODES = ['single', 'multi', 'whole', 'season'];
const MODE_LABELS = { single: '单章', multi: '多选章节', whole: '整本精华', season: '连续剧' };

function styleLabel(style) {
  const hit = PODCAST_STYLES.find(s => s.key === style);
  return hit ? hit.label : '讲解提问';
}
function normMinutes(m) {
  return DURATION_OPTIONS.includes(Number(m)) ? Number(m) : 10;
}
function normMode(m) { return GEN_MODES.includes(m) ? m : 'single'; }
function normSynthMode(m) { return m === 'moss' ? 'moss' : 'dual'; }
function hostsLabel(hosts) {
  const h = normalizeHosts(hosts);
  return h.a.name + ' × ' + h.b.name;
}

/* ---------- 1 顶部常驻配置摘要条 ---------- */
/**
 * 组装摘要条五项：书名·范围·主播·时长·预估费用，每项带 target 供界面
 * 点按跳到对应配置区。费用口径：已有剧本按剧本实际字数（合成字数），
 * 未生成按 estimate.ttsChars 估算；连续剧按整季合计并标注期数。
 * 不写死金额（无可靠单价，沿用 v0.6.7 口径：按服务商字符单价）。
 */
function buildConfigSummary(input) {
  const o = input || {};
  const hosts = normalizeHosts(o.hosts);
  const minutes = normMinutes(o.minutes);
  const mode = normMode(o.mode);
  const est = o.estimate || {};
  const scriptChars = Math.max(0, Math.round(Number(o.scriptChars) || 0));
  let costValue;
  if (mode === 'season') {
    costValue = '整季合成约 ' + (est.ttsChars || 0) + ' 字（估算）';
  } else if (scriptChars > 0) {
    costValue = '合成约 ' + scriptChars + ' 字';
  } else {
    costValue = '合成约 ' + (est.ttsChars || minutes * CHARS_PER_MIN) + ' 字（估算）';
  }
  const items = [
    { key: 'book', label: '书', target: 'book',
      value: o.bookTitle ? '《' + o.bookTitle + '》' : '未选书' },
    { key: 'scope', label: '范围', target: 'scope',
      value: o.scopeLabel || MODE_LABELS[mode] },
    { key: 'hosts', label: '主播', target: 'hosts',
      value: hosts.a.name + ' × ' + hosts.b.name + ' · ' + styleLabel(o.style) },
    { key: 'duration', label: '时长', target: 'hosts',
      value: mode === 'season' ? '每期约 ' + minutes + ' 分钟' : '约 ' + minutes + ' 分钟' },
    { key: 'cost', label: '预估费用', target: scriptChars > 0 ? 'script' : 'scope',
      value: costValue },
  ];
  return { items, text: items.map(x => x.value).join(' · ') };
}

/* ---------- 2 约30秒样片截取 ---------- */
/**
 * 从剧本开头截取约 seconds 秒对应文本（180 字/分钟口径，30 秒≈90 字）。
 * 优先取整段（整段文本与整期合成相同，可命中 TTS 缓存、不重复付费）；
 * 仅当某段会大幅超长时才在句读处截断该段，截断部分整期合成时可能
 * 重新计费，hint 中明说。返回 segments/chars/estSec/truncated/fullChars。
 */
function sampleScript(script, seconds) {
  const list = (script || []).filter(s => s && String(s.text || '').trim());
  const sec = Math.max(5, Number(seconds) || SAMPLE_SECONDS);
  const target = Math.round(sec / 60 * CHARS_PER_MIN);
  const fullChars = list.reduce((n, s) => n + s.text.length, 0);
  const out = [];
  let chars = 0;
  let truncated = false;
  for (const seg of list) {
    if (chars >= target) break;
    const text = String(seg.text);
    const remain = target - chars;
    if (text.length <= remain + 35) {
      // 整段取走（含略超目标的整段，保缓存命中）
      out.push({ speaker: seg.speaker === 'B' ? 'B' : 'A', text,
        source: seg.source || '', truncated: false });
      chars += text.length;
    } else {
      if (remain < 20 && out.length) break; // 已够长，不拼碎片
      const cutAt = Math.max(20, remain);
      let cut = text.slice(0, cutAt);
      const punct = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'),
        cut.lastIndexOf('？'), cut.lastIndexOf('；'), cut.lastIndexOf('，'));
      if (punct >= cutAt * 0.55) cut = cut.slice(0, punct + 1);
      else cut = cut + '…';
      out.push({ speaker: seg.speaker === 'B' ? 'B' : 'A', text: cut,
        source: seg.source || '', truncated: true });
      chars += cut.length;
      truncated = true;
      break;
    }
  }
  return {
    segments: out, chars, targetChars: target,
    estSec: Math.round(chars / CHARS_PER_MIN * 60),
    truncated, fullChars,
    wholeSegments: out.filter(s => !s.truncated).length,
  };
}

/** 样片费用确认文案：单独口径，不与整期费用混淆 */
function sampleCostHint(sample, fullChars) {
  const s = sample || { chars: 0, estSec: 0, segments: [] };
  const full = Math.max(0, Math.round(Number(fullChars) || s.fullChars || 0));
  let hint = '样片只合成剧本开头约 ' + s.chars + ' 字（' +
    (s.segments ? s.segments.length : 0) + ' 段，约 ' + s.estSec +
    ' 秒），按服务商字符单价单独计费。';
  if (full > 0) {
    hint += '这不是整期费用：整期合成约 ' + full + ' 字，满意后再点整期合成时会另行确认。';
  }
  hint += s.truncated
    ? '样片末段为截取文本，整期合成时该段可能重新计费；其余整段与整期相同、可命中缓存。'
    : '样片为整段文本，与整期开头相同，整期合成时可命中缓存、不重复付费。';
  return hint;
}

/* ---------- 3 草稿自动保存/恢复 ---------- */
/** 草稿序列化：只存配置与剧本，不存任何 Key/令牌 */
function serializeDraft(state, now) {
  const s = state || {};
  const script = Array.isArray(s.script)
    ? s.script.filter(x => x && String(x.text || '').trim())
        .map(x => ({ speaker: x.speaker === 'B' ? 'B' : 'A',
          text: String(x.text), source: x.source || '' }))
    : null;
  return {
    version: 1,
    savedAt: now || Date.now(),
    bookId: s.bookId || '', bookTitle: s.bookTitle || '',
    mode: normMode(s.mode),
    chapterIdx: Math.max(0, Math.round(Number(s.chapterIdx) || 0)),
    selected: Array.isArray(s.selected)
      ? [...new Set(s.selected.map(i => Math.round(Number(i)))
          .filter(i => Number.isFinite(i) && i >= 0))].sort((a, b) => a - b)
      : [],
    hosts: normalizeHosts(s.hosts),
    style: PODCAST_STYLES.some(x => x.key === s.style) ? s.style : 'explain',
    minutes: normMinutes(s.minutes),
    synthMode: normSynthMode(s.synthMode),
    introOutro: s.introOutro !== false,
    script: script && script.length ? script : null,
    aiActual: s.aiActual || null,
  };
}

/** 草稿是否有恢复价值（选了书或已有剧本） */
function isDraftMeaningful(draft) {
  return !!(draft && (draft.bookId || (draft.script && draft.script.length)));
}

/** 解析持久化草稿（字符串或对象），损坏/空返回 null，不抛错 */
function parseDraft(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (e) { return null; }
  }
  if (!obj || typeof obj !== 'object' || obj.version !== 1) return null;
  const draft = serializeDraft(obj, obj.savedAt || Date.now());
  return isDraftMeaningful(draft) ? draft : null;
}

function draftSummaryText(draft) {
  if (!draft) return '';
  const parts = [];
  if (draft.bookTitle) parts.push('《' + draft.bookTitle + '》');
  parts.push(MODE_LABELS[normMode(draft.mode)]);
  parts.push(hostsLabel(draft.hosts));
  parts.push(styleLabel(draft.style) + ' · 约 ' + normMinutes(draft.minutes) + ' 分钟');
  if (draft.script && draft.script.length) {
    parts.push('含已生成剧本 ' + draft.script.length + ' 段');
  }
  return parts.join(' · ');
}

/** 草稿内容指纹：清除草稿后靠它判断配置是否又被改动（改动才重新自动保存） */
function draftFingerprint(state) {
  const d = serializeDraft(state, 0);
  delete d.savedAt;
  return JSON.stringify(d);
}

/* ---------- 4 常用组合预设 ---------- */
/** 预设只存组合参数（主播/风格/时长/合成方式/片头片尾/范围模式），不绑书与剧本 */
function normalizePreset(raw) {
  const p = raw || {};
  const name = String(p.name || '').trim();
  if (!name) return null;
  return {
    id: p.id || ('preset-' + (p.createdAt || Date.now()) + '-' +
      Math.random().toString(36).slice(2, 7)),
    name: name.slice(0, 40),
    hosts: normalizeHosts(p.hosts),
    style: PODCAST_STYLES.some(x => x.key === p.style) ? p.style : 'explain',
    minutes: normMinutes(p.minutes),
    synthMode: normSynthMode(p.synthMode),
    introOutro: p.introOutro !== false,
    mode: normMode(p.mode),
    createdAt: p.createdAt || Date.now(),
  };
}

function defaultPresetName(config) {
  const c = config || {};
  return styleLabel(c.style) + ' · ' + normMinutes(c.minutes) + '分钟 · ' +
    hostsLabel(c.hosts);
}

function createPreset(name, config, now) {
  return normalizePreset({
    ...(config || {}),
    name: String(name || '').trim() || defaultPresetName(config),
    createdAt: now || Date.now(),
  });
}

/** 加入预设：同名覆盖旧的（视为更新组合），上限 20 个，新的在前 */
function addPreset(list, preset) {
  const p = normalizePreset(preset);
  if (!p) return Array.isArray(list) ? list : [];
  const rest = (Array.isArray(list) ? list : [])
    .map(normalizePreset).filter(x => x && x.name !== p.name);
  return [p, ...rest].slice(0, 20);
}

function removePreset(list, id) {
  return (Array.isArray(list) ? list : [])
    .map(normalizePreset).filter(x => x && x.id !== id);
}

function parsePresets(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (e) { return []; }
  }
  return (Array.isArray(obj) ? obj : []).map(normalizePreset).filter(Boolean);
}

function presetLabel(preset) {
  const p = normalizePreset(preset);
  if (!p) return '';
  return hostsLabel(p.hosts) + ' · ' + styleLabel(p.style) + ' · 约 ' +
    p.minutes + ' 分钟 · ' + MODE_LABELS[p.mode] + ' · ' +
    (p.synthMode === 'moss' ? 'MOSS 双人模型' : '双音色逐段') +
    (p.introOutro ? ' · 片头片尾提示音' : ' · 无片头片尾');
}

/** 套用预设返回的配置补丁（界面写入 settings + 范围模式） */
function applyPreset(preset) {
  const p = normalizePreset(preset);
  if (!p) return null;
  return {
    hosts: p.hosts, style: p.style, minutes: p.minutes,
    synthMode: p.synthMode, introOutro: p.introOutro, mode: p.mode,
  };
}

/* ---------- 5 后台队列可视化 ---------- */
const JOB_STATUS_LABELS = {
  queued: '排队中', running: '生成中', paused: '已暂停',
  done: '已生成', failed: '失败', cancelled: '已取消',
};
const JOB_STATUS_ORDER = { running: 0, queued: 1, paused: 2, failed: 3, done: 4, cancelled: 5 };

/**
 * 队列行模型：基于现有 genQueue 状态（runner 写入 progress/progressRatio/
 * error/episodeId）。进度只有 runner 的粗粒度比例，无可靠剩余时间，
 * 不编造 ETA；排队位置按队列顺序计算。
 */
function queueRows(queue) {
  const list = Array.isArray(queue) ? queue : [];
  const queuedIds = list.filter(j => j.status === 'queued').map(j => j.id);
  const rows = list.map((job, idx) => {
    const status = JOB_STATUS_LABELS[job.status] ? job.status : 'queued';
    const ratio = status === 'done' ? 1
      : Math.min(1, Math.max(0, Number(job.progressRatio) || 0));
    let progressText = '';
    if (status === 'running') progressText = job.progress || '生成中…';
    else if (status === 'queued') {
      const pos = queuedIds.indexOf(job.id);
      progressText = job.progress && /中断|重新排队/.test(job.progress)
        ? job.progress
        : '排队中' + (pos >= 0 ? '（第 ' + (pos + 1) + ' 位）' : '');
    } else if (status === 'paused') progressText = '已暂停，点「继续」恢复生成';
    else if (status === 'failed') progressText = '失败：' + (job.error || '未知错误');
    else if (status === 'done') progressText = '已生成，可在播客「AI 生成」列表收听';
    else if (status === 'cancelled') progressText = '已取消';
    return {
      id: job.id, status, statusLabel: JOB_STATUS_LABELS[status],
      title: '《' + (job.bookTitle || '未命名') + '》' + (job.scopeLabel || ''),
      seasonLabel: job.seasonLabel || '',
      paramsLabel: hostsLabel(job.hosts) + ' · ' + styleLabel(job.style) +
        ' · 约 ' + normMinutes(job.minutes) + ' 分钟',
      progressText, progressRatio: ratio,
      showProgress: status === 'running' || status === 'done',
      error: job.error || '', episodeId: job.episodeId || '',
      canPause: status === 'queued' || status === 'running',
      canResume: status === 'paused',
      canRetry: status === 'failed',
      canCancel: ['queued', 'running', 'paused'].includes(status),
      createdAt: job.createdAt || 0, _idx: idx,
    };
  });
  // 同状态内保持队列原顺序（即 runner 实际执行顺序，排队位与之一致）
  return rows.sort((a, b) =>
    (JOB_STATUS_ORDER[a.status] - JOB_STATUS_ORDER[b.status]) ||
    (a._idx - b._idx)).map(({ _idx, ...row }) => row);
}

function queueSummaryText(queue) {
  const s = queueSummary(queue);
  if (!s.total) return '暂无生成任务';
  const parts = [];
  if (s.running) parts.push('生成中 ' + s.running);
  if (s.queued) parts.push('排队 ' + s.queued);
  if (s.paused) parts.push('暂停 ' + s.paused);
  if (s.failed) parts.push('失败 ' + s.failed);
  if (s.done) parts.push('已生成 ' + s.done);
  if (s.cancelled) parts.push('已取消 ' + s.cancelled);
  return parts.join(' · ');
}

/* ---------- 6 剧本分色 + 字数统计 + 编辑后重估 ---------- */
/** 分色键：A 深绿 / B 金棕（界面映射到米白深绿主题色，不新增色系） */
function speakerColorKey(speaker) { return speaker === 'B' ? 'b' : 'a'; }

function segmentRowModel(seg, index, hosts) {
  const h = normalizeHosts(hosts);
  const isB = seg && seg.speaker === 'B';
  const text = String((seg && seg.text) || '');
  return {
    index, speaker: isB ? 'B' : 'A', colorKey: speakerColorKey(seg && seg.speaker),
    name: isB ? h.b.name : h.a.name, chars: text.length,
    estSec: Math.round(text.length / CHARS_PER_MIN * 60),
    source: (seg && seg.source) || '',
  };
}

/** 按主播分开统计段数/字数/占比/估算时长，编辑后实时重算 */
function speakerStats(script, hosts) {
  const h = normalizeHosts(hosts);
  const blank = name => ({ name, segments: 0, chars: 0, share: 0, estSec: 0 });
  const a = blank(h.a.name); const b = blank(h.b.name);
  (script || []).forEach(seg => {
    const bucket = seg && seg.speaker === 'B' ? b : a;
    bucket.segments++;
    bucket.chars += String((seg && seg.text) || '').length;
  });
  const totalChars = a.chars + b.chars;
  [a, b].forEach(x => {
    x.share = totalChars ? Math.round(x.chars / totalChars * 100) : 0;
    x.estSec = Math.round(x.chars / CHARS_PER_MIN * 60);
  });
  return {
    a, b,
    total: {
      segments: a.segments + b.segments, chars: totalChars,
      estSec: Math.round(totalChars / CHARS_PER_MIN * 60),
      estMin: Math.round(totalChars / CHARS_PER_MIN * 10) / 10,
    },
  };
}

/**
 * 编辑后费用与时长重估：以当前剧本实际字数为合成字数口径
 * （与整期合成确认一致），并与目标时长对照，不写死金额。
 */
function reestimateScript(script, targetMinutes) {
  const stats = speakerStats(script);
  const target = normMinutes(targetMinutes);
  const targetChars = target * CHARS_PER_MIN;
  const diff = stats.total.chars - targetChars;
  return {
    chars: stats.total.chars, segments: stats.total.segments,
    ttsChars: stats.total.chars,
    estMin: stats.total.estMin, estSec: stats.total.estSec,
    targetMinutes: target, targetChars, diffChars: diff,
    hint: '按当前剧本实际字数重估：合成约 ' + stats.total.chars + ' 字 · 约 ' +
      stats.total.estMin + ' 分钟（目标约 ' + target + ' 分钟 / ' + targetChars +
      ' 字，' + (diff === 0 ? '刚好' : (diff > 0 ? '多 ' + diff : '少 ' + (-diff)) + ' 字') +
      '）。按服务商字符单价计费，编辑后实时更新。',
  };
}

/* ---------- 7 生成记录参数一键复用 ---------- */
/** 从已生成节目提取可复用参数（旧记录缺字段时补默认，不假装有章节序号） */
function reuseConfigFromEpisode(episode) {
  const ep = normalizeGeneratedEpisode(episode);
  return {
    episodeId: ep.id || '',
    bookId: ep.bookId || '', bookTitle: ep.bookTitle || '',
    scopeLabel: ep.chapterTitle || '',
    mode: normMode(ep.genMode),
    hosts: ep.hosts, style: ep.style || 'explain',
    minutes: normMinutes(ep.minutes),
    synthMode: normSynthMode(ep.synthMode),
    introOutro: !!ep.introOutro,
  };
}

/** 解析范围标签里的章节序号：第1～3章 / 第1、3、5章（1 基转 0 基） */
function parseScopeLabelIndices(label) {
  const s = String(label || '');
  const range = s.match(/第\s*(\d+)\s*[～~\-—]\s*(\d+)\s*章/);
  if (range) {
    const from = Number(range[1]); const to = Number(range[2]);
    if (from >= 1 && to >= from && to - from < 500) {
      return Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
    }
    return [];
  }
  const list = s.match(/第\s*([\d、,，\s]+)\s*章/);
  if (list) {
    return [...new Set(list[1].split(/[、,，\s]+/).filter(Boolean)
      .map(n => Number(n) - 1).filter(i => i >= 0))].sort((x, y) => x - y);
  }
  return [];
}

/**
 * 把复用参数落到当前书的章节上：整本精华直接命中；单章按章标题匹配；
 * 多选/连续剧按范围标签反解序号。匹配不上如实返回 matched:false 与说明，
 * 界面仍回填书/主播/风格/时长，范围请用户重新勾选（旧记录未存章节序号）。
 */
function resolveReuseScope(reuse, chapters) {
  const r = reuse || {};
  const list = chapters || [];
  const mode = normMode(r.mode);
  if (mode === 'whole' || r.scopeLabel === '全书精华') {
    return { mode: 'whole', chapterIdx: 0, selected: [], matched: true,
      note: '范围已回填：全书精华' };
  }
  const byTitle = list.findIndex(c =>
    String((c && c.title) || '').trim() === String(r.scopeLabel || '').trim() &&
    String(r.scopeLabel || '').trim());
  if (mode === 'single' && byTitle >= 0) {
    return { mode, chapterIdx: byTitle, selected: [byTitle], matched: true,
      note: '范围已回填：' + r.scopeLabel };
  }
  const indices = parseScopeLabelIndices(r.scopeLabel)
    .filter(i => i < list.length);
  if (indices.length) {
    return { mode: mode === 'single' ? 'multi' : mode,
      chapterIdx: indices[0], selected: indices, matched: true,
      note: '范围已回填：' + r.scopeLabel };
  }
  if (byTitle >= 0) {
    return { mode, chapterIdx: byTitle, selected: [byTitle], matched: true,
      note: '范围已回填：' + r.scopeLabel };
  }
  return { mode, chapterIdx: 0, selected: [], matched: false,
    note: '原范围「' + (r.scopeLabel || '未知') +
      '」未能自动定位章节（生成记录未存章节序号），请重新勾选范围' };
}

/** 生成记录行模型：参数一目了然 + 复用配置 */
function historyRows(episodes, limit) {
  const rows = (episodes || []).map(raw => {
    const ep = normalizeGeneratedEpisode(raw);
    const reuse = reuseConfigFromEpisode(raw);
    const d = ep.createdAt ? new Date(ep.createdAt) : null;
    return {
      id: ep.id, title: ep.title, reuse,
      bookTitle: reuse.bookTitle, scopeLabel: reuse.scopeLabel,
      paramsLabel: (reuse.bookTitle ? '《' + reuse.bookTitle + '》' : '') +
        (reuse.scopeLabel || MODE_LABELS[reuse.mode]) + ' · ' +
        hostsLabel(reuse.hosts) + ' · ' + styleLabel(reuse.style) +
        ' · 约 ' + reuse.minutes + ' 分钟 · ' +
        (reuse.synthMode === 'moss' ? 'MOSS 双人模型' : '双音色逐段'),
      dateLabel: d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '',
      createdAt: ep.createdAt || 0,
    };
  }).sort((a, b) => b.createdAt - a.createdAt);
  return limit ? rows.slice(0, limit) : rows;
}

module.exports = {
  DRAFT_KEY, PRESETS_KEY, SAMPLE_SECONDS, GEN_MODES, MODE_LABELS,
  styleLabel, hostsLabel,
  buildConfigSummary,
  sampleScript, sampleCostHint,
  serializeDraft, parseDraft, isDraftMeaningful, draftSummaryText, draftFingerprint,
  normalizePreset, defaultPresetName, createPreset, addPreset, removePreset,
  parsePresets, presetLabel, applyPreset,
  JOB_STATUS_LABELS, queueRows, queueSummaryText,
  speakerColorKey, segmentRowModel, speakerStats, reestimateScript,
  reuseConfigFromEpisode, parseScopeLabelIndices, resolveReuseScope, historyRows,
};
