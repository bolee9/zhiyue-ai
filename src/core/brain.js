'use strict';
/**
 * 知阅 AI v0.5 脑洞版纯逻辑（可 node 单测）：
 * 人物抽取/关系图谱/辩论的 AI 返回 JSON 容错解析、提示词构建、场景关键词分类、
 * 氛围音效 PCM WAV 合成（纯 JS，无音频资源）、图谱布局与 SVG、年度阅读报告聚合。
 * AI 调用本身走用户自填 OpenAI 兼容配置（core/ai.js 的 askAi），未配置由界面明确提示，
 * 本模块不生成任何假数据冒充 AI 结果；场景氛围是本地规则+合成音效，非 AI 生成图。
 */
const { summarize, formatDuration } = require('./stats');

/** v0.5 可选模块清单：全部默认关，用户在 BrainScreen 内逐个开启 */
const BRAIN_FEATURES = [
  { key: 'featBrainChat', label: '和书中人物聊天', hint: 'AI 从原文抽取人物，基于原著对话并标注章节依据', needsBook: true, needsAi: true },
  { key: 'featBrainScene', label: '场景氛围', hint: '本地规则识别本章场景，渐变背景+合成氛围音效（非 AI 生成图）', needsBook: true, needsAi: false },
  { key: 'featBrainGraph', label: '人物关系图谱', hint: 'AI 抽取人物与关系，本地渲染，可导出 SVG 分享', needsBook: true, needsAi: true },
  { key: 'featBrainRewrite', label: '结局改写分支', hint: '输入改写方向，AI 生成分支剧情并本地保存', needsBook: true, needsAi: true },
  { key: 'featBrainDebate', label: '辩论模式', hint: '输入论题或用本章观点，AI 正反双方轮流对辩', needsBook: false, needsAi: true },
  { key: 'featBrainReport', label: '年度阅读报告', hint: '本地统计聚合，无需打开书、无需 AI', needsBook: false, needsAi: false },
];

const BRAIN_KEYS = {
  chats: 'zhiyue.brainChats.v1',       // { [bookId + '::' + 人物名]: [{role, content, at}] }
  rewrites: 'zhiyue.brainRewrites.v1', // [{id, bookId, bookTitle, direction, text, at}]
};
function brainChatKey(bookId, characterName) {
  return String(bookId || '') + '::' + String(characterName || '').trim();
}

/** 家人音色克隆：本版不做，页面内如实说明评估结论 */
const VOICE_CLONE_NOTE =
  '家人音色克隆本版不做。评估结论：克隆他人（含家人）声音涉及声音权与肖像/人格权益，' +
  '须取得本人明确授权并留存授权记录，平台侧通常还要实名与用途审核；主流云端克隆服务按次/按音色收费，' +
  '且合成语音需加 AI 生成标识以防冒充。个人自用也绕不开授权与标识要求，成本与合规风险明显高于收益，' +
  '故先不实现；如日后要做，只做「本人授权录制+明确标识」的合规路径，费用先列清单经你批准。';

/* ---------------- AI 返回 JSON 容错解析 ---------------- */
/**
 * 从 AI 返回文本中提取 JSON（对象或数组）：容忍 ```json 代码围栏、前后说明文字、
 * 尾随逗号、中文弯引号。解析失败抛错，绝不返回编造数据。
 */
