import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import BookPicker from '../components/BookPicker';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput, Alert,
  ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform, Share, Clipboard,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Audio } from 'expo-av';
import { loadAiChats, saveAiChats, clearAiChat, addNote, listBooks, loadBookContent } from '../core/store';
import { isAiConfigured, READER_ACTIONS, GENERAL_ACTIONS, buildMessages, getAiService } from '../core/ai';
import {
  CONTEXT_SCOPES, normalizeScope, buildScopedContext, answerFormatInstruction,
  parseAssistantReply, makeUsageRecord, addUsageToLedger, monthSummary,
  formatUsageLine, formatMonthLine, buildModelCandidates, searchMessages,
  exportChatText, speechTextOf, quizPrompt068, parseQuiz068, makeWrongItem,
  addWrongItems, reviewWrong, dueWrongItems, wrongStats, removeWrongItem,
  BUILTIN_TEMPLATES, upsertTemplate, removeTemplate, applyTemplate,
} from '../core/ai068';
import {
  speakParagraph, transcribeAudio, initRecordingAudioMode, restorePlaybackAudioMode,
} from '../core/tts';
import { isSystemVoice } from '../core/ttsConfig';
import { COLORS } from '../theme';
import Accordion from '../components/Accordion';
import MarkdownText from '../components/MarkdownText';
import { featureOn } from '../core/remoteConfig';
import { COUNTER_PROMPT } from '../core/roundtable';

/**
 * AI 助手：结合当前书籍章节原文回答。
 * props: settings, book, content, position（当前阅读会话，可为空）, pendingExplain（待解释文字）, onOpenSettings
 * v0.6.8 新增可选 props（集成方按需接，缺省都有本地降级）：
 *   onJumpToSource(bookId, chapter, paragraph) 点出处跳原文；不接则弹窗显示原文摘录
 *   onExportChat(text) 导出对话；不接则走系统分享
 *   onModelChange(model) 对话页切模型后回调（可回写 settings）；不接则只存本地覆盖
 *   candidateModels: string[] 额外候选模型；highlights: 划线列表覆盖（缺省用 book.notes）
 *   initialScope: 'chapter'|'book'|'highlights'
 */
const USAGE_KEY = 'zhiyue.aiUsage.v1';
const TEMPLATES_KEY = 'zhiyue.aiTemplates.v1';
const WRONG_KEY = 'zhiyue.wrongBook.v1';
const MODEL_KEY = 'zhiyue.aiActiveModel.v1';
const PAID_KEY = 'zhiyue.aiPaidConfirm.v1';

async function loadJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) { return fallback; }
}
const saveJson = (key, v) => AsyncStorage.setItem(key, JSON.stringify(v)).catch(() => {});

