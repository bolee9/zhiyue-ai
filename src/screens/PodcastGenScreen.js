import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert,
  ActivityIndicator, useWindowDimensions,
} from 'react-native';
import { Audio } from 'expo-av';
import { listBooks, loadBookContent } from '../core/store';
import { isAiConfigured, getAiService } from '../core/ai';
import { synthesizeWithConfig, initAudioMode } from '../core/tts';
import {
  buildScriptPrompt, buildMultiChapterPrompt, buildDigestPrompt,
  buildWholeBookPrompt, parseScript, scriptStats,
  selectableChapters, firstContentChapterIndex, filterChaptersByQuery,
  chapterRangeLabel, planDigestBatches, chapterText,
  HOST_VOICES, PODCAST_STYLES, DURATION_OPTIONS, normalizeHosts,
  chooseHostTtsPlan, segmentSynthConfig, estimateGenCostV2, sumEstimates,
  nextScriptFold, planSeason, filterBooksByQuery, introOutroPlan,
} from '../core/podcastGen';
import {
  subscribeGenQueue, enqueueGenJobs, pauseGenJob, resumeGenJob,
  cancelGenJob, retryGenJob, pauseAllGenJobs, cancelAllGenJobs,
} from '../core/podcastGenRunner';
import BookCover from '../components/BookCover';
import { COLORS } from '../theme';

const TRIAL_TEXT = '你好，这是知阅 AI 双人播客的主播试听。';

/**
 * AI 生成双人对话播客（v0.6.7 第二批）：
 * 选书（网格+搜索）→ 范围（单章/多选/整本精华/连续剧）→ 双主播+风格+时长
 * → 剧本预览微调（可折叠）→ 加入后台生成队列（可离开页面，完成后跳播客列表）。
 * 所有付费调用（AI 剧本/合成/试听/连续剧）先费用确认；试听走 TTS 缓存不重复付费。
 */
