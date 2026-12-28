/** v0.5.4：设置分组列表/底部留白/朗读单行选项/AI 空状态选书+通用问答 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const readSrc = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { buildSystemPrompt, buildMessages, GENERAL_ACTIONS } = require('../src/core/ai');

// 无书通用问答系统提示不假装有书
const general = buildSystemPrompt(null, '');
ok(general.includes('通用阅读问题') && !general.includes('正在阅读'), '无书通用提示');
ok(buildSystemPrompt({ title: '小岛经济学' }, '第一章').includes('小岛经济学'), '有书提示带书名');
const msgs = buildMessages({ book: null, chapterTitle: '', contextText: '', history: [], userText: '推荐一本书' });
ok(msgs.length === 2 && msgs[1].content === '推荐一本书', '无书消息无原文上下文');
ok(GENERAL_ACTIONS.length >= 3 && GENERAL_ACTIONS.every(a => a.label && a.prompt), '通用快捷动作');

const settings = readSrc('src/screens/SettingsScreen.js');
ok(!settings.includes('sectionChip') && !settings.includes('sectionMenu'), '去掉胶囊 Tab');
ok(settings.includes('menuGroup') && settings.includes('menuChevron'), '分组列表+右箭头');
for (const label of ['阅读偏好','朗读与音色','AI 服务','书源管理','提醒与通知','实验性功能','数据与备份','隐私说明','关于']) {
  ok(settings.includes(label), '主列表含 ' + label);
}
ok(settings.includes("k === 'sources' ? onOpenSources"), '书源管理直跳书源中心');
ok(!settings.includes("section === 'sources'"), '无书源空壳页');
ok(settings.indexOf('隐私说明') > settings.indexOf('数据与备份'), '隐私/关于在主列表底部');
ok(/paddingBottom: 2[0-9][0-9]/.test(settings), '底部足够留白防 TabBar/迷你条遮挡');
ok(settings.includes('ScrollChips') && settings.includes('horizontal'), '语速/定时单行横滑');
ok(settings.includes('label="迷你播放器"') && !settings.includes('迷你播放器常驻显示'), '迷你播放器文案精简');
ok(settings.includes("section ? '设置' : '我的'"), '子页返回设置主列表');

const ai = readSrc('src/screens/AiScreen.js');
ok(ai.includes('选择一本书') && ai.includes('listBooks') && ai.includes('loadBookContent'), 'AI 空状态选书入口');
ok(ai.includes('通用阅读问答') && ai.includes('GENERAL_ACTIONS'), '无书通用问答');
ok(ai.includes('换一本书') && ai.includes('改为通用问答'), '选书后可换/退回通用');

const app = JSON.parse(readSrc('app.json')).expo;
ok(app.version === '0.5.4', 'version 0.5.4');

const brain = readSrc('src/screens/BrainScreen.js');
ok(!brain.includes('家人音色克隆') && !brain.includes('本版不做'), '删家人音色克隆评估文案');
ok(brain.includes('>脑洞版<') && !brain.includes('脑洞版 v0.5'), '脑洞版标题去写死版本');
ok(brain.includes('模块开关') && brain.includes('visibleFeatures.map'), '六模块页内直接开关');
ok(ai.includes('messages.length > 0') && ai.includes('清空对话'), '无对话隐藏清空');
ok(ai.includes('brainCard') && ai.includes("flexBasis: quickActions.length <= 4 ? '48%' : '31.5%'"), 'AI 网格整齐列+脑洞独立卡');
ok(ai.includes('onVoiceCompanion(book)'), '语音陪读带当前书跳转');
const appSrc = readSrc('App.js');
ok(appSrc.includes('pickedBook') && appSrc.includes('setTimeout'), '语音陪读等 Modal 收起再开播放页');
console.log('v054 ok -', n, 'assertions');