function extractJson(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/```(?:json)?/gi, '').trim();
  const objAt = s.indexOf('{');
  const arrAt = s.indexOf('[');
  let start = -1, close = '';
  if (objAt >= 0 && (arrAt < 0 || objAt < arrAt)) { start = objAt; close = '}'; }
  else if (arrAt >= 0) { start = arrAt; close = ']'; }
  if (start < 0) throw new Error('AI 返回格式异常：未找到 JSON 内容');
  const end = s.lastIndexOf(close);
  if (end <= start) throw new Error('AI 返回格式异常：JSON 不完整');
  const body = s.slice(start, end + 1);
  try { return JSON.parse(body); } catch (e) { /* 进入容错修复 */ }
  const repaired = body
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(repaired); }
  catch (e) { throw new Error('AI 返回 JSON 解析失败：' + e.message); }
}

function cleanStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

/** 人物列表解析：数组 / {characters:[...]} / {人物:[...]}，元素为字符串或 {name,desc,chapter} */
function parseCharacters(raw) {
  const data = extractJson(raw);
  const arr = Array.isArray(data) ? data
    : (data.characters || data.人物 || data.people || data.list);
  if (!Array.isArray(arr)) throw new Error('AI 未返回人物列表');
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const name = cleanStr(typeof item === 'string' ? item
      : (item && (item.name || item.姓名 || item.人物)), 30);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      desc: cleanStr(item && (item.desc || item.description || item.intro || item.简介 || item.role || item.身份), 120),
      chapter: cleanStr(item && (item.chapter || item.章节 || item.出处), 60),
    });
    if (out.length >= 12) break;
  }
  if (!out.length) throw new Error('AI 未抽取到有效人物（本章可能没有人物情节）');
  return out;
}

/** 关系图谱解析：{nodes,edges}（容忍中文键名/字符串节点/source-target 写法），边引用未知节点自动补齐 */
function parseRelationGraph(raw) {
  const data = extractJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('AI 未返回关系图谱对象');
  }
  const rawNodes = data.nodes || data.人物 || data.characters || [];
  const rawEdges = data.edges || data.relations || data.关系 || data.links || [];
  const nodes = [];
  const seen = new Set();
  const addNode = (name, desc) => {
    const n = cleanStr(name, 30);
    if (!n || seen.has(n) || nodes.length >= 16) return;
    seen.add(n);
    nodes.push({ name: n, desc: cleanStr(desc, 80) });
  };
  for (const item of Array.isArray(rawNodes) ? rawNodes : []) {
    if (typeof item === 'string') addNode(item);
    else if (item) addNode(item.name || item.姓名 || item.id, item.desc || item.简介 || item.role);
  }
  const edges = [];
  const edgeSeen = new Set();
  for (const e of Array.isArray(rawEdges) ? rawEdges : []) {
    if (!e) continue;
    const from = cleanStr(e.from || e.source || e.源 || e.人物1, 30);
    const to = cleanStr(e.to || e.target || e.目标 || e.人物2, 30);
    if (!from || !to || from === to) continue;
    addNode(from); addNode(to);
    if (!seen.has(from) || !seen.has(to)) continue; // 超出节点上限的边丢弃
    const label = cleanStr(e.label || e.relation || e.关系 || e.type, 40) || '相关';
    const k = from + '|' + to + '|' + label;
    if (edgeSeen.has(k)) continue;
    edgeSeen.add(k);
    edges.push({ from, to, label });
  }
  if (nodes.length < 2) throw new Error('AI 未抽取到足够人物关系（至少需要 2 个人物）');
  return { nodes, edges };
}

/** 辩论解析：{topic,turns:[{side,text}]} / 数组 / 纯文本「正方：…反方：…」逐行兜底 */
function parseDebate(raw) {
  let topic = '';
  let turns = [];
  try {
    const data = extractJson(raw);
    const arr = Array.isArray(data) ? data : (data.turns || data.发言 || data.debate || []);
    topic = cleanStr(!Array.isArray(data) && (data.topic || data.论题), 120);
    turns = (Array.isArray(arr) ? arr : []).map(t => {
      if (!t) return null;
      const sideRaw = cleanStr(t.side || t.立场 || t.role, 10);
      const side = /反|con|against|乙方/i.test(sideRaw) ? 'con' : 'pro';
      const text = cleanStr(t.text || t.content || t.发言内容, 2000);
      return text ? { side, text } : null;
    }).filter(Boolean);
  } catch (e) { /* 落到逐行兜底 */ }
  if (!turns.length) {
    for (const line of String(raw || '').split('\n')) {
      const m = /^\s*(正方|反方|甲方|乙方)\s*[：:]\s*(.+)$/.exec(line);
      if (m) turns.push({ side: (m[1] === '反方' || m[1] === '乙方') ? 'con' : 'pro', text: m[2].trim() });
    }
  }
  if (!turns.length) throw new Error('AI 未生成有效辩论内容');
  return { topic, turns: turns.slice(0, 12) };
}

/* ---------------- 提示词构建 ---------------- */
function charactersPrompt(bookTitle, chapterTitle, text, scope) {
  return '请从《' + bookTitle + '》' + (scope === 'book' ? '全书节选' : '章节「' + chapterTitle + '」原文') +
    '中抽取出现的主要人物。只输出 JSON 数组，格式：' +
    '[{"name":"人物名","desc":"一句话身份/性格（依据原文）","chapter":"主要出场章节"}]，' +
    '最多 12 人；原文没有的人物不要编造；若没有人物情节输出 []。不要输出其他文字。\n\n原文：\n' + text;
}

function characterChatSystem(book, character, chapterTitle) {
  return '你扮演《' + ((book && book.title) || '本书') + '》中的人物「' + character.name + '」' +
    (character.desc ? '（' + character.desc + '）' : '') +
    '，与读者对话。规则：1) 回答必须基于原著设定与情节，用第一人称、符合人物性格与时代语境；' +
    '2) 涉及具体情节时在句末用括号标注章节依据，如（依据：「' + (chapterTitle || '相关章节') + '」）；' +
    '3) 原著没有写到的事要明确说「原著未提及」，不要编造原著不存在的情节、关系或台词；' +
    '4) 这是 AI 基于原著的扮演，不是原著原文。用简体中文回答，简洁自然。';
}

function buildCharacterMessages({ book, character, chapterTitle, contextText, history, userText }) {
  const messages = [{ role: 'system', content: characterChatSystem(book, character, chapterTitle) }];
  if (contextText) {
    messages.push({ role: 'system', content: '以下是原著相关原文（节选），回答以此为据：\n' + contextText });
  }
  for (const m of (history || []).slice(-10)) {
    if (m && (m.role === 'user' || m.role === 'assistant')) {
      messages.push({ role: m.role, content: m.content });
    }
  }
  messages.push({ role: 'user', content: userText });
  return messages;
}

function relationGraphPrompt(bookTitle, chapterTitle, text, scope) {
  return '请从《' + bookTitle + '》' + (scope === 'book' ? '全书节选' : '章节「' + chapterTitle + '」原文') +
    '中抽取人物关系图谱。只输出 JSON 对象，格式：' +
    '{"nodes":[{"name":"人物名","desc":"一句话身份"}],"edges":[{"from":"人物A","to":"人物B","label":"关系（如师徒/夫妻/敌对）"}]}。' +
    '最多 16 个人物，只写原文有依据的关系，不要编造。不要输出其他文字。\n\n原文：\n' + text;
}

function rewritePrompt(bookTitle, chapterTitle, direction, text) {
  return '请为《' + bookTitle + '》写一段「结局改写分支」剧情。改写方向：' + direction + '。' +
    '要求：承接原著人物性格与世界观，写 600～1000 字，有完整起承转合；' +
    '这是改写创作、不是原著结局，开头不要加说明，直接输出正文，结尾另起一行用一句话点明与原著走向的差异。' +
    '\n\n参考原文（当前章「' + chapterTitle + '」节选）：\n' + text;
}

function debatePrompt(topic, bookTitle, chapterTitle, text) {
  const head = topic
    ? '论题：「' + topic + '」' + (bookTitle ? '（结合《' + bookTitle + '》' +
        (chapterTitle ? '章节「' + chapterTitle + '」' : '') + '的观点与原文）' : '')
    : '请先从《' + bookTitle + '》章节「' + chapterTitle + '」原文中提炼一个值得辩论的论题，再围绕它辩论';
  return head + '。请生成正反双方轮流对辩，共 3 轮（正方先发言，每方 3 次，' +
    '每次 80～150 字，要有论据并回应对方上一轮观点）。只输出 JSON 对象，格式：' +
    '{"topic":"论题","turns":[{"side":"pro","text":"正方发言"},{"side":"con","text":"反方发言"}]}。' +
    '不要输出其他文字。' + (text ? '\n\n原文：\n' + text : '');
}

/* ---------------- 场景氛围：本地规则分类 ---------------- */
/** keywords 为 [词, 权重]；colors 为渐变三段色（多层色块渲染）；sound 为合成音效种类 */
const SCENES = [
  { key: 'rain', label: '雨夜', sound: 'rain', colors: ['#1C2733', '#2E4256', '#4A6076'],
    keywords: [['雨夜', 5], ['暴雨', 4], ['雷雨', 4], ['雨', 3], ['淋湿', 3], ['屋檐', 2], ['伞', 2], ['积水', 2], ['雷声', 2], ['闪电', 2], ['夜', 1]] },
  { key: 'jianghu', label: '江湖', sound: 'wind', colors: ['#2A2118', '#4A3A26', '#7A5F3A'],
    keywords: [['江湖', 4], ['武林', 4], ['侠客', 3], ['门派', 3], ['轻功', 3], ['镖', 3], ['武功', 3], ['内力', 3], ['刀光', 3], ['剑', 2], ['客栈', 2], ['恩怨', 2]] },
  { key: 'city', label: '都市', sound: 'city', colors: ['#232733', '#3A4057', '#5C6480'],
    keywords: [['都市', 4], ['写字楼', 3], ['地铁', 3], ['霓虹', 3], ['办公室', 3], ['车流', 3], ['城市', 3], ['高楼', 2], ['街道', 2], ['咖啡', 2], ['公司', 1]] },
  { key: 'battle', label: '战场', sound: 'battle', colors: ['#2B1D1A', '#4F2E24', '#7A4A34'],
    keywords: [['战场', 5], ['炮火', 4], ['硝烟', 4], ['厮杀', 4], ['战争', 4], ['士兵', 3], ['冲锋', 3], ['军队', 3], ['枪声', 3], ['阵地', 3], ['敌军', 3], ['将军', 2]] },
  { key: 'sea', label: '海边', sound: 'sea', colors: ['#16303E', '#21506B', '#3E7FA3'],
    keywords: [['海浪', 4], ['海边', 4], ['沙滩', 3], ['潮汐', 3], ['渔船', 3], ['灯塔', 3], ['海风', 3], ['浪花', 2]] },
  { key: 'nature', label: '自然', sound: 'nature', colors: ['#1E3226', '#2F5240', '#54806A'],
    keywords: [['山林', 3], ['森林', 3], ['草原', 3], ['湖畔', 3], ['田野', 3], ['鸟鸣', 3], ['溪流', 3], ['山风', 3], ['原野', 3], ['河流', 2], ['星空', 2], ['花开', 2], ['月光', 1]] },
  { key: 'study', label: '书房', sound: 'study', colors: ['#33291C', '#54432C', '#8A6D45'],
    keywords: [['书房', 5], ['研墨', 4], ['书桌', 3], ['藏书', 3], ['笔墨', 3], ['案头', 3], ['书卷', 3], ['宣纸', 3], ['烛光', 2], ['窗棂', 2], ['读书', 2]] },
];
const DEFAULT_SCENE = { key: 'calm', label: '静谧', sound: 'fire', colors: ['#2E2A24', '#4A4234', '#7A6C52'], keywords: [] };

function countOccurrences(text, word) {
  let n = 0, i = 0;
  while ((i = text.indexOf(word, i)) >= 0) { n++; i += word.length; }
  return n;
}

/** 按当前章文本关键词加权计分分类场景；无命中回退「静谧」。返回含各场景得分供界面如实展示 */
function classifyScene(text) {
  const t = String(text || '');
  const scores = {};
  let best = null;
  for (const scene of SCENES) {
    let score = 0;
    for (const [word, weight] of scene.keywords) {
      score += countOccurrences(t, word) * weight;
    }
    scores[scene.key] = score;
    if (score > 0 && (!best || score > best.score)) best = { scene, score };
  }
  const chosen = best ? best.scene : DEFAULT_SCENE;
  return {
    key: chosen.key, label: chosen.label, sound: chosen.sound,
    colors: chosen.colors.slice(), score: best ? best.score : 0, scores,
  };
}

/* ---------------- 氛围音效：纯 JS 合成 PCM WAV ---------------- */
/** 确定性伪随机（mulberry32），同种子同音频，便于单测与缓存复用 */
function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AMBIENCE_KINDS = ['rain', 'wind', 'fire', 'city', 'battle', 'nature', 'sea', 'study'];

/**
 * 合成氛围音效 WAV（16-bit PCM 单声道）：雨声=低通滤波噪声、风声=慢调制低通噪声、
 * 篝火=低噪声底+随机噼啪、海浪=慢涨落滤波噪声、都市=低频嗡鸣+轻噪声、
 * 战场=低频鼓点+噪声、自然=风声底+鸟鸣滑音、书房=极轻粉噪。近似合成，如实标注。
 */
function generateAmbienceWav(kind, seconds, sampleRate, seed) {
  const sr = sampleRate || 22050;
  const dur = Math.min(30, Math.max(1, seconds || 12));
  const total = Math.floor(sr * dur);
  const rand = mulberry32(seed == null ? 20261228 : seed);
  const samples = new Float32Array(total);
  let lp = 0, lp2 = 0, crackle = 0, crackleDecay = 0;
  const fade = Math.floor(sr * 0.05);
  for (let i = 0; i < total; i++) {
    const t = i / sr;
    const white = rand() * 2 - 1;
    let v = 0;
    switch (kind) {
      case 'rain':
        lp += 0.35 * (white - lp);
        v = lp * 0.85 + white * 0.12;
        break;
      case 'wind':
        lp += 0.04 * (white - lp);
        v = lp * (1.6 + 1.1 * Math.sin(2 * Math.PI * 0.07 * t) *
          Math.sin(2 * Math.PI * 0.013 * t + 1.3));
        break;
      case 'sea':
        lp += 0.08 * (white - lp);
        v = lp * (1.5 + 1.3 * Math.sin(2 * Math.PI * 0.09 * t - Math.PI / 2));
        break;
      case 'fire':
        lp += 0.05 * (white - lp);
        if (rand() < 0.0006) { crackle = (rand() * 2 - 1) * 0.9; crackleDecay = 0.90 + rand() * 0.08; }
        crackle *= crackleDecay;
        v = lp * 0.7 + crackle;
        break;
      case 'city':
        lp += 0.12 * (white - lp);
        v = lp * 0.35 + Math.sin(2 * Math.PI * 100 * t) * 0.05 +
          Math.sin(2 * Math.PI * 50 * t) * 0.06;
        break;
      case 'battle': {
        lp += 0.06 * (white - lp);
        const beat = t % 1.6;
        const thump = beat < 0.35
          ? Math.sin(2 * Math.PI * 55 * beat) * Math.exp(-beat * 9) * 0.8 : 0;
        v = lp * 0.8 + thump;
        break;
      }
      case 'nature': {
        lp += 0.04 * (white - lp);
        v = lp * 0.9;
        const chirpCycle = t % 2.7;
        if (chirpCycle > 0.4 && chirpCycle < 0.62) {
          const ct = chirpCycle - 0.4;
          const freq = 2800 + 1400 * Math.sin(2 * Math.PI * 3 * ct);
          v += Math.sin(2 * Math.PI * freq * ct) * 0.08 * Math.sin(Math.PI * ct / 0.22);
        }
        break;
      }
      case 'study':
      default:
        lp += 0.10 * (white - lp);
        lp2 += 0.02 * (lp - lp2);
        v = lp2 * 1.4;
        break;
    }
    // 首尾淡入淡出，循环播放不爆音
    let gain = 0.7;
    if (i < fade) gain *= i / fade;
    else if (i >= total - fade) gain *= (total - i) / fade;
    samples[i] = Math.max(-1, Math.min(1, v * gain));
  }
  const bytes = new Uint8Array(44 + total * 2);
  const view = new DataView(bytes.buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + total * 2, true);
  writeStr(8, 'WAVE'); writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);          // fmt 块大小
  view.setUint16(20, 1, true);           // PCM
  view.setUint16(22, 1, true);           // 单声道
  view.setUint32(24, sr, true);          // 采样率
  view.setUint32(28, sr * 2, true);      // 字节率
  view.setUint16(32, 2, true);           // 块对齐
  view.setUint16(34, 16, true);          // 位深
  writeStr(36, 'data'); view.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i++) {
    view.setInt16(44 + i * 2, Math.round(samples[i] * 32767), true);
  }
  return bytes;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Uint8Array -> base64（纯 JS，供 FileSystem 以 Base64 编码写 WAV；不依赖 Buffer/btoa） */
function bytesToBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b || 0) >> 4)];
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c || 0) >> 6)];
    out += c === undefined ? '=' : B64[c & 63];
  }
  return out;
}

/* ---------------- 关系图谱布局与 SVG ---------------- */
/** 确定性布局：关系最多的人物居中，其余环绕圆周。返回 [{name,desc,x,y,degree}] */
function layoutGraph(nodes, edges, width, height) {
  const w = width || 340, h = height || 320;
  const degree = {};
  for (const n of nodes) degree[n.name] = 0;
  for (const e of edges || []) {
    if (degree[e.from] != null) degree[e.from]++;
    if (degree[e.to] != null) degree[e.to]++;
  }
  const sorted = nodes.slice().sort((a, b) => degree[b.name] - degree[a.name]);
  const cx = w / 2, cy = h / 2;
  if (sorted.length <= 2) {
    return sorted.map((n, i) => ({
      name: n.name, desc: n.desc || '', degree: degree[n.name],
      x: sorted.length === 1 ? cx : w * (i === 0 ? 0.3 : 0.7), y: cy,
    }));
  }
  const radius = Math.max(40, Math.min(w, h) / 2 - 48);
  const rest = sorted.slice(1);
  const placed = [{ name: sorted[0].name, desc: sorted[0].desc || '', degree: degree[sorted[0].name], x: cx, y: cy }];
  rest.forEach((n, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / rest.length;
    placed.push({
      name: n.name, desc: n.desc || '', degree: degree[n.name],
      x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle),
    });
  });
  // 恢复原始节点顺序输出，坐标不变
  const byName = {};
  placed.forEach(p => { byName[p.name] = p; });
  return nodes.map(n => byName[n.name]);
}

/** 两点连线几何（RN 旋转 View 渲染用）：中点、长度、角度 */
function edgeGeometry(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return {
    midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2,
    length: Math.sqrt(dx * dx + dy * dy),
    angleDeg: Math.atan2(dy, dx) * 180 / Math.PI,
  };
}

function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 关系图谱 -> SVG 字符串（可分享/保存，与 App 内布局一致） */
function relationGraphSvg(graph, title) {
  const width = 900, height = 720;
  const placed = layoutGraph(graph.nodes, graph.edges, width, height - 80);
  const byName = {};
  placed.forEach(p => { byName[p.name] = p; });
  const edgeEls = (graph.edges || []).map(e => {
    const a = byName[e.from], b = byName[e.to];
    if (!a || !b) return '';
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 + 40;
    return `<line x1="${a.x}" y1="${a.y + 40}" x2="${b.x}" y2="${b.y + 40}" stroke="#C9BFA5" stroke-width="2"/>` +
      `<text x="${mx}" y="${my - 6}" font-size="17" fill="#8A6D3B" text-anchor="middle" ` +
      `font-family="PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(e.label)}</text>`;
  }).join('\n');
  const nodeEls = placed.map(p =>
    `<circle cx="${p.x}" cy="${p.y + 40}" r="${26 + Math.min(14, p.degree * 3)}" fill="#1A3C34"/>` +
    `<text x="${p.x}" y="${p.y + 40 + 58}" font-size="20" font-weight="bold" fill="#2B2620" text-anchor="middle" ` +
    `font-family="PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(p.name)}</text>` +
    (p.desc ? `<text x="${p.x}" y="${p.y + 40 + 82}" font-size="15" fill="#8A8378" text-anchor="middle" ` +
      `font-family="PingFang SC, sans-serif">${escapeXml(p.desc.slice(0, 16))}</text>` : '')
  ).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#F7F3EA"/>` +
    `<text x="450" y="44" font-size="26" font-weight="bold" fill="#1A3C34" text-anchor="middle" ` +
    `font-family="PingFang SC, Microsoft YaHei, sans-serif">${escapeXml(title || '人物关系图谱')}</text>` +
    edgeEls + nodeEls +
    `<text x="450" y="${height - 18}" font-size="15" fill="#A39B8A" text-anchor="middle" ` +
    `font-family="PingFang SC, sans-serif">知阅 AI · AI 抽取自原著，仅供参考</text></svg>`;
}

