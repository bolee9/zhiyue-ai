'use strict';
const assert = require('assert');
const fs = require('fs');
const { parseMarkdown, parseInline } = require('../src/core/markdown');
const { splitSettingsSecrets, mergeSettingsSecrets, hasPlainSecrets, splitSyncSecrets, mergeSyncSecrets } = require('../src/core/secureSecrets');
const { parsePodcastFeed } = require('../src/core/podcast');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// Markdown
const blocks = parseMarkdown('## 标题\n\n这是**加粗**和*斜体*与`代码`\n\n1. 第一\n2. 第二\n- 无序\n> 引用\n\n---');
ok(blocks[0].type === 'heading' && blocks[0].level === 2, 'heading');
ok(blocks[1].inline.some(p => p.type === 'bold' && p.text === '加粗'), 'bold');
ok(blocks[1].inline.some(p => p.type === 'italic'), 'italic');
ok(blocks[1].inline.some(p => p.type === 'code'), 'code');
ok(blocks.filter(b => b.type === 'listItem').length === 3, 'lists');
ok(blocks.some(b => b.type === 'quote'), 'quote');
ok(blocks.some(b => b.type === 'hr'), 'hr');
ok(!JSON.stringify(blocks).includes('##'), 'no raw ##');
ok(parseInline('[链接](https://example.com)')[0].type === 'link', 'link');

// secrets split/merge roundtrip, plain has no secrets
const settings = { aiApiKey: 'sk-x', ttsConfigs: [{ id: 'a', token: 't1' }, { id: 'b', token: '' }],
  customSources: [{ id: 's1', headerValue: 'Bearer z' }], fontSize: 19 };
const { plain, secrets } = splitSettingsSecrets(settings);
ok(!JSON.stringify(plain).includes('sk-x') && !JSON.stringify(plain).includes('t1') &&
   !JSON.stringify(plain).includes('Bearer z'), 'plain stripped');
const merged = mergeSettingsSecrets(plain, secrets);
ok(merged.aiApiKey === 'sk-x' && merged.ttsConfigs[0].token === 't1' &&
   merged.customSources[0].headerValue === 'Bearer z', 'merge roundtrip');
ok(hasPlainSecrets(settings) && !hasPlainSecrets(plain), 'hasPlainSecrets');
const sy = splitSyncSecrets({ token: 'a', refreshToken: 'b', email: 'e' });
ok(!sy.plain.token && mergeSyncSecrets(sy.plain, sy.secrets).refreshToken === 'b', 'sync secrets');

// podcast cover
const feed = parsePodcastFeed('<rss><channel><title>播客</title><itunes:image href="https://x.com/c.jpg"/><item><title>ep</title><enclosure url="https://x.com/a.mp3"/></item></channel></rss>');
ok(feed.coverUrl === 'https://x.com/c.jpg' && feed.episodes.length === 1, 'podcast cover');

// app.json config
const app = JSON.parse(fs.readFileSync(__dirname + '/../app.json', 'utf8')).expo;
ok(/^\d+\.\d+\.\d+$/.test(app.version) &&
   app.version === require('../package.json').version, 'version 与 package.json 一致');
ok(!!app.ios.infoPlist.NSMicrophoneUsageDescription, 'mic permission');
ok(app.ios.infoPlist.CFBundleDevelopmentRegion === 'zh-Hans', 'region');
ok(app.ios.infoPlist.UISupportedInterfaceOrientations.length === 1, 'iphone portrait only');
ok(app.ios.infoPlist['UISupportedInterfaceOrientations~ipad'].length === 4, 'ipad 4 orientations');
ok(app.ios.infoPlist.CFBundleName === app.name, 'bundle name');
ok(app.plugins.includes('expo-secure-store'), 'secure-store plugin');
const pkg = JSON.parse(fs.readFileSync(__dirname + '/../package.json', 'utf8'));
ok(pkg.dependencies['expo-secure-store'] && pkg.dependencies['expo-constants'], 'deps');
// no hardcoded version in screens
for (const f of ['MineScreen.js', 'SettingsScreen.js']) {
  const src = fs.readFileSync(__dirname + '/../src/screens/' + f, 'utf8');
  ok(!/v0\.\d+\.\d+/.test(src.replace(/v0\.5 脑洞版/g, '')), f + ' no hardcoded version');
  ok(src.includes('Constants.expoConfig'), f + ' uses Constants');
}
console.log('v052 tests passed:', n);