export default function PodcastGenScreen({ settings, onSettingsChange, initialBook,
  initialContent, onBack, onOpenSettings, onJumpToGenerated }) {
  const { width: screenW } = useWindowDimensions();
  const [books, setBooks] = useState([]);
  const [bookQuery, setBookQuery] = useState('');
  const [book, setBook] = useState(initialBook || null);
  const [content, setContent] = useState(initialContent || null);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [mode, setMode] = useState('single'); // single|multi|whole|season
  const [selected, setSelected] = useState([]);
  const [chapterQuery, setChapterQuery] = useState('');
  const [script, setScript] = useState(null);
  const [scriptFold, setScriptFold] = useState({ folded: false });
  const [aiActual, setAiActual] = useState(null);
  const [genningScript, setGenningScript] = useState(false);
  const [queue, setQueue] = useState([]);
  const [hostTab, setHostTab] = useState('a');
  const [hostsOpen, setHostsOpen] = useState(false);
  const [trialBusy, setTrialBusy] = useState('');
  const trialSoundRef = useRef(null);

  const hosts = normalizeHosts(settings.podcastHosts);
  const style = settings.podcastStyle || 'explain';
  const minutes = settings.podcastMinutes || 10;
  const synthMode = settings.podcastSynthMode || 'dual';
  const introOutro = settings.podcastIntroOutro !== false;
  const setSetting = patch => onSettingsChange && onSettingsChange({ ...settings, ...patch });

  useEffect(() => {
    if (initialContent) {
      const first = firstContentChapterIndex(initialContent.chapters);
      setChapterIdx(first); setSelected([first]);
    }
    listBooks().then(setBooks).catch(() => {});
    const unsub = subscribeGenQueue(q => setQueue([...q]));
    return () => {
      unsub();
      if (trialSoundRef.current) trialSoundRef.current.unloadAsync().catch(() => {});
    };
  }, []); // eslint-disable-line

  const pickBook = async b => {
    if (b.syncedOnly) { Alert.alert('正文未下载', '先在书架导入或下载正文再生成'); return; }
    try {
      const c = await loadBookContent(b.id);
      const first = firstContentChapterIndex(c.chapters);
      setBook(b); setContent(c); setChapterIdx(first); setSelected([first]);
      setScript(null); setAiActual(null);
    } catch (e) { Alert.alert('打开失败', e.message); }
  };

  const switchMode = k => {
    setMode(k); setScript(null); setAiActual(null);
    if (k === 'season' && content) {
      setSelected(selectableChapters(content.chapters)
        .filter(x => !x.filtered).map(x => x.index));
    }
  };

  const needAi = () => {
    if (isAiConfigured(settings)) return false;
    Alert.alert('尚未配置 AI 服务', '生成剧本需要 AI：请到「设置 → AI 服务」填写地址、Key 与模型名。',
      [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('ai') },
       { text: '取消', style: 'cancel' }]);
    return true;
  };
  const needTts = () => {
    const plan = chooseHostTtsPlan(settings, hosts, synthMode);
    if (plan.mode !== 'none') return false;
    Alert.alert('语音配置不足', plan.reason,
      [{ text: '去配置', onPress: () => onOpenSettings && onOpenSettings('voice') },
       { text: '取消', style: 'cancel' }]);
    return true;
  };

  const scopeLabel = () => {
    if (!content) return '';
    if (mode === 'whole') return '全书精华';
    if (mode === 'multi' || mode === 'season') return chapterRangeLabel(selected, content.chapters);
    const ch = content.chapters[chapterIdx];
    return (ch && ch.title) || ('第' + (chapterIdx + 1) + '章');
  };

  const estimate = () => {
    if (!content) return estimateGenCostV2({ mode, minutes, inputChars: 0 });
    if (mode === 'season') {
      const plan = planSeason(book.title, content.chapters, { minutes })
        .filter(p => selected.includes(p.chapterIndex));
      return sumEstimates(plan.map(p => p.estimate));
    }
    let inputChars = 0;
    if (mode === 'whole') inputChars = planDigestBatches(content.chapters).length * 10000;
    else if (mode === 'multi') {
      inputChars = Math.min(14000, selected.reduce((n, i) =>
        n + chapterText(content.chapters[i]).length, 0));
    } else inputChars = Math.min(12000, chapterText(content.chapters[chapterIdx]).length);
    return estimateGenCostV2({ mode, minutes, inputChars,
      digestBatches: mode === 'whole' ? planDigestBatches(content.chapters).length : 0 });
  };
  const est = estimate();

  const confirmPaid = (title, body, onOk) => {
    Alert.alert(title, body, [
      { text: '取消', style: 'cancel' },
      { text: '确认，开始', onPress: onOk },
    ]);
  };

  const genScript = () => {
    if (!book || !content) { Alert.alert('先选一本书', '在下方网格里选书，再选范围'); return; }
    if (mode === 'multi' && !selected.length) { Alert.alert('先勾选章节', '在章节列表里勾选要合并的章节'); return; }
    if (needAi()) return;
    confirmPaid('生成剧本（付费确认）', est.hint, async () => {
      setGenningScript(true);
      const ai = getAiService(settings);
      const actual = { aiCalls: 0, aiInputChars: 0, aiOutputChars: 0 };
      const ask = async prompt => {
        actual.aiCalls++; actual.aiInputChars += prompt.length;
        const reply = await ai.ask([{ role: 'user', content: prompt }]);
        actual.aiOutputChars += String(reply || '').length;
        return reply;
      };
      const opts = { hosts, style, minutes };
      try {
        let prompt; let source = scopeLabel();
        if (mode === 'whole') {
          const batches = planDigestBatches(content.chapters);
          if (!batches.length) throw new Error('没有可用的正文章节（疑似只有目录/版权页）');
          const digests = [];
          for (const batch of batches) {
            digests.push(await ask(buildDigestPrompt(book.title, batch)));
          }
          source = '全书精华';
          prompt = buildWholeBookPrompt(book.title, digests, opts);
        } else if (mode === 'multi') {
          const chapters = [...selected].sort((a, b) => a - b).map(i => ({
            title: content.chapters[i].title, text: chapterText(content.chapters[i]),
          }));
          source = chapters.map(c => c.title).join('、');
          prompt = buildMultiChapterPrompt(book.title, chapters, opts);
        } else {
          const ch = content.chapters[chapterIdx];
          prompt = buildScriptPrompt(book.title, ch.title, chapterText(ch), opts);
        }
        const parsed = parseScript(await ask(prompt));
        setScript(parsed.map(s => ({ ...s, source })));
        setAiActual(actual);
        setScriptFold({ folded: false });
      } catch (e) {
        Alert.alert('剧本生成失败', e.message);
      } finally { setGenningScript(false); }
    });
  };

  const enqueueSynth = () => {
    if (!script || !script.length) return;
    if (needTts()) return;
    const stats = scriptStats(script);
    confirmPaid('合成播客（付费确认）',
      '语音合成约 ' + stats.chars + ' 字（' + stats.segments + ' 段），按服务商字符单价计费。' +
      '加入后台队列后可离开本页，生成完成会提示并跳到播客列表。',
      () => {
        enqueueGenJobs([{
          kind: 'synth', bookId: book.id, bookTitle: book.title,
          coverFile: book.coverFile || '', mode,
          chapterIndices: mode === 'multi' ? selected : [chapterIdx],
          scopeLabel: scopeLabel(), hosts, style, minutes, synthMode,
          introOutro, script, aiActual, estimate: est,
        }]);
        setScriptFold(s => nextScriptFold(s, 'fold'));
        Alert.alert('已加入生成队列', '后台合成中，可离开本页；完成后自动跳到播客列表该期。');
      });
  };

  const enqueueSeason = () => {
    if (!book || !content) { Alert.alert('先选一本书', '在下方网格里选书'); return; }
    if (!selected.length) { Alert.alert('先勾选章节', '连续剧按勾选章节逐期生成'); return; }
    if (needAi() || needTts()) return;
    const plan = planSeason(book.title, content.chapters, { minutes })
      .filter(p => selected.includes(p.chapterIndex));
    const total = sumEstimates(plan.map(p => p.estimate));
    confirmPaid('连续剧整季（总费用确认）',
      '《' + book.title + '》共 ' + plan.length + ' 期，每期约 ' + minutes + ' 分钟。\n' +
      total.hint + '\n队列可暂停/取消，已生成的期保留。',
      () => {
        const seasonId = 'season-' + Date.now();
        enqueueGenJobs(plan.map(p => ({
          kind: 'full', bookId: book.id, bookTitle: book.title,
          coverFile: book.coverFile || '', mode: 'single',
          chapterIndices: [p.chapterIndex], scopeLabel: p.scopeLabel,
          hosts, style, minutes, synthMode, introOutro,
          nextPreview: p.nextPreview, seasonId,
          seasonLabel: '《' + book.title + '》连续剧', estimate: p.estimate,
        })));
        Alert.alert('连续剧已排队', '共 ' + plan.length + ' 期后台逐期生成，可离开本页，队列里可暂停/取消。');
      });
  };

  const trialHost = (hostKey, voice) => {
    const trialHosts = { ...hosts, [hostKey]: { platform: voice.platform,
      voiceId: voice.voiceId, name: hosts[hostKey].name, persona: hosts[hostKey].persona } };
    const plan = chooseHostTtsPlan(settings, trialHosts, 'dual');
    if (plan.mode === 'none') { Alert.alert('无法试听', plan.reason); return; }
    confirmPaid('主播试听（付费确认）',
      '合成短句约 ' + TRIAL_TEXT.length + ' 字，按服务商字符单价计费；' +
      '同一音色试听已缓存，重复试听不重复付费。',
      async () => {
        setTrialBusy(hostKey + voice.voiceId);
        try {
          const { config, text } = segmentSynthConfig(plan,
            { speaker: hostKey === 'b' ? 'B' : 'A', text: TRIAL_TEXT });
          const uri = await synthesizeWithConfig(text, config, 1, { timeoutMs: 30000 });
          await initAudioMode();
          if (trialSoundRef.current) {
            await trialSoundRef.current.unloadAsync().catch(() => {});
          }
          const { sound } = await Audio.Sound.createAsync({ uri }, { shouldPlay: true });
          trialSoundRef.current = sound;
          sound.setOnPlaybackStatusUpdate(st => {
            if (st.didJustFinish || st.error) sound.unloadAsync().catch(() => {});
          });
        } catch (e) { Alert.alert('试听失败', e.message); }
        finally { setTrialBusy(''); }
      });
  };

  const stats = script ? scriptStats(script) : null;
  const activeJobs = queue.filter(j =>
    ['queued', 'running', 'paused', 'failed'].includes(j.status));
  const gridW = Math.floor((screenW - 40 - 36 - 24) / 3);
  const chapterItems = content
    ? filterChaptersByQuery(selectableChapters(content.chapters), chapterQuery) : [];

  const chips = (options, value, onPick) => (
    <View style={styles.modeRow}>
      {options.map(([k, label]) => (
        <TouchableOpacity key={String(k)} onPress={() => onPick(k)}
          style={[styles.modeChip, value === k && styles.chipOn]}>
          <Text style={[styles.chipText, value === k && styles.chipTextOn]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 返回</Text></TouchableOpacity>
        <Text style={styles.title}>AI 生成播客</Text>
        <TouchableOpacity hitSlop={10} onPress={() => onJumpToGenerated && onJumpToGenerated('')}>
          <Text style={styles.headLink}>播客列表</Text>
        </TouchableOpacity>
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: 130 }}
        showsVerticalScrollIndicator={false}>
        <Text style={styles.hint}>选书和范围，配两位主播，AI 改写成双人对话并后台合成；生成完进播客「AI 生成」列表。</Text>

        {/* 步骤 1 选书：搜索 + 网格，书名完整展示不截断成一行 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>1. 选书{book ? '：《' + book.title + '》' : ''}</Text>
          <TextInput style={styles.searchInput} placeholder="搜索书名或作者"
            placeholderTextColor={COLORS.sub} value={bookQuery} onChangeText={setBookQuery} />
          <View style={styles.bookGrid}>
            {filterBooksByQuery(books, bookQuery).map(b => (
              <TouchableOpacity key={b.id} onPress={() => pickBook(b)}
                style={[styles.bookCell, { width: gridW },
                  book && book.id === b.id && styles.bookCellOn]} activeOpacity={0.85}>
                <BookCover book={b} dims={{ width: gridW - 12, height: (gridW - 12) * 4 / 3, radius: 8 }}
                  showProgress={false} />
                <Text style={styles.bookTitle} numberOfLines={3}>{b.title}</Text>
                {!!b.author && <Text style={styles.bookAuthor} numberOfLines={1}>{b.author}</Text>}
              </TouchableOpacity>
            ))}
          </View>
          {books.length === 0 && <Text style={styles.hintInline}>书架还没有书，先去导入或下载。</Text>}
          {books.length > 0 && filterBooksByQuery(books, bookQuery).length === 0 &&
            <Text style={styles.hintInline}>没有符合搜索的书</Text>}
        </View>

        {/* 双主播 + 风格 + 时长 */}
        <View style={styles.card}>
          <TouchableOpacity style={styles.foldHead} activeOpacity={0.8}
            onPress={() => setHostsOpen(v => !v)}>
            <Text style={styles.cardTitle}>
              双主播：{hosts.a.name} × {hosts.b.name}
            </Text>
            <Text style={styles.foldArrow}>{hostsOpen ? '收起 ∧' : '选音色/人设 ∨'}</Text>
          </TouchableOpacity>
          <Text style={styles.hintInline}>
            {PODCAST_STYLES.find(s => s.key === style).label} · 每期约 {minutes} 分钟 ·{' '}
            {synthMode === 'moss' ? 'MOSS 双人模型（主播音色不生效）' : '双音色逐段（音色生效）'}
          </Text>
          {hostsOpen && (
            <>
              <View style={styles.modeRow}>
                {[['a', '主播 A · ' + hosts.a.name], ['b', '主播 B · ' + hosts.b.name]].map(([k, label]) => (
                  <TouchableOpacity key={k} onPress={() => setHostTab(k)}
                    style={[styles.modeChip, hostTab === k && styles.chipOn]}>
                    <Text style={[styles.chipText, hostTab === k && styles.chipTextOn]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput style={styles.searchInput} placeholder="主播名字"
                placeholderTextColor={COLORS.sub} value={hosts[hostTab].name}
                onChangeText={v => setSetting({ podcastHosts:
                  { ...hosts, [hostTab]: { ...hosts[hostTab], name: v } } })} />
              <TextInput style={styles.searchInput} placeholder="人设，如：负责提问，爱举生活例子"
                placeholderTextColor={COLORS.sub} value={hosts[hostTab].persona}
                onChangeText={v => setSetting({ podcastHosts:
                  { ...hosts, [hostTab]: { ...hosts[hostTab], persona: v } } })} />
              <ScrollView style={styles.voiceList} showsVerticalScrollIndicator={false}
                nestedScrollEnabled>
                {HOST_VOICES.map(v => {
                  const on = hosts[hostTab].platform === v.platform &&
                    hosts[hostTab].voiceId === v.voiceId;
                  return (
                    <View key={v.platform + v.voiceId} style={styles.voiceRow}>
                      <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.8}
                        onPress={() => setSetting({ podcastHosts: { ...hosts,
                          [hostTab]: { ...hosts[hostTab], platform: v.platform,
                            voiceId: v.voiceId } } })}>
                        <Text style={[styles.voiceLabel, on && styles.voiceLabelOn]}>
                          {on ? '✓ ' : ''}{v.label}
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity hitSlop={8} activeOpacity={0.8}
                        disabled={!!trialBusy} onPress={() => trialHost(hostTab, v)}>
                        <Text style={styles.trialText}>
                          {trialBusy === hostTab + v.voiceId ? '合成中…' : '▶ 试听'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </ScrollView>
              <Text style={styles.subTitle}>搭配风格</Text>
              {chips(PODCAST_STYLES.map(s => [s.key, s.label]), style,
                v => setSetting({ podcastStyle: v }))}
              <Text style={styles.subTitle}>每期时长</Text>
              {chips(DURATION_OPTIONS.map(m => [m, m + ' 分钟']), minutes,
                v => { setSetting({ podcastMinutes: v }); setScript(null); })}
              <Text style={styles.subTitle}>合成方式</Text>
              {chips([['dual', '双音色逐段'], ['moss', 'MOSS 双人模型']], synthMode,
                v => setSetting({ podcastSynthMode: v }))}
              <Text style={styles.hintInline}>
                {synthMode === 'moss'
                  ? 'MOSS 由模型决定双人声音，主播音色不生效；分段合成，仍可单句重录。'
                  : '按两位主播音色逐段合成，支持播放页单句重录。'}
              </Text>
              <Text style={styles.subTitle}>片头片尾</Text>
              {chips([['on', '提示音'], ['off', '无']], introOutro ? 'on' : 'off',
                v => setSetting({ podcastIntroOutro: v === 'on' }))}
              <Text style={styles.hintInline}>{introOutroPlan(introOutro).label}</Text>
            </>
          )}
        </View>

        {/* 步骤 2 范围 */}
        {!!content && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>2. 生成范围</Text>
            {chips([['single', '单章'], ['multi', '多选章节'],
              ['whole', '整本精华'], ['season', '连续剧']], mode, switchMode)}
            <Text style={styles.hintInline}>
              {mode === 'whole' ? '整本书要点汇总成一期'
                : mode === 'season' ? '整本书按章排队生成一季，每期结尾预告下期'
                : mode === 'multi' ? '勾选多章合并成一期'
                : '选一章生成一期'}
              {mode !== 'whole' && selected.length
                ? ' · 已选 ' + selected.length + ' 章：' + chapterRangeLabel(selected, content.chapters)
                : ''}
            </Text>
            {mode !== 'whole' && (
              <>
                <TextInput style={styles.searchInput} placeholder="搜索章节名或序号"
                  placeholderTextColor={COLORS.sub} value={chapterQuery}
                  onChangeText={setChapterQuery} />
                {(mode === 'multi' || mode === 'season') && (
                  <View style={styles.pickerTools}>
                    <TouchableOpacity hitSlop={6} onPress={() => setSelected(
                      selectableChapters(content.chapters)
                        .filter(x => !x.filtered).map(x => x.index))}>
                      <Text style={styles.toolText}>全选正文章</Text>
                    </TouchableOpacity>
                    <TouchableOpacity hitSlop={6} onPress={() => setSelected([])}>
                      <Text style={styles.toolText}>清空</Text>
                    </TouchableOpacity>
                  </View>
                )}
                <ScrollView style={styles.chapterList} showsVerticalScrollIndicator={false}
                  nestedScrollEnabled>
                  {chapterItems.map(item => {
                    const on = mode === 'single'
                      ? chapterIdx === item.index : selected.includes(item.index);
                    return (
                      <TouchableOpacity key={item.index} disabled={item.filtered}
                        style={[styles.chapterRow, item.filtered && { opacity: 0.45 }]}
                        activeOpacity={0.8}
                        onPress={() => {
                          setScript(null); setAiActual(null);
                          if (mode === 'single') {
                            setChapterIdx(item.index); setSelected([item.index]);
                          } else {
                            setSelected(prev => prev.includes(item.index)
                              ? prev.filter(x => x !== item.index) : [...prev, item.index]);
                          }
                        }}>
                        <Text style={[styles.checkBox, on && styles.checkBoxOn]}>{on ? '✓' : ''}</Text>
                        <Text style={styles.chapterTitle} numberOfLines={2}>
                          {item.index + 1}. {item.title}
                        </Text>
                        <Text style={styles.hintInline}>
                          {item.filtered ? '已过滤·' + item.reason
                            : Math.round(item.chars / 100) / 10 + 'k字'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </>
            )}
            <Text style={styles.costHint}>{est.hint}</Text>
          </View>
        )}

        {/* 剧本预览（可折叠） */}
        {!!script && (
          <View style={styles.card}>
            <TouchableOpacity style={styles.foldHead} activeOpacity={0.8}
              onPress={() => setScriptFold(s => nextScriptFold(s, 'toggle'))}>
              <Text style={styles.cardTitle}>剧本预览（可微调）</Text>
              <Text style={styles.foldArrow}>{scriptFold.folded ? '展开 ∨' : '折叠 ∧'}</Text>
            </TouchableOpacity>
            <Text style={styles.hintInline}>
              {stats.segments} 段 · {stats.chars} 字 · 约 {stats.estMin} 分钟 · 点 A/B 换说话人
            </Text>
            {!scriptFold.folded && script.map((seg, i) => (
              <View key={i} style={styles.segRow}>
                <TouchableOpacity hitSlop={6}
                  onPress={() => setScript(s => s.map((x, j) =>
                    j === i ? { ...x, speaker: x.speaker === 'A' ? 'B' : 'A' } : x))}>
                  <Text style={[styles.speaker, seg.speaker === 'B' && styles.speakerB]}>
                    {seg.speaker}
                  </Text>
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                  <TextInput style={styles.segInput} multiline value={seg.text}
                    onChangeText={v => setScript(s => s.map((x, j) =>
                      j === i ? { ...x, text: v } : x))} />
                  {!!seg.source && <Text style={styles.segSource}>原文出处：{seg.source}</Text>}
                </View>
              </View>
            ))}
          </View>
        )}

        {/* 后台队列 */}
        {activeJobs.length > 0 && (
          <View style={styles.card}>
            <View style={styles.foldHead}>
              <Text style={styles.cardTitle}>生成队列（后台运行，可离开本页）</Text>
            </View>
            <View style={styles.pickerTools}>
              <TouchableOpacity hitSlop={6} onPress={pauseAllGenJobs}>
                <Text style={styles.toolText}>全部暂停</Text>
              </TouchableOpacity>
              <TouchableOpacity hitSlop={6} onPress={() => Alert.alert(
                '取消全部生成？', '排队与生成中的期都会取消，已生成的保留。', [
                  { text: '返回', style: 'cancel' },
                  { text: '全部取消', style: 'destructive', onPress: cancelAllGenJobs },
                ])}>
                <Text style={[styles.toolText, { color: COLORS.danger }]}>全部取消</Text>
              </TouchableOpacity>
            </View>
            {activeJobs.map(job => (
              <View key={job.id} style={styles.jobRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.jobTitle} numberOfLines={2}>
                    《{job.bookTitle}》{job.scopeLabel}
                    {job.seasonLabel ? ' · 连续剧' : ''}
                  </Text>
                  <Text style={styles.hintInline}>
                    {{ queued: '排队中', running: job.progress || '生成中…',
                      paused: '已暂停', failed: '失败：' + job.error }[job.status]}
                  </Text>
                  {job.status === 'running' && (
                    <View style={styles.jobTrack}>
                      <View style={[styles.jobFill,
                        { width: Math.round((job.progressRatio || 0) * 100) + '%' }]} />
                    </View>
                  )}
                </View>
                {job.status === 'paused' ? (
                  <TouchableOpacity hitSlop={6} onPress={() => resumeGenJob(job.id)}>
                    <Text style={styles.toolText}>继续</Text>
                  </TouchableOpacity>
                ) : job.status === 'failed' ? (
                  <TouchableOpacity hitSlop={6} onPress={() => retryGenJob(job.id)}>
                    <Text style={styles.toolText}>重试</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity hitSlop={6} onPress={() => pauseGenJob(job.id)}>
                    <Text style={styles.toolText}>暂停</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity hitSlop={6} onPress={() => cancelGenJob(job.id)}>
                  <Text style={[styles.toolText, { color: COLORS.danger }]}>取消</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* 底部固定操作条：费用估算 + 主操作始终可达 */}
      <View style={styles.stickyBar}>
        <View style={{ flex: 1 }}>
          <Text style={styles.stickyEst} numberOfLines={2}>
            {mode === 'season'
              ? '连续剧 ' + selected.length + ' 期 · 合成约 ' + (est.ttsChars || 0) + ' 字（估算）'
              : script
                ? '剧本 ' + stats.chars + ' 字 · 合成约 ' + stats.chars + ' 字（估算）'
                : '每期约 ' + minutes + ' 分钟 · 剧本/合成约 ' + (est.ttsChars || 0) + ' 字（估算）'}
          </Text>
          <Text style={styles.stickySub}>付费前会再确认 · 按服务商字符单价</Text>
        </View>
        {mode === 'season' ? (
          <TouchableOpacity style={styles.stickyBtn} activeOpacity={0.85}
            onPress={enqueueSeason}>
            <Text style={styles.stickyBtnText}>整季加入队列</Text>
          </TouchableOpacity>
        ) : script ? (
          <TouchableOpacity style={styles.stickyBtn} activeOpacity={0.85}
            onPress={enqueueSynth}>
            <Text style={styles.stickyBtnText}>合成并加入队列</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.stickyBtn, genningScript && { opacity: 0.6 }]}
            activeOpacity={0.85} disabled={genningScript} onPress={genScript}>
            {genningScript
              ? <ActivityIndicator size="small" color="#fff" />
              : <Text style={styles.stickyBtnText}>生成双人剧本</Text>}
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 64 },
  headLink: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600', width: 64, textAlign: 'right' },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: COLORS.ink },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 8, paddingHorizontal: 20 },
  hintInline: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 6 },
  card: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 18 },
  cardTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, flex: 1 },
  subTitle: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: COLORS.ink, marginTop: 14 },
  searchInput: { marginTop: 12, borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: COLORS.ink, backgroundColor: '#fff' },
  bookGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  bookCell: { padding: 6, borderRadius: 12, borderWidth: 1.5, borderColor: 'transparent' },
  bookCellOn: { borderColor: COLORS.accent, backgroundColor: COLORS.accentSoft },
  bookTitle: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink, marginTop: 7 },
  bookAuthor: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 2 },
  foldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  foldArrow: { fontSize: 13, lineHeight: 19, color: COLORS.accent, fontWeight: '600' },
  modeRow: { flexDirection: 'row', gap: 10, marginTop: 10, flexWrap: 'wrap' },
  modeChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: '#EFE9DA' },
  chipOn: { backgroundColor: COLORS.accent },
  chipText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  voiceList: { maxHeight: 260, marginTop: 8 },
  voiceRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
    borderTopWidth: 0.5, borderTopColor: COLORS.line },
  voiceLabel: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  voiceLabelOn: { color: COLORS.accent, fontWeight: '700' },
  trialText: { fontSize: 13, lineHeight: 19, color: COLORS.accent, fontWeight: '600', paddingLeft: 12 },
  chapterList: { maxHeight: 340, marginTop: 6 },
  chapterRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11,
    borderTopWidth: 0.5, borderTopColor: COLORS.line },
  checkBox: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: COLORS.line,
    textAlign: 'center', lineHeight: 22, color: '#fff', overflow: 'hidden' },
  checkBoxOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chapterTitle: { flex: 1, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  pickerTools: { flexDirection: 'row', gap: 20, alignItems: 'center', marginTop: 12 },
  toolText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  costHint: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 12 },
  segRow: { flexDirection: 'row', gap: 10, marginTop: 12, alignItems: 'flex-start' },
  speaker: { width: 28, height: 28, borderRadius: 14, backgroundColor: COLORS.accentSoft,
             color: COLORS.accent, textAlign: 'center', lineHeight: 28, fontWeight: '700', overflow: 'hidden' },
  speakerB: { backgroundColor: '#EFE9DA', color: COLORS.gold },
  segInput: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
              paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, lineHeight: 22,
              color: COLORS.ink, backgroundColor: '#fff' },
  segSource: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 4 },
  jobRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12,
    borderTopWidth: 0.5, borderTopColor: COLORS.line, marginTop: 6 },
  jobTitle: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink },
  jobTrack: { height: 4, borderRadius: 2, backgroundColor: COLORS.line, marginTop: 7, overflow: 'hidden' },
  jobFill: { height: 4, backgroundColor: COLORS.accent },
  stickyBar: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20,
    flexDirection: 'row', alignItems: 'center', gap: 14,
    backgroundColor: '#FFFDF7', borderTopWidth: 0.5, borderTopColor: COLORS.line,
    paddingHorizontal: 20, paddingTop: 12, paddingBottom: 28 },
  stickyEst: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: COLORS.ink },
  stickySub: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 1 },
  stickyBtn: { backgroundColor: COLORS.accent, borderRadius: 12,
    paddingHorizontal: 18, paddingVertical: 13, minWidth: 132, alignItems: 'center' },
  stickyBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
});
