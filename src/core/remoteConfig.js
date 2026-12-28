'use strict';
/**
 * 知阅 AI — 远程配置（后台管理，免编译加内容）纯逻辑，可 node 测试。
 * 后台 zhiyue-admin 保存即生效；App 启动拉取并缓存，失败用缓存不阻塞。
 * 后台为空时各推荐区不显示，App 不内置任何推荐内容。
 */

const REMOTE_CONFIG_URL = 'https://zhiyue-admin.xlb8712403.workers.dev/config.json';

const EMPTY_CONFIG = {
  version: 1,
  updatedAt: '',
  podcastRecommendations: [],   // [{id,name,url,coverUrl}]
  sourceRecommendations: [],    // [{id,name,url,kind}]
  announcements: [],            // [{id,title,content,link}]
  bookRecommendations: [],      // [{id,title,author,coverUrl,link}]
  featureFlags: {},             // {brainChat:false,...} 缺省=开
  modelPresets: { ai: [], tts: [] }, // [{name,baseUrl,models:[]}]
  appUpdate: { latestVersion: '', downloadUrl: '', notes: '' },
  defaults: { voice: '', speed: 0, theme: '' },
  hotWords: [],
  hotCategories: [],
};

/** 后台可控功能开关清单（key -> 中文名），缺省全部开启 */
const FEATURE_FLAGS = [
  ['brain', '脑洞版入口'],
  ['brainChat', '人物聊天'],
  ['brainScene', '场景氛围'],
  ['brainGraph', '人物关系图谱'],
  ['brainRewrite', '结局改写'],
  ['brainDebate', '辩论模式'],
  ['brainReport', '年度阅读报告'],
  ['discoverPodcastRec', '发现页书源推荐区'],
  ['discoverBookRec', '发现页推荐书单区'],
  ['discoverHotWords', '发现页搜索热词'],
  ['podcastRecommendations', '播客页后台推荐区'],
  ['announcements', '公告横幅'],
  ['syncV1', '新版同步引擎 v1（默认关，开=切 v1，关=回退旧版）'],
  ['syncAiChats', 'AI 对话进 v1 同步'],
];

function str(v) { return typeof v === 'string' ? v.trim() : ''; }
function strList(v) {
  return Array.isArray(v) ? v.map(str).filter(Boolean) : [];
}
function objList(v, fields) {
  if (!Array.isArray(v)) return [];
  return v.filter(x => x && typeof x === 'object').map((x, i) => {
    const o = { id: str(x.id) || 'item-' + i };
    fields.forEach(f => { o[f] = str(x[f]); });
    return o;
  }).filter(o => fields.some(f => o[f]));
}

/** 任意输入 -> 规范配置（容错：字段缺失/类型错误退化为空，不崩） */
function normalizeRemoteConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const flags = {};
  if (r.featureFlags && typeof r.featureFlags === 'object') {
    Object.keys(r.featureFlags).forEach(k => {
      if (typeof r.featureFlags[k] === 'boolean') flags[k] = r.featureFlags[k];
    });
  }
  const presets = kind => (Array.isArray(r.modelPresets && r.modelPresets[kind])
    ? r.modelPresets[kind] : [])
    .filter(x => x && typeof x === 'object' && (str(x.name) || str(x.baseUrl)))
    .map(x => ({ name: str(x.name), baseUrl: str(x.baseUrl), models: strList(x.models) }));
  const upd = r.appUpdate && typeof r.appUpdate === 'object' ? r.appUpdate : {};
  const def = r.defaults && typeof r.defaults === 'object' ? r.defaults : {};
  const speed = Number(def.speed);
  return {
    version: Number(r.version) || 1,
    updatedAt: str(r.updatedAt),
    podcastRecommendations: objList(r.podcastRecommendations, ['name', 'url', 'coverUrl'])
      .filter(x => x.url),
    sourceRecommendations: objList(r.sourceRecommendations, ['name', 'url', 'kind'])
      .filter(x => x.url),
    announcements: objList(r.announcements, ['title', 'content', 'link'])
      .filter(x => x.title || x.content),
    bookRecommendations: objList(r.bookRecommendations, ['title', 'author', 'coverUrl', 'link'])
      .filter(x => x.title),
    featureFlags: flags,
    modelPresets: { ai: presets('ai'), tts: presets('tts') },
    appUpdate: {
      latestVersion: str(upd.latestVersion),
      downloadUrl: str(upd.downloadUrl),
      notes: str(upd.notes),
    },
    defaults: {
      voice: str(def.voice),
      speed: speed > 0 ? Math.min(2.5, Math.max(0.5, speed)) : 0,
      theme: ['paper', 'eye', 'night'].includes(def.theme) ? def.theme : '',
    },
    hotWords: strList(r.hotWords),
    hotCategories: strList(r.hotCategories),
  };
}

/** 功能开关：后台明确关才关，缺省/未知一律开（容错不误杀） */
function featureOn(config, key) {
  const flags = (config && config.featureFlags) || {};
  return flags[key] !== false;
}

/** 版本比较：a>b 返回 1，a<b -1，相等 0（按点分数字段） */
function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

/** 是否有可用更新：后台最新版 > 当前版且有下载链接 */
function updateAvailable(config, currentVersion) {
  const u = (config && config.appUpdate) || {};
  return !!(u.latestVersion && u.downloadUrl &&
    compareVersions(u.latestVersion, currentVersion) > 0);
}

/**
 * 默认设置下发：仅当用户未改过对应项（仍等于出厂默认）时才应用，
 * 绝不覆盖用户设置。返回 {settings, applied:[字段]}。
 * factory = 出厂默认值 {ttsVoice, ttsSpeed, theme}
 */
function applyRemoteDefaults(settings, config, factory) {
  const s = { ...(settings || {}) };
  const d = (config && config.defaults) || {};
  const f = factory || {};
  const applied = [];
  if (d.voice && s.ttsVoice === f.ttsVoice && s.ttsVoice !== d.voice) {
    s.ttsVoice = d.voice; applied.push('voice');
  }
  if (d.speed && Number(s.ttsSpeed) === Number(f.ttsSpeed) &&
      Number(s.ttsSpeed) !== d.speed) {
    s.ttsSpeed = d.speed; applied.push('speed');
  }
  if (d.theme && s.theme === f.theme && s.theme !== d.theme) {
    s.theme = d.theme; applied.push('theme');
  }
  return { settings: s, applied };
}

/** 公告横幅：取第一条未被用户关闭的（关闭记录按公告 id） */
function activeAnnouncement(config, dismissedIds) {
  if (!featureOn(config, 'announcements')) return null;
  const dismissed = new Set(dismissedIds || []);
  return ((config && config.announcements) || [])
    .find(a => !dismissed.has(a.id)) || null;
}

module.exports = {
  REMOTE_CONFIG_URL, EMPTY_CONFIG, FEATURE_FLAGS,
  normalizeRemoteConfig, featureOn, compareVersions, updateAvailable,
  applyRemoteDefaults, activeAnnouncement,
};