/* ---------------- 结局改写本地列表 ---------------- */
function addRewrite(list, entry) {
  const item = {
    id: entry.id || ('rewrite_' + (entry.at || Date.now()).toString(36)),
    bookId: entry.bookId || '', bookTitle: entry.bookTitle || '',
    direction: cleanStr(entry.direction, 200), text: String(entry.text || ''),
    at: entry.at || Date.now(),
  };
  return [item, ...(list || [])].slice(0, 50);
}
function removeRewrite(list, id) {
  return (list || []).filter(r => r.id !== id);
}

/* ---------------- 年度阅读报告 ---------------- */
/**
 * 聚合本地 stats（{days:{'YYYY-MM-DD':秒}}）+ 书架元数据，生成年度报告。
 * 全部来自本地真实记录，无数据就是 0，不编造。
 */
function annualReport(stats, books, year, now) {
  const y = year || new Date(now || Date.now()).getFullYear();
  const days = (stats && stats.days) || {};
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, seconds: 0, days: 0 }));
  let totalSeconds = 0, activeDays = 0;
  let bestDay = null;
  const activeKeys = [];
  for (const key of Object.keys(days)) {
    if (!key.startsWith(y + '-')) continue;
    const sec = Math.max(0, days[key] || 0);
    if (!sec) continue;
    const month = parseInt(key.slice(5, 7), 10);
    if (month >= 1 && month <= 12) { months[month - 1].seconds += sec; months[month - 1].days++; }
    totalSeconds += sec;
    activeDays++;
    activeKeys.push(key);
    if (!bestDay || sec > bestDay.seconds) bestDay = { key, seconds: sec };
  }
  // 年内最长连续阅读天数
  activeKeys.sort();
  let longestStreak = 0, run = 0, prev = null;
  for (const key of activeKeys) {
    const cur = new Date(key + 'T00:00:00').getTime();
    run = (prev != null && cur - prev === 86400000) ? run + 1 : 1;
    if (run > longestStreak) longestStreak = run;
    prev = cur;
  }
  const nowDate = new Date(now || Date.now());
  const currentStreak = y === nowDate.getFullYear() ? summarize(stats, nowDate).streak : null;
  const bestMonth = months.reduce((best, m) =>
    (m.seconds > (best ? best.seconds : 0) ? m : best), null);
  const list = books || [];
  return {
    year: y, totalSeconds, activeDays, longestStreak, currentStreak,
    months, bestMonth: bestMonth && bestMonth.seconds > 0 ? bestMonth : null,
    bestDay, avgPerActiveDay: activeDays ? Math.round(totalSeconds / activeDays) : 0,
    bookCount: list.length,
    finishedCount: list.filter(b => b && b.finished).length,
    addedThisYear: list.filter(b => b && b.addedAt &&
      new Date(b.addedAt).getFullYear() === y).length,
    notesCount: list.reduce((sum, b) => sum + ((b && b.notes) ? b.notes.length : 0), 0),
  };
}

