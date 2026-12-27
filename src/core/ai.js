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
  return '你是「知阅 AI」阅读助手。用户正在阅读《' + (book?.title || '未命名') + '》' +
    (book?.author ? '（作者：' + book.author + '）' : '') +
    (chapterTitle ? '，当前章节：「' + chapterTitle + '」' : '') +
    '。回答必须结合用户提供的书籍原文内容；原文没有提到的内容要明确说明，不要编造书中不存在的情节或观点。用简体中文回答，条理清晰。';
}

const QUICK_ACTIONS = [
  { key: 'summary', label: '总结本章', prompt: '请总结本章的主要内容，列出关键信息。' },
  { key: 'points', label: '核心观点', prompt: '请提取本章的核心观点，逐条列出并简要说明依据。' },
  { key: 'characters', label: '人物关系', prompt: '请分析本章出现的人物及其关系；如果本章没有人物情节，请说明并改为梳理关键概念之间的关系。' },
  { key: 'outline', label: '阅读提纲', prompt: '请为本章生成阅读提纲，呈现逻辑结构层次。' },
  { key: 'explain', label: '解释选中文字', prompt: '请解释下面这段文字的含义，包括生僻词语和背景：\n' },
];

function buildMessages({ book, chapterTitle, contextText, history, userText }) {
  const messages = [{ role: 'system', content: buildSystemPrompt(book, chapterTitle) }];
  if (contextText) {
    messages.push({ role: 'system', content: '以下是当前章节原文（节选）：\n' + contextText });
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
  const content = data && data.choices && data.choices[0] &&
    data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('AI 服务返回格式异常，未获得回答内容');
  return String(content).trim();
}

/** 发起请求；失败抛错（明确报错，不兜底假回答） */
async function askAi(settings, messages) {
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
  return parseChatResponse(await res.json());
}

module.exports = {
  isAiConfigured, chatCompletionsUrl, chapterContext, buildSystemPrompt,
  QUICK_ACTIONS, buildMessages, parseChatResponse, askAi,
};
