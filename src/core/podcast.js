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
    episodes.push({
      id: guid, title: epTitle, url,
      date: tagText(body, 'pubDate'),
      durationSec,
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

module.exports = {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, validFeedUrl,
  addSubscription, removeSubscription, saveProgress, resumePosition, formatTime,
};
