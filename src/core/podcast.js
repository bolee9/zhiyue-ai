'use strict';
/**
 * 知阅 AI — 播客订阅（纯逻辑，可 node 测试）
 * RSS 解析（enclosure 音频）、订阅增删去重、播放进度记忆。
 * 像苹果播客：用户自己添加 RSS URL，App 内播放不跳转外部。
 */

const DEFAULT_PODCAST_SUBS = [
  { id: 'intel', name: '全球财经与科技情报中心',
    url: 'https://bolee9.github.io/intel-podcast/feed.xml', builtin: true },
];

/**
 * 推荐订阅预置（v0.5.3）。verified 为 2026-12-29 实测结果：
 * 前 4 个 HTTP 200 且含 enclosure；JustPod 两个 https 空响应/http 404，
 * 标注暂不可达不假装可用（仍允许订阅，网络恢复后自动拉取）。
 */
const RECOMMENDED_PODCASTS = [
  { name: '硅谷101', url: 'https://feeds.fireside.fm/sv101/rss', verified: true,
    coverUrl: 'https://cdn.fireside.fm/file/fireside-images-2024/podcasts/images/f/f0f20376-8faf-4940-b920-84af6c734e2d/cover.jpg?v=6' },
  { name: '声动早咖啡', url: 'https://feeds.fireside.fm/sheng-espresso/rss', verified: true,
    coverUrl: 'https://cdn.fireside.fm/file/fireside-images-2024/podcasts/images/1/12647593-905b-40ef-8977-371837f74e89/cover.jpg?v=4' },
  { name: '市井雄心', url: 'https://feeds.fireside.fm/citiesandambition/rss', verified: true,
    coverUrl: 'https://cdn.fireside.fm/file/fireside-images-2024/podcasts/images/0/0504d562-19a8-45e1-81b9-1bae25588468/cover.jpg?v=2' },
  { name: '少数派播客', url: 'https://sspai.typlog.io/episodes/feed.xml', verified: true,
    coverUrl: 'https://media-one.wavpub.com/covers/ec9c0c83-c380-4d92-b92e-dced232c20a1/hosted-2c754343f26fa8bf.jpg' },
  { name: '忽左忽右', url: 'https://justpodmedia.com/rss/left-right.xml', verified: false },
  { name: 'JustPod制造', url: 'https://justpodmedia.com/rss/life-pod.xml', verified: false },
];

function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .trim();
}

function tagText(xml, tag) {
  const m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(xml);
  return m ? decodeEntities(m[1]) : '';
}

/** 解析播客 RSS：{title, episodes:[{id,title,url,date,durationSec,desc}]} */
function parsePodcastFeed(xml) {
  const text = String(xml || '');
  const channelHead = text.split('<item')[0];
  const title = tagText(channelHead, 'title');
  const coverM = /<itunes:image[^>]*\bhref="([^"]+)"/.exec(channelHead) ||
    /<image>[\s\S]*?<url>([^<]+)<\/url>/.exec(channelHead);
  const coverUrl = coverM ? decodeEntities(coverM[1]) : '';
  const episodes = [];
  const itemRe = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(text)) !== null) {
    const body = m[1];
    const enc = /<enclosure[^>]*\burl="([^"]+)"/.exec(body) ||
                /<enclosure[^>]*\burl='([^']+)'/.exec(body);
    const url = enc ? decodeEntities(enc[1]) : '';
    if (!url) continue; // 无音频附件的条目不进节目列表
    const epTitle = tagText(body, 'title') || '未命名节目';
    const guid = tagText(body, 'guid') || url;
    const durRaw = tagText(body, 'itunes:duration');
    let durationSec = 0;
    if (/^\d+$/.test(durRaw)) durationSec = +durRaw;
    else if (/^(\d+):(\d{2})(?::(\d{2}))?$/.test(durRaw)) {
      const p = durRaw.split(':').map(Number);
      durationSec = p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
    }
    // 节目级封面：itunes:image / media:thumbnail / media:content image，
    // 无则回退频道封面，界面再失败降级文字头像
    const epCoverM = /<itunes:image[^>]*\bhref="([^"]+)"/.exec(body) ||
      /<media:thumbnail[^>]*\burl="([^"]+)"/.exec(body) ||
      /<media:content[^>]*\burl="([^"]+)"[^>]*\btype="image\/[^"]*"/.exec(body) ||
      /<media:content[^>]*\btype="image\/[^"]*"[^>]*\burl="([^"]+)"/.exec(body);
    episodes.push({
      id: guid, title: epTitle, url,
      date: tagText(body, 'pubDate'),
      durationSec,
      coverUrl: epCoverM ? decodeEntities(epCoverM[1]) : coverUrl,
      desc: tagText(body, 'description').replace(/<[^>]+>/g, '').slice(0, 200),
    });
  }
  return { title, coverUrl, episodes };
}

function validFeedUrl(url) {
  return /^https?:\/\/[^\s]+\.[^\s]+/.test(String(url || '').trim());
}

/** 添加订阅（按 URL 去重）；返回 {subs, added} */
function addSubscription(subs, url, name) {
  const clean = String(url || '').trim();
  const list = Array.isArray(subs) ? subs : [];
  if (!validFeedUrl(clean)) return { subs: list, added: false, error: 'URL 格式不正确，请粘贴完整的 RSS 地址' };
  if (list.some(s => s.url === clean)) return { subs: list, added: false, error: '这个订阅已存在' };
  const sub = {
    id: 'sub-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name || '').trim() || clean.replace(/^https?:\/\//, '').split('/')[0],
    url: clean,
  };
  return { subs: [...list, sub], added: true, sub };
}

