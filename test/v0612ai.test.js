'use strict';
/** v0.6.12 AI 助手组：用量提醒剔除 / 输入栏改版 / 顶部压缩 / 底部卡片统一收起
 * 静态断言（无 RN 运行时）：锁文案与结构，防用量行与旧功能条回潮。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

let n = 0;
const ok = (v, msg) => { assert.ok(v, msg); n++; };
const has = (src, frag, msg) => ok(src.includes(frag), msg + ' 缺: ' + frag);
const hasNot = (src, frag, msg) => ok(!src.includes(frag), msg + ' 不应含: ' + frag);

const ai = read('src/screens/AiScreen.js');
const pod = read('src/screens/PodcastGenScreen.js');
const player = read('src/screens/PlayerScreen.js');

/* 7 用量/费用提示全清，付费确认最小化且无用量数字 */
for (const [name, src] of [['AiScreen', ai], ['PodcastGen', pod], ['Player', player]]) {
  hasNot(src, '计费', name + ' 无计费文案');
  hasNot(src, '费用', name + ' 无费用文案');
  hasNot(src, 'usageLine', name + ' 无用量行');
  hasNot(src, 'formatMonthLine', name + ' 无月累计行');
  hasNot(src, 'formatUsageLine', name + ' 无用量文案');
}
hasNot(ai, 'recordUsage', 'AiScreen 不再记用量账本');
hasNot(ai, 'askStreamWithUsage', 'AiScreen 不走带用量请求');
hasNot(ai, 'askWithUsage', '小测不走带用量请求');
has(ai, '将调用你在设置里配置的 AI 服务。确认后不再重复提示。', 'AI 首次确认最小化保留');
hasNot(pod, 'est.hint', '播客无费用估算行');
hasNot(pod, 'costHint', '播客无费用提示样式/行');
hasNot(pod, 'sampleCostHint', '样片确认无费用文案');
has(pod, "item.key !== 'cost'", '摘要条剔除预估费用项');
for (const t of ['生成剧本？', '合成播客？', '连续剧整季？', '主播试听？', '合成30秒样片？']) {
  has(pod, "confirmPaid('" + t + "'", '付费生成确认保留: ' + t);
}

/* 8 输入栏：单圆角框 / 麦克风左点按切换+长按说话 / 圆形发送空禁用 / 增高4行 / + 收纳 */
has(ai, 'styles.inputBox', '单圆角输入框');
has(ai, "name={voiceMode ? 'keypad-outline' : 'mic-outline'}", '麦克风/键盘图标切换');
has(ai, 'onPress={() => setVoiceMode(v => !v)}', '点按切换语音/键盘');
has(ai, 'onLongPress={startRecording}', '长按麦克风说话（复用录音逻辑）');
has(ai, 'onPressIn={startRecording} onPressOut={stopRecording}', '语音模式按住说话');
has(ai, "name=\"arrow-up\"", '圆形发送箭头');
has(ai, 'disabled={!input.trim() || busy}', '发送空禁用');
has(ai, 'maxHeight: 98', '输入自动增高上限 4 行');
has(ai, 'const [plusOpen, setPlusOpen] = useState(false)', '功能格默认收起');
has(ai, 'accessibilityLabel="AI 功能与模板"', '左侧 + 入口');
has(ai, 'KeyboardAvoidingView', '键盘避让保留');
hasNot(ai, '按住说话</Text>\n        </TouchableOpacity>\n        <TextInput', '旧三段式输入栏已删');

/* 9 顶部压缩：标题+书名一行 / 范围+模型胶囊 / 搜索图标 / 功能条并入 + */
has(ai, 'fontSize: 17', '标题小字');
hasNot(ai, 'fontSize: 30', '旧大标题已删');
has(ai, "name=\"search-outline\"", '搜索历史变图标');
hasNot(ai, '搜索历史</Text>', '搜索历史文字按钮已删');
hasNot(ai, '<Accordion', 'AI 功能条已删并入 +');
has(ai, 'styles.listFlex', '对话区占满');

/* 10 AI 底部卡片统一收起：横线 / 下拉 / 点空白 */
has(ai, 'function AiBottomSheet', '统一底部卡片组件');
has(ai, 'styles.sheetHandle', '收起横线');
has(ai, 'styles.sheetBackdrop', '点空白遮罩收起');
has(ai, 'g.dy > 70', '下拉收起阈值');
for (const t of ['切换模型', '阅读小测', '错题本', '选择一本书']) {
  has(ai, 'title="' + t + '"', '底部卡片: ' + t);
}
has(ai, "title={tplEditor.id ? '编辑模板' : '新建模板'}", '模板编辑底部卡片');
hasNot(ai, 'pickerOverlay', '旧全屏 overlay 已删');

/* 入口可达不回退：功能/模板/错题本/脑洞在 + 面板，追问/出处/范围/模型保留 */
for (const frag of ['quickActions.map', 'allTemplates.map', '错题本 · 间隔复习',
  '脑洞版', '继续追问', '原文出处', 'CONTEXT_SCOPES.map', 'setModelSheetOpen(true)',
  'jumpToCitation', 'runTemplate', 'startQuiz']) {
  has(ai, frag, '入口保留: ' + frag);
}

console.log('v0612ai.test.js 全部通过（' + n + ' 项断言）');
