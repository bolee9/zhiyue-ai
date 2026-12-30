'use strict';
/**
 * 知阅 AI — AI 助手纯逻辑 + 请求层（可 node 测试纯逻辑部分）
 * 用户自填 OpenAI 兼容接口：POST {aiBaseUrl}/chat/completions
 * API Key 只存本地 AsyncStorage，不硬编码。未配置时明确提示，绝不返回假回答。
 */

function isAiConfigured(settings) {
  return !!(settings && String(settings.aiBaseUrl || '').trim() &&
    String(settings.aiModel || '').trim());
}

function chatCompletionsUrl(baseUrl) {
  const b = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

/** 截取章节上下文：当前章文本，超长时取当前段落前后窗口，保证回答结合书内内容 */
function chapterContext(content, chapter, paragraph, maxChars) {
  const limit = maxChars || 6000;
  if (!content || !content.chapters || !content.chapters[chapter]) return '';
  const ch = content.chapters[chapter];
  const full = ch.paragraphs.filter(p => !String(p).startsWith('\u0001IMG:')).join('\n');
  if (full.length <= limit) return full;
  // 以当前段落为中心取窗口
  let pos = 0;
  for (let i = 0; i < Math.min(paragraph || 0, ch.paragraphs.length); i++) {
    pos += ch.paragraphs[i].length + 1;
  }
  const start = Math.max(0, Math.min(pos - Math.floor(limit / 3), full.length - limit));
  return (start > 0 ? '……（前文省略）\n' : '') + full.slice(start, start + limit) +
    (start + limit < full.length ? '\n……（后文省略）' : '');
}

function buildSystemPrompt(book, chapterTitle) {
  if (!book) {
    // 无书通用阅读问答：不绑定书籍，不假装读过某本书
    return '你是「知阅 AI」阅读助手。用户当前没有打开具体的书，请回答通用阅读问题' +
      '（选书推荐、阅读方法、概念解释、读书笔记、阅读计划等）。' +
      '不要假装已经读过用户书架里的书；涉及具体书籍内容时说明这是基于公开常识。' +
      '用简体中文回答，条理清晰。';
  }
  return '你是「知阅 AI」阅读助手。用户正在阅读《' + (book?.title || '未命名') + '》' +
    (book?.author ? '（作者：' + book.author + '）' : '') +
    (chapterTitle ? '，当前章节：「' + chapterTitle + '」' : '') +
    '。回答必须结合用户提供的书籍原文内容；原文没有提到的内容要明确说明，不要编造书中不存在的情节或观点。用简体中文回答，条理清晰。';
}

/** 阅读页 AI 面板动作（自动关联当前书/章/上下文） */
const READER_ACTIONS = [
  { key: 'chapter-summary', label: '章节总结', prompt: '请总结本章的主要内容，列出关键信息与逻辑脉络。' },
  { key: 'vocab', label: '解释词汇', prompt: '请解释本章中较难理解的词汇与概念，逐个给出通俗解释并结合原文语境。' },
  { key: 'viewpoint', label: '分析观点', prompt: '请分析本章作者的核心观点、论证方式与可能的前提假设。' },
  { key: 'example', label: '联系实际举例', prompt: '请把本章观点联系实际生活/工作举例说明，给出可操作的应用建议。' },
  { key: 'qa', label: '问答', prompt: '请基于本章内容出 3 个思考问题，并逐个给出参考解答。' },
  { key: 'note', label: '生成笔记', prompt: '请把本章整理成结构化读书笔记：核心观点、关键论据、金句摘录、行动启发。' },
];

/** 书籍详情 AI 辅助动作（跨章节） */
const BOOK_ACTIONS = [
  { key: 'guide', label: '全书导读', prompt: '请为这本书写一份全书导读：主题、结构、适合人群、阅读收获。', bookLevel: true },
  { key: 'core', label: '核心观点', prompt: '请提炼这本书的核心观点，逐条说明并指出主要出自哪些章节。', bookLevel: true },
  { key: 'chapters', label: '章节总结', prompt: '请按章节顺序逐章用一两句话总结全书内容。', bookLevel: true },
  { key: 'plan', label: '阅读计划', prompt: '请为这本书制定一个 7 天阅读计划：每天读哪些章节、重点关注什么、预计时长。', bookLevel: true },
  { key: 'analysis', label: '书籍分析', prompt: '请分析这本书的写作风格、论证质量、价值与局限。', bookLevel: true },
];

/** 无书状态通用阅读问答快捷动作 */
const GENERAL_ACTIONS = [
  { key: 'g-recommend', label: '推荐一本书', prompt: '请推荐 3 本值得读的中文书，分别说明适合什么人、能获得什么，并给出先读哪一本的建议。' },
  { key: 'g-plan', label: '制定阅读计划', prompt: '请帮我制定一个一周阅读计划：每天读什么类型、读多久、如何复盘，节奏要能长期坚持。' },
  { key: 'g-notes', label: '如何做读书笔记', prompt: '请讲一套简单好坚持的读书笔记方法：读的时候记什么、读完怎么整理、之后怎么复习活用。' },
  { key: 'g-method', label: '高效阅读方法', prompt: '请介绍一套高效阅读方法：如何快速判断一本书值不值得精读、如何抓住作者核心观点。' },
];

/** 选区 AI 解释提示：自动带选区原文 + 书名章节上下文 */
function buildSelectionExplainPrompt(book, chapterTitle, text) {
  return '请解释下面这段选自《' + (book?.title || '本书') + '》' +
    (chapterTitle ? '「' + chapterTitle + '」' : '') +
    '的文字，包括含义、生僻词语和背景，并联系本章上下文说明它的重要性：\n' + text;
}

/** 选区动作：气泡只显示简洁文案，内部 Prompt 只发 API 不进输入框/气泡 */
function buildSelectionAction(book, chapterTitle, text, kind) {
  const t = String(text || '').trim();
  const brief = t.length > 60 ? t.slice(0, 60) + '…' : t;
  if (kind === 'counter') {
    const { COUNTER_PROMPT } = require('./roundtable');
    return {
      display: '反方律师：「' + brief + '」',
      prompt: COUNTER_PROMPT + '\n\n审查对象（《' + (book ? book.title : '') + '》' +
        (chapterTitle ? '「' + chapterTitle + '」' : '') + '选段）：\n' + t,
    };
  }
  if (kind === 'outline') {
    return {
      display: '生成本章 AI 大纲',
      prompt: '请为本章生成结构化大纲：Markdown 层级列表呈现逻辑结构，' +
        '每节点一句话并标注关键论据，不要编造原文没有的内容。\n\n本章原文节选：\n' + t,
    };
  }
  if (kind === 'mindmap') {
    return {
      display: '生成本章思维导图',
      prompt: '请为本章生成思维导图：只输出 Markdown 层级列表（- 与两个空格缩进），' +
        '根节点是本章主题，最多 4 层、每层不超过 6 个节点，节点文字简短。\n\n本章原文节选：\n' + t,
    };
  }
  if (kind === 'translate') {
    return {
      display: '对照翻译：「' + brief + '」',
      prompt: '请对照翻译下面文字：原文是外文译简体中文，原文是中文译英文；' +
        '逐段输出「原文 / 译文」对照：\n' + t,
    };
  }
  return {
    display: '解释：「' + brief + '」',
    prompt: buildSelectionExplainPrompt(book, chapterTitle, t),
  };
}

/** 跨章节上下文：全书目录 + 各章开头节选（供全书导读/分析/跨章节提问） */
function bookContext(content, maxChars) {
  const limit = maxChars || 8000;
  if (!content || !content.chapters) return '';
  const toc = content.chapters.map((c, i) => (i + 1) + '. ' + c.title).join('\n');
  let out = '全书目录（共 ' + content.chapters.length + ' 章）：\n' + toc + '\n\n各章节选：\n';
  const per = Math.max(120, Math.floor((limit - out.length) / Math.max(1, content.chapters.length)));
  for (const c of content.chapters) {
    const text = c.paragraphs.filter(p => !String(p).startsWith('\u0001IMG:')).join(' ');
    out += '【' + c.title + '】' + text.slice(0, per) + '\n';
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

const QUICK_ACTIONS = [
  { key: 'summary', label: '总结本章', prompt: '请总结本章的主要内容，列出关键信息。' },
  { key: 'points', label: '核心观点', prompt: '请提取本章的核心观点，逐条列出并简要说明依据。' },
  { key: 'characters', label: '人物关系', prompt: '请分析本章出现的人物及其关系；如果本章没有人物情节，请说明并改为梳理关键概念之间的关系。' },
  { key: 'outline', label: '阅读提纲', prompt: '请为本章生成阅读提纲，呈现逻辑结构层次。' },
  { key: 'explain', label: '解释选中文字', prompt: '请解释下面这段文字的含义，包括生僻词语和背景：\n' },
];

function buildMessages({ book, chapterTitle, contextText, history, userText, extraContext,
  contextLabel, formatInstruction }) {
  const messages = [{ role: 'system', content: buildSystemPrompt(book, chapterTitle) }];
  if (contextText) {
    messages.push({ role: 'system',
      content: (contextLabel || '以下是当前章节原文（节选，段首为出处锚点）') + '：\n' + contextText });
  }
  if (extraContext) {
    messages.push({ role: 'system', content: '以下是全书结构与各章节选（跨章节参考）：\n' + extraContext });
  }
  if (formatInstruction) {
    // v0.6.8 出处锚点 + 追问建议格式指令（core/ai068 生成）
    messages.push({ role: 'system', content: formatInstruction });
  }
  for (const m of (history || []).slice(-10)) {
    if (m.role === 'user' || m.role === 'assistant') {
      messages.push({ role: m.role, content: m.content });
    }
  }
  messages.push({ role: 'user', content: userText });
  return messages;
}

function parseChatResponse(data) {
  return parseChatResponseWithUsage(data).text;
}

/** v0.6.8：同时带回服务商 usage（没有就为 null，上层字符估算并标注） */
function parseChatResponseWithUsage(data) {
  const content = data && data.choices && data.choices[0] &&
    data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('AI 服务返回格式异常，未获得回答内容');
  return { text: String(content).trim(), usage: (data && data.usage) || null };
}

/**
 * AI 服务单例：全 App 同一实例，配置变化时才重建。
 * 阅读面板/详情辅助/工具箱/播放器共用，避免重复创建与配置不一致。
 */
let aiServiceInstance = null;
let aiServiceFingerprint = '';
function getAiService(settings) {
  const fp = [settings?.aiBaseUrl || '', settings?.aiModel || '',
    settings?.aiApiKey ? 'key' : ''].join('|');
  if (!aiServiceInstance || fp !== aiServiceFingerprint) {
    aiServiceFingerprint = fp;
    const snapshot = { ...(settings || {}) };
    aiServiceInstance = {
      settings: snapshot,
      isConfigured: () => isAiConfigured(snapshot),
      ask: messages => askAiDirect(snapshot, messages),
      askStream: (messages, onDelta) => askAiStream(snapshot, messages, onDelta),
      // v0.6.8 带 usage 版本（token 显示/月累计用），旧 ask/askStream 行为不变
      askWithUsage: messages => askAiDirectWithUsage(snapshot, messages),
      askStreamWithUsage: (messages, onDelta) =>
        askAiStreamWithUsage(snapshot, messages, onDelta),
    };
  }
  return aiServiceInstance;
}

/** 发起请求；失败抛错（明确报错，不兜底假回答） */
async function askAi(settings, messages) {
  return getAiService(settings).ask(messages);
}

async function askAiDirect(settings, messages) {
  return (await askAiDirectWithUsage(settings, messages)).text;
}

async function askAiDirectWithUsage(settings, messages) {
  if (!isAiConfigured(settings)) {
    throw new Error('尚未配置 AI 服务。请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名。');
  }
  let res;
  try {
    res = await fetch(chatCompletionsUrl(settings.aiBaseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.aiApiKey ? { Authorization: 'Bearer ' + settings.aiApiKey } : {}),
      },
      body: JSON.stringify({ model: settings.aiModel, messages, stream: false }),
    });
  } catch (e) {
    throw new Error('连接 AI 服务失败：' + e.message + '。请检查 API 地址与网络。');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 200); } catch (e) {}
    throw new Error('AI 服务返回错误 ' + res.status + (detail ? '：' + detail : ''));
  }
  return parseChatResponseWithUsage(await res.json());
}

