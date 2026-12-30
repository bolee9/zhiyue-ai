import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert, Share,
  TextInput, ActivityIndicator,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { Audio } from 'expo-av';
import { initAudioMode } from '../core/tts';
import { COLORS } from '../theme';
import { loadStats, listBooks } from '../core/store';
import { askAi, isAiConfigured, chapterContext, bookContext } from '../core/ai';
import { formatDuration } from '../core/stats';
import {
  BRAIN_FEATURES, BRAIN_KEYS, brainChatKey,
  parseCharacters, parseRelationGraph, parseDebate,
  charactersPrompt, buildCharacterMessages, relationGraphPrompt,
  rewritePrompt, debatePrompt, classifyScene,
  generateAmbienceWav, bytesToBase64, layoutGraph, edgeGeometry,
  relationGraphSvg, addRewrite, removeRewrite,
  annualReport, annualReportText,
} from '../core/brain';
import { featureOn } from '../core/remoteConfig';
const FLAG_OF = {
  featBrainChat: 'brainChat', featBrainScene: 'brainScene', featBrainGraph: 'brainGraph',
  featBrainRewrite: 'brainRewrite', featBrainDebate: 'brainDebate', featBrainReport: 'brainReport',
};

/**
 * v0.5 脑洞版：可选模块全部默认关，在本页逐个开启才可用。
 * AI 类功能用用户自填 OpenAI 兼容配置（core/ai），未配置明确提示、绝不假装；
 * 每次生成都由用户手动触发（云端按次调用）。无书时年度报告/辩论仍可用，
 * 其余提示先打开书。
 */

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
function ActionBtn({ label, onPress, busy, ghost }) {
  return (
    <TouchableOpacity style={[styles.actionBtn, ghost && styles.ghostBtn]}
      onPress={onPress} disabled={busy}>
      {busy ? <ActivityIndicator color={ghost ? COLORS.accent : '#fff'} />
        : <Text style={ghost ? styles.ghostText : styles.actionText}>{label}</Text>}
    </TouchableOpacity>
  );
}
function Chip({ label, on, onPress }) {
  return (
    <TouchableOpacity style={[styles.chip, on && styles.chipOn]} onPress={onPress}>
      <Text style={on ? styles.chipTextOn : styles.chipText}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function BrainScreen({ settings, onSettingsChange, onBack, session, position, remoteConfig }) {
  const set = patch => onSettingsChange({ ...settings, ...patch });
  const book = session?.book;
  const content = session?.content;
  const chapter = position?.chapter || 0;
  const paragraph = position?.paragraph || 0;
  const ch = content?.chapters?.[chapter];
  const aiReady = isAiConfigured(settings);
  const remoteOn = key => featureOn(remoteConfig, FLAG_OF[key]);
  const visibleFeatures = BRAIN_FEATURES.filter(f => remoteOn(f.key));

  const [busy, setBusy] = useState('');
  // 人物聊天
  const [scope, setScope] = useState('chapter'); // chapter | book
  const [characters, setCharacters] = useState([]);
  const [activeChar, setActiveChar] = useState(null);
  const [chatHistory, setChatHistory] = useState([]);
  const [chatInput, setChatInput] = useState('');
  // 场景氛围
  const [scene, setScene] = useState(null);
  const [ambienceOn, setAmbienceOn] = useState(false);
  const soundRef = useRef(null);
  // 关系图谱
  const [graph, setGraph] = useState(null);
  // 结局改写
  const [rewriteDir, setRewriteDir] = useState('');
  const [rewrites, setRewrites] = useState([]);
  const [openRewriteId, setOpenRewriteId] = useState('');
  // 辩论
  const [debateTopic, setDebateTopic] = useState('');
  const [debate, setDebate] = useState(null);
  // 年度报告
  const thisYear = new Date().getFullYear();
  const [reportYear, setReportYear] = useState(thisYear);
  const [report, setReport] = useState(null);

  useEffect(() => {
    AsyncStorage.getItem(BRAIN_KEYS.rewrites)
      .then(raw => { if (raw) setRewrites(JSON.parse(raw)); })
      .catch(() => {});
    return () => { stopAmbience(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { refreshReport(reportYear); }, [reportYear]); // eslint-disable-line

  const needBook = () => {
    if (!book || !ch) { Alert.alert('先打开一本书', '在书架打开书籍后，再使用本章相关功能'); return true; }
    return false;
  };
  const needAi = () => {
    if (!aiReady) {
      Alert.alert('未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名。未配置时不会生成任何假内容。');
      return true;
    }
    return false;
  };
  const contextForScope = () => (scope === 'book'
    ? bookContext(content, 8000)
    : chapterContext(content, chapter, paragraph, 6000));

  /* ---------- 1. 和书中人物聊天 ---------- */
  const doExtractCharacters = async () => {
    if (needBook() || needAi()) return;
    setBusy('characters');
    try {
      const raw = await askAi(settings, [{ role: 'user', content: charactersPrompt(
        book.title, ch.title, contextForScope(), scope) }]);
      setCharacters(parseCharacters(raw));
      setActiveChar(null); setChatHistory([]);
    } catch (e) { Alert.alert('抽取人物失败', e.message); }
    finally { setBusy(''); }
  };

  const pickCharacter = async character => {
    setActiveChar(character);
    try {
      const raw = await AsyncStorage.getItem(BRAIN_KEYS.chats);
      const all = raw ? JSON.parse(raw) : {};
      setChatHistory(all[brainChatKey(book.id, character.name)] || []);
    } catch (e) { setChatHistory([]); }
  };

  const saveChat = async history => {
    try {
      const raw = await AsyncStorage.getItem(BRAIN_KEYS.chats);
      const all = raw ? JSON.parse(raw) : {};
      all[brainChatKey(book.id, activeChar.name)] = history.slice(-40);
      await AsyncStorage.setItem(BRAIN_KEYS.chats, JSON.stringify(all));
    } catch (e) { /* 本地保存失败不打断对话 */ }
  };

  const doSendChat = async () => {
    const text = chatInput.trim();
    if (!text || !activeChar) return;
    if (needBook() || needAi()) return;
    const nextHistory = [...chatHistory, { role: 'user', content: text, at: Date.now() }];
    setChatHistory(nextHistory);
    setChatInput('');
    setBusy('chat');
    try {
      const reply = await askAi(settings, buildCharacterMessages({
        book, character: activeChar, chapterTitle: ch.title,
        contextText: contextForScope(), history: chatHistory, userText: text,
      }));
      const done = [...nextHistory, { role: 'assistant', content: reply, at: Date.now() }];
      setChatHistory(done);
      await saveChat(done);
    } catch (e) {
      Alert.alert('对话失败', e.message);
      setChatHistory(chatHistory);
      setChatInput(text);
    } finally { setBusy(''); }
  };

  /* ---------- 2. 场景氛围（本地规则 + 合成音效，非 AI 生成图） ---------- */
  async function stopAmbience() {
    const sound = soundRef.current;
    soundRef.current = null;
    setAmbienceOn(false);
    if (sound) { try { await sound.stopAsync(); await sound.unloadAsync(); } catch (e) {} }
  }

  const doScene = async () => {
    if (needBook()) return;
    const text = ch.paragraphs.filter(p => !String(p).startsWith('\u0001IMG:')).join('\n');
    const result = classifyScene(text);
    setScene(result);
    setBusy('scene');
    try {
      await stopAmbience();
      const wav = generateAmbienceWav(result.sound, 12, 22050);
      const uri = FileSystem.cacheDirectory + 'brain-ambience-' + result.sound + '.wav';
      await FileSystem.writeAsStringAsync(uri, bytesToBase64(wav),
        { encoding: FileSystem.EncodingType.Base64 });
      await initAudioMode(); // 播放模式走扬声器，防录音后听筒残留
      const { sound } = await Audio.Sound.createAsync(
        { uri }, { shouldPlay: true, isLooping: true, volume: 0.6 });
      soundRef.current = sound;
      setAmbienceOn(true);
    } catch (e) {
      Alert.alert('氛围音效播放失败', e.message + '（场景识别结果仍可查看）');
    } finally { setBusy(''); }
  };

  /* ---------- 3. 人物关系图谱 ---------- */
  const doGraph = async () => {
    if (needBook() || needAi()) return;
    setBusy('graph');
    try {
      const raw = await askAi(settings, [{ role: 'user', content: relationGraphPrompt(
        book.title, ch.title, contextForScope(), scope) }]);
      setGraph(parseRelationGraph(raw));
    } catch (e) { Alert.alert('生成图谱失败', e.message); }
    finally { setBusy(''); }
  };

  const shareSvg = async (svg, name) => {
    const uri = FileSystem.cacheDirectory + name;
    await FileSystem.writeAsStringAsync(uri, svg);
    await Share.share({ title: name, url: uri, message: name });
  };

  /* ---------- 4. 结局改写分支 ---------- */
  const doRewrite = async () => {
    if (needBook() || needAi()) return;
    const direction = rewriteDir.trim();
    if (!direction) { Alert.alert('先输入改写方向', '例如：如果主角在关键时刻选择了离开'); return; }
    setBusy('rewrite');
    try {
      const text = await askAi(settings, [{ role: 'user', content: rewritePrompt(
        book.title, ch.title, direction, chapterContext(content, chapter, paragraph, 6000)) }]);
      const next = addRewrite(rewrites, {
        bookId: book.id, bookTitle: book.title, direction, text, at: Date.now(),
      });
      setRewrites(next);
      setOpenRewriteId(next[0].id);
      await AsyncStorage.setItem(BRAIN_KEYS.rewrites, JSON.stringify(next));
    } catch (e) { Alert.alert('改写失败', e.message); }
    finally { setBusy(''); }
  };

  const doDeleteRewrite = async id => {
    const next = removeRewrite(rewrites, id);
    setRewrites(next);
    await AsyncStorage.setItem(BRAIN_KEYS.rewrites, JSON.stringify(next));
  };

  /* ---------- 5. 辩论模式 ---------- */
  const doDebate = async useChapter => {
    if (needAi()) return;
    if (useChapter && needBook()) return;
    const topic = useChapter ? '' : debateTopic.trim();
    if (!useChapter && !topic) { Alert.alert('先输入论题', '或点「用本章观点辩论」'); return; }
    setBusy('debate');
    try {
      const raw = await askAi(settings, [{ role: 'user', content: debatePrompt(
        topic, book?.title, ch?.title,
        book && ch ? chapterContext(content, chapter, paragraph, 5000) : '') }]);
      setDebate(parseDebate(raw));
    } catch (e) { Alert.alert('辩论生成失败', e.message); }
    finally { setBusy(''); }
  };

  /* ---------- 6. 年度阅读报告（本地统计，无书可用） ---------- */
  async function refreshReport(year) {
    try {
      const [stats, books] = await Promise.all([loadStats(), listBooks()]);
      setReport(annualReport(stats, books, year));
    } catch (e) { setReport(annualReport({ days: {} }, [], year)); }
  }

  const graphW = 320, graphH = 300;
  const placed = graph ? layoutGraph(graph.nodes, graph.edges, graphW, graphH) : [];
  const placedByName = {};
  placed.forEach(p => { placedByName[p.name] = p; });
  const maxMonthSec = report ? Math.max(1, ...report.months.map(m => m.seconds)) : 1;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 返回</Text></TouchableOpacity>
        <Text style={styles.title}>脑洞版</Text>
        <View style={{ width: 64 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 120 }}>
      <Text style={styles.intro}>
        可选模块默认关闭，在下方直接开启即可用（「设置 → 实验性功能」里也能开关）。AI 类功能用你自填的 AI 配置、每次手动触发（云端按次调用）；
        未配置会明确提示，不生成假内容。{book ? `当前书：《${book.title}》` : '当前未打开书：年度报告与辩论可用，其余先打开一本书。'}
      </Text>
      {!aiReady && (
        <Text style={styles.warn}>尚未配置 AI 服务：人物聊天/关系图谱/结局改写/辩论暂不可用，
          请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名。场景氛围与年度报告是本地功能，不受影响。</Text>
      )}

      <Card title="模块开关">
        {visibleFeatures.map(f => (
          <Toggle key={f.key} label={f.label} hint={f.hint}
            value={!!settings[f.key]} onChange={v => set({ [f.key]: v })} />
        ))}
      </Card>
      {visibleFeatures.every(f => !settings[f.key]) && (
        <Text style={styles.warn}>六个模块都还没开启：点上方任意模块即可直接开启使用。</Text>
      )}

      {!!settings.featBrainChat && remoteOn('featBrainChat') && (
        <Card title="和书中人物聊天">
          <View style={styles.pad}>
            {!book
              ? <Text style={styles.padText}>先在书架打开一本书，再抽取人物聊天。</Text>
              : <>
                <View style={styles.btnRow}>
                  <Chip label="本章人物" on={scope === 'chapter'} onPress={() => setScope('chapter')} />
                  <Chip label="全书节选" on={scope === 'book'} onPress={() => setScope('book')} />
                </View>
                <ActionBtn label="AI 抽取人物" busy={busy === 'characters'} onPress={doExtractCharacters} />
                {!!characters.length && (
                  <View style={styles.btnRow}>
                    {characters.map(c => (
                      <Chip key={c.name} label={c.name} on={activeChar?.name === c.name}
                        onPress={() => pickCharacter(c)} />
                    ))}
                  </View>
                )}
                {!!activeChar && (
                  <Text style={styles.rowHint}>
                    正在与「{activeChar.name}」对话{activeChar.desc ? ' · ' + activeChar.desc : ''}
                    {activeChar.chapter ? ' · 出场：' + activeChar.chapter : ''}
                    。AI 基于原著扮演并标注章节依据，原著未提及的会明说，不编造。
                  </Text>
                )}
                {chatHistory.map((m, i) => (
                  <View key={i} style={[styles.bubble, m.role === 'user' ? styles.bubbleMe : styles.bubbleOther]}>
                    <Text style={styles.bubbleText}>{m.content}</Text>
                  </View>
                ))}
                {!!activeChar && <>
                  <TextInput style={styles.input} placeholder={'问问' + activeChar.name + '…'}
                    placeholderTextColor={COLORS.faint} value={chatInput}
                    onChangeText={setChatInput} multiline />
                  <ActionBtn label="发送" busy={busy === 'chat'} onPress={doSendChat} />
                </>}
              </>}
          </View>
        </Card>
      )}

      {!!settings.featBrainScene && remoteOn('featBrainScene') && (
        <Card title="场景氛围（本章）">
          <View style={styles.pad}>
            <Text style={styles.rowHint}>本地关键词规则识别场景 + 代码合成氛围音效 + 渐变背景（多层色块），
              不是 AI 生成图、不调用云端。手动触发。</Text>
            {!book
              ? <Text style={styles.padText}>先在书架打开一本书，再识别本章场景。</Text>
              : <ActionBtn label={scene ? '重新识别本章场景并播放' : '识别本章场景并播放氛围音'}
                  busy={busy === 'scene'} onPress={doScene} />}
            {!!scene && <>
              <View style={styles.sceneBox}>
                {scene.colors.map((color, i) => (
                  <View key={i} style={[styles.sceneLayer,
                    { backgroundColor: color, opacity: 1 - i * 0.28, top: i * 34 }]} />
                ))}
                <View style={styles.sceneLabelWrap}>
                  <Text style={styles.sceneLabel}>{scene.label}</Text>
                  <Text style={styles.sceneSub}>
                    {ch ? '《' + book.title + '》· ' + ch.title : ''} · 规则得分 {scene.score}
                  </Text>
                </View>
              </View>
              {ambienceOn
                ? <ActionBtn ghost label="停止氛围音" onPress={stopAmbience} />
                : <Text style={styles.rowHint}>氛围音已停止，点上方按钮可重新播放。</Text>}
            </>}
          </View>
        </Card>
      )}

      {!!settings.featBrainGraph && remoteOn('featBrainGraph') && (
        <Card title="人物关系图谱">
          <View style={styles.pad}>
            {!book
              ? <Text style={styles.padText}>先在书架打开一本书，再生成关系图谱。</Text>
              : <>
                <View style={styles.btnRow}>
                  <Chip label="本章" on={scope === 'chapter'} onPress={() => setScope('chapter')} />
                  <Chip label="全书节选" on={scope === 'book'} onPress={() => setScope('book')} />
                </View>
                <ActionBtn label="AI 抽取人物关系" busy={busy === 'graph'} onPress={doGraph} />
              </>}
            {!!graph && <>
              <View style={[styles.graphBox, { width: graphW, height: graphH }]}>
                {graph.edges.map((e, i) => {
                  const a = placedByName[e.from], b = placedByName[e.to];
                  if (!a || !b) return null;
                  const g = edgeGeometry(a, b);
                  return (
                    <View key={i} style={[styles.graphEdge, {
                      width: g.length, left: g.midX - g.length / 2, top: g.midY,
                      transform: [{ rotate: g.angleDeg + 'deg' }],
                    }]} />
                  );
                })}
                {placed.map(p => (
                  <View key={p.name} style={[styles.graphNodeWrap, { left: p.x - 34, top: p.y - 16 }]}>
                    <View style={[styles.graphDot,
                      { width: 22 + Math.min(12, p.degree * 3), height: 22 + Math.min(12, p.degree * 3) }]} />
                    <Text style={styles.graphName} numberOfLines={1}>{p.name}</Text>
                  </View>
                ))}
              </View>
              {graph.edges.map((e, i) => (
                <Text key={i} style={styles.rowHint}>{e.from} —{e.label}→ {e.to}</Text>
              ))}
              <ActionBtn ghost label="导出图谱 SVG 分享" onPress={() =>
                shareSvg(relationGraphSvg(graph, '《' + book.title + '》人物关系图谱'),
                  'relation-graph.svg')} />
            </>}
          </View>
        </Card>
      )}

      {!!settings.featBrainRewrite && remoteOn('featBrainRewrite') && (
        <Card title="结局改写分支">
          <View style={styles.pad}>
            {!book
              ? <Text style={styles.padText}>先在书架打开一本书，再改写结局。</Text>
              : <>
                <TextInput style={styles.input} placeholder="改写方向，如：如果主角在关键时刻选择了离开"
                  placeholderTextColor={COLORS.faint} value={rewriteDir}
                  onChangeText={setRewriteDir} multiline />
                <ActionBtn label="AI 生成分支剧情" busy={busy === 'rewrite'} onPress={doRewrite} />
                <Text style={styles.rowHint}>改写是 AI 创作、不是原著结局；生成结果保存在本地，可查看/删除。</Text>
              </>}
            {rewrites.filter(r => !book || r.bookId === book.id).map(r => (
              <View key={r.id} style={styles.rewriteBox}>
                <TouchableOpacity onPress={() =>
                  setOpenRewriteId(openRewriteId === r.id ? '' : r.id)}>
                  <Text style={styles.rewriteTitle}>《{r.bookTitle}》· {r.direction}</Text>
                  <Text style={styles.rowHint}>{new Date(r.at).toLocaleString()} · 点按{openRewriteId === r.id ? '收起' : '展开'}</Text>
                </TouchableOpacity>
                {openRewriteId === r.id && <Text style={styles.mono}>{r.text}</Text>}
                <TouchableOpacity onPress={() => doDeleteRewrite(r.id)}>
                  <Text style={styles.deleteText}>删除这条分支</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </Card>
      )}

      {!!settings.featBrainDebate && remoteOn('featBrainDebate') && (
        <Card title="辩论模式">
          <View style={styles.pad}>
            <TextInput style={styles.input} placeholder="输入论题，如：读书应该追求实用还是愉悦"
              placeholderTextColor={COLORS.faint} value={debateTopic}
              onChangeText={setDebateTopic} multiline />
            <View style={styles.btnRow}>
              <View style={{ flex: 1 }}>
                <ActionBtn label="按论题辩论" busy={busy === 'debate'} onPress={() => doDebate(false)} />
              </View>
              <View style={{ flex: 1 }}>
                <ActionBtn ghost label="用本章观点辩论" busy={busy === 'debate'} onPress={() => doDebate(true)} />
              </View>
            </View>
            {!!debate && <>
              {!!debate.topic && <Text style={styles.debateTopic}>论题：{debate.topic}</Text>}
              {debate.turns.map((t, i) => (
                <View key={i} style={[styles.bubble,
                  t.side === 'pro' ? styles.bubblePro : styles.bubbleCon]}>
                  <Text style={styles.bubbleSide}>{t.side === 'pro' ? '正方' : '反方'}</Text>
                  <Text style={styles.bubbleText}>{t.text}</Text>
                </View>
              ))}
            </>}
          </View>
        </Card>
      )}

      {!!settings.featBrainReport && remoteOn('featBrainReport') && (
        <Card title="年度阅读报告（本地统计）">
          <View style={styles.pad}>
            <View style={styles.btnRow}>
              {[thisYear, thisYear - 1].map(y => (
                <Chip key={y} label={y + ' 年'} on={reportYear === y}
                  onPress={() => setReportYear(y)} />
              ))}
              <Chip label="刷新" onPress={() => refreshReport(reportYear)} />
            </View>
            {report ? <>
              <Text style={styles.reportBig}>{formatDuration(report.totalSeconds)}</Text>
              <Text style={styles.rowHint}>
                {report.year} 年总阅读时长 · 阅读 {report.activeDays} 天 · 最长连续 {report.longestStreak} 天
                {report.currentStreak != null ? ' · 当前连续 ' + report.currentStreak + ' 天' : ''}
              </Text>
              <Text style={styles.rowHint}>
                书架 {report.bookCount} 本 · 今年新增 {report.addedThisYear} 本 · 已读完 {report.finishedCount} 本
                · 笔记/划线 {report.notesCount} 条
                {report.bestDay ? ' · 读得最多 ' + report.bestDay.key + '（' + formatDuration(report.bestDay.seconds) + '）' : ''}
              </Text>
              {report.months.map(m => (
                <View key={m.month} style={styles.monthRow}>
                  <Text style={styles.monthLabel}>{m.month}月</Text>
                  <View style={styles.monthTrack}>
                    <View style={[styles.monthBar,
                      { width: Math.max(m.seconds ? 4 : 0, (m.seconds / maxMonthSec) * 100) + '%' }]} />
                  </View>
                  <Text style={styles.monthValue}>{Math.round(m.seconds / 60)} 分</Text>
                </View>
              ))}
              <ActionBtn ghost label="分享报告文本" onPress={() =>
                Share.share({ message: annualReportText(report) })} />
            </> : <ActivityIndicator color={COLORS.accent} />}
          </View>
        </Card>
      )}

    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, color: COLORS.accent, width: 64 },
  title: { fontSize: 20, fontWeight: '700', color: COLORS.ink },
  intro: { fontSize: 13, lineHeight: 19, color: COLORS.sub, paddingHorizontal: 22, marginBottom: 6 },
  warn: { fontSize: 13, lineHeight: 19, color: COLORS.danger, paddingHorizontal: 22, marginBottom: 6 },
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
  padText: { padding: 16, fontSize: 14, lineHeight: 21, color: COLORS.sub },
  actionBtn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 12,
               alignItems: 'center', paddingHorizontal: 14 },
  actionText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  ghostBtn: { backgroundColor: COLORS.accentSoft },
  ghostText: { color: COLORS.accent, fontSize: 15, fontWeight: '600' },
  btnRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 15, backgroundColor: '#EFE9DA' },
  chipOn: { backgroundColor: COLORS.accent },
  chipText: { fontSize: 13, color: COLORS.sub },
  chipTextOn: { fontSize: 13, color: '#fff', fontWeight: '700' },
  input: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, padding: 12,
           fontSize: 15, color: COLORS.ink, minHeight: 52, textAlignVertical: 'top' },
  mono: { fontSize: 14, lineHeight: 22, color: COLORS.ink },
  bubble: { borderRadius: 14, padding: 12, maxWidth: '92%' },
  bubbleMe: { backgroundColor: COLORS.accentSoft, alignSelf: 'flex-end' },
  bubbleOther: { backgroundColor: '#F1EAD9', alignSelf: 'flex-start' },
  bubblePro: { backgroundColor: COLORS.accentSoft, alignSelf: 'flex-start' },
  bubbleCon: { backgroundColor: '#F3E7CF', alignSelf: 'flex-end' },
  bubbleSide: { fontSize: 12, fontWeight: '700', color: COLORS.accent, marginBottom: 4 },
  bubbleText: { fontSize: 14, lineHeight: 21, color: COLORS.ink },
  sceneBox: { height: 170, borderRadius: 16, overflow: 'hidden', backgroundColor: '#222' },
  sceneLayer: { position: 'absolute', left: 0, right: 0, height: 110 },
  sceneLabelWrap: { position: 'absolute', left: 18, bottom: 16, right: 18 },
  sceneLabel: { fontSize: 30, fontWeight: '700', color: '#FFF8EA' },
  sceneSub: { fontSize: 12, color: 'rgba(255,248,234,0.85)', marginTop: 4 },
  graphBox: { alignSelf: 'center', backgroundColor: '#FBF7EC', borderRadius: 14,
              borderWidth: 0.5, borderColor: COLORS.line, overflow: 'hidden' },
  graphEdge: { position: 'absolute', height: 1.5, backgroundColor: '#C9BFA5' },
  graphNodeWrap: { position: 'absolute', width: 68, alignItems: 'center' },
  graphDot: { borderRadius: 20, backgroundColor: COLORS.accent },
  graphName: { fontSize: 12, fontWeight: '600', color: COLORS.ink, marginTop: 3, textAlign: 'center' },
  rewriteBox: { borderTopWidth: 0.5, borderTopColor: COLORS.line, paddingTop: 12, gap: 8 },
  rewriteTitle: { fontSize: 15, fontWeight: '600', color: COLORS.ink, lineHeight: 22 },
  deleteText: { fontSize: 13, color: COLORS.danger },
  debateTopic: { fontSize: 15, fontWeight: '700', color: COLORS.ink },
  reportBig: { fontSize: 34, fontWeight: '700', color: COLORS.accent },
  monthRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  monthLabel: { width: 36, fontSize: 12, color: COLORS.sub },
  monthTrack: { flex: 1, height: 12, borderRadius: 6, backgroundColor: '#EFE9DA', overflow: 'hidden' },
  monthBar: { height: 12, borderRadius: 6, backgroundColor: COLORS.accent },
  monthValue: { width: 56, fontSize: 12, color: COLORS.sub, textAlign: 'right' },
});
