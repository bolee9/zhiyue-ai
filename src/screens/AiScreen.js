import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput, Alert,
  ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { loadAiChats, saveAiChats, clearAiChat, addNote, listBooks, loadBookContent } from '../core/store';
import { isAiConfigured, chapterContext, bookContext, READER_ACTIONS, GENERAL_ACTIONS, buildMessages, getAiService } from '../core/ai';
import { COLORS } from '../theme';
import Accordion from '../components/Accordion';
import MarkdownText from '../components/MarkdownText';
import { featureOn } from '../core/remoteConfig';
import { COUNTER_PROMPT } from '../core/roundtable';

/**
 * AI 助手：结合当前书籍章节原文回答。
 * props: settings, book, content, position（当前阅读会话，可为空）, pendingExplain（待解释文字）, onOpenSettings
 */
export default function AiScreen({ settings, book: propBook, content: propContent,
  position: propPosition, pendingExplain,
  pendingAction, actions, onOpenSettings, onClose, onOpenBrain, onVoiceCompanion, onPodcastGen, onRoundtable, remoteConfig }) {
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
  const bookId = book ? book.id : 'general';
  const chapter = position ? position.chapter : 0;
  const paragraph = position ? position.paragraph : 0;
  const chapterTitle = content?.chapters?.[chapter]?.title || '';
  const configured = isAiConfigured(settings);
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
    content && settings.featQuiz && { key: 'quiz', label: '阅读小测',
      prompt: '请根据本章出 3 道阅读理解选择题，每题 4 个选项。先只出题、不要公布答案；等我作答后再逐题公布正确答案与解析。' },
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

  const send = async (text, bookLevel, displayText) => {
    const userText = String(text || '').trim();
    if (!userText || busy) return;
    if (!configured) {
      Alert.alert('尚未配置 AI 服务',
        '请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名（OpenAI 兼容接口）。配置前不会生成任何回答。',
        [{ text: '去配置', onPress: onOpenSettings }, { text: '取消', style: 'cancel' }]);
      return;
    }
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
      setMessages(prev => prev.map((m, i) =>
        i === prev.length - 1 && m.streaming ? { ...m, content: acc } : m));
    };
    try {
      const contextText = content ? chapterContext(content, chapter, paragraph) : '';
      const svc = getAiService(settings);
      const reqMessages = buildMessages({
        book, chapterTitle, contextText,
        extraContext: content ? bookContext(content) : '',
        history: messages, userText,
      });
      void bookLevel;
      const reply = svc.askStream
        ? await svc.askStream(reqMessages, delta => { acc += delta; paint(false); })
        : await svc.ask(reqMessages);
      const next = [...withUser.slice(0, -1),
        { role: 'assistant', content: reply, at: Date.now() }];
      if (genRef.current === sendGen) { setMessages(next); persist(next); }
    } catch (e) {
      const next = [...withUser.slice(0, -1),
        { role: 'assistant', content: (acc ? acc + '\n\n' : '') + '⚠️ ' + e.message,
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
        setMessages([]); setInput('');
        await clearAiChat(bookId).catch(() => {});
      } },
      { text: '取消', style: 'cancel' },
    ]);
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

      <Accordion title="AI 功能" icon="voice" count={quickActions.length + (showBrainEntry ? 1 : 0)}
        open={aiFuncOpen} onToggle={setAiFuncOpen}>
        <View style={styles.quickGrid}>
          {quickActions.map(a => (
            <TouchableOpacity key={a.key} disabled={busy}
              style={[styles.quickChip, { flexBasis: quickActions.length <= 4 ? '48%' : '31.5%' }]}
              onPress={() => collapseAndRun(a)}>
              <Text style={styles.quickText} numberOfLines={1}>{a.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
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
        data={messages}
        keyExtractor={(m, i) => String(m.at || i)}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
{book ? '可以问我关于这本书的问题（支持连续追问与跨章节提问），或点上方快捷功能。'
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
            {item.role === 'assistant' && !item.error && !item.streaming && !!book && (
              <TouchableOpacity onPress={() => saveToNotes(item)} hitSlop={6}>
                <Text style={styles.saveNoteBtn}>保存为笔记</Text>
              </TouchableOpacity>
            )}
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
        <TextInput style={styles.input} placeholder={book ? '问问这本书…' : '问个阅读问题…'}
          placeholderTextColor={COLORS.faint} value={input} onChangeText={setInput}
          multiline returnKeyType="send" onSubmitEditing={() => send(input)} />
        <TouchableOpacity style={[styles.sendBtn, busy && styles.sendBtnOff]}
          disabled={busy} onPress={() => send(input)}>
          <Text style={styles.sendText}>发送</Text>
        </TouchableOpacity>
      </View>

      {pickerOpen && (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerHeader}>
            <Text style={styles.pickerTitle}>选择一本书</Text>
            <TouchableOpacity onPress={() => setPickerOpen(false)} hitSlop={10}>
              <Text style={styles.clearBtn}>关闭</Text>
            </TouchableOpacity>
          </View>
          {picking && <ActivityIndicator size="small" color={COLORS.accent} style={{ marginVertical: 12 }} />}
          <ScrollView contentContainerStyle={{ paddingBottom: 60 }}>
            {shelf.length === 0 && (
              <Text style={styles.emptyText}>书架还是空的，先去书架导入或在发现页找书。</Text>
            )}
            {shelf.map(b => (
              <TouchableOpacity key={b.id} style={styles.pickerRow} disabled={picking}
                onPress={() => pickBook(b)}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.pickerBook} numberOfLines={1}>{b.title}</Text>
                  <Text style={styles.pickerSub} numberOfLines={1}>
                    {[b.author, b.syncedOnly ? '正文未下载' : (b.chapters ? b.chapters + ' 章' : '')]
                      .filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <Text style={styles.pickerChevron}>›</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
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
  configCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFF3E0', borderRadius: 14,
                borderWidth: 0.5, borderColor: '#E8C87E', padding: 16 },
  configTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#8A683C' },
  configHint: { fontSize: 13, lineHeight: 20, color: '#8A683C', marginTop: 6 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 6 },
  quickChip: { paddingHorizontal: 6, paddingVertical: 11, borderRadius: 12,
               backgroundColor: COLORS.accentSoft, alignItems: 'center' },
  quickText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  brainCard: { flexDirection: 'row', alignItems: 'center', marginTop: 10,
               backgroundColor: COLORS.accent, borderRadius: 14,
               paddingHorizontal: 16, paddingVertical: 14 },
  brainTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#fff' },
  brainSub: { fontSize: 12, lineHeight: 17, color: '#C9D8CF', marginTop: 3 },
  brainChevron: { fontSize: 22, lineHeight: 26, color: '#fff', marginLeft: 10 },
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
  saveNoteBtn: { fontSize: 12, lineHeight: 17, color: COLORS.accent, marginTop: 6, marginLeft: 4 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 24, paddingBottom: 8 },
  busyText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16,
              paddingVertical: 12, borderTopWidth: 0.5, borderTopColor: COLORS.line,
              backgroundColor: '#FFFDF7' },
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
  pickerRow: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 10,
               backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
               borderColor: COLORS.line, paddingHorizontal: 16, paddingVertical: 14 },
  pickerBook: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  pickerSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  pickerChevron: { fontSize: 20, lineHeight: 24, color: COLORS.faint, marginLeft: 10 },
  sendText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
});