function annualReportText(report) {
  const r = report;
  const lines = [
    '【知阅 AI · ' + r.year + ' 年度阅读报告】',
    '总阅读时长：' + formatDuration(r.totalSeconds),
    '阅读天数：' + r.activeDays + ' 天，平均每天（阅读日）' + formatDuration(r.avgPerActiveDay),
    '最长连续阅读：' + r.longestStreak + ' 天' +
      (r.currentStreak != null ? '，当前连续 ' + r.currentStreak + ' 天' : ''),
  ];
  if (r.bestMonth) lines.push('读得最多的月份：' + r.bestMonth.month + ' 月（' + formatDuration(r.bestMonth.seconds) + '）');
  if (r.bestDay) lines.push('读得最多的一天：' + r.bestDay.key + '（' + formatDuration(r.bestDay.seconds) + '）');
  lines.push('书架藏书：' + r.bookCount + ' 本，今年新增 ' + r.addedThisYear +
    ' 本，已读完 ' + r.finishedCount + ' 本，笔记/划线 ' + r.notesCount + ' 条');
  const monthLine = r.months.map(m => m.month + '月 ' + Math.round(m.seconds / 60) + '分').join(' · ');
  lines.push('月度分布：' + monthLine);
  return lines.join('\n');
}

module.exports = {
  BRAIN_FEATURES, BRAIN_KEYS, brainChatKey, VOICE_CLONE_NOTE,
  extractJson, parseCharacters, parseRelationGraph, parseDebate,
  charactersPrompt, characterChatSystem, buildCharacterMessages,
  relationGraphPrompt, rewritePrompt, debatePrompt,
  SCENES, DEFAULT_SCENE, classifyScene,
  AMBIENCE_KINDS, generateAmbienceWav, bytesToBase64,
  layoutGraph, edgeGeometry, relationGraphSvg,
  addRewrite, removeRewrite, annualReport, annualReportText,
};