export default function AiScreen({ settings, book: propBook, content: propContent,
  position: propPosition, pendingExplain,
  pendingAction, actions, onOpenSettings, onClose, onOpenBrain, onVoiceCompanion,
  onPodcastGen, onRoundtable, remoteConfig,
  onJumpToSource, onExportChat, onModelChange, candidateModels, highlights: propHighlights,
  initialScope }) {
  // 未打开书时可在本页「选择一本书」带入上下文；不选则通用阅读问答
  const [picked, setPicked] = useState(null); // {book, content, position}
  const [pickerOpen, setPickerOpen] = useState(false);
  const [shelf, setShelf] = useState([]);
  const [picking, setPicking] = useState(false);
  const book = propBook || picked?.book || null;
  const content = propContent || picked?.content || null;
  const position = propPosition || picked?.position || null;
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiFuncOpen, setAiFuncOpen] = useState(true);
  const listRef = useRef(null);
  const genRef = useRef(0); // 清空代次：清空后在途的 persist/回复不得复活旧消息
  const sendingRef = useRef(false);
  const bookId = book ? book.id : 'general';
  const chapter = position ? position.chapter : 0;
  const paragraph = position ? position.paragraph : 0;
  const chapterTitle = content?.chapters?.[chapter]?.title || '';

  /* ---- v0.6.8 状态 ---- */
  const [scope, setScope] = useState(normalizeScope(initialScope));
  const [activeModel, setActiveModel] = useState(''); // 空=用 settings.aiModel
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [customModel, setCustomModel] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [usageLedger, setUsageLedger] = useState({ months: {} });
  const [paidConfirmed, setPaidConfirmed] = useState(null); // null=未读完本地标记
  const [templates, setTemplates] = useState([]);
  const [tplEditor, setTplEditor] = useState(null); // {id?,title,prompt}
  const [wrongList, setWrongList] = useState([]);
  const [wrongOpen, setWrongOpen] = useState(false);
  const [review, setReview] = useState(null); // {id, chosen, base}
  const [quiz, setQuiz] = useState(null); // {items,index,chosen,answers,done,wrongAdded}
  const [quizBusy, setQuizBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [speakingAt, setSpeakingAt] = useState(null);
  const recordingRef = useRef(null);
  const speakStopRef = useRef(null);

  const effSettings = activeModel && activeModel !== settings.aiModel
    ? { ...settings, aiModel: activeModel } : settings;
  const configured = isAiConfigured(effSettings);
  const highlightList = propHighlights ||
    (book?.notes || []).filter(n => n.kind === 'highlight' || n.kind === 'note');
  const chapterParaCounts = content?.chapters?.map(c => c.paragraphs.length);
  const monthUse = monthSummary(usageLedger);
  const wrong = wrongStats(wrongList);
  const allTemplates = [...BUILTIN_TEMPLATES, ...templates];
  const modelCandidates = buildModelCandidates({
    settings: effSettings, remoteConfig, extra: candidateModels,
  });
  const searching = searchOpen && !!searchQuery.trim();
  const visibleMessages = searching ? searchMessages(messages, searchQuery) : messages;
  const lastAssistantAt = [...messages].reverse()
    .find(m => m.role === 'assistant' && !m.streaming && !m.error)?.at;

  useEffect(() => {
    loadJson(USAGE_KEY, { months: {} }).then(setUsageLedger);
    loadJson(TEMPLATES_KEY, []).then(v => setTemplates(Array.isArray(v) ? v : []));
    loadJson(WRONG_KEY, []).then(v => setWrongList(Array.isArray(v) ? v : []));
    AsyncStorage.getItem(PAID_KEY).then(v => setPaidConfirmed(v === '1')).catch(() => setPaidConfirmed(false));
    loadJson(MODEL_KEY, null).then(saved => {
      // 本地模型覆盖只对保存时的 API 地址生效，换服务商不串用
      if (saved && saved.model && saved.baseUrl === (settings.aiBaseUrl || '')) {
        setActiveModel(saved.model);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 设置里换了 API 地址：旧模型覆盖作废，回落 settings.aiModel
  const baseUrlRef = useRef(settings.aiBaseUrl || '');
  useEffect(() => {
    if (baseUrlRef.current !== (settings.aiBaseUrl || '')) {
      baseUrlRef.current = settings.aiBaseUrl || '';
      setActiveModel('');
    }
  }, [settings.aiBaseUrl]);
  useEffect(() => () => {
    if (speakStopRef.current) speakStopRef.current();
    if (recordingRef.current) {
      recordingRef.current.stopAndUnloadAsync().catch(() => {});
      recordingRef.current = null;
      restorePlaybackAudioMode();
    }
  }, []);

  /** 付费调用前确认：首次弹窗说明走用户自配服务计费，确认后记住不再打扰 */
  const ensurePaidConfirmed = () => new Promise(async resolve => {
    if (paidConfirmed) { resolve(true); return; }
    if (paidConfirmed === null) {
      // 本地标记还没读完（如划词解释自动发送抢跑）：直接读存储，别误弹确认
      const saved = await AsyncStorage.getItem(PAID_KEY).catch(() => null);
      if (saved === '1') { setPaidConfirmed(true); resolve(true); return; }
    }
    Alert.alert('使用你配置的 AI 服务',
      'AI 回答、语音转写、小测生成都会调用你在设置里配置的服务，可能按服务商规则计费' +
      '（费用以服务商官网单价为准）。确认后不再重复提示。',
      [
        { text: '取消', style: 'cancel', onPress: () => resolve(false) },
        { text: '确认使用', onPress: () => {
          setPaidConfirmed(true);
          AsyncStorage.setItem(PAID_KEY, '1').catch(() => {});
          resolve(true);
        } },
      ]);
  });

  const recordUsage = (usage, promptText, replyText) => {
    const record = makeUsageRecord({
      usage, promptText, replyText, model: effSettings.aiModel,
    });
    const nextLedger = addUsageToLedger(usageLedger, record);
    setUsageLedger(nextLedger);
    saveJson(USAGE_KEY, nextLedger);
    return formatUsageLine(record, monthSummary(nextLedger));
  };

  const openPicker = async () => {
    setPickerOpen(true);
    setShelf(await listBooks().catch(() => []));
  };
  const pickBook = async b => {
    if (b.syncedOnly) { Alert.alert('正文未下载', '这本书只有同步占位，先在书架导入或下载正文再选'); return; }
    setPicking(true);
    try {
      const c = await loadBookContent(b.id);
      setPicked({ book: b, content: c, position: b.progress || { chapter: 0, paragraph: 0 } });
      setPickerOpen(false);
    } catch (e) {
      Alert.alert('打开失败', '读不到这本书的正文：' + e.message);
    } finally { setPicking(false); }
  };
  const baseActions = content ? (actions || READER_ACTIONS) : GENERAL_ACTIONS;
  // v0.5.3 拆工具箱：思维导图/小测/语音陪读/脑洞版归位到 AI 助手快捷功能区
  const sceneActions = [
    content && settings.featMindmap && { key: 'mindmap', label: '本章思维导图',
      prompt: '请为本章生成思维导图：只输出 Markdown 层级列表（- 与两个空格缩进），根节点是本章主题，最多 4 层、每层不超过 6 个节点，节点文字简短。' },
    // v0.6.8 阅读小测改为结构化答题，错题进间隔复习错题本（不再是纯聊天出题）
    content && settings.featQuiz && { key: 'quiz', label: '阅读小测', fn: () => startQuiz() },
    content && settings.featVoiceCompanion && onVoiceCompanion && { key: 'companion', label: '语音陪读', fn: () => onVoiceCompanion(book) },
    onPodcastGen && { key: 'podcastGen', label: '生成双人播客', fn: () => onPodcastGen(book, content) },
    content && { key: 'counter', label: '反方律师', prompt: COUNTER_PROMPT },
    onRoundtable && { key: 'roundtable', label: '书架圆桌会', fn: () => onRoundtable() },
  ].filter(Boolean);
  const quickActions = [...baseActions, ...sceneActions];
  const showBrainEntry = !!(onOpenBrain && featureOn(remoteConfig, 'brain'));
  // 点功能卡片后自动收起功能面板，给对话让位（旧版靠 messages>0 副作用
  // 收起，配置未就绪/跳转类功能不产生消息时面板一直占屏）
  const collapseAndRun = a => {
    setAiFuncOpen(false);
    if (a.fn) { a.fn(); return; }
    send(a.prompt, a.bookLevel, a.label); // 气泡只显示动作名，隐藏内部 Prompt
  };

  useEffect(() => {
    loadAiChats().then(chats => setMessages(chats[bookId] || []));
  }, [bookId]);
  // 有对话自动折叠 AI 功能区，给正文让位
  useEffect(() => { if (messages.length > 0) setAiFuncOpen(false); }, [messages.length > 0]);

  const sentActionRef = useRef(0);
  const sentExplainRef = useRef(0);
  useEffect(() => {
    // 选区解释/翻译：直接作为用户消息自动发送，气泡显示简洁文案，
    // 内部 Prompt 不塞输入框、不拼接旧草稿
    if (pendingExplain && pendingExplain.nonce !== sentExplainRef.current) {
      sentExplainRef.current = pendingExplain.nonce;
      send(pendingExplain.prompt, false, pendingExplain.display);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingExplain]);
  useEffect(() => {
    if (pendingAction && pendingAction.nonce !== sentActionRef.current) {
      sentActionRef.current = pendingAction.nonce;
      send(pendingAction.prompt, pendingAction.bookLevel, pendingAction.label);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAction]);

  const persist = async next => {
    const gen = genRef.current;
    const chats = await loadAiChats();
    if (gen !== genRef.current) return; // 已清空，丢弃这次写入
    chats[bookId] = next.slice(-60);
    await saveAiChats(chats).catch(() => {});
  };

  const scopeContextLabel = s => (s === 'book'
    ? '以下是全书目录与各章节选（段首为出处锚点）'
    : s === 'highlights'
      ? '以下是我的划线与笔记（段首为出处锚点）'
      : '以下是当前章节原文（节选，段首为出处锚点）');

  const send = async (text, bookLevel, displayText, opts) => {
    const userText = String(text || '').trim();
    if (!userText || busy || sendingRef.current) return;
    if (!configured) {
      Alert.alert('尚未配置 AI 服务',
        '请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名（OpenAI 兼容接口）。配置前不会生成任何回答。',
        [{ text: '去配置', onPress: onOpenSettings }, { text: '取消', style: 'cancel' }]);
      return;
    }
    // 上下文范围真组装：本章/全书/划线发送的内容完全不同
    const useScope = bookLevel ? 'book' : normalizeScope((opts && opts.scope) || scope);
    const scoped = buildScopedContext({
      scope: useScope, content, chapter, paragraph, highlights: highlightList,
    });
    if (scoped.emptyReason === 'no-highlights') {
      // 如实告知并让用户选，不偷偷换成本章冒充划线范围
      Alert.alert('这本书还没有划线',
        '「划线」范围没有可发送的内容。先在阅读页划线，或改用本章原文提问。',
        [
          { text: '取消', style: 'cancel' },
          { text: '改用本章', onPress: () => send(text, false, displayText, { scope: 'chapter' }) },
        ]);
      return;
    }
    sendingRef.current = true;
    try {
      if (!(await ensurePaidConfirmed())) return;
    } finally { sendingRef.current = false; }
    if (busy) return;
    const sendGen = genRef.current;
    // 用户气泡 + AI 占位气泡先上屏，再发请求（思考中可见，不等整段返回）
    const withUser = [...messages,
      { role: 'user', content: displayText || userText, at: Date.now() },
      { role: 'assistant', content: '', at: Date.now() + 1, streaming: true }];
    setMessages(withUser);
    if (!displayText) setInput(''); // 自动发送不清空/拼接旧草稿
    setBusy(true);
    let acc = '';
    let lastPaint = 0;
    const paint = force => {
      const now = Date.now();
      if (!force && now - lastPaint < 60) return; // 节流刷新，逐字感不卡顿
      lastPaint = now;
      if (genRef.current !== sendGen) return;
      // 流式中先藏起出处锚点与追问块，定稿时再以引用/追问按钮呈现
      const shown = parseAssistantReply(
        acc.replace(/\n?【\s*追问建议\s*】[\s\S]*$/, ''), { chapterParaCounts }).displayText;
      setMessages(prev => prev.map((m, i) =>
        i === prev.length - 1 && m.streaming ? { ...m, content: shown || acc } : m));
    };
    try {
      const svc = getAiService(effSettings);
      const reqMessages = buildMessages({
        book, chapterTitle,
        contextText: scoped.contextText,
        contextLabel: scopeContextLabel(useScope),
        formatInstruction: answerFormatInstruction(scoped.hasSource),
        history: messages, userText,
      });
      const result = svc.askStreamWithUsage
        ? await svc.askStreamWithUsage(reqMessages, delta => { acc += delta; paint(false); })
        : { text: await svc.ask(reqMessages), usage: null };
      const parsed = parseAssistantReply(result.text, { chapterParaCounts });
      const usageLine = recordUsage(result.usage,
        reqMessages.map(m => m.content).join('\n'), result.text);
      const next = [...withUser.slice(0, -1), {
        role: 'assistant', content: parsed.displayText || result.text,
        citations: parsed.citations, followUps: parsed.followUps,
        usageLine, model: effSettings.aiModel, scope: useScope, at: Date.now(),
      }];
      if (genRef.current === sendGen) { setMessages(next); persist(next); }
    } catch (e) {
      const shown = acc
        ? parseAssistantReply(acc.replace(/\n?【\s*追问建议\s*】[\s\S]*$/, ''),
          { chapterParaCounts }).displayText : '';
      const next = [...withUser.slice(0, -1),
        { role: 'assistant', content: (shown ? shown + '\n\n' : '') + '⚠️ ' + e.message,
          at: Date.now(), error: true }];
      if (genRef.current === sendGen) { setMessages(next); persist(next); }
    } finally { setBusy(false); }
  };

  const saveToNotes = async msg => {
    if (!book) { Alert.alert('无法保存', '先打开一本书，再把 AI 回答保存为该书笔记'); return; }
    await addNote(book.id, {
      kind: 'ai', chapter, paragraph,
      excerpt: chapterTitle, text: msg.content,
    });
    Alert.alert('已保存', '已保存到《' + book.title + '》的笔记');
  };

  const clearChat = () => {
    Alert.alert('清空对话？', book ? '当前书籍的 AI 对话记录将被删除，重新打开也不会恢复' : '通用问答的对话记录将被删除，重新打开也不会恢复', [
      { text: '清空对话', style: 'destructive', onPress: async () => {
        genRef.current += 1; // 先作废在途写入，再清内存+持久化
        setMessages([]); setInput(''); setSearchQuery('');
        await clearAiChat(bookId).catch(() => {});
      } },
      { text: '取消', style: 'cancel' },
    ]);
  };

  /* ---- 1 出处点跳 ---- */
  const jumpToCitation = c => {
    if (onJumpToSource && book) {
      onJumpToSource(book.id, c.chapter, c.paragraph);
      return;
    }
    const ch = content?.chapters?.[c.chapter];
    const excerpt = ch?.paragraphs?.[c.paragraph];
    Alert.alert('原文出处 · ' + c.label,
      (ch ? '「' + ch.title + '」\n\n' : '') +
      (excerpt && !String(excerpt).startsWith('\u0001IMG:')
        ? String(excerpt).slice(0, 500)
        : '当前页面没有这段原文可预览，请回阅读页按章段位置查看。'));
  };

  /* ---- 5 模型快速切换（下次请求真生效，Key 不上屏） ---- */
  const switchModel = model => {
    const m = String(model || '').trim();
    if (!m) return;
    setActiveModel(m === settings.aiModel ? '' : m);
    saveJson(MODEL_KEY, { baseUrl: settings.aiBaseUrl || '', model: m });
    setModelSheetOpen(false);
    setCustomModel('');
    if (onModelChange) onModelChange(m);
    setNotice('已切换模型：' + m + '（下一次提问生效）');
  };

  /* ---- 6 历史搜索 / 导出 ---- */
  const exportChat = async () => {
    const text = exportChatText({
      bookTitle: book?.title, messages, query: searching ? searchQuery : '',
    });
    if (onExportChat) { onExportChat(text); return; }
    await Share.share({ title: '知阅 AI 对话', message: text }).catch(() => {});
  };
  const copyChat = () => {
    Clipboard.setString(exportChatText({
      bookTitle: book?.title, messages, query: searching ? searchQuery : '',
    }));
    Alert.alert('已复制', searching ? '命中的对话已复制到剪贴板' : '全部对话已复制到剪贴板');
  };

  /* ---- 7 语音问答：按住录音 -> 用户配置服务转写 -> 发送；回答可朗读 ---- */
  const startRecording = async () => {
    if (busy || voiceBusy || recording) return;
    if (!configured) {
      Alert.alert('尚未配置 AI 服务', '语音提问需要先在设置里配置 AI 服务（转写与回答都走它）。',
        [{ text: '去配置', onPress: onOpenSettings }, { text: '取消', style: 'cancel' }]);
      return;
    }
    if (!paidConfirmed) {
      // 首次先确认计费口径，确认后再次按住才录，避免按住期间弹窗
      if (await ensurePaidConfirmed()) setNotice('已确认，再次按住说话即可提问');
      return;
    }
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        setNotice('未获得麦克风权限：请在系统设置里允许知阅 AI 使用麦克风，或用文字提问');
        return;
      }
      await initRecordingAudioMode();
      const { recording: rec } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY);
      recordingRef.current = rec;
      setRecording(true);
      setNotice('录音中…松开后发送到你配置的服务转写并提问（可能计费）');
    } catch (e) {
      recordingRef.current = null;
      await restorePlaybackAudioMode();
      setNotice('录音启动失败：' + e.message + '（可改用文字提问）');
    }
  };
  const stopRecording = async () => {
    if (!recordingRef.current) return;
    const rec = recordingRef.current;
    recordingRef.current = null;
    setRecording(false);
    setVoiceBusy(true);
    try {
      await rec.stopAndUnloadAsync();
      const uri = rec.getURI();
      await restorePlaybackAudioMode(); // 录音一结束立即恢复扬声器
      if (!uri) throw new Error('没有录到音频');
      setNotice('识别中…（走你配置的 AI 服务转写）');
      const text = await transcribeAudio(effSettings, uri);
      setNotice('');
      if (text) send(text);
      else setNotice('没有识别到文字，请重试或改用文字提问');
    } catch (e) {
      await restorePlaybackAudioMode();
      setNotice('语音提问失败：' + e.message + '（可改用文字提问）');
    } finally { setVoiceBusy(false); }
  };
  const toggleSpeak = msg => {
    if (speakingAt === msg.at) {
      if (speakStopRef.current) speakStopRef.current();
      speakStopRef.current = null;
      setSpeakingAt(null);
      return;
    }
    if (speakStopRef.current) speakStopRef.current();
    const full = speechTextOf(msg.content);
    if (!full) return;
    // 长回答分片顺序朗读，避免单次云端合成超限
    const chunks = [];
    for (let i = 0; i < full.length; i += 280) chunks.push(full.slice(i, i + 280));
    setSpeakingAt(msg.at);
    let idx = 0;
    const speakNext = () => {
      if (idx >= chunks.length) { setSpeakingAt(null); speakStopRef.current = null; return; }
      speakStopRef.current = speakParagraph(chunks[idx++], settings, {
        onDone: speakNext,
        onError: e => {
          setSpeakingAt(null); speakStopRef.current = null;
          setNotice('朗读失败：' + (e?.message || e));
        },
        onFallback: () => setNotice('云端语音超时，已降级为系统语音朗读'),
      });
    };
    speakNext();
  };

  /* ---- 8 阅读小测 + 错题本 ---- */
  const startQuiz = async () => {
    if (!content || quizBusy || busy) return;
    if (!configured) {
      Alert.alert('尚未配置 AI 服务', '阅读小测需要先配置 AI 服务。',
        [{ text: '去配置', onPress: onOpenSettings }, { text: '取消', style: 'cancel' }]);
      return;
    }
    if (!(await ensurePaidConfirmed())) return;
    setQuizBusy(true);
    setNotice('正在根据本章出题…');
    try {
      const scoped = buildScopedContext({
        scope: 'chapter', content, chapter, paragraph, highlights: [],
      });
      const prompt = quizPrompt068(book?.title, chapterTitle, scoped.contextText);
      const svc = getAiService(effSettings);
      const req = [{ role: 'user', content: prompt }];
      const result = svc.askWithUsage
        ? await svc.askWithUsage(req)
        : { text: await svc.ask(req), usage: null };
      recordUsage(result.usage, prompt, result.text);
      const items = parseQuiz068(result.text);
      setQuiz({ items, index: 0, chosen: null, answers: [], done: false, wrongAdded: 0 });
      setNotice('');
    } catch (e) {
      setNotice('小测出题失败：' + e.message);
    } finally { setQuizBusy(false); }
  };
  const answerQuiz = idx => {
    if (!quiz || quiz.chosen != null) return;
    setQuiz({ ...quiz, chosen: idx, answers: [...quiz.answers, idx] });
  };
  const nextQuiz = () => {
    if (!quiz) return;
    if (quiz.index + 1 < quiz.items.length) {
      setQuiz({ ...quiz, index: quiz.index + 1, chosen: null });
      return;
    }
    const wrongItems = quiz.items
      .map((item, i) => ({ item, chosen: quiz.answers[i] }))
      .filter(x => x.chosen !== x.item.answer)
      .map(x => makeWrongItem({
        quiz: x.item, chosen: x.chosen, bookId: book?.id, bookTitle: book?.title,
        chapter, paragraph, chapterTitle,
      }));
    if (wrongItems.length) {
      const next = addWrongItems(wrongList, wrongItems);
      setWrongList(next);
      saveJson(WRONG_KEY, next);
    }
    const right = quiz.items.length - wrongItems.length;
    setQuiz({ ...quiz, done: true, wrongAdded: wrongItems.length });
    const summary = {
      role: 'assistant', at: Date.now(),
      content: '阅读小测完成：答对 ' + right + '/' + quiz.items.length + '。' +
        (wrongItems.length
          ? '错题 ' + wrongItems.length + ' 道已进错题本，按间隔复习排期提醒复习。'
          : '全部答对，没有错题入本。'),
    };
    const nextMessages = [...messages, summary];
    setMessages(nextMessages);
    persist(nextMessages);
  };
  const answerReview = (item, idx) => {
    if (review && review.id === item.id && review.chosen != null) return;
    const grade = idx === item.answer ? 2 : 0;
    const updated = reviewWrong(item, grade);
    const next = wrongList.map(x => (x.id === item.id ? updated : x));
    setWrongList(next);
    saveJson(WRONG_KEY, next);
    setReview({ id: item.id, chosen: idx, base: item });
  };
  const regradeReview = item => {
    // 答对但自认模糊：按原条目以 grade=1 重排，不叠加两次排期
    if (!review || review.id !== item.id) return;
    const updated = reviewWrong(review.base, 1);
    const next = wrongList.map(x => (x.id === item.id ? updated : x));
    setWrongList(next);
    saveJson(WRONG_KEY, next);
    setReview({ ...review, regraded: true });
  };
  const deleteWrong = item => {
    const next = removeWrongItem(wrongList, item.id);
    setWrongList(next);
    saveJson(WRONG_KEY, next);
  };

  /* ---- 9 提示词模板 ---- */
  const runTemplate = tpl => {
    setAiFuncOpen(false);
    const filled = applyTemplate(tpl, {
      bookTitle: book?.title, chapterTitle, input,
    });
    if (!filled) { Alert.alert('模板为空', '这个模板没有可发送的内容'); return; }
    if (/\{\{\s*输入\s*\}\}/.test(tpl.prompt)) setInput(''); // 输入已被模板消费
    send(filled, false, '模板「' + tpl.title + '」');
  };
  const saveTemplate = () => {
    if (!tplEditor) return;
    if (!tplEditor.title.trim() || !tplEditor.prompt.trim()) {
      Alert.alert('还没填完', '模板名称和内容都不能为空');
      return;
    }
    const next = upsertTemplate(templates, tplEditor);
    setTemplates(next);
    saveJson(TEMPLATES_KEY, next);
    setTplEditor(null);
  };
  const deleteTemplate = () => {
    if (!tplEditor?.id) { setTplEditor(null); return; }
    const next = removeTemplate(templates, tplEditor.id);
    setTemplates(next);
    saveJson(TEMPLATES_KEY, next);
    setTplEditor(null);
  };

  const dueWrong = dueWrongItems(wrongList);
  const orderedWrong = [...dueWrong,
    ...wrongList.filter(x => !dueWrong.some(d => d.id === x.id))];

  const renderAssistantExtras = item => {
    if (item.role !== 'assistant' || item.error || item.streaming) return null;
    const isLast = item.at === lastAssistantAt;
    return (
      <View>
        {!!item.citations?.length && (
          <View style={styles.citationRow}>
            <Text style={styles.citationHead}>原文出处</Text>
            {item.citations.map(c => (
              <TouchableOpacity key={c.chapter + ':' + c.paragraph}
                style={styles.citationChip} onPress={() => jumpToCitation(c)}>
                <Text style={styles.citationText}>{c.label} ›</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        {!!item.usageLine && <Text style={styles.usageText}>{item.usageLine}</Text>}
        <View style={styles.msgActions}>
          {!!book && (
            <TouchableOpacity onPress={() => saveToNotes(item)} hitSlop={6}>
              <Text style={styles.saveNoteBtn}>保存为笔记</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => toggleSpeak(item)} hitSlop={6}>
            <Text style={styles.saveNoteBtn}>
              {speakingAt === item.at
                ? '停止朗读'
                : '朗读（' + (isSystemVoice(settings) ? '系统语音' : '云端语音') + '）'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => {
            Clipboard.setString(item.content);
            Alert.alert('已复制', '这条回答已复制到剪贴板');
          }} hitSlop={6}>
            <Text style={styles.saveNoteBtn}>复制</Text>
          </TouchableOpacity>
        </View>
        {isLast && !!item.followUps?.length && !busy && (
          <View style={styles.followRow}>
            <Text style={styles.followHead}>继续追问</Text>
            {item.followUps.map(q => (
              <TouchableOpacity key={q} style={styles.followChip}
                onPress={() => send(q)}>
                <Text style={styles.followText}>{q}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>
    );
  };

  return (
    <KeyboardAvoidingView style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <View style={{ flex: 1, marginRight: 12 }}>
          <Text style={styles.title}>AI 助手</Text>
          <Text style={styles.subTitle} numberOfLines={1}>
            {book ? '正在结合《' + book.title + '》' + (chapterTitle ? ' · ' + chapterTitle : '') + ' 回答'
                  : '通用阅读问答 · 也可以选择一本书结合内容聊'}
          </Text>
        </View>
        {messages.length > 0 && (
          <TouchableOpacity onPress={clearChat} hitSlop={8}>
            <Text style={styles.clearBtn}>清空对话</Text>
          </TouchableOpacity>
        )}
        {!!onClose && (
          <TouchableOpacity onPress={onClose} hitSlop={8} style={{ marginLeft: 16 }}>
            <Text style={styles.clearBtn}>关闭</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* v0.6.8 工具行：上下文范围 / 模型切换 / 历史搜索导出 */}
      <View style={styles.toolbar}>
        {!!content && (
          <View style={styles.scopeSeg}>
            {CONTEXT_SCOPES.map(s => (
              <TouchableOpacity key={s.key}
                style={[styles.scopeBtn, scope === s.key && styles.scopeBtnOn]}
                onPress={() => setScope(s.key)}>
                <Text style={[styles.scopeText, scope === s.key && styles.scopeTextOn]}>
                  {s.label}{s.key === 'highlights' ? ' ' + highlightList.length : ''}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        <TouchableOpacity style={styles.modelChip} onPress={() => setModelSheetOpen(true)}>
          <Text style={styles.modelChipText} numberOfLines={1}>
            模型 {effSettings.aiModel || '未配置'} ▾
          </Text>
        </TouchableOpacity>
        {messages.length > 0 && (
          <TouchableOpacity hitSlop={8}
            onPress={() => { setSearchOpen(v => !v); if (searchOpen) setSearchQuery(''); }}>
            <Text style={styles.toolBtn}>{searchOpen ? '收起搜索' : '搜索历史'}</Text>
          </TouchableOpacity>
        )}
      </View>
      {!!formatMonthLine(monthUse) && (
        <Text style={styles.monthLine}>{formatMonthLine(monthUse)}</Text>
      )}
      {searchOpen && (
        <View style={styles.searchRow}>
          <TextInput style={styles.searchInput} placeholder="搜索对话历史…"
            placeholderTextColor={COLORS.faint} value={searchQuery}
            onChangeText={setSearchQuery} returnKeyType="search" />
          <Text style={styles.searchCount}>
            {searching ? '命中 ' + visibleMessages.length + ' 条' : '共 ' + messages.length + ' 条'}
          </Text>
          <TouchableOpacity onPress={exportChat} hitSlop={8}>
            <Text style={styles.toolBtn}>导出</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={copyChat} hitSlop={8}>
            <Text style={styles.toolBtn}>复制</Text>
          </TouchableOpacity>
        </View>
      )}
      {!!notice && <Text style={styles.noticeText}>{notice}</Text>}

      {!book && (
        <View style={styles.pickCard}>
          <Text style={styles.pickTitle}>想结合某本书聊？</Text>
          <Text style={styles.pickHint}>选择一本书，AI 会结合它的章节原文回答；不选也可以直接在下方问通用阅读问题。</Text>
          <TouchableOpacity style={styles.pickBtn} onPress={openPicker}>
            <Text style={styles.pickBtnText}>选择一本书</Text>
          </TouchableOpacity>
        </View>
      )}
      {!propBook && !!picked && (
        <View style={styles.pickedRow}>
          <TouchableOpacity onPress={openPicker} hitSlop={8}>
            <Text style={styles.pickedBtn}>换一本书</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setPicked(null)} hitSlop={8}>
            <Text style={styles.pickedBtn}>改为通用问答</Text>
          </TouchableOpacity>
        </View>
      )}

      {!configured && (
        <TouchableOpacity style={styles.configCard} onPress={onOpenSettings}>
          <Text style={styles.configTitle}>尚未配置 AI 服务</Text>
          <Text style={styles.configHint}>
            点此到设置填写 API 地址、API Key 与模型名（OpenAI 兼容接口，如 DeepSeek、通义、OpenAI 等）。
            Key 只保存在本地。配置前 AI 不会生成任何回答。
          </Text>
        </TouchableOpacity>
      )}

      <Accordion title="AI 功能" icon="voice"
        count={quickActions.length + (showBrainEntry ? 1 : 0) + allTemplates.length + 1}
        open={aiFuncOpen} onToggle={setAiFuncOpen}>
        <View style={styles.quickGrid}>
          {quickActions.map(a => (
            <TouchableOpacity key={a.key} disabled={busy || quizBusy}
              style={[styles.quickChip, { flexBasis: quickActions.length <= 4 ? '48%' : '31.5%' }]}
              onPress={() => collapseAndRun(a)}>
              <Text style={styles.quickText} numberOfLines={1}>
                {a.key === 'quiz' && quizBusy ? '出题中…' : a.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.sectionHead}>提示词模板（点按套用发送）</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tplRow}>
          {allTemplates.map(tpl => (
            <View key={tpl.id} style={styles.tplCard}>
              <TouchableOpacity disabled={busy} onPress={() => runTemplate(tpl)}>
                <Text style={styles.tplTitle} numberOfLines={1}>{tpl.title}</Text>
                <Text style={styles.tplBody} numberOfLines={2}>{tpl.prompt}</Text>
              </TouchableOpacity>
              {!tpl.builtin && (
                <TouchableOpacity hitSlop={6}
                  onPress={() => setTplEditor({ id: tpl.id, title: tpl.title, prompt: tpl.prompt })}>
                  <Text style={styles.tplEdit}>编辑</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
          <TouchableOpacity style={[styles.tplCard, styles.tplNew]}
            onPress={() => setTplEditor({ title: '', prompt: '' })}>
            <Text style={styles.tplTitle}>＋ 新建模板</Text>
            <Text style={styles.tplBody}>存本地，可用 {'{{书名}}'} {'{{章节}}'} {'{{输入}}'}</Text>
          </TouchableOpacity>
        </ScrollView>

        <TouchableOpacity style={styles.wrongCard}
          onPress={() => { setAiFuncOpen(false); setWrongOpen(true); }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.wrongTitle}>错题本 · 间隔复习</Text>
            <Text style={styles.wrongSub}>
              {wrong.total
                ? '待复习 ' + wrong.due + ' 道 · 共 ' + wrong.total + ' 道 · 已掌握 ' + wrong.mastered + ' 道'
                : '阅读小测答错的题会自动进这里，按间隔排期复习'}
            </Text>
          </View>
          <Text style={styles.wrongChevron}>›</Text>
        </TouchableOpacity>

        {showBrainEntry && (
          <TouchableOpacity style={styles.brainCard}
            onPress={() => { setAiFuncOpen(false); onOpenBrain && onOpenBrain(); }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.brainTitle}>脑洞版</Text>
              <Text style={styles.brainSub}>人物聊天 · 场景氛围 · 关系图谱 · 结局改写 · 辩论 · 年度报告</Text>
            </View>
            <Text style={styles.brainChevron}>›</Text>
          </TouchableOpacity>
        )}
      </Accordion>

      <FlatList
        ref={listRef}
        data={visibleMessages}
        keyExtractor={(m, i) => String(m.at || i)}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => {
          if (!searching) listRef.current?.scrollToEnd({ animated: true });
        }}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {searching ? '没有命中「' + searchQuery.trim() + '」的对话，换个关键词试试。'
              : book ? '可以问我关于这本书的问题（支持连续追问与跨章节提问），或点上方快捷功能。'
              : '直接问通用阅读问题，或点「选择一本书」结合书中内容聊。'}
          </Text>
        }
        renderItem={({ item }) => (
          <View style={[styles.bubbleWrap, item.role === 'user' && styles.bubbleWrapUser]}>
            <View style={[styles.bubble, item.role === 'user' ? styles.bubbleUser : styles.bubbleAi]}>
              {item.role === 'user' ? (
                <Text style={[styles.bubbleText, styles.bubbleTextUser]}>{item.content}</Text>
              ) : item.streaming && !item.content ? (
                <Text style={styles.thinkingText}>思考中···</Text>
              ) : (
                <MarkdownText text={item.content} />
              )}
            </View>
            {renderAssistantExtras(item)}
          </View>
        )}
      />

      {busy && (
        <View style={styles.busyRow}>
          <ActivityIndicator size="small" color={COLORS.accent} />
          <Text style={styles.busyText}>AI 正在结合原文思考…</Text>
        </View>
      )}

      <View style={styles.inputRow}>
        <TouchableOpacity
          style={[styles.voiceBtn, recording && styles.voiceBtnOn]}
          disabled={busy || voiceBusy}
          onPressIn={startRecording} onPressOut={stopRecording}>
          <Text style={[styles.voiceBtnText, recording && styles.voiceBtnTextOn]}>
            {voiceBusy ? '识别中' : recording ? '松开发送' : '按住说话'}
          </Text>
        </TouchableOpacity>
        <TextInput style={styles.input} placeholder={book ? '问问这本书…' : '问个阅读问题…'}
          placeholderTextColor={COLORS.faint} value={input} onChangeText={setInput}
          multiline returnKeyType="send" onSubmitEditing={() => send(input)} />
        <TouchableOpacity style={[styles.sendBtn, busy && styles.sendBtnOff]}
          disabled={busy} onPress={() => send(input)}>
          <Text style={styles.sendText}>发送</Text>
        </TouchableOpacity>
      </View>

      {modelSheetOpen && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>切换模型</Text>
            <TouchableOpacity onPress={() => setModelSheetOpen(false)} hitSlop={10}>
              <Text style={styles.clearBtn}>关闭</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.sheetHint}>
            只列与当前 API 地址同源的候选模型，切换后下一次提问生效；API Key 不显示、不会发到其他服务商。
          </Text>
          <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
            {modelCandidates.map(c => (
              <TouchableOpacity key={c.model} style={styles.pickerRow}
                onPress={() => switchModel(c.model)}>
                <Text style={[styles.pickerBook, { flex: 1 }]} numberOfLines={1}>{c.model}</Text>
                {(activeModel ? c.model === activeModel : c.current) &&
                  <Text style={styles.currentTag}>当前</Text>}
              </TouchableOpacity>
            ))}
            <View style={styles.customModelRow}>
              <TextInput style={[styles.input, { flex: 1 }]}
                placeholder="手动输入同源模型名" placeholderTextColor={COLORS.faint}
                value={customModel} onChangeText={setCustomModel}
                autoCapitalize="none" autoCorrect={false} />
              <TouchableOpacity style={styles.sendBtn}
                onPress={() => switchModel(customModel)}>
                <Text style={styles.sendText}>切换</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      )}

      {!!tplEditor && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>{tplEditor.id ? '编辑模板' : '新建模板'}</Text>
            <TouchableOpacity onPress={() => setTplEditor(null)} hitSlop={10}>
              <Text style={styles.clearBtn}>取消</Text>
            </TouchableOpacity>
          </View>
          <View style={{ paddingHorizontal: 20 }}>
            <TextInput style={styles.tplInput} placeholder="模板名称，如：人物关系图"
              placeholderTextColor={COLORS.faint} value={tplEditor.title}
              onChangeText={v => setTplEditor({ ...tplEditor, title: v })} />
            <TextInput style={[styles.tplInput, styles.tplPromptInput]}
              placeholder={'模板内容，可用 {{书名}} {{章节}} {{输入}} 占位'}
              placeholderTextColor={COLORS.faint} value={tplEditor.prompt}
              onChangeText={v => setTplEditor({ ...tplEditor, prompt: v })} multiline />
            <TouchableOpacity style={[styles.sendBtn, { alignSelf: 'flex-start', marginTop: 14 }]}
              onPress={saveTemplate}>
              <Text style={styles.sendText}>保存模板</Text>
            </TouchableOpacity>
            {!!tplEditor.id && (
              <TouchableOpacity style={{ marginTop: 18 }} onPress={deleteTemplate}>
                <Text style={styles.deleteText}>删除这个模板</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      {!!quiz && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>阅读小测</Text>
            <TouchableOpacity onPress={() => setQuiz(null)} hitSlop={10}>
              <Text style={styles.clearBtn}>关闭</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 60 }}>
            {quiz.done ? (
              <View>
                <Text style={styles.quizQ}>
                  答对 {quiz.items.length - quiz.wrongAdded}/{quiz.items.length}
                </Text>
                <Text style={styles.sheetHint}>
                  {quiz.wrongAdded
                    ? '错题 ' + quiz.wrongAdded + ' 道已进错题本，按间隔复习排期（答对 1 天→3 天→更长，答错 10 分钟后再来）。'
                    : '全部答对，没有错题入本。'}
                </Text>
                {!!quiz.wrongAdded && (
                  <TouchableOpacity style={[styles.sendBtn, { alignSelf: 'flex-start', marginTop: 16 }]}
                    onPress={() => { setQuiz(null); setWrongOpen(true); }}>
                    <Text style={styles.sendText}>去错题本复习</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : (
              <View>
                <Text style={styles.sheetHint}>
                  第 {quiz.index + 1}/{quiz.items.length} 题 · 《{book?.title}》{chapterTitle}
                </Text>
                <Text style={styles.quizQ}>{quiz.items[quiz.index].q}</Text>
                {quiz.items[quiz.index].options.map((opt, i) => {
                  const item = quiz.items[quiz.index];
                  const revealed = quiz.chosen != null;
                  const isAnswer = i === item.answer;
                  const isChosen = i === quiz.chosen;
                  return (
                    <TouchableOpacity key={i} disabled={revealed}
                      style={[styles.optionRow,
                        revealed && isAnswer && styles.optionRight,
                        revealed && isChosen && !isAnswer && styles.optionWrong]}
                      onPress={() => answerQuiz(i)}>
                      <Text style={styles.optionText}>
                        {'ABCD'[i]}. {opt}
                        {revealed && isAnswer ? '  ✓' : revealed && isChosen ? '  ✗' : ''}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                {quiz.chosen != null && (
                  <View>
                    <Text style={styles.quizExplain}>
                      {quiz.chosen === quiz.items[quiz.index].answer ? '答对了。' : '答错了，这道题会进错题本。'}
                      {quiz.items[quiz.index].explain}
                    </Text>
                    <TouchableOpacity style={[styles.sendBtn, { alignSelf: 'flex-start', marginTop: 14 }]}
                      onPress={nextQuiz}>
                      <Text style={styles.sendText}>
                        {quiz.index + 1 < quiz.items.length ? '下一题' : '完成小测'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      )}

      {wrongOpen && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>错题本</Text>
            <TouchableOpacity onPress={() => { setWrongOpen(false); setReview(null); }} hitSlop={10}>
              <Text style={styles.clearBtn}>关闭</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.sheetHint}>
            {wrong.total
              ? '待复习 ' + wrong.due + ' 道 · 共 ' + wrong.total + ' 道 · 已掌握 ' + wrong.mastered +
                ' 道。答对按 1 天→3 天→更长间隔排期，答错 10 分钟后再来。'
              : '还没有错题。做一次「阅读小测」，答错的题会自动进这里。'}
          </Text>
          <ScrollView contentContainerStyle={{ paddingBottom: 60 }}>
            {orderedWrong.map(item => {
                const active = review && review.id === item.id;
                const due = !item.mastered && (item.dueAt || 0) <= Date.now();
                return (
                  <View key={item.id} style={styles.wrongItem}>
                    <Text style={styles.wrongMeta}>
                      {item.mastered ? '已掌握' : due ? '待复习' : '已排期'} · 错 {item.wrongCount} 次
                      {item.bookTitle ? ' · 《' + item.bookTitle + '》' : ''}
                      {item.chapterTitle ? ' ' + item.chapterTitle : ''}
                    </Text>
                    <Text style={styles.quizQ}>{item.q}</Text>
                    {!active && (
                      <View style={styles.msgActions}>
                        <TouchableOpacity hitSlop={6}
                          onPress={() => setReview({ id: item.id, chosen: null, base: item })}>
                          <Text style={styles.saveNoteBtn}>开始复习</Text>
                        </TouchableOpacity>
                        {item.chapter != null && item.paragraph != null && (
                          <TouchableOpacity hitSlop={6} onPress={() => jumpToCitation({
                            chapter: item.chapter, paragraph: item.paragraph,
                            label: '第' + (item.chapter + 1) + '章·第' + (item.paragraph + 1) + '段',
                          })}>
                            <Text style={styles.saveNoteBtn}>看原文位置</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity hitSlop={6} onPress={() => deleteWrong(item)}>
                          <Text style={styles.deleteText}>删除</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                    {active && item.options.map((opt, i) => {
                      const revealed = review.chosen != null;
                      return (
                        <TouchableOpacity key={i} disabled={revealed}
                          style={[styles.optionRow,
                            revealed && i === item.answer && styles.optionRight,
                            revealed && i === review.chosen && i !== item.answer && styles.optionWrong]}
                          onPress={() => answerReview(item, i)}>
                          <Text style={styles.optionText}>
                            {'ABCD'[i]}. {opt}
                            {revealed && i === item.answer ? '  ✓' : ''}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                    {active && review.chosen != null && (
                      <View>
                        <Text style={styles.quizExplain}>
                          {review.chosen === item.answer
                            ? (review.regraded ? '已标为模糊，按较短间隔排期。' : '答对了，已按间隔排期下次复习。')
                            : '又错了，10 分钟后再来复习这道。'}
                          {item.explain}
                        </Text>
                        <View style={styles.msgActions}>
                          {review.chosen === item.answer && !review.regraded && (
                            <TouchableOpacity hitSlop={6} onPress={() => regradeReview(item)}>
                              <Text style={styles.saveNoteBtn}>其实有点模糊</Text>
                            </TouchableOpacity>
                          )}
                          <TouchableOpacity hitSlop={6} onPress={() => setReview(null)}>
                            <Text style={styles.saveNoteBtn}>完成这道</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}
                  </View>
                );
              })}
          </ScrollView>
        </View>
      )}

      {pickerOpen && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>选择一本书</Text>
            <TouchableOpacity onPress={() => setPickerOpen(false)} hitSlop={10}>
              <Text style={styles.clearBtn}>关闭</Text>
            </TouchableOpacity>
          </View>
          {picking && <ActivityIndicator size="small" color={COLORS.accent} style={{ marginVertical: 12 }} />}
          <View style={{ paddingHorizontal: 20 }}>
            <BookPicker books={shelf} value={book} title="选择一本书"
              placeholder="选择一本书" onChange={b => pickBook(b)} />
          </View>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  header: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 22 },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1 },
  subTitle: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  clearBtn: { fontSize: 14, lineHeight: 20, color: COLORS.sub, paddingBottom: 4, marginRight: 4 },
  thinkingText: { fontSize: 15, lineHeight: 24, color: COLORS.sub },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 10,
             paddingHorizontal: 20, marginTop: 12, flexWrap: 'wrap' },
  scopeSeg: { flexDirection: 'row', backgroundColor: '#EFE8D8', borderRadius: 16, padding: 3 },
  scopeBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 13 },
  scopeBtnOn: { backgroundColor: COLORS.accent },
  scopeText: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '600' },
  scopeTextOn: { color: '#fff' },
  modelChip: { maxWidth: '52%', backgroundColor: '#FFFDF7', borderRadius: 16,
               borderWidth: 0.5, borderColor: COLORS.line,
               paddingHorizontal: 12, paddingVertical: 7 },
  modelChipText: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  toolBtn: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  monthLine: { fontSize: 12, lineHeight: 17, color: COLORS.faint,
               paddingHorizontal: 22, marginTop: 8 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 12,
               paddingHorizontal: 20, marginTop: 10 },
  searchInput: { flex: 1, backgroundColor: '#FFFDF7', borderRadius: 12,
                 borderWidth: 0.5, borderColor: COLORS.line,
                 paddingHorizontal: 12, paddingVertical: 9,
                 fontSize: 14, lineHeight: 20, color: COLORS.ink },
  searchCount: { fontSize: 12, lineHeight: 17, color: COLORS.sub },
  noticeText: { fontSize: 13, lineHeight: 19, color: '#8A683C',
                paddingHorizontal: 22, marginTop: 10 },
  configCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFF3E0', borderRadius: 14,
                borderWidth: 0.5, borderColor: '#E8C87E', padding: 16 },
  configTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#8A683C' },
  configHint: { fontSize: 13, lineHeight: 20, color: '#8A683C', marginTop: 6 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 6 },
  quickChip: { paddingHorizontal: 6, paddingVertical: 11, borderRadius: 12,
               backgroundColor: COLORS.accentSoft, alignItems: 'center' },
  quickText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  sectionHead: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '700',
                 marginTop: 14, marginBottom: 8 },
  tplRow: { gap: 10, paddingRight: 8 },
  tplCard: { width: 168, backgroundColor: '#FFFDF7', borderRadius: 14,
             borderWidth: 0.5, borderColor: COLORS.line, padding: 12 },
  tplNew: { borderStyle: 'dashed', borderColor: COLORS.faint, backgroundColor: 'transparent' },
  tplTitle: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.ink },
  tplBody: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 5, minHeight: 34 },
  tplEdit: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600', marginTop: 6 },
  tplInput: { backgroundColor: '#FFFDF7', borderRadius: 12, borderWidth: 0.5,
              borderColor: COLORS.line, paddingHorizontal: 14, paddingVertical: 12,
              fontSize: 15, lineHeight: 21, color: COLORS.ink, marginTop: 12 },
  tplPromptInput: { minHeight: 140, textAlignVertical: 'top' },
  deleteText: { fontSize: 13, lineHeight: 18, color: COLORS.danger, fontWeight: '600' },
  wrongCard: { flexDirection: 'row', alignItems: 'center', marginTop: 14,
               backgroundColor: '#FFFDF7', borderRadius: 14,
               borderWidth: 0.5, borderColor: COLORS.line,
               paddingHorizontal: 16, paddingVertical: 14 },
  wrongTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink },
  wrongSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  brainCard: { flexDirection: 'row', alignItems: 'center', marginTop: 10,
               backgroundColor: COLORS.accent, borderRadius: 14,
               paddingHorizontal: 16, paddingVertical: 14 },
  brainTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#fff' },
  brainSub: { fontSize: 12, lineHeight: 17, color: '#C9D8CF', marginTop: 3 },
  brainChevron: { fontSize: 22, lineHeight: 26, color: '#fff', marginLeft: 10 },
  wrongChevron: { fontSize: 22, lineHeight: 26, color: COLORS.faint, marginLeft: 10 },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 60 },
  emptyText: { fontSize: 14, lineHeight: 22, color: COLORS.faint, textAlign: 'center',
               marginTop: 50, paddingHorizontal: 20 },
  bubbleWrap: { alignItems: 'flex-start', marginBottom: 14 },
  bubbleWrapUser: { alignItems: 'flex-end' },
  bubble: { maxWidth: '92%', minWidth: 0, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12 },
  bubbleAi: { width: '92%', backgroundColor: '#FFFDF7', borderWidth: 0.5, borderColor: COLORS.line },
  bubbleUser: { backgroundColor: COLORS.accent },
  bubbleText: { fontSize: 16, lineHeight: 26, color: COLORS.ink },
  bubbleTextUser: { color: '#fff' },
  citationRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8,
                 marginTop: 8, maxWidth: '92%' },
  citationHead: { fontSize: 12, lineHeight: 17, color: COLORS.sub, fontWeight: '700' },
  citationChip: { backgroundColor: COLORS.accentSoft, borderRadius: 12,
                  paddingHorizontal: 10, paddingVertical: 5 },
  citationText: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600' },
  usageText: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 7, maxWidth: '92%' },
  msgActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 6, marginLeft: 4 },
  saveNoteBtn: { fontSize: 12, lineHeight: 17, color: COLORS.accent },
  followRow: { marginTop: 10, maxWidth: '92%' },
  followHead: { fontSize: 12, lineHeight: 17, color: COLORS.sub, fontWeight: '700', marginBottom: 7 },
  followChip: { alignSelf: 'flex-start', backgroundColor: '#FFFDF7', borderRadius: 14,
                borderWidth: 0.5, borderColor: COLORS.line,
                paddingHorizontal: 13, paddingVertical: 8, marginBottom: 7 },
  followText: { fontSize: 13, lineHeight: 19, color: COLORS.accent },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 24, paddingBottom: 8 },
  busyText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16,
              paddingVertical: 12, borderTopWidth: 0.5, borderTopColor: COLORS.line,
              backgroundColor: '#FFFDF7' },
  voiceBtn: { backgroundColor: COLORS.accentSoft, borderRadius: 20,
              paddingHorizontal: 14, paddingVertical: 12 },
  voiceBtnOn: { backgroundColor: COLORS.accent },
  voiceBtnText: { color: COLORS.accent, fontSize: 14, lineHeight: 20, fontWeight: '700' },
  voiceBtnTextOn: { color: '#fff' },
  input: { flex: 1, backgroundColor: COLORS.paper, borderRadius: 14, paddingHorizontal: 14,
           paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink, maxHeight: 110 },
  sendBtn: { backgroundColor: COLORS.accent, borderRadius: 20, paddingHorizontal: 22, paddingVertical: 12 },
  sendBtnOff: { backgroundColor: COLORS.faint },
  pickCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 14,
              borderWidth: 0.5, borderColor: COLORS.line, padding: 16 },
  pickTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink },
  pickHint: { fontSize: 13, lineHeight: 20, color: COLORS.sub, marginTop: 6 },
  pickBtn: { alignSelf: 'flex-start', marginTop: 12, backgroundColor: COLORS.accent,
             borderRadius: 18, paddingHorizontal: 20, paddingVertical: 10 },
  pickBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  pickedRow: { flexDirection: 'row', gap: 22, paddingHorizontal: 22, marginTop: 12 },
  pickedBtn: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  pickerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
                   backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.overlayTopPad, zIndex: 20 },
  pickerHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                  paddingHorizontal: 22, paddingBottom: 10 },
  pickerTitle: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  sheetHint: { fontSize: 13, lineHeight: 20, color: COLORS.sub,
               paddingHorizontal: 22, marginBottom: 10 },
  pickerRow: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 10,
               backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
               borderColor: COLORS.line, paddingHorizontal: 16, paddingVertical: 14 },
  pickerBook: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  pickerSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  pickerChevron: { fontSize: 20, lineHeight: 24, color: COLORS.faint, marginLeft: 10 },
  currentTag: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '700' },
  customModelRow: { flexDirection: 'row', alignItems: 'center', gap: 10,
                    paddingHorizontal: 20, marginTop: 16 },
  quizQ: { fontSize: 16, lineHeight: 24, fontWeight: '600', color: COLORS.ink, marginVertical: 10 },
  optionRow: { backgroundColor: '#FFFDF7', borderRadius: 12, borderWidth: 0.5,
               borderColor: COLORS.line, paddingHorizontal: 14, paddingVertical: 12,
               marginTop: 10 },
  optionRight: { backgroundColor: COLORS.accentSoft, borderColor: COLORS.accent },
  optionWrong: { backgroundColor: '#F7E3DE', borderColor: COLORS.danger },
  optionText: { fontSize: 15, lineHeight: 22, color: COLORS.ink },
  quizExplain: { fontSize: 14, lineHeight: 22, color: COLORS.sub, marginTop: 14 },
  wrongItem: { marginHorizontal: 20, marginTop: 12, backgroundColor: '#FFFDF7',
               borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
               paddingHorizontal: 16, paddingVertical: 12 },
  wrongMeta: { fontSize: 12, lineHeight: 17, color: COLORS.sub },
  sendText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
});