function removeSubscription(subs, id) {
  return (subs || []).filter(s => s.id !== id);
}

/** 进度记忆：{episodeId: {posSec, durSec, at}}，播完（>95%）清零标记已听完 */
function saveProgress(progress, episodeId, posSec, durSec) {
  const next = { ...(progress || {}) };
  if (durSec > 0 && posSec / durSec > 0.95) next[episodeId] = { posSec: 0, durSec, done: true, at: Date.now() };
  else next[episodeId] = { posSec: Math.max(0, Math.floor(posSec)), durSec: durSec || 0, at: Date.now() };
  return next;
}

function resumePosition(progress, episodeId) {
  const p = (progress || {})[episodeId];
  return p && !p.done && p.posSec > 5 ? p.posSec : 0;
}

function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

/* ---- v0.5.3 播客视图收束：最新合并 / 搜索筛选 / 行文案 ---- */

/** 节目日期 -> 时间戳（无法解析为 0，排序沉底） */
function episodeTime(ep) {
  const t = Date.parse((ep && ep.date) || '');
  return Number.isNaN(t) ? 0 : t;
}

/**
 * 跨订阅合并最新节目：episodesBySub {subId: eps}，每条附 sub 引用，
 * 按发布日期倒序取 limit 条（首页只展示最新 5 期，不平铺全部）。
 */
function latestEpisodes(episodesBySub, subs, limit) {
  const byId = {};
  (subs || []).forEach(s => { byId[s.id] = s; });
  const all = [];
  Object.keys(episodesBySub || {}).forEach(id => {
    const sub = byId[id];
    if (!sub) return;
    (episodesBySub[id] || []).forEach(ep => all.push({ ep, sub }));
  });
  all.sort((a, b) => episodeTime(b.ep) - episodeTime(a.ep));
  return limit > 0 ? all.slice(0, limit) : all;
}

/** 已播判定：听完或已开始听（进度 >5 秒） */
function episodePlayed(progress, episodeId) {
  const p = (progress || {})[episodeId];
  return !!(p && (p.done || p.posSec > 5));
}

/**
 * 节目搜索 + 已播/未播筛选。
 * filter: 'all' | 'played' | 'unplayed'；query 匹配标题（不分大小写）。
 */
function filterEpisodes(episodes, progress, opts) {
  const o = opts || {};
  const q = String(o.query || '').trim().toLowerCase();
  const filter = o.filter || 'all';
  return (episodes || []).filter(ep => {
    if (q && String(ep.title || '').toLowerCase().indexOf(q) < 0) return false;
    if (filter === 'played') return episodePlayed(progress, ep.id);
    if (filter === 'unplayed') return !episodePlayed(progress, ep.id);
    return true;
  });
}

/** 节目日期短格式：同年 M月D日，跨年 YYYY年M月D日，无日期为空 */
function formatEpisodeDate(dateStr, now) {
  const t = Date.parse(dateStr || '');
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  const y = (now ? new Date(now) : new Date()).getFullYear();
  const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return d.getFullYear() === y ? md : d.getFullYear() + '年' + md;
}

/** 节目行灰色副标题：播客名 · 日期 · 时长 · 进度（缺项自动省略） */
function episodeMetaText(ep, subName, progress, now) {
  const parts = [];
  if (subName) parts.push(subName);
  const date = formatEpisodeDate(ep && ep.date, now);
  if (date) parts.push(date);
  if (ep && ep.durationSec) parts.push(formatTime(ep.durationSec));
  const p = (progress || {})[ep && ep.id];
  if (p && p.done) parts.push('已听完');
  else if (p && p.posSec > 5) parts.push('听到 ' + formatTime(p.posSec));
  return parts.join(' · ');
}

/**
 * OPML 解析：提取 outline 的 xmlUrl（兼容单/双引号、属性顺序任意），
 * 名称取 text/title。返回 [{name,url}]，按 URL 去重，无效 URL 剔除。
 */
function parseOpml(xml) {
  const text = String(xml || '');
  const out = [];
  const seen = new Set();
  const outlineRe = /<outline\b([^>]*?)\/?>/gi;
  let m;
  while ((m = outlineRe.exec(text)) !== null) {
    const attrs = m[1];
    const attr = name => {
      const am = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i').exec(attrs);
      return am ? decodeEntities(am[1] != null ? am[1] : am[2]) : '';
    };
    const url = attr('xmlUrl').trim();
    if (!validFeedUrl(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ name: attr('text') || attr('title') || '', url });
  }
  return out;
}

/**
 * 批量导入订阅（OPML/推荐共用）：与已有按 URL 去重。
 * 返回 {subs, added:[sub], skipped: 已存在/无效数量}
 */
function importSubscriptions(subs, items) {
  let list = Array.isArray(subs) ? subs : [];
  const added = [];
  let skipped = 0;
  (items || []).forEach(item => {
    const r = addSubscription(list, item && item.url, item && item.name);
    if (r.added) {
      const sub = item.coverUrl ? { ...r.sub, coverUrl: item.coverUrl } : r.sub;
      list = [...r.subs.slice(0, -1), sub];
      added.push(sub);
    } else skipped++;
  });
  return { subs: list, added, skipped };
}

module.exports = {
  DEFAULT_PODCAST_SUBS, RECOMMENDED_PODCASTS, parsePodcastFeed, validFeedUrl,
  addSubscription, removeSubscription, saveProgress, resumePosition, formatTime,
  episodeTime, latestEpisodes, episodePlayed, filterEpisodes,
  formatEpisodeDate, episodeMetaText, parseOpml, importSubscriptions,
};
