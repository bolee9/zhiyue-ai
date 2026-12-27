import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert, Share,
  TextInput, Linking, ActivityIndicator,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import { COLORS } from '../theme';
import { loadVocab, saveVocab } from '../core/store';
import { askAi, isAiConfigured, chapterContext } from '../core/ai';
import {
  dueVocab, reviewVocab, mindmapPrompt, quizPrompt, translatePrompt,
  parseOutline, mindmapSvg, quoteCardSvg, parseQuiz,
  BUILTIN_SOURCE_UPDATES, SOURCE_UPDATE_URL, mergeSourceUpdates,
} from '../core/advanced';
import { scheduleDailyReminder, cancelDailyReminder } from '../core/reminder';

const PODCAST_FEED = 'https://bolee9.github.io/intel-podcast/feed.xml';
const PODCAST_CDN = 'https://cdn.jsdelivr.net/gh/bolee9/intel-podcast@main/feed.xml';

function Card({ title, children }) {
  return (
    <View style={styles.cardWrap}>
      <Text style={styles.section}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}
function Toggle({ label, value, onChange, hint }) {
  return (
    <TouchableOpacity style={styles.row} onPress={() => onChange(!value)}>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>{label}</Text>
        {!!hint && <Text style={styles.rowHint}>{hint}</Text>}
      </View>
      <Text style={[styles.toggle, value && styles.toggleOn]}>{value ? '已开启' : '已关闭'}</Text>
    </TouchableOpacity>
  );
}
function ActionBtn({ label, onPress, busy }) {
  return (
    <TouchableOpacity style={styles.actionBtn} onPress={onPress} disabled={busy}>
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.actionText}>{label}</Text>}
    </TouchableOpacity>
  );
}

