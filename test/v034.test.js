'use strict';
const assert = require('assert');
const {
  migrateTtsSettings, resolveActiveConfig, setActiveConfig, setActiveVoice,
  upsertConfig, removeConfig, buildTtsRequest, ttsCacheKey, playbackFingerprint,
  voicesForPlatform,
} = require('../src/core/ttsConfig');
const { paginateChapter } = require('../src/core/pagination');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

// 旧单代理迁移为 Azure 配置且设为当前
let s = migrateTtsSettings({ ttsEngine: 'cloud', ttsProxyUrl: 'https://zhiyue-tts.example.workers.dev/',
  ttsVoice: 'zh-CN-YunxiNeural', ttsSpeed: 1.25 });
ok(s.ttsConfigs.length === 1, '迁移出一条配置');
ok(s.ttsConfigs[0].platform === 'azure' && s.ttsConfigs[0].voice === 'zh-CN-YunxiNeural', '迁移保留音色');
ok(resolveActiveConfig(s).id === s.ttsConfigs[0].id, '迁移后设为当前');
ok(s.ttsProxyUrl === 'https://zhiyue-tts.example.workers.dev', '旧字段同步且去尾斜杠');
// 幂等
s = migrateTtsSettings(s);
ok(s.ttsConfigs.length === 1, '迁移幂等不重复');
// 旧系统语音 + 无代理 -> 无配置、系统语音
s = migrateTtsSettings({ ttsEngine: 'system', ttsProxyUrl: '' });
ok(s.ttsConfigs.length === 0 && s.ttsActiveConfigId === 'system', '无代理不造配置');
// 旧系统语音但填过代理 -> 配置保留但不抢当前
s = migrateTtsSettings({ ttsEngine: 'system', ttsProxyUrl: 'https://p.example.com', ttsVoice: 'bad' });
ok(s.ttsConfigs.length === 1 && s.ttsActiveConfigId === 'system', '保留配置不抢当前');
ok(s.ttsConfigs[0].voice === 'zh-CN-XiaoxiaoNeural', '非法音色回退默认');

// 多配置增删切换
let r = upsertConfig(s, { name: 'OpenAI', platform: 'openai', url: 'https://api.openai.com/v1',
  token: 'sk-x', voice: 'nova' }, true);
s = r.settings;
ok(s.ttsConfigs.length === 2 && resolveActiveConfig(s).platform === 'openai', '新增并设为当前');
ok(resolveActiveConfig(s).model === 'tts-1', 'OpenAI 默认模型 tts-1');
s = setActiveVoice(s, 'onyx');
ok(resolveActiveConfig(s).voice === 'onyx' && s.ttsVoice === 'onyx', '音色切换同步旧字段');
s = setActiveConfig(s, 'system');
ok(!resolveActiveConfig(s) && s.ttsEngine === 'system', '切回系统语音');
s = removeConfig(s, r.config.id);
ok(s.ttsConfigs.length === 1, '删除配置');
ok(voicesForPlatform('openai').some(v => v.id === 'shimmer'), 'OpenAI 音色表');
ok(voicesForPlatform('custom').some(v => v.id === 'zh-CN-XiaoxiaoNeural'), '自定义代理默认 Azure 音色表');

// 请求构造：Azure 代理
let req = buildTtsRequest({ platform: 'azure', url: 'https://p.example.com/', token: 'tok',
  voice: 'zh-CN-YunxiNeural' }, '你好', 1.5);
ok(req.url === 'https://p.example.com/tts', 'azure URL');
ok(req.headers['X-Proxy-Token'] === 'tok', 'azure 令牌头');
let body = JSON.parse(req.body);
ok(body.text === '你好' && body.voice === 'zh-CN-YunxiNeural' && body.speed === 1.5, 'azure body');
// 自定义代理无令牌不带头；地址已含 /tts 不重复
req = buildTtsRequest({ platform: 'custom', url: 'https://p.example.com/tts', voice: 'zh-CN-XiaoxiaoNeural' }, 'hi', 1);
ok(req.url === 'https://p.example.com/tts' && !req.headers['X-Proxy-Token'], 'custom URL/无令牌');
// OpenAI 兼容
req = buildTtsRequest({ platform: 'openai', url: 'https://api.openai.com/v1', token: 'sk-1',
  voice: 'nova', model: 'gpt-4o-mini-tts' }, 'hello', 2);
