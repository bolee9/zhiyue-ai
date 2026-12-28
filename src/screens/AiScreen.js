import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput, Alert,
  ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { loadAiChats, saveAiChats, clearAiChat, addNote } from '../core/store';
import { isAiConfigured, chapterContext, bookContext, READER_ACTIONS, buildMessages, getAiService } from '../core/ai';
import { COLORS } from '../theme';
import Accordion from '../components/Accordion';
import MarkdownText from '../components/MarkdownText';
import { featureOn } from '../core/remoteConfig';

/**
 * AI 助手：结合当前书籍章节原文回答。
 * props: settings, book, content, position（当前阅读会话，可为空）, pendingExplain（待解释文字）, onOpenSettings
 */
export default function AiScreen({ settings, book, content, position, pendingExplain,
  pendingAction, actions, onOpenSettings, onClose, onOpenBrain, onVoiceCompanion, remoteConfig }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const genRef = useRef(0); // 清空代次：清空后在途的 persist/回复不得复活旧消息
  const bookId = book ? book.id : 'general';
  const chapter = position ? position.chapter : 0;
  const paragraph = position ? position.paragraph : 0;
  const chapterTitle = content?.chapters?.[chapter]?.title || '';
  const configured = isAiConfigured(settings);
  const baseActions = actions || READER_ACTIONS;
  // v0.5.3 拆工具箱：思维导图/小测/语音陪读/脑洞版归位到 AI 助手快捷功能区
  const sceneActions = [
    settings.featMindmap && { key: 'mindmap', label: '本章思维导图',
      prompt: '请为本章生成思维导图：只输出 Markdown 层级列表（- 与两个空格缩进），根节点是本章主题，最多 4 层、每层不超过 6 个节点，节点文字简短。' },
    settings.featQuiz && { key: 'quiz', label: '阅读小测',
      prompt: '请根据本章出 3 道阅读理解选择题，每题 4 个选项。先只出题、不要公布答案；等我作答后再逐题公布正确答案与解析。' },
    settings.featVoiceCompanion && onVoiceCompanion && { key: 'companion', label: '语音陪读', fn: onVoiceCompanion },
    onOpenBrain && featureOn(remoteConfig, 'brain') && { key: 'brain', label: '脑洞版', fn: onOpenBrain },
  ].filter(Boolean);
  const quickActions = [...baseActions, ...sceneActions];

  useEffect(() => {
    loadAiChats().then(chats => setMessages(chats[bookId] || []));
  }, [bookId]);

  const sentActionRef = useRef(0);
  useEffect(() => {
    if (pendingExplain) setInput(pendingExplain);
  }, [pendingExplain]);
  useEffect(() => {
    if (pendingAction && pendingAction.nonce !== sentActionRef.current) {
      sentActionRef.current = pendingAction.nonce;
      send(pendingAction.prompt, pendingAction.bookLevel);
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

  const send = async (text, bookLevel) => {
    const userText = String(text || '').trim();
    if (!userText || busy) return;
    if (!configured) {
      Alert.alert('尚未配置 AI 服务',
        '请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名（OpenAI 兼容接口）。配置前不会生成任何回答。',
        [{ text: '去配置', onPress: onOpenSettings }, { text: '取消', style: 'cancel' }]);
      return;
    }
    const sendGen = genRef.current;
    const withUser = [...messages, { role: 'user', content: userText, at: Date.now() }];
    setMessages(withUser);
    setInput('');
    setBusy(true);
    try {
      const contextText = content ? chapterContext(content, chapter, paragraph) : '';
      const reply = await getAiService(settings).ask(buildMessages({
        book, chapterTitle, contextText,
        extraContext: content ? bookContext(content) : '',
        history: messages, userText,
      }));
      void bookLevel;
      const next = [...withUser, { role: 'assistant', content: reply, at: Date.now() }];
      if (genRef.current === sendGen) { setMessages(next); persist(next); }
    } catch (e) {
      const next = [...withUser,
        { role: 'assistant', content: '⚠️ ' + e.message, at: Date.now(), error: true }];
      setMessages(next);
      persist(next);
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
    Alert.alert('清空对话？', '当前书籍的 AI 对话记录将被删除，重新打开也不会恢复', [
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
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>AI 助手</Text>
          <Text style={styles.subTitle} numberOfLines={1}>
            {book ? '正在结合《' + book.title + '》' + (chapterTitle ? ' · ' + chapterTitle : '') + ' 回答'
                  : '先在书架打开一本书，AI 会结合书中内容回答'}
          </Text>
        </View>
        <TouchableOpacity onPress={clearChat} hitSlop={8}>
          <Text style={styles.clearBtn}>清空对话</Text>
        </TouchableOpacity>
        {!!onClose && (
          <TouchableOpacity onPress={onClose} hitSlop={8} style={{ marginLeft: 16 }}>
            <Text style={styles.clearBtn}>关闭</Text>
          </TouchableOpacity>
        )}
      </View>

      {!configured && (
        <TouchableOpacity style={styles.configCard} onPress={onOpenSettings}>
          <Text style={styles.configTitle}>尚未配置 AI 服务</Text>
          <Text style={styles.configHint}>
            点此到设置填写 API 地址、API Key 与模型名（OpenAI 兼容接口，如 DeepSeek、通义、OpenAI 等）。
            Key 只保存在本地。配置前 AI 不会生成任何回答。
          </Text>
        </TouchableOpacity>
      )}

      <Accordion title="AI 功能" icon="voice" count={quickActions.length}>
        <View style={styles.quickGrid}>
          {quickActions.map(a => (
            <TouchableOpacity key={a.key} style={styles.quickChip} disabled={busy}
              onPress={() => {
                if (a.fn) { a.fn(); return; }
                if (!content) {
                  Alert.alert('先打开一本书', '快捷功能需要结合当前书籍章节内容');
                } else send(a.prompt, a.bookLevel);
              }}>
              <Text style={styles.quickText}>{a.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </Accordion>

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(m, i) => String(m.at || i)}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            可以问我关于这本书的问题（支持连续追问与跨章节提问），或点上方快捷功能。
          </Text>
        }
        renderItem={({ item }) => (
          <View style={[styles.bubbleWrap, item.role === 'user' && styles.bubbleWrapUser]}>
            <View style={[styles.bubble, item.role === 'user' ? styles.bubbleUser : styles.bubbleAi]}>
              {item.role === 'user' ? (
                <Text style={[styles.bubbleText, styles.bubbleTextUser]}>{item.content}</Text>
              ) : (
                <MarkdownText text={item.content} />
              )}
            </View>
            {item.role === 'assistant' && !item.error && (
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
        <TextInput style={styles.input} placeholder="问问这本书…"
          placeholderTextColor={COLORS.faint} value={input} onChangeText={setInput}
          multiline returnKeyType="send" onSubmitEditing={() => send(input)} />
        <TouchableOpacity style={[styles.sendBtn, busy && styles.sendBtnOff]}
          disabled={busy} onPress={() => send(input)}>
          <Text style={styles.sendText}>发送</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 50 },
  header: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 22 },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1 },
  subTitle: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  clearBtn: { fontSize: 14, lineHeight: 20, color: COLORS.sub, paddingBottom: 4 },
  configCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFF3E0', borderRadius: 14,
                borderWidth: 0.5, borderColor: '#E8C87E', padding: 16 },
  configTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: '#8A683C' },
  configHint: { fontSize: 13, lineHeight: 20, color: '#8A683C', marginTop: 6 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 6 },
  quickChip: { paddingHorizontal: 15, paddingVertical: 8, borderRadius: 17, marginRight: 8,
               backgroundColor: COLORS.accentSoft, marginRight: 0 },
  quickText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 60 },
  emptyText: { fontSize: 14, lineHeight: 22, color: COLORS.faint, textAlign: 'center',
               marginTop: 50, paddingHorizontal: 20 },
  bubbleWrap: { alignItems: 'flex-start', marginBottom: 14 },
  bubbleWrapUser: { alignItems: 'flex-end' },
  bubble: { maxWidth: '86%', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12 },
  bubbleAi: { backgroundColor: '#FFFDF7', borderWidth: 0.5, borderColor: COLORS.line },
  bubbleUser: { backgroundColor: COLORS.accent },
  bubbleText: { fontSize: 15, lineHeight: 24, color: COLORS.ink },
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
  sendText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
});