/** 解析一段 SSE 文本，返回 {deltas:[文本增量], rest:未完行, usage:服务商用量|null} */
function parseSseChunk(buffer) {
  const parts = String(buffer || '').split('\n');
  const rest = parts.pop();
  const deltas = [];
  let usage = null;
  for (const line of parts) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const data = t.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const j = JSON.parse(data);
      if (j.usage) usage = j.usage; // stream_options.include_usage 的末帧
      const d = j.choices && j.choices[0] &&
        ((j.choices[0].delta && j.choices[0].delta.content) ||
         (j.choices[0].message && j.choices[0].message.content));
      if (d) deltas.push(String(d));
    } catch (e) { /* 半行忽略，等 rest 拼接 */ }
  }
  return { deltas, rest, usage };
}

/**
 * 流式请求：优先 ReadableStream 逐字回调；环境不支持 reader 时
 * 退化为整段返回后一次性回调（占位气泡已先上屏，不假装流式）。
 */
async function askAiStream(settings, messages, onDelta) {
  return (await askAiStreamWithUsage(settings, messages, onDelta)).text;
}

async function askAiStreamWithUsage(settings, messages, onDelta) {
  if (!isAiConfigured(settings)) {
    throw new Error('尚未配置 AI 服务。请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名。');
  }
  const post = withUsage => fetch(chatCompletionsUrl(settings.aiBaseUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(settings.aiApiKey ? { Authorization: 'Bearer ' + settings.aiApiKey } : {}),
    },
    body: JSON.stringify({
      model: settings.aiModel, messages, stream: true,
      // 请求末帧带 usage 做 token 显示；个别兼容服务不认此字段，
      // 400/422 时自动去掉重试一次（上层改走字符估算并标注）
      ...(withUsage ? { stream_options: { include_usage: true } } : {}),
    }),
  });
  let res;
  try {
    res = await post(true);
    if (!res.ok && (res.status === 400 || res.status === 422)) {
      try { await res.text(); } catch (e) {}
      res = await post(false);
    }
  } catch (e) {
    throw new Error('连接 AI 服务失败：' + e.message + '。请检查 API 地址与网络。');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 200); } catch (e) {}
    throw new Error('AI 服务返回错误 ' + res.status + (detail ? '：' + detail : ''));
  }
  const emit = t => { if (t && onDelta) onDelta(t); };
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
    let buf = ''; let full = ''; let usage = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder ? decoder.decode(value, { stream: true }) : String(value);
      const parsed = parseSseChunk(buf);
      buf = parsed.rest;
      if (parsed.usage) usage = parsed.usage;
      for (const d of parsed.deltas) { full += d; emit(d); }
    }
    if (buf.trim()) {
      const parsed = parseSseChunk(buf + '\n');
      if (parsed.usage) usage = parsed.usage;
      for (const d of parsed.deltas) { full += d; emit(d); }
    }
    if (!full.trim()) throw new Error('AI 服务未返回内容，请重试');
    return { text: full.trim(), usage };
  }
  const text = await res.text();
  if (/^\s*data:/m.test(text)) {
    const parsed = parseSseChunk(text + '\n');
    const full = parsed.deltas.join('');
    if (!full.trim()) throw new Error('AI 服务未返回内容，请重试');
    emit(full);
    return { text: full.trim(), usage: parsed.usage };
  }
  const parsed = parseChatResponseWithUsage(JSON.parse(text));
  emit(parsed.text);
  return parsed;
}

module.exports = {
  parseSseChunk, askAiStream, askAiStreamWithUsage, askAiDirectWithUsage,
  parseChatResponseWithUsage,
  isAiConfigured, chatCompletionsUrl, chapterContext, buildSystemPrompt,
  QUICK_ACTIONS, READER_ACTIONS, BOOK_ACTIONS, GENERAL_ACTIONS, buildSelectionExplainPrompt, buildSelectionAction,
  bookContext, buildMessages, parseChatResponse, askAi, getAiService,
};
