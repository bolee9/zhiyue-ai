import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert,
  ActivityIndicator,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import { listBooks, loadBookContent, loadGeneratedPodcasts, saveGeneratedPodcasts } from '../core/store';
import { isAiConfigured, getAiService } from '../core/ai';
import { synthesizeWithConfig } from '../core/tts';
import { chooseTtsPlan } from '../core/podcastGen';
import { TOPIC_SUGGESTIONS, buildDebatePrompt, parseDebate, bookColor } from '../core/roundtable';
import { COLORS } from '../theme';

/** 书架圆桌会（页内全屏，非 Modal）：2-4 本书代表辩论，可追问再辩、转播客入合集 */
export default function RoundtableScreen({ settings, onBack, onOpenSettings, onPlayEpisode }) {
  const [books, setBooks] = useState([]);
  const [selected, setSelected] = useState([]);
  const [topic, setTopic] = useState('');
  const [rounds, setRounds] = useState([]); // [{round, items:[{bookId,speaker,argument}]}]
  const [busy, setBusy] = useState('');
  const cancelRef = useRef(false);

  useEffect(() => {
    listBooks().then(list => {
      setBooks(list);
      // 默认勾选在读（有进度未读完）前 3 本
      const reading = list.filter(b => b.progress && (b.progress.chapter > 0 || b.progress.paragraph > 0));
      setSelected((reading.length >= 2 ? reading : list).slice(0, 3).map(b => b.id));
    }).catch(() => {});
  }, []);

  const toggleBook = id => {
    setSelected(sel => {
      if (sel.includes(id)) return sel.filter(x => x !== id);
      if (sel.length >= 4) { Alert.alert('最多 4 本', '圆桌会勾选 2~4 本书'); return sel; }
      return [...sel, id];
    });
  };

  const needAi = () => {
    if (isAiConfigured(settings)) return false;
    Alert.alert('尚未配置 AI 服务', '圆桌会需要 AI：请到「设置 → AI 服务」填写地址、Key 与模型名。',
      [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('ai') },
       { text: '取消', style: 'cancel' }]);
    return true;
  };

  const debate = async () => {
    if (selected.length < 2) { Alert.alert('至少选 2 本书', '勾选 2~4 本书参加圆桌会'); return; }
    if (!topic.trim()) { Alert.alert('先定辩题', '输入辩题，或点下方推荐话题'); return; }
    if (needAi()) return;
    cancelRef.current = false;
    setBusy('debate');
    try {
      const picked = [];
      for (const id of selected) {
        const b = books.find(x => x.id === id);
        let excerpt = '';
        try {
          const c = await loadBookContent(id);
          excerpt = c.chapters.slice(0, 6)
            .map(ch => '【' + ch.title + '】' + (ch.paragraphs || []).slice(0, 8).join(' '))
            .join('\n');
        } catch (e) { /* 无正文则只用书名作者 */ }
        picked.push({ id: b.id, title: b.title, author: b.author, excerpt });
      }
      const round = rounds.length + 1;
      const history = rounds.length ? rounds[rounds.length - 1].items : [];
      const reply = await getAiService(settings).ask([
        { role: 'user', content: buildDebatePrompt(picked, topic.trim(), round, history) },
      ]);
      if (cancelRef.current) return;
      const items = parseDebate(reply, picked);
      setRounds(r => [...r, { round, items }]);
    } catch (e) {
      if (!cancelRef.current) Alert.alert('辩论生成失败', e.message);
    } finally { setBusy(''); }
  };

  const toPodcast = async () => {
    const all = rounds.flatMap(r => r.items);
    if (!all.length) return;
    const plan = chooseTtsPlan(settings);
    if (plan.mode === 'none') {
      Alert.alert('尚未配置语音', '转播客需要云端语音配置（推荐硅基流动）：请到「设置 → 朗读与音色」添加。',
        [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('voice') },
         { text: '取消', style: 'cancel' }]);
      return;
    }
    cancelRef.current = false;
    setBusy('podcast');
    try {
      const voiceOf = bookId => {
        const idx = selected.indexOf(bookId);
        if (plan.mode === 'moss' || plan.fallback) return idx % 2 ? 'alex' : 'claire';
        return plan.voiceA || (plan.config && plan.config.voice) || '';
      };
      const parts = [];
      for (let i = 0; i < all.length; i++) {
        if (cancelRef.current) throw new Error('已取消');
        const cfg = plan.mode === 'moss'
          ? { ...plan.fallback.config, model: plan.fallback.model, voice: voiceOf(all[i].bookId) }
          : { ...plan.config, voice: voiceOf(all[i].bookId) };
        const uri = await synthesizeWithConfig(all[i].argument, cfg, 1, { timeoutMs: 60000 });
        parts.push(await FileSystem.readAsStringAsync(uri,
          { encoding: FileSystem.EncodingType.Base64 }));
      }
      let binary = '';
      for (const b64 of parts) binary += atob(b64);
      const dir = FileSystem.documentDirectory + 'podcast-gen/';
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      const id = 'roundtable-' + Date.now();
      const uri = dir + id + '.mp3';
      await FileSystem.writeAsStringAsync(uri, btoa(binary),
        { encoding: FileSystem.EncodingType.Base64 });
      const script = all.map((x, i) => ({
        speaker: selected.indexOf(x.bookId) % 2 ? 'B' : 'A',
        text: x.speaker + '：' + x.argument,
      }));
      const ep = {
        id, title: '圆桌会：' + topic.trim(), url: uri,
        desc: script.map(x => x.text).join('\n'), script,
        modeLabel: '圆桌会转播客', createdAt: Date.now(),
        durationSec: Math.round(all.reduce((n, x) => n + x.argument.length, 0) / 3),
      };
      const collection = await loadGeneratedPodcasts();
      await saveGeneratedPodcasts([ep, ...collection]);
      Alert.alert('已转成播客', '已加入「AI 生成播客」合集，点确定播放。', [
        { text: '播放', onPress: () => onPlayEpisode && onPlayEpisode({ name: 'AI 生成播客' }, ep, [ep, ...collection]) },
        { text: '稍后', style: 'cancel' },
      ]);
    } catch (e) {
      if (!cancelRef.current) Alert.alert('转播客失败', e.message);
    } finally { setBusy(''); }
  };

  const bookIndex = id => Math.max(0, selected.indexOf(id));

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 返回</Text></TouchableOpacity>
        <Text style={styles.title}>书架圆桌会</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 240 }}>
      <Text style={styles.hint}>勾选 2~4 本书，每本书派代表基于书中观点辩论。</Text>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>参会书籍（{selected.length}/4）</Text>
        {books.map(b => (
          <TouchableOpacity key={b.id} style={styles.bookRow} onPress={() => toggleBook(b.id)}>
            <Text style={[styles.check, selected.includes(b.id) && styles.checkOn]}>
              {selected.includes(b.id) ? '✓' : ''}
            </Text>
            <Text style={styles.bookTitle} numberOfLines={1}>{b.title}</Text>
          </TouchableOpacity>
        ))}
        {books.length === 0 && <Text style={styles.hint}>书架还没有书。</Text>}
        <Text style={[styles.cardTitle, { marginTop: 16 }]}>辩题</Text>
        <TextInput style={styles.input} value={topic} onChangeText={setTopic}
          placeholder="输入辩题，如：消费是自由还是束缚？" placeholderTextColor={COLORS.faint} />
        <View style={styles.topicRow}>
          {TOPIC_SUGGESTIONS.map(t => (
            <TouchableOpacity key={t} style={styles.topicChip} onPress={() => setTopic(t)}>
              <Text style={styles.topicText}>{t}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TouchableOpacity style={styles.primaryBtn} disabled={!!busy} onPress={debate}>
          <Text style={styles.primaryBtnText}>
            {busy === 'debate' ? '辩论生成中…' : rounds.length ? '继续追问，再辩一轮' : '开始辩论'}
          </Text>
        </TouchableOpacity>
        {!!rounds.length && (
          <TouchableOpacity style={styles.ghostBtn} disabled={!!busy} onPress={toPodcast}>
            <Text style={styles.ghostBtnText}>{busy === 'podcast' ? '合成播客中…' : '转成播客'}</Text>
          </TouchableOpacity>
        )}
        {!!busy && (
          <View style={styles.busyRow}>
            <ActivityIndicator size="small" color={COLORS.accent} />
            <TouchableOpacity hitSlop={8} onPress={() => { cancelRef.current = true; setBusy(''); }}>
              <Text style={styles.cancelText}>取消</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {rounds.map(r => (
        <View key={r.round} style={styles.card}>
          <Text style={styles.cardTitle}>第 {r.round} 轮</Text>
          {r.items.map((item, i) => (
            <View key={i} style={[styles.bubble, { borderLeftColor: bookColor(bookIndex(item.bookId)) }]}>
              <Text style={[styles.speaker, { color: bookColor(bookIndex(item.bookId)) }]}>{item.speaker}</Text>
              <Text style={styles.argument}>{item.argument}</Text>
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: COLORS.ink },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 8, paddingHorizontal: 20 },
  card: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 18 },
  cardTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink },
  bookRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10,
             borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: COLORS.line,
           textAlign: 'center', lineHeight: 22, color: '#fff', overflow: 'hidden' },
  checkOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  bookTitle: { flex: 1, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  input: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10, paddingHorizontal: 12,
           paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink, marginTop: 10,
           backgroundColor: '#fff' },
  topicRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  topicChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14, backgroundColor: '#EFE9DA' },
  topicText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  primaryBtn: { backgroundColor: COLORS.accent, borderRadius: 10, paddingVertical: 12,
                alignItems: 'center', marginTop: 16 },
  primaryBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  ghostBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10, paddingVertical: 12,
              alignItems: 'center', marginTop: 12 },
  ghostBtnText: { color: COLORS.accent, fontSize: 15, lineHeight: 21 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 14 },
  cancelText: { fontSize: 14, lineHeight: 20, color: COLORS.danger, fontWeight: '600' },
  bubble: { borderLeftWidth: 4, backgroundColor: COLORS.paper, borderRadius: 10,
            padding: 12, marginTop: 12 },
  speaker: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  argument: { fontSize: 15, lineHeight: 23, color: COLORS.ink, marginTop: 4 },
});