ok(req.url === 'https://api.openai.com/v1/audio/speech', 'openai URL');
ok(req.headers.Authorization === 'Bearer sk-1', 'openai Bearer');
body = JSON.parse(req.body);
ok(body.model === 'gpt-4o-mini-tts' && body.input === 'hello' && body.voice === 'nova' && body.speed === 2, 'openai body');
// 语速钳制
body = JSON.parse(buildTtsRequest({ platform: 'azure', url: 'https://p.example.com' }, 'x', 9).body);
ok(body.speed === 2.5, '语速上限 2.5');

// 缓存键区分：音色/语速/配置/文本任一不同都不同
const cfgA = { platform: 'azure', url: 'https://p.example.com', voice: 'zh-CN-XiaoxiaoNeural' };
const k1 = ttsCacheKey(cfgA, '同一段文字', 1);
ok(k1 === ttsCacheKey(cfgA, '同一段文字', 1), '同参数同缓存键');
ok(k1 !== ttsCacheKey({ ...cfgA, voice: 'zh-CN-YunxiNeural' }, '同一段文字', 1), '换音色不同缓存');
ok(k1 !== ttsCacheKey(cfgA, '同一段文字', 1.5), '换语速不同缓存');
ok(k1 !== ttsCacheKey({ ...cfgA, url: 'https://q.example.com' }, '同一段文字', 1), '换配置不同缓存');
ok(k1 !== ttsCacheKey(cfgA, '另一段文字', 1), '换文本不同缓存');
ok(k1 !== ttsCacheKey({ platform: 'openai', url: 'https://p.example.com', voice: 'nova' }, '同一段文字', 1), '换平台不同缓存');

// 播放指纹：切音色/配置必变（触发重合成）
const s1 = migrateTtsSettings({ ttsEngine: 'cloud', ttsProxyUrl: 'https://p.example.com', ttsSpeed: 1 });
const s2 = setActiveVoice(s1, 'zh-CN-YunjianNeural');
ok(playbackFingerprint(s1) !== playbackFingerprint(s2), '切音色指纹变化');
ok(playbackFingerprint(s1) === playbackFingerprint(migrateTtsSettings(s1)), '同设置指纹不变');

// 分页：段尾标记 + 页底留白不超过约 2 行（iPhone 11: 414x896, 字号19/行距1.9）
const paras = Array.from({ length: 60 }, (_, i) =>
  '这是第' + i + '段的测试文字，用来验证分页填充程度是否足够饱满，避免页底出现大片空白区域影响阅读体验。'.repeat(3));
const linePx = 19 * 1.9;
const linesPerPage = Math.floor((896 - 96) / linePx - 0.3);
const pages = paginateChapter(paras, { charsPerLine: 19, linesPerPage,
  firstPageLines: linesPerPage - Math.ceil(46 / linePx), paraGapLines: 16 / linePx });
ok(pages.length > 3, '分页产生多页');
ok(pages.every(pg => pg.items.every(it => typeof it.last === 'boolean')), '片段带段尾标记');
// 估算每页占用行数（除最后一页），留白 <= 2 行
const { paraLines } = require('../src/core/pagination');
pages.slice(1, -1).forEach((pg, idx) => {
  let used = 0;
  pg.items.forEach((it, i) => {
    if (it.first && i > 0) used += 16 / linePx;
    used += paraLines(it.text, 19);
  });
  ok(linesPerPage - used <= 2.01, '第' + (idx + 2) + '页留白 ' + (linesPerPage - used).toFixed(2) + ' 行 <=2');
});

console.log('v034.test.js 全部通过（' + n + ' 项断言）');
