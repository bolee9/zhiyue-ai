import React, { useEffect, useMemo, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator,
  TextInput, Alert, Share,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system';
import { COLORS } from '../theme';
import { loadVocab, saveVocab } from '../core/store';
import { reviewVocab } from '../core/advanced';
import {
  filterVocab, vocabBooks, flashcardQueue, vocabAiPrompt, parseAiVocab,
  vocabToCsv, vocabToAnkiTsv, isTooLongForVocab,
} from '../core/vocab';
import { getAiService, isAiConfigured } from '../core/ai';
import { speakParagraph } from '../core/tts';

/**
 * 生词本（v0.5.7 重构）：闪卡间隔复习（本轮不重复）+ 搜索/状态/按书筛选 +
 * 编辑/删除/已掌握 + TTS 发音 + AI 补全音标拼音/释义/用法 + 点书名跳原文 +
 * 导出 CSV / Anki tsv。超 20 字长句在阅读页拦截不入库。
 */
export default function VocabScreen({ settings, onBack, onOpenSource }) {
  const [vocab, setVocab] = useState(null);
  const [showMeaning, setShowMeaning] = useState(false);
  const [seenIds, setSeenIds] = useState([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [bookFilter, setBookFilter] = useState('');
  const [editing, setEditing] = useState(null);
  const [aiBusyId, setAiBusyId] = useState(null);
  const [speakingId, setSpeakingId] = useState(null);

  useEffect(() => { loadVocab().then(setVocab); }, []);
  const persist = async next => { setVocab(next); await saveVocab(next); };
  const queue = useMemo(() => (vocab ? flashcardQueue(vocab, seenIds) : []), [vocab, seenIds]);
  const item = queue[0];
  const dueTotal = useMemo(() => (vocab ? flashcardQueue(vocab, []).length : 0), [vocab]);
  const books = useMemo(() => vocabBooks(vocab || []), [vocab]);
  const filtered = useMemo(() => filterVocab(vocab || [],
    { query, status, bookTitle: bookFilter }), [vocab, query, status, bookFilter]);

  const review = async grade => {
    if (!item) return;
    const next = vocab.map(v => (v.id === item.id ? reviewVocab(v, grade) : v));
    setSeenIds(ids => [...ids, item.id]);
    setShowMeaning(false);
    await persist(next);
  };
  const speak = v => {
    setSpeakingId(v.id);
    speakParagraph(v.word, settings || {}, {
      onDone: () => setSpeakingId(null),
      onError: e => { setSpeakingId(null); Alert.alert('发音失败', String(e && e.message || e)); },
      onFallback: () => {},
    });
  };
  const aiFill = async v => {
    if (!isAiConfigured(settings)) {
      Alert.alert('尚未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、API Key 和模型名后再补全。');
      return;
    }
    setAiBusyId(v.id);
    try {
      const raw = await getAiService(settings).ask([
        { role: 'system', content: '你是词典编辑，只输出要求的 JSON。' },
        { role: 'user', content: vocabAiPrompt(v) },
      ]);
      const filled = parseAiVocab(raw);
      await persist(vocab.map(x => (x.id === v.id ? { ...x, ...filled } : x)));
    } catch (e) { Alert.alert('AI 补全失败', e.message); }
    finally { setAiBusyId(null); }
  };
  const saveEdit = async () => {
    if (!editing) return;
    if (isTooLongForVocab(editing.word)) {
      Alert.alert('词条太长', '超过 20 字不适合做生词，建议改用划线笔记收藏整句。');
      return;
    }
    await persist(vocab.map(v => (v.id === editing.id ? { ...v, ...editing } : v)));
    setEditing(null);
  };
  const exportFile = async kind => {
    const list = filtered.length ? filtered : (vocab || []);
    if (!list.length) { Alert.alert('暂无生词', '先在阅读时选中词语加入生词本。'); return; }
    const isCsv = kind === 'csv';
    const uri = FileSystem.cacheDirectory + (isCsv ? 'zhiyue-vocab.csv' : 'zhiyue-vocab-anki.tsv');
    await FileSystem.writeAsStringAsync(uri, isCsv ? '\ufeff' + vocabToCsv(list) : vocabToAnkiTsv(list));
    await Share.share({ title: isCsv ? '生词本 CSV' : '生词本 Anki', url: uri }).catch(() => {});
  };
  const openSource = v => {
    if (!v.bookId && !v.bookTitle) { Alert.alert('无出处', '这条生词没有记录出处书籍。'); return; }
    onOpenSource && onOpenSource(v);
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 我的</Text></TouchableOpacity>
        <Text style={styles.title}>生词本</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 120 }}>
        {vocab === null ? <ActivityIndicator color={COLORS.accent} style={{ marginTop: 60 }} /> : (
          <>
            <Text style={styles.intro}>
              共 {vocab.length} 词 · 待复习 {dueTotal} 词 · 已掌握 {vocab.filter(v => v.mastered).length} 词。阅读时选中词语（20 字内）加入。
            </Text>
            <View style={styles.card}>
              {item ? (
                <View style={styles.pad}>
                  <Text style={styles.flashMeta}>闪卡复习 {seenIds.length + 1} / {seenIds.length + queue.length}</Text>
                  <View style={styles.wordRow}>
                    <Text style={styles.word}>{item.word}</Text>
                    <TouchableOpacity hitSlop={10} onPress={() => speak(item)}>
                      <Ionicons name={speakingId === item.id ? 'volume-high' : 'volume-medium-outline'} size={26} color={COLORS.accent} />
                    </TouchableOpacity>
                  </View>
                  {!!item.phonetic && <Text style={styles.phonetic}>{item.phonetic}</Text>}
                  {!!item.context && item.context !== item.word && (
                    <Text style={styles.hint} numberOfLines={2}>{item.context}</Text>
                  )}
                  {showMeaning ? (
                    <>
                      <Text style={styles.meaning}>{item.meaning || '（无释义，可在下方 AI 补全）'}</Text>
                      {!!item.usage && <Text style={styles.usage}>{item.usage}</Text>}
                      <View style={styles.btnRow}>
                        {[['不认识', 0], ['模糊', 1], ['认识', 2]].map(([label, grade]) => (
                          <TouchableOpacity key={label} style={[styles.btn, styles.btnFlex]} onPress={() => review(grade)}>
                            <Text style={styles.btnText}>{label}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </>
                  ) : (
                    <TouchableOpacity style={styles.btn} onPress={() => setShowMeaning(true)}>
                      <Text style={styles.btnText}>显示释义</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ) : (
                <View style={styles.pad}>
                  <Text style={styles.padText}>
                    {dueTotal === 0 && seenIds.length === 0 ? '暂无待复习生词。' : '本轮复习完成，已按间隔重复排期。'}
                  </Text>
                  {seenIds.length > 0 && (
                    <TouchableOpacity style={styles.btn} onPress={() => { setSeenIds([]); setShowMeaning(false); }}>
                      <Text style={styles.btnText}>再复习一轮到期词</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>

            <View style={styles.searchWrap}>
              <TextInput style={styles.searchInput} value={query} onChangeText={setQuery}
                placeholder="搜索生词 / 释义 / 书名" placeholderTextColor={COLORS.faint} returnKeyType="search" />
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {[{ k: 'all', l: '全部状态' }, { k: 'due', l: '待复习' }, { k: 'mastered', l: '已掌握' }].map(c => (
                <TouchableOpacity key={c.k} onPress={() => setStatus(c.k)}
                  style={[styles.chip, status === c.k && styles.chipOn]}>
                  <Text style={[styles.chipText, status === c.k && styles.chipTextOn]}>{c.l}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow2}>
              <TouchableOpacity onPress={() => setBookFilter('')} style={[styles.chip, !bookFilter && styles.chipOn]}>
                <Text style={[styles.chipText, !bookFilter && styles.chipTextOn]}>全部书籍</Text>
              </TouchableOpacity>
              {books.map(b => (
                <TouchableOpacity key={b} onPress={() => setBookFilter(b)}
                  style={[styles.chip, bookFilter === b && styles.chipOn]}>
                  <Text style={[styles.chipText, bookFilter === b && styles.chipTextOn]} numberOfLines={1}>{b}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={styles.exportRow}>
              <TouchableOpacity style={styles.exportBtn} onPress={() => exportFile('csv')}>
                <Text style={styles.exportText}>导出 CSV</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.exportBtn} onPress={() => exportFile('anki')}>
                <Text style={styles.exportText}>导出 Anki tsv</Text>
              </TouchableOpacity>
              <Text style={styles.exportHint}>将导出当前筛选的 {filtered.length} 词，点按钮后选保存位置</Text>
            </View>

            <View style={styles.card}>
              {filtered.length === 0 && <Text style={styles.padText}>没有符合条件的生词。</Text>}
              {filtered.map((v, i) => (
                <View key={v.id || i} style={[styles.row, i < filtered.length - 1 && styles.rowBorder]}>
                  {editing && editing.id === v.id ? (
                    <View style={{ gap: 8 }}>
                      {[['word', '单词'], ['phonetic', '音标 / 拼音'], ['meaning', '释义'],
                        ['usage', '语境用法'], ['context', '原文语境']].map(([k, label]) => (
                        <TextInput key={k} style={styles.editInput} value={editing[k] || ''}
                          placeholder={label} placeholderTextColor={COLORS.faint}
                          multiline={k === 'usage' || k === 'context'}
                          onChangeText={t => setEditing(e => ({ ...e, [k]: t }))} />
                      ))}
                      <View style={styles.btnRow}>
                        <TouchableOpacity style={[styles.btn, styles.btnFlex]} onPress={saveEdit}>
                          <Text style={styles.btnText}>保存</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.btnGhost, styles.btnFlex]} onPress={() => setEditing(null)}>
                          <Text style={styles.btnGhostText}>取消</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    <>
                      <View style={styles.wordRow}>
                        <Text style={styles.rowWord}>{v.word}</Text>
                        {!!v.phonetic && <Text style={styles.phonetic}>{v.phonetic}</Text>}
                        {v.mastered && (
                          <View style={styles.masteredBadge}><Text style={styles.masteredText}>已掌握</Text></View>
                        )}
                        <View style={{ flex: 1 }} />
                        <TouchableOpacity hitSlop={8} onPress={() => speak(v)}>
                          <Ionicons name={speakingId === v.id ? 'volume-high' : 'volume-medium-outline'} size={21} color={COLORS.accent} />
                        </TouchableOpacity>
                      </View>
                      <Text style={styles.rowMeaning}>{v.meaning || '（无释义）'}</Text>
                      {!!v.usage && <Text style={styles.usage}>{v.usage}</Text>}
                      {!!v.context && v.context !== v.word && (
                        <Text style={styles.hint} numberOfLines={2}>{v.context}</Text>
                      )}
                      <View style={styles.actionRow}>
                        {!!v.bookTitle && (
                          <TouchableOpacity hitSlop={6} onPress={() => openSource(v)}>
                            <Text style={styles.sourceLink} numberOfLines={1}>《{v.bookTitle}》›</Text>
                          </TouchableOpacity>
                        )}
                        <View style={{ flex: 1 }} />
                        {(!v.meaning || !v.phonetic) && (
                          <TouchableOpacity hitSlop={6} disabled={aiBusyId === v.id} onPress={() => aiFill(v)}>
                            <Text style={styles.actionText}>{aiBusyId === v.id ? 'AI 补全中…' : 'AI 补全'}</Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity hitSlop={6} onPress={() => setEditing({
                          id: v.id, word: v.word, phonetic: v.phonetic || '',
                          meaning: v.meaning || '', usage: v.usage || '', context: v.context || '',
                        })}>
                          <Text style={styles.actionText}>编辑</Text>
                        </TouchableOpacity>
                        <TouchableOpacity hitSlop={6} onPress={() => persist(
                          vocab.map(x => (x.id === v.id ? { ...x, mastered: !x.mastered } : x)))}>
                          <Text style={styles.actionText}>{v.mastered ? '取消掌握' : '已掌握'}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity hitSlop={6} onPress={() => Alert.alert(
                          '删除生词', '确定删除「' + v.word + '」？', [
                            { text: '删除', style: 'destructive',
                              onPress: () => persist(vocab.filter(x => x.id !== v.id)) },
                            { text: '取消', style: 'cancel' },
                          ])}>
                          <Text style={[styles.actionText, { color: COLORS.danger }]}>删除</Text>
                        </TouchableOpacity>
                      </View>
                    </>
                  )}
                </View>
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, color: COLORS.accent, width: 52 },
  title: { fontSize: 20, fontWeight: '700', color: COLORS.ink },
  intro: { fontSize: 13, lineHeight: 19, color: COLORS.sub, paddingHorizontal: 22, marginTop: 8 },
  card: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, overflow: 'hidden' },
  pad: { padding: 18, gap: 12 },
  padText: { padding: 18, fontSize: 14, lineHeight: 21, color: COLORS.sub },
  flashMeta: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  wordRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  word: { fontSize: 28, lineHeight: 36, fontWeight: '700', color: COLORS.ink },
  phonetic: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  meaning: { fontSize: 17, lineHeight: 25, color: COLORS.accent },
  usage: { fontSize: 14, lineHeight: 21, color: COLORS.ink, marginTop: 4 },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 3 },
  btnRow: { flexDirection: 'row', gap: 10 },
  btn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 18, alignItems: 'center' },
  btnFlex: { flex: 1 },
  btnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  btnGhost: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  btnGhostText: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  searchWrap: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 12, borderWidth: 0.5, borderColor: COLORS.line, paddingHorizontal: 14 },
  searchInput: { paddingVertical: 12, fontSize: 16, lineHeight: 22, color: COLORS.ink },
  chipRow: { paddingHorizontal: 20, paddingTop: 14, gap: 10, alignItems: 'center' },
  chipRow2: { paddingHorizontal: 20, paddingTop: 10, gap: 10, alignItems: 'center' },
  chip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 7, maxWidth: 180 },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { fontSize: 13, lineHeight: 18, color: COLORS.ink },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  chipDivider: { width: 1, height: 20, backgroundColor: COLORS.line, marginHorizontal: 2 },
  exportRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, paddingHorizontal: 20, marginTop: 16 },
  exportBtn: { borderWidth: 1, borderColor: COLORS.accent, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 7 },
  exportText: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  exportHint: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  rowBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  rowWord: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  rowMeaning: { fontSize: 14, lineHeight: 20, color: COLORS.ink, marginTop: 3 },
  masteredBadge: { backgroundColor: COLORS.accentSoft, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  masteredText: { fontSize: 11, lineHeight: 15, color: COLORS.accent, fontWeight: '700' },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 12 },
  sourceLink: { fontSize: 13, lineHeight: 18, color: COLORS.accent, maxWidth: 150 },
  actionText: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  editInput: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, lineHeight: 21, color: COLORS.ink, backgroundColor: '#fff' },
});