export default function ToolboxScreen({ settings, onSettingsChange, onBack, session, position }) {
  const set = patch => onSettingsChange({ ...settings, ...patch });
  const [vocab, setVocab] = useState([]);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [showMeaning, setShowMeaning] = useState(false);
  const [busy, setBusy] = useState('');
  const [mindmapText, setMindmapText] = useState('');
  const [quiz, setQuiz] = useState(null);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [translations, setTranslations] = useState(null);
  const [quote, setQuote] = useState('');
  const [episodes, setEpisodes] = useState(null);
  const [sourceMsg, setSourceMsg] = useState('');

  useEffect(() => { loadVocab().then(setVocab); }, []);
  const due = dueVocab(vocab);
  const reviewItem = due[Math.min(reviewIdx, Math.max(0, due.length - 1))];
  const book = session?.book;
  const content = session?.content;
  const chapter = position?.chapter || 0;
  const ch = content?.chapters?.[chapter];

  const needBook = () => {
    if (!book || !ch) { Alert.alert('先打开一本书', '在书架打开书籍后，再使用本章相关功能'); return true; }
    return false;
  };
  const needAi = () => {
    if (!isAiConfigured(settings)) {
      Alert.alert('未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名');
      return true;
    }
    return false;
  };

  const doReview = async grade => {
    if (!reviewItem) return;
    const next = vocab.map(v => v.id === reviewItem.id ? reviewVocab(v, grade) : v);
    setVocab(next); await saveVocab(next);
    setShowMeaning(false);
  };

  const shareSvg = async (svg, name) => {
    const uri = FileSystem.cacheDirectory + name;
    await FileSystem.writeAsStringAsync(uri, svg);
    await Share.share({ title: name, url: uri, message: name });
  };

  const doMindmap = async () => {
    if (needBook() || needAi()) return;
    setBusy('mindmap');
    try {
      const raw = await askAi(settings, [{ role: 'user', content: mindmapPrompt(
        book.title, ch.title, chapterContext(content, chapter, 0, 6000)) }]);
      setMindmapText(raw);
    } catch (e) { Alert.alert('生成失败', e.message); }
    finally { setBusy(''); }
  };

  const doQuiz = async () => {
    if (needBook() || needAi()) return;
    setBusy('quiz');
    try {
      const raw = await askAi(settings, [{ role: 'user', content: quizPrompt(
        book.title, ch.title, chapterContext(content, chapter, 0, 6000)) }]);
      setQuiz(parseQuiz(raw)); setQuizAnswers({});
    } catch (e) { Alert.alert('出题失败', e.message); }
    finally { setBusy(''); }
  };

  const doTranslate = async () => {
    if (needBook() || needAi()) return;
    setBusy('translate');
    try {
      const paras = ch.paragraphs.slice(0, 12);
      const raw = await askAi(settings, [{ role: 'user', content: translatePrompt(paras.join('\n\n')) }]);
      const parts = raw.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
      setTranslations(paras.map((p, i) => ({ src: p, dst: parts[i] || '（译文段落对齐失败）' })));
    } catch (e) { Alert.alert('翻译失败', e.message); }
    finally { setBusy(''); }
  };

  const doIntel = async () => {
    setBusy('intel');
    try {
      let xml = '';
      try { xml = await (await fetch(PODCAST_FEED)).text(); }
      catch (e) { xml = await (await fetch(PODCAST_CDN)).text(); }
      const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8).map(m => {
        const title = (/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/.exec(m[1]) || [])[1] || '';
        const url = (/<enclosure[^>]*url="([^"]+)"/.exec(m[1]) || [])[1] || '';
        const date = (/<pubDate>([^<]+)<\/pubDate>/.exec(m[1]) || [])[1] || '';
        return { title: title.trim(), url, date };
      }).filter(x => x.title);
      if (!items.length) throw new Error('播客源暂无节目');
      setEpisodes(items);
    } catch (e) { Alert.alert('获取情报简报失败', e.message); }
    finally { setBusy(''); }
  };

  const doSourceUpdate = async () => {
    setBusy('source');
    try {
      let updates = BUILTIN_SOURCE_UPDATES;
      try {
        const res = await fetch(SOURCE_UPDATE_URL);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.sources) && data.sources.length) updates = data.sources;
        }
      } catch (e) { /* 离线用内置清单 */ }
      const { sources, added } = mergeSourceUpdates(settings.customSources, updates);
      set({ customSources: sources });
      setSourceMsg(added ? `已导入 ${added} 个合法书源，去发现页搜索吧` : '合法书源已是最新，无新增');
    } catch (e) { Alert.alert('书源更新失败', e.message); }
    finally { setBusy(''); }
  };

  const doSourceCheck = async () => {
    setBusy('check');
    const status = { ...(settings.sourceStatus || {}) };
    const lines = [];
    for (const s of settings.customSources || []) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(s.url, { signal: ctrl.signal });
        clearTimeout(timer);
        status[s.id] = { ok: res.ok, at: Date.now(), code: res.status };
        lines.push(s.name + '：' + (res.ok ? '正常' : '异常 HTTP ' + res.status));
      } catch (e) {
        status[s.id] = { ok: false, at: Date.now(), code: 0 };
        lines.push(s.name + '：无法连接（可能已失效）');
      }
    }
    set({ sourceStatus: status });
    setSourceMsg(lines.length ? lines.join('\n') : '还没有书源，先点上方导入');
    setBusy('');
  };

  const doReminder = async on => {
    try {
      if (on) {
        await scheduleDailyReminder(settings.reminderHour ?? 21, settings.reminderMinute ?? 0, book?.title);
        set({ featDailyReminder: true });
        Alert.alert('已开启', `每天 ${settings.reminderHour ?? 21}:${String(settings.reminderMinute ?? 0).padStart(2, '0')} 提醒阅读`);
      } else {
        await cancelDailyReminder();
        set({ featDailyReminder: false });
      }
    } catch (e) { Alert.alert('提醒设置失败', e.message); }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 我的</Text></TouchableOpacity>
        <Text style={styles.title}>高级工具箱</Text>
        <View style={{ width: 52 }} />
      </View>
      <Text style={styles.intro}>高级功能默认关闭，逐个开启；AI 类功能用你自填的 AI 配置，未配置会明确提示。</Text>

      <Card title="功能开关">
        <Toggle label="划词词典" hint="阅读选区菜单加「查词」，离线词典优先" value={!!settings.featDict} onChange={v => set({ featDict: v })} />
        <Toggle label="生词本" hint="查词/选区可收藏，间隔复习" value={!!settings.featVocab} onChange={v => set({ featVocab: v })} />
        <Toggle label="整本导出有声书" hint="播放页导出 MP3 分集（个人使用）" value={!!settings.featAudiobook} onChange={v => set({ featAudiobook: v })} />
        <Toggle label="睡前模式" hint="播放页定时渐弱渐慢调暗" value={!!settings.featSleep} onChange={v => set({ featSleep: v })} />
        <Toggle label="护眼提醒" hint={`连续阅读 ${settings.eyeCareMin || 30} 分钟提醒休息`} value={!!settings.featEyeCare} onChange={v => set({ featEyeCare: v })} />
        <Toggle label="横屏双页" hint="横屏时左右双页阅读" value={!!settings.featDualPage} onChange={v => set({ featDualPage: v })} />
        <Toggle label="AI 思维导图" value={!!settings.featMindmap} onChange={v => set({ featMindmap: v })} />
        <Toggle label="章节摘要片头" hint="听书进新章前先播 AI 前情提要" value={!!settings.featSummaryHead} onChange={v => set({ featSummaryHead: v })} />
        <Toggle label="阅读理解小测" value={!!settings.featQuiz} onChange={v => set({ featQuiz: v })} />
        <Toggle label="角色配音" hint="播放页 AI 标注角色多音色朗读" value={!!settings.featRoleVoicing} onChange={v => set({ featRoleVoicing: v })} />
        <Toggle label="语音陪读" hint="播放页录音提问，AI 回答并朗读" value={!!settings.featVoiceCompanion} onChange={v => set({ featVoiceCompanion: v })} />
        <Toggle label="金句卡片" hint="选区/下方生成分享图" value={!!settings.featQuoteCard} onChange={v => set({ featQuoteCard: v })} />
        <Toggle label="对照翻译" value={!!settings.featTranslation} onChange={v => set({ featTranslation: v })} />
        <Toggle label="情报中心联动" hint="在此听每日情报简报" value={!!settings.featIntel} onChange={v => set({ featIntel: v })} />
        <Toggle label="书源自动搜集" hint="合法中文源一键导入+失效检测" value={!!settings.featSourceAuto} onChange={v => set({ featSourceAuto: v })} />
      </Card>

      {!!settings.featVocab && (
        <Card title={`生词本（共 ${vocab.length} 词，待复习 ${due.length}）`}>
          {reviewItem ? (
            <View style={styles.pad}>
              <Text style={styles.vocabWord}>{reviewItem.word}</Text>
              {!!reviewItem.context && <Text style={styles.rowHint}>{reviewItem.context}</Text>}
              {showMeaning
                ? <Text style={styles.vocabMeaning}>{reviewItem.meaning || '（无释义）'}</Text>
                : <ActionBtn label="显示释义" onPress={() => setShowMeaning(true)} />}
              {showMeaning && (
                <View style={styles.btnRow}>
                  <ActionBtn label="不认识" onPress={() => doReview(0)} />
                  <ActionBtn label="模糊" onPress={() => doReview(1)} />
                  <ActionBtn label="认识" onPress={() => doReview(2)} />
                </View>
              )}
            </View>
          ) : <Text style={styles.padText}>暂无待复习生词。阅读时长按选词，点「生词」收藏。</Text>}
        </Card>
      )}

      {!!settings.featMindmap && (
        <Card title="AI 思维导图（当前章）">
          <View style={styles.pad}>
            <ActionBtn label={book ? `为《${book.title}》本章生成` : '先打开一本书'} busy={busy === 'mindmap'} onPress={doMindmap} />
            {!!mindmapText && <>
              <Text style={styles.mono}>{mindmapText}</Text>
              <ActionBtn label="导出导图 SVG 分享" onPress={() =>
                shareSvg(mindmapSvg(parseOutline(mindmapText, ch?.title || '思维导图')), 'mindmap.svg')} />
            </>}
          </View>
        </Card>
      )}

      {!!settings.featQuiz && (
        <Card title="阅读理解小测（当前章）">
          <View style={styles.pad}>
            <ActionBtn label="AI 出 3 道题" busy={busy === 'quiz'} onPress={doQuiz} />
            {(quiz || []).map((q, qi) => (
              <View key={qi} style={styles.quizBox}>
                <Text style={styles.quizQ}>{qi + 1}. {q.q}</Text>
                {q.options.map((opt, oi) => {
                  const picked = quizAnswers[qi] === oi;
                  const answered = quizAnswers[qi] !== undefined;
                  return (
                    <TouchableOpacity key={oi} style={styles.quizOpt}
                      onPress={() => setQuizAnswers(a => ({ ...a, [qi]: oi }))}>
                      <Text style={{ color: answered && oi === q.answer ? COLORS.accent
                        : picked ? COLORS.danger : COLORS.ink }}>
                        {'ABCD'[oi]}. {opt}{answered && oi === q.answer ? ' ✓' : ''}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                {quizAnswers[qi] !== undefined && !!q.explain &&
                  <Text style={styles.rowHint}>解析：{q.explain}</Text>}
              </View>
            ))}
          </View>
        </Card>
      )}

      {!!settings.featTranslation && (
        <Card title="对照翻译（当前章前 12 段）">
          <View style={styles.pad}>
            <ActionBtn label="AI 翻译本章" busy={busy === 'translate'} onPress={doTranslate} />
            {(translations || []).map((t, i) => (
              <View key={i} style={styles.quizBox}>
                <Text style={styles.transSrc}>{t.src}</Text>
                <Text style={styles.transDst}>{t.dst}</Text>
              </View>
            ))}
          </View>
        </Card>
      )}

      {!!settings.featQuoteCard && (
        <Card title="金句卡片">
          <View style={styles.pad}>
            <TextInput style={styles.input} placeholder="输入金句（或在阅读页选区点「金句」）"
              placeholderTextColor={COLORS.faint} value={quote} onChangeText={setQuote} multiline />
            <ActionBtn label="生成卡片并分享" onPress={() => {
              if (!quote.trim()) { Alert.alert('先输入金句'); return; }
              shareSvg(quoteCardSvg(quote, book?.title || '知阅 AI', book?.author), 'quote-card.svg');
            }} />
          </View>
        </Card>
      )}

      {!!settings.featIntel && (
        <Card title="情报中心简报">
          <View style={styles.pad}>
            <ActionBtn label="获取最新简报节目" busy={busy === 'intel'} onPress={doIntel} />
            {(episodes || []).map((e, i) => (
              <TouchableOpacity key={i} style={styles.quizOpt}
                onPress={() => e.url && Linking.openURL(e.url)}>
                <Text style={styles.rowLabel}>{e.title}</Text>
                <Text style={styles.rowHint}>{e.date} · 点按播放/打开</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity onPress={() => Linking.openURL(PODCAST_FEED)}>
              <Text style={styles.link}>播客订阅地址：{PODCAST_FEED}</Text>
            </TouchableOpacity>
          </View>
        </Card>
      )}

      {!!settings.featSourceAuto && (
        <Card title="书源自动搜集（合法源）">
          <View style={styles.pad}>
            <Text style={styles.rowHint}>仅导入公版/开放授权书源（中文优先），不收录盗版源。</Text>
            <ActionBtn label="一键导入合法书源更新" busy={busy === 'source'} onPress={doSourceUpdate} />
            <ActionBtn label="检测全部书源失效" busy={busy === 'check'} onPress={doSourceCheck} />
            {!!sourceMsg && <Text style={styles.mono}>{sourceMsg}</Text>}
          </View>
        </Card>
      )}

      <Card title="每日阅读提醒">
        <Toggle label="本地通知提醒" hint={`每天 ${settings.reminderHour ?? 21}:${String(settings.reminderMinute ?? 0).padStart(2, '0')}`}
          value={!!settings.featDailyReminder} onChange={doReminder} />
        <View style={[styles.btnRow, styles.pad]}>
          {[7, 12, 20, 21, 22].map(h => (
            <TouchableOpacity key={h} style={[styles.chip, settings.reminderHour === h && styles.chipOn]}
              onPress={async () => {
                set({ reminderHour: h, reminderMinute: 0 });
                if (settings.featDailyReminder) {
                  try { await scheduleDailyReminder(h, 0, book?.title); } catch (e) {}
                }
              }}>
              <Text style={settings.reminderHour === h ? styles.chipTextOn : styles.chipText}>{h}:00</Text>
            </TouchableOpacity>
          ))}
        </View>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: 56, paddingHorizontal: 22, paddingBottom: 6 },
  back: { fontSize: 16, color: COLORS.accent, width: 52 },
  title: { fontSize: 20, fontWeight: '700', color: COLORS.ink },
  intro: { fontSize: 13, lineHeight: 19, color: COLORS.sub, paddingHorizontal: 22, marginBottom: 6 },
  cardWrap: { marginHorizontal: 20, marginTop: 18 },
  section: { fontSize: 14, fontWeight: '700', color: COLORS.sub, marginBottom: 8 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5,
          borderColor: COLORS.line, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 13,
         borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  rowLabel: { fontSize: 15, color: COLORS.ink },
  rowHint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 2 },
  toggle: { fontSize: 13, color: COLORS.faint },
  toggleOn: { color: COLORS.accent, fontWeight: '700' },
  pad: { padding: 16, gap: 12 },
  padText: { padding: 16, fontSize: 14, color: COLORS.sub },
  actionBtn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 12,
               alignItems: 'center', paddingHorizontal: 14 },
  actionText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  btnRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  vocabWord: { fontSize: 26, fontWeight: '700', color: COLORS.ink },
  vocabMeaning: { fontSize: 17, lineHeight: 25, color: COLORS.accent },
  mono: { fontSize: 13, lineHeight: 20, color: COLORS.ink },
  quizBox: { borderTopWidth: 0.5, borderTopColor: COLORS.line, paddingTop: 12, gap: 8 },
  quizQ: { fontSize: 15, fontWeight: '600', color: COLORS.ink, lineHeight: 22 },
  quizOpt: { paddingVertical: 8 },
  transSrc: { fontSize: 14, lineHeight: 21, color: COLORS.sub },
  transDst: { fontSize: 15, lineHeight: 23, color: COLORS.ink },
  input: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, padding: 12,
           fontSize: 15, color: COLORS.ink, minHeight: 64, textAlignVertical: 'top' },
  link: { fontSize: 12, color: COLORS.accent, lineHeight: 18 },
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 15, backgroundColor: '#EFE9DA' },
  chipOn: { backgroundColor: COLORS.accent },
  chipText: { fontSize: 13, color: COLORS.sub },
  chipTextOn: { fontSize: 13, color: '#fff', fontWeight: '700' },
});
