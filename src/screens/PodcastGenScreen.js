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
import {
  buildScriptPrompt, parseScript, scriptStats, chooseTtsPlan, mossText,
  selectableChapters, firstContentChapterIndex, filterChaptersByQuery,
  chapterRangeLabel, buildMultiChapterPrompt, planDigestBatches,
  buildDigestPrompt, buildWholeBookPrompt, estimateGenCost, chapterText,
} from '../core/podcastGen';
import { COLORS } from '../theme';

/**
 * AI 生成双人对话播客（页内全屏，非 Modal，避免叠 Modal）：
 * 选书选章 -> AI 剧本预览微调 -> 合成（优先 MOSS-TTSD，降级双音色逐段拼接）
 * -> 落盘入库「AI 生成播客」合集，复用播客播放器（倍速/定时/后台/进度）。
 */
export default function PodcastGenScreen({ settings, initialBook, initialContent,
  onBack, onOpenSettings, onPlayEpisode }) {
  const [books, setBooks] = useState([]);
  const [book, setBook] = useState(initialBook || null);
  const [content, setContent] = useState(initialContent || null);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [mode, setMode] = useState('single'); // single | multi | whole
  const [selected, setSelected] = useState([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [script, setScript] = useState(null);
  const [step, setStep] = useState(''); // '' | script | synth | save
  const [progress, setProgress] = useState('');
  const [collection, setCollection] = useState([]);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (initialContent) {
      const first = firstContentChapterIndex(initialContent.chapters);
      setChapterIdx(first); setSelected([first]);
    }
    listBooks().then(setBooks).catch(() => {});
    loadGeneratedPodcasts().then(setCollection).catch(() => {});
  }, []);

  const pickBook = async b => {
    if (b.syncedOnly) { Alert.alert('正文未下载', '先在书架导入或下载正文再生成'); return; }
    try {
      const c = await loadBookContent(b.id);
      const first = firstContentChapterIndex(c.chapters);
      setBook(b); setContent(c); setChapterIdx(first); setSelected([first]); setScript(null);
    } catch (e) { Alert.alert('打开失败', e.message); }
  };

  const needConfig = () => {
    if (!isAiConfigured(settings)) {
      Alert.alert('尚未配置 AI 服务', '生成剧本需要 AI：请到「设置 → AI 服务」填写地址、Key 与模型名。',
        [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('ai') },
         { text: '取消', style: 'cancel' }]);
      return true;
    }
    if (chooseTtsPlan(settings).mode === 'none') {
      Alert.alert('尚未配置语音', '合成播客需要云端语音配置（推荐硅基流动）：请到「设置 → 朗读与音色」添加。',
        [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('voice') },
         { text: '取消', style: 'cancel' }]);
      return true;
    }
    return false;
  };

  const genScript = async () => {
    if (!book || !content) { Alert.alert('先选一本书', '在下方书架里选书，再选章节'); return; }
    if (needConfig()) return;
    cancelRef.current = false;
    setStep('script');
    const ai = getAiService(settings);
    try {
      let prompt;
      if (mode === 'whole') {
        const batches = planDigestBatches(content.chapters);
        if (!batches.length) { Alert.alert('没有可用的正文章节', '这本书的章节疑似只有目录/版权页'); setStep(''); return; }
        const digests = [];
        for (let i = 0; i < batches.length; i++) {
          if (cancelRef.current) { setStep(''); setProgress(''); return; }
          setProgress('1/4 正在提取各章要点 ' + (i + 1) + '/' + batches.length + '…');
          digests.push(await ai.ask([{ role: 'user', content: buildDigestPrompt(book.title, batches[i]) }]));
        }
        if (cancelRef.current) { setStep(''); setProgress(''); return; }
        setProgress('2/4 正在汇总全书精华剧本…');
        prompt = buildWholeBookPrompt(book.title, digests);
      } else if (mode === 'multi') {
        if (!selected.length) { Alert.alert('先勾选章节', '点「选章」勾选要合并的章节'); setStep(''); return; }
        setProgress('1/3 正在生成多章合并剧本…');
        const chapters = [...selected].sort((a, b) => a - b).map(i => ({
          title: content.chapters[i].title, text: chapterText(content.chapters[i]),
        }));
        prompt = buildMultiChapterPrompt(book.title, chapters);
      } else {
        setProgress('1/3 正在生成剧本…');
        const ch = content.chapters[chapterIdx];
        prompt = buildScriptPrompt(book.title, ch.title, chapterText(ch));
      }
      const reply = await ai.ask([{ role: 'user', content: prompt }]);
      if (cancelRef.current) { setStep(''); setProgress(''); return; }
      setScript(parseScript(reply));
      setProgress('');
    } catch (e) {
      Alert.alert('剧本生成失败', e.message);
      setProgress('');
    } finally { setStep(''); }
  };

  const synthesize = async () => {
    if (!script || !script.length) return;
    if (needConfig()) return;
    cancelRef.current = false;
    setStep('synth');
    const plan = chooseTtsPlan(settings);
    const synthAll = async usePlan => {
      const parts = [];
      for (let i = 0; i < script.length; i++) {
        if (cancelRef.current) throw new Error('已取消生成');
        setProgress((mode === 'whole' ? '3/4' : '2/3') + ' 正在合成 ' + (i + 1) + '/' + script.length +
          (usePlan.mode === 'moss' ? '（MOSS 双人对话）' : '（双音色拼接）'));
        const seg = script[i];
        const cfg = usePlan.mode === 'moss'
          ? { ...usePlan.config, model: usePlan.model, voice: 'claire' }
          : { ...usePlan.config, model: usePlan.model || usePlan.config.model,
              voice: seg.speaker === 'B' ? (usePlan.voiceB || usePlan.voiceA) : usePlan.voiceA };
        const text = usePlan.mode === 'moss' ? mossText(seg) : seg.text;
        const uri = await synthesizeWithConfig(text, cfg, 1, { timeoutMs: 60000 });
        parts.push(await FileSystem.readAsStringAsync(uri,
          { encoding: FileSystem.EncodingType.Base64 }));
      }
      return parts;
    };
    try {
      let parts;
      let modeLabel = plan.mode === 'moss' ? 'MOSS-TTSD 双人对话' : '双音色拼接';
      try {
        parts = await synthAll(plan);
      } catch (e) {
        if (plan.mode === 'moss' && plan.fallback && !cancelRef.current) {
          modeLabel = '双音色拼接（MOSS 不可用已降级）';
          parts = await synthAll(plan.fallback);
        } else throw e;
      }
      setStep('save'); setProgress((mode === 'whole' ? '4/4' : '3/3') + ' 正在入库…');
      let binary = '';
      for (const b64 of parts) binary += atob(b64);
      const dir = FileSystem.documentDirectory + 'podcast-gen/';
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      const id = 'gen-' + Date.now();
      const uri = dir + id + '.mp3';
      await FileSystem.writeAsStringAsync(uri, btoa(binary),
        { encoding: FileSystem.EncodingType.Base64 });
      const ch = content.chapters[chapterIdx];
      const scopeLabel = mode === 'whole' ? '全书精华'
        : mode === 'multi' ? chapterRangeLabel(selected, content.chapters)
        : (ch.title || '第' + (chapterIdx + 1) + '章');
      const ep = {
        id, title: '《' + book.title + '》' + scopeLabel,
        url: uri, desc: script.map(x => x.speaker + '：' + x.text).join('\n'),
        script, bookTitle: book.title, chapterTitle: scopeLabel, genMode: mode,
        modeLabel, createdAt: Date.now(),
        durationSec: Math.round(scriptStats(script).estMin * 60),
      };
      const next = [ep, ...collection];
      await saveGeneratedPodcasts(next);
      setCollection(next);
      setProgress('');
      Alert.alert('生成完成', '已加入「AI 生成播客」合集（' + modeLabel + '），点下方节目即可播放。');
    } catch (e) {
      if (!cancelRef.current) Alert.alert('合成失败', e.message);
      setProgress('');
    } finally { setStep(''); }
  };

  const removeEp = ep => {
    Alert.alert('删除节目', ep.title + '\n确定删除吗？', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: async () => {
        const next = collection.filter(x => x.id !== ep.id);
        await saveGeneratedPodcasts(next);
        setCollection(next);
        FileSystem.deleteAsync(ep.url, { idempotent: true }).catch(() => {});
      } },
    ]);
  };

  const stats = script ? scriptStats(script) : null;
  const busy = !!step;

  return (
    <View style={styles.root}>
          <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 返回</Text></TouchableOpacity>
        <Text style={styles.title}>AI 生成播客</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: 240 }}>

      <Text style={styles.hint}>选一章、多章或整本书，AI 改写成双人对话剧本并合成播客。</Text>

      <View style={styles.card}>
        <Text style={styles.cardTitle} numberOfLines={1} ellipsizeMode="tail">1. 选书{book ? '：' + book.title : ''}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }}>
          {books.map(b => (
            <TouchableOpacity key={b.id} onPress={() => pickBook(b)}
              style={[styles.chip, book && book.id === b.id && styles.chipOn]}>
              <Text style={[styles.chipText, book && book.id === b.id && styles.chipTextOn]}
                numberOfLines={1}>{b.title}</Text>
            </TouchableOpacity>
          ))}
          {books.length === 0 && <Text style={styles.hint}>书架还没有书，先去导入或下载。</Text>}
        </ScrollView>
        {!!content && (
          <>
            <Text style={[styles.cardTitle, { marginTop: 16 }]}>2. 生成范围</Text>
            <View style={styles.modeRow}>
              {[['single', '单章'], ['multi', '多选章节'], ['whole', '整本书 · 全书精华']].map(([k, label]) => (
                <TouchableOpacity key={k} onPress={() => { setMode(k); setScript(null); }}
                  style={[styles.modeChip, mode === k && styles.chipOn]}>
                  <Text style={[styles.chipText, mode === k && styles.chipTextOn]} numberOfLines={1}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {mode !== 'whole' && (
              <TouchableOpacity style={styles.pickBtn} onPress={() => { setPickerQuery(''); setPickerOpen(true); }}>
                <Text style={styles.pickBtnText} numberOfLines={1} ellipsizeMode="tail">
                  {mode === 'multi'
                    ? '已选 ' + selected.length + ' 章：' + (chapterRangeLabel(selected, content.chapters) || '未选') + '  ›'
                    : '当前章：' + (content.chapters[chapterIdx]?.title || '第' + (chapterIdx + 1) + '章') + '  ›'}
                </Text>
              </TouchableOpacity>
            )}
            <Text style={styles.costHint}>
              {estimateGenCost(mode, selected.length,
                mode === 'whole' ? planDigestBatches(content.chapters).length : 0).hint}
            </Text>
          </>
        )}
        <TouchableOpacity style={styles.primaryBtn} disabled={busy} onPress={genScript}>
          <Text style={styles.primaryBtnText}>{step === 'script' ? '生成剧本中…' : '生成双人剧本'}</Text>
        </TouchableOpacity>
      </View>

      {!!script && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>剧本预览（可微调）</Text>
          <Text style={styles.hint}>{stats.segments} 段 · {stats.chars} 字 · 约 {stats.estMin} 分钟</Text>
          {script.map((seg, i) => (
            <View key={i} style={styles.segRow}>
              <TouchableOpacity hitSlop={6}
                onPress={() => setScript(s => s.map((x, j) =>
                  j === i ? { ...x, speaker: x.speaker === 'A' ? 'B' : 'A' } : x))}>
                <Text style={[styles.speaker, seg.speaker === 'B' && styles.speakerB]}>{seg.speaker}</Text>
              </TouchableOpacity>
              <TextInput style={styles.segInput} multiline value={seg.text}
                onChangeText={v => setScript(s => s.map((x, j) => j === i ? { ...x, text: v } : x))} />
            </View>
          ))}
          <TouchableOpacity style={styles.primaryBtn} disabled={busy} onPress={synthesize}>
            <Text style={styles.primaryBtnText}>合成播客并入库</Text>
          </TouchableOpacity>
        </View>
      )}

      {busy && (
        <View style={styles.progressCard}>
          <ActivityIndicator size="small" color={COLORS.accent} />
          <Text style={styles.progressText}>{progress}</Text>
          <TouchableOpacity hitSlop={8} onPress={() => { cancelRef.current = true; }}>
            <Text style={styles.cancelText}>取消</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>AI 生成播客合集</Text>
        {collection.length === 0
          ? <Text style={styles.hint}>还没有生成的节目。</Text>
          : collection.map(ep => (
            <View key={ep.id} style={styles.epRow}>
              <TouchableOpacity style={{ flex: 1 }}
                onPress={() => onPlayEpisode && onPlayEpisode({ name: 'AI 生成播客' }, ep, collection)}>
                <Text style={styles.epTitle} numberOfLines={2}>{ep.title}</Text>
                <Text style={styles.hint}>{ep.modeLabel || ''} · 约 {Math.round((ep.durationSec || 0) / 60)} 分钟</Text>
              </TouchableOpacity>
              <TouchableOpacity hitSlop={8} onPress={() => removeEp(ep)}>
                <Text style={styles.deleteText}>删除</Text>
              </TouchableOpacity>
            </View>
          ))}
      </View>

      {pickerOpen && !!content && (
        <View style={styles.pickerMask}>
          <View style={styles.pickerCard}>
            <View style={styles.pickerHead}>
              <Text style={styles.cardTitle}>{mode === 'multi' ? '勾选章节' : '选择章节'}</Text>
              <TouchableOpacity hitSlop={8} onPress={() => setPickerOpen(false)}>
                <Text style={styles.back}>完成</Text>
              </TouchableOpacity>
            </View>
            <TextInput style={styles.pickerSearch} placeholder="搜索章节名或序号"
              placeholderTextColor={COLORS.sub} value={pickerQuery} onChangeText={setPickerQuery} />
            {mode === 'multi' && (
              <View style={styles.pickerTools}>
                <TouchableOpacity hitSlop={6} onPress={() => setSelected(
                  selectableChapters(content.chapters).filter(x => !x.filtered).map(x => x.index))}>
                  <Text style={styles.toolText}>全选正文章</Text>
                </TouchableOpacity>
                <TouchableOpacity hitSlop={6} onPress={() => setSelected([])}>
                  <Text style={styles.toolText}>清空</Text>
                </TouchableOpacity>
                <Text style={styles.hintInline}>已选 {selected.length} 章</Text>
              </View>
            )}
            <ScrollView style={{ maxHeight: 420 }}>
              {filterChaptersByQuery(selectableChapters(content.chapters), pickerQuery).map(item => {
                const on = mode === 'multi' ? selected.includes(item.index) : chapterIdx === item.index;
                return (
                  <TouchableOpacity key={item.index} disabled={item.filtered}
                    style={[styles.pickerRow, item.filtered && { opacity: 0.45 }]}
                    onPress={() => {
                      setScript(null);
                      if (mode === 'multi') {
                        setSelected(prev => prev.includes(item.index)
                          ? prev.filter(x => x !== item.index) : [...prev, item.index]);
                      } else { setChapterIdx(item.index); setSelected([item.index]); setPickerOpen(false); }
                    }}>
                    <Text style={[styles.checkBox, on && styles.checkBoxOn]}>{on ? '✓' : ''}</Text>
                    <Text style={styles.pickerTitle} numberOfLines={1} ellipsizeMode="tail">
                      {item.index + 1}. {item.title}
                    </Text>
                    <Text style={styles.hintInline}>
                      {item.filtered ? '已过滤·' + item.reason : Math.round(item.chars / 100) / 10 + 'k字'}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        </View>
      )}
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
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: '#EFE9DA',
          marginRight: 10, maxWidth: 220 },
  chipOn: { backgroundColor: COLORS.accent },
  chipText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  primaryBtn: { backgroundColor: COLORS.accent, borderRadius: 10, paddingVertical: 12,
                alignItems: 'center', marginTop: 16 },
  primaryBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  segRow: { flexDirection: 'row', gap: 10, marginTop: 12, alignItems: 'flex-start' },
  speaker: { width: 28, height: 28, borderRadius: 14, backgroundColor: COLORS.accentSoft,
             color: COLORS.accent, textAlign: 'center', lineHeight: 28, fontWeight: '700', overflow: 'hidden' },
  speakerB: { backgroundColor: '#EFE9DA', color: COLORS.gold },
  segInput: { flex: 1, borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
              paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, lineHeight: 22,
              color: COLORS.ink, backgroundColor: '#fff' },
  progressCard: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20,
                  marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16,
                  borderWidth: 0.5, borderColor: COLORS.line, padding: 16 },
  progressText: { flex: 1, fontSize: 14, lineHeight: 20, color: COLORS.ink },
  cancelText: { fontSize: 14, lineHeight: 20, color: COLORS.danger, fontWeight: '600' },
  epRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12,
           borderTopWidth: 0.5, borderTopColor: COLORS.line, marginTop: 8 },
  epTitle: { fontSize: 15, lineHeight: 21, color: COLORS.ink, fontWeight: '600' },
  deleteText: { fontSize: 14, lineHeight: 20, color: COLORS.danger },
  modeRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  modeChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: '#EFE9DA' },
  pickBtn: { marginTop: 12, borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
             paddingHorizontal: 14, paddingVertical: 12, backgroundColor: '#fff' },
  pickBtnText: { fontSize: 15, lineHeight: 21, color: COLORS.ink },
  costHint: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 10 },
  pickerMask: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                backgroundColor: 'rgba(30,35,30,0.45)', justifyContent: 'flex-end' },
  pickerCard: { backgroundColor: COLORS.paper, borderTopLeftRadius: 20, borderTopRightRadius: 20,
                padding: 20, paddingBottom: 36 },
  pickerHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pickerSearch: { marginTop: 14, borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
                  paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: COLORS.ink, backgroundColor: '#fff' },
  pickerTools: { flexDirection: 'row', gap: 20, alignItems: 'center', marginTop: 12 },
  toolText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  hintInline: { fontSize: 12, lineHeight: 18, color: COLORS.sub },
  pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12,
               borderTopWidth: 0.5, borderTopColor: COLORS.line },
  checkBox: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: COLORS.line,
              textAlign: 'center', lineHeight: 22, color: '#fff', overflow: 'hidden' },
  checkBoxOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  pickerTitle: { flex: 1, fontSize: 15, lineHeight: 21, color: COLORS.ink },
});
