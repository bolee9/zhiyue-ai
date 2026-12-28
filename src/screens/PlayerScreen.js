import React, { useMemo, useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Alert, Share, TextInput } from 'react-native';
import { Audio } from 'expo-av';
import BookCover from '../components/BookCover';
import { COLORS } from '../theme';
import VoicePicker from '../components/VoicePicker';
import { voicesForPlatform, resolveActiveConfig } from '../core/ttsConfig';
import {
  chapterCacheStatus, cacheChapterAudio, exportEpisodeMp3, setTtsVolume,
  speakParagraph, speakWithVoice, transcribeAudio, initAudioMode,
} from '../core/tts';
import { askAi, isAiConfigured, chapterContext } from '../core/ai';
import { updateBook, addNote } from '../core/store';
import {
  audiobookPlan, sleepFade, summaryHeadPrompt, roleAnnotatePrompt,
  parseRoleSegments, assignRoleVoices,
} from '../core/advanced';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0, 2.5];

export default function PlayerScreen({
  visible, book, content, position, playing, settings,
  onClose, onToggle, onPrev, onNext, onJumpChapter, onSettingsChange, onSpeedChange,
  onRead, onBookChange,
}) {
  const { chapter, paragraph } = position;
  const ch = content.chapters[chapter];
  const percent = useMemo(() => {
    const total = content.chapters.reduce((n, c) => n + c.paragraphs.length, 0);
    let done = paragraph;
    for (let i = 0; i < chapter; i++) done += content.chapters[i].paragraphs.length;
    return total ? Math.round((done / total) * 100) : 0;
  }, [content, chapter, paragraph]);

  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [cacheState, setCacheState] = useState(null); // {total,cached,system}
  const [caching, setCaching] = useState(false);
  const [cacheProgress, setCacheProgress] = useState(0);
  const cancelRef = useRef(false);
  const [advBusy, setAdvBusy] = useState('');
  const [advMsg, setAdvMsg] = useState('');
  const [sleepDim, setSleepDim] = useState(0);
  const sleepTimerRef = useRef(null);
  const roleStopRef = useRef(null);
  const recordingRef = useRef(null);
  const [recording, setRecording] = useState(false);
  const [companionText, setCompanionText] = useState('');
  const [companionAnswer, setCompanionAnswer] = useState('');
  const [showText, setShowText] = useState(true); // 正文段落可折叠隐藏
  const [showMore, setShowMore] = useState(false); // 次级功能收纳
  const [showSpeed, setShowSpeed] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showTimer, setShowTimer] = useState(false);

  useEffect(() => () => {
    if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    if (roleStopRef.current) roleStopRef.current();
  }, []);

  const needAi = () => {
    if (!isAiConfigured(settings)) {
      Alert.alert('未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名');
      return true;
    }
    return false;
  };

  // 整本导出有声书（分集 MP3，逐集分享；个人使用）
  const doExportAudiobook = async wholeBook => {
    const plan = audiobookPlan(content);
    const episodes = wholeBook ? plan : plan.filter(e => e.chapter === chapter);
    const totalChars = episodes.reduce((n, e) => n + e.chars, 0);
    Alert.alert('导出有声书',
      `共 ${episodes.length} 集、约 ${totalChars} 字，将逐集合成 MP3 并弹出分享。合成会消耗语音服务额度，继续？`,
      [{ text: '取消', style: 'cancel' }, { text: '开始导出', onPress: async () => {
        cancelRef.current = false;
        setAdvBusy('export');
        try {
          for (let i = 0; i < episodes.length; i++) {
            if (cancelRef.current) break;
            const ep = episodes[i];
            setAdvMsg(`导出第 ${i + 1}/${episodes.length} 集：${ep.title}`);
            const uri = await exportEpisodeMp3(ep.paragraphs, settings,
              `${book.title}-${String(i + 1).padStart(3, '0')}-${ep.title}.mp3`.replace(/[\\/:*?"<>|]/g, '_'),
              (done, total) => setAdvMsg(`第 ${i + 1}/${episodes.length} 集 ${ep.title}：${done}/${total} 段`),
              cancelRef);
            await Share.share({ title: ep.title, url: uri, message: book.title + ' ' + ep.title });
          }
          setAdvMsg(cancelRef.current ? '已取消导出' : '有声书导出完成');
        } catch (e) { Alert.alert('导出失败', e.message); }
        finally { setAdvBusy(''); }
      } }]);
  };

  // 睡前模式：20 分钟渐弱渐慢调暗，到时暂停
  const doSleepMode = () => {
    if (sleepTimerRef.current) {
      clearInterval(sleepTimerRef.current); sleepTimerRef.current = null;
      setSleepDim(0); setTtsVolume(1); setAdvMsg('睡前模式已关闭');
      return;
    }
    const started = Date.now();
    const totalMs = 20 * 60000;
    const baseSpeed = settings.ttsSpeed;
    setAdvMsg('睡前模式开启：20 分钟内音量渐弱、语速渐慢、屏幕调暗');
    sleepTimerRef.current = setInterval(() => {
      const fade = sleepFade((Date.now() - started) / totalMs);
      setSleepDim(fade.dim);
      setTtsVolume(fade.volume);
      if ((Date.now() - started) >= totalMs) {
        clearInterval(sleepTimerRef.current); sleepTimerRef.current = null;
        if (playing) onToggle();
        setAdvMsg('睡前模式结束，已暂停朗读');
      }
    }, 5000);
  };

  // 章节摘要片头：AI 生成前情提要并朗读
  const doSummaryHead = async () => {
    if (needAi()) return;
    if (chapter === 0) { Alert.alert('这是第一章', '没有上一章可提要'); return; }
    setAdvBusy('summary');
    try {
      const prev = content.chapters[chapter - 1];
      const text = await askAi(settings, [{ role: 'user', content: summaryHeadPrompt(
        book.title, prev.title, prev.paragraphs.join('\n').slice(0, 6000)) }]);
      setAdvMsg('前情提要：' + text);
      await initAudioMode();
      roleStopRef.current = speakParagraph(text, settings, {
        onDone: () => setAdvMsg('提要播完，点播放继续听本章'),
        onError: e => Alert.alert('朗读提要失败', e.message),
      });
    } catch (e) { Alert.alert('生成提要失败', e.message); }
    finally { setAdvBusy(''); }
  };

  // 角色配音：AI 标注本章角色，多音色顺序朗读
  const doRoleVoicing = async () => {
    if (roleStopRef.current && advBusy === 'role') {
      roleStopRef.current(); roleStopRef.current = null; setAdvBusy('');
      setAdvMsg('角色配音已停止');
      return;
    }
    if (needAi()) return;
    if (!activeConfig) { Alert.alert('需要云端语音', '角色配音需选择云端语音配置（多音色）'); return; }
    setAdvBusy('role');
    try {
      const text = ch.paragraphs.join('\n').slice(0, 5000);
      const raw = await askAi(settings, [{ role: 'user', content: roleAnnotatePrompt(text) }]);
      const segments = parseRoleSegments(raw);
      const voiceMap = assignRoleVoices(segments,
        voicesForPlatform(activeConfig.platform), activeConfig.voice);
      setAdvMsg('角色配音中：' + Object.keys(voiceMap).join('、') + '（再点一次停止）');
      await initAudioMode();
      let idx = 0;
      const playNext = () => {
        if (idx >= segments.length) { setAdvBusy(''); setAdvMsg('本章角色配音播完'); return; }
        const seg = segments[idx++];
        roleStopRef.current = speakWithVoice(seg.text, settings, voiceMap[seg.role], {
          onDone: playNext,
          onError: e => { setAdvBusy(''); Alert.alert('角色配音出错', e.message); },
        });
      };
      playNext();
    } catch (e) { setAdvBusy(''); Alert.alert('角色配音失败', e.message); }
  };

  // 语音陪读：录音 -> 转写 -> AI 结合本章回答 -> 朗读；文字入口兜底
  const askCompanion = async question => {
    if (needAi()) return;
    setAdvBusy('companion');
    try {
      const answer = await askAi(settings, [
        { role: 'system', content: '你是阅读陪读助手，结合章节原文简洁回答。原文：\n' +
          chapterContext(content, chapter, paragraph, 5000) },
        { role: 'user', content: question },
      ]);
      setCompanionAnswer(answer);
      await initAudioMode();
      roleStopRef.current = speakParagraph(answer, settings, {
        onDone: () => {}, onError: () => {},
      });
    } catch (e) { Alert.alert('陪读失败', e.message); }
    finally { setAdvBusy(''); }
  };
  const toggleRecording = async () => {
    try {
      if (recording) {
        setRecording(false);
        await recordingRef.current.stopAndUnloadAsync();
        const uri = recordingRef.current.getURI();
        recordingRef.current = null;
        setAdvMsg('识别中…');
        const text = await transcribeAudio(settings, uri);
        setCompanionText(text);
        await askCompanion(text);
      } else {
        const perm = await Audio.requestPermissionsAsync();
        if (!perm.granted) { Alert.alert('未获得麦克风权限', '请在系统设置中允许，或用下方文字提问'); return; }
        await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
        const { recording: rec } = await Audio.Recording.createAsync(
          Audio.RecordingOptionsPresets.HIGH_QUALITY);
        recordingRef.current = rec;
        setRecording(true);
        setAdvMsg('录音中，再点一次结束并提问');
      }
    } catch (e) { setRecording(false); Alert.alert('语音陪读失败', e.message); }
  };

  useEffect(() => {
    let alive = true;
    if (visible && ch) {
      chapterCacheStatus(ch, settings).then(st => { if (alive) setCacheState(st); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [visible, chapter, settings.ttsSpeed, settings.ttsActiveConfigId]);

  const doCacheChapter = async () => {
    if (caching) { cancelRef.current = true; return; }
    cancelRef.current = false;
    setCaching(true); setCacheProgress(0);
    try {
      const r = await cacheChapterAudio(ch, settings,
        (done, total) => setCacheProgress(total ? done / total : 1), cancelRef);
      setCacheState(await chapterCacheStatus(ch, settings));
      Alert.alert(r.cancelled ? '已取消缓存' : '本章已缓存',
        r.cancelled ? `已缓存 ${r.done}/${r.total} 段` : '断网也可完整播放本章');
    } catch (e) {
      Alert.alert('缓存失败', e.message);
    } finally { setCaching(false); }
  };
  const timeEst = useMemo(() => {
    const rate = 4.5 * (settings.ttsSpeed || 1);
    let total = 0, done = 0;
    content.chapters.forEach((c, ci) => c.paragraphs.forEach((t, pi) => {
      const n = String(t).length; total += n;
      if (ci < chapter || (ci === chapter && pi < paragraph)) done += n;
    }));
    const fmt = sec => {
      sec = Math.max(0, Math.round(sec));
      const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), ss = sec % 60;
      return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(ss).padStart(2, '0');
    };
    return { pos: fmt(done / rate), total: fmt(total / rate) };
  }, [content, chapter, paragraph, settings.ttsSpeed]);
  const activeConfig = resolveActiveConfig(settings);
  const voiceName = activeConfig
    ? activeConfig.name + ' · ' +
      (voicesForPlatform(activeConfig.platform).find(v => v.id === activeConfig.voice)?.name || activeConfig.voice)
    : '系统语音（免费）';

  const shareExcerpt = async () => {
    setShowMore(false);
    await Share.share({ title: book.title,
      message: nowText + '\n——《' + book.title + '》' + (ch?.title || '') });
  };
  const addBookmarkHere = async () => {
    const marks = [...(book.bookmarks || [])];
    if (marks.some(m => m.chapter === chapter && m.paragraph === paragraph)) {
      Alert.alert('已收藏', '当前位置已有书签'); return;
    }
    marks.push({ chapter, paragraph, at: Date.now(), excerpt: nowText.slice(0, 60) });
    const u = await updateBook(book.id, { bookmarks: marks });
    if (u && onBookChange) onBookChange(u);
    setAdvMsg('已收藏当前位置书签');
  };
  const highlightHere = async () => {
    const text = String(ch?.paragraphs[paragraph] || '');
    const u = await addNote(book.id, { kind: 'highlight', chapter, paragraph,
      startOffset: 0, endParagraph: paragraph, endOffset: text.length,
      color: 'gold', excerpt: text.slice(0, 500), text: '' });
    if (u && onBookChange) onBookChange(u);
    setAdvMsg('已划线当前段落');
  };
  const IconBtn = ({ icon, label, onPress, active, boxed }) => (
    <TouchableOpacity style={styles.iconBtn} onPress={onPress} hitSlop={8}>
      {boxed
        ? <View style={[styles.iconBox, active && styles.iconBoxOn]}>
            <Text style={[styles.iconBoxText, active && styles.iconGlyphOn]}>{icon}</Text>
          </View>
        : <Text style={[styles.iconGlyph, active && styles.iconGlyphOn]}>{icon}</Text>}
      {!!label && <Text style={[styles.iconLabel, active && styles.iconGlyphOn]}>{label}</Text>}
    </TouchableOpacity>
  );
  const nowText = String(ch?.paragraphs[paragraph] || '').startsWith('\u0001IMG:')
    ? '（图片段，已跳过朗读）' : (ch?.paragraphs[paragraph] || '');

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        {/* 顶部：收起 / 文稿开关 */}
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} hitSlop={12}>
            <Text style={styles.headerIcon}>⌄</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={8} onPress={() => setShowText(v => !v)}>
            <Text style={styles.headerText}>{showText ? '● 文稿' : '○ 文稿'}</Text>
          </TouchableOpacity>
          <View style={{ width: 32 }} />
        </View>

        {/* 封面 + 标题信息 */}
        <View style={styles.infoRow}>
          <BookCover book={book} size="small" showProgress={false} />
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={2}>{book.title}</Text>
            <Text style={styles.chapter} numberOfLines={1}>
              第 {chapter + 1}/{content.chapters.length} 章 · {ch?.title}
            </Text>
          </View>
        </View>

        {/* 中间：当前段大字文稿（点按折叠/展开） */}
        <TouchableOpacity style={styles.scriptWrap} activeOpacity={0.9}
          onPress={() => setShowText(v => !v)}>
          {showText ? (
            <ScrollView showsVerticalScrollIndicator={false}>
              {!!ch?.paragraphs[paragraph - 1] &&
                !String(ch.paragraphs[paragraph - 1]).startsWith('\u0001IMG:') && (
                <Text style={styles.scriptContext}>{ch.paragraphs[paragraph - 1]}</Text>
              )}
              <Text style={styles.scriptNow}>{nowText}</Text>
              {!!ch?.paragraphs[paragraph + 1] &&
                !String(ch.paragraphs[paragraph + 1]).startsWith('\u0001IMG:') && (
                <Text style={styles.scriptContext}>{ch.paragraphs[paragraph + 1]}</Text>
              )}
            </ScrollView>
          ) : (
            <View style={styles.scriptHidden}>
              <BookCover book={book} size="large" showProgress={false} />
              <Text style={styles.scriptHiddenHint}>点按显示文稿</Text>
            </View>
          )}
        </TouchableOpacity>

        {!!advMsg && <Text style={styles.hint}>{advMsg}</Text>}

        {/* 喜马拉雅式第一行五图标：下载 / 倍速 / 音色 / 文稿 / 更多 */}
        <View style={styles.iconRow}>
          <IconBtn icon="⤓" label={caching ? Math.round(cacheProgress * 100) + '%'
              : cacheState && cacheState.total > 0 && cacheState.cached >= cacheState.total
                ? '已缓存' : '下载'}
            onPress={doCacheChapter} active={caching} />
          <IconBtn boxed icon={settings.ttsSpeed.toFixed(2).replace(/0$/, '') + 'x'} label="倍速"
            onPress={() => { setShowSpeed(v => !v); setShowTimer(false); }} active={showSpeed} />
          <IconBtn boxed icon="音" label="音色" onPress={() => setShowVoicePicker(true)} />
          <IconBtn icon="▤" label="文稿" onPress={() => setShowText(v => !v)} active={showText} />
          <IconBtn icon="···" label="更多" onPress={() => setShowMore(true)} />
        </View>

        {showSpeed && (
          <View style={styles.chipRow}>
            {SPEEDS.map(sp => (
              <TouchableOpacity key={sp}
                onPress={() => (onSpeedChange ? onSpeedChange(sp)
                  : onSettingsChange({ ...settings, ttsSpeed: sp }))}
                style={[styles.chip, settings.ttsSpeed === sp && styles.chipOn]}>
                <Text style={[styles.chipText, settings.ttsSpeed === sp && styles.chipTextOn]}>{sp}x</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        {showTimer && (
          <View style={styles.chipRow}>
            {[{ v: 'off', l: '关闭' }, { v: '15', l: '15分钟' }, { v: '30', l: '30分钟' },
              { v: '60', l: '60分钟' }, { v: 'chapter', l: '播完本章' }].map(o => (
              <TouchableOpacity key={o.v}
                onPress={() => onSettingsChange({ ...settings, sleepTimer: o.v })}
                style={[styles.chip, settings.sleepTimer === o.v && styles.chipOn]}>
                <Text style={[styles.chipText, settings.sleepTimer === o.v && styles.chipTextOn]}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* 进度条：前后15秒（约一段）+ 时间 */}
        <View style={styles.progressRow}>
          <TouchableOpacity hitSlop={10} onPress={onPrev}>
            <Text style={styles.seekIcon}>↺<Text style={styles.seekNum}>15</Text></Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: percent + '%' }]} />
            </View>
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{timeEst.pos}</Text>
              <Text style={styles.timeText}>{activeConfig ? '云端语音' : '系统语音'} · 全书 {percent}%</Text>
              <Text style={styles.timeText}>{timeEst.total}</Text>
            </View>
          </View>
          <TouchableOpacity hitSlop={10} onPress={onNext}>
            <Text style={styles.seekIcon}><Text style={styles.seekNum}>15</Text>↻</Text>
          </TouchableOpacity>
        </View>

        {/* 主控制：目录 / 上一段 / 大圆播放 / 下一段 / 定时 */}
        <View style={styles.controls}>
          <TouchableOpacity hitSlop={10} onPress={() => setShowCatalog(true)}>
            <Text style={styles.ctrlIcon}>☰</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={10} onPress={onPrev}>
            <Text style={styles.ctrlIcon}>|◀◀</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}>
            <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={10} onPress={onNext}>
            <Text style={styles.ctrlIcon}>▶▶|</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={10}
            onPress={() => { setShowTimer(v => !v); setShowSpeed(false); }}>
            <Text style={[styles.ctrlIcon, settings.sleepTimer !== 'off' && styles.iconGlyphOn]}>◷</Text>
          </TouchableOpacity>
        </View>

        {/* 更多：底部白色圆角面板（喜马拉雅式） */}
        <Modal visible={showMore} animationType="slide" transparent
          onRequestClose={() => setShowMore(false)}>
          <TouchableOpacity style={styles.sheetMask} activeOpacity={1}
            onPress={() => setShowMore(false)}>
            <View style={styles.moreSheet} onStartShouldSetResponder={() => true}>
              <View style={styles.sheetHandle} />
              <View style={styles.sheetTopRow}>
                {[
                  { icon: '↗', label: '分享', fn: shareExcerpt },
                  { icon: '▤', label: '播放器样式', fn: () => { setShowText(v => !v); setShowMore(false); } },
                  { icon: '♡', label: '收藏书签', fn: () => { addBookmarkHere(); setShowMore(false); } },
                  { icon: '﹏', label: '划线本段', fn: () => { highlightHere(); setShowMore(false); } },
                ].map(it => (
                  <TouchableOpacity key={it.label} style={styles.sheetTopItem} onPress={it.fn}>
                    <View style={styles.sheetCircle}><Text style={styles.sheetCircleIcon}>{it.icon}</Text></View>
                    <Text style={styles.sheetTopLabel}>{it.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <ScrollView showsVerticalScrollIndicator={false}>
                <TouchableOpacity style={styles.sheetRow}
                  onPress={() => { setShowMore(false); setShowVoicePicker(true); }}>
                  <Text style={styles.sheetLabel}>⚙  播放设置（音色）</Text>
                  <Text style={styles.sheetValue}>{voiceName} ›</Text>
                </TouchableOpacity>
                <View style={styles.sheetRow}>
                  <Text style={styles.sheetLabel}>≫  自动跳过片头（章节标题）</Text>
                  <TouchableOpacity style={[styles.switchTrack, settings.ttsSkipTitle !== false && styles.switchOn]}
                    onPress={() => onSettingsChange({ ...settings, ttsSkipTitle: settings.ttsSkipTitle === false })}>
                    <View style={[styles.switchThumb, settings.ttsSkipTitle !== false && styles.switchThumbOn]} />
                  </TouchableOpacity>
                </View>
                <TouchableOpacity style={styles.sheetRow}
                  onPress={() => { setShowMore(false); setShowSpeed(true); }}>
                  <Text style={styles.sheetLabel}>♫  音质音效（倍速）</Text>
                  <Text style={styles.sheetValue}>{settings.ttsSpeed}x ›</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.sheetRow}
                  onPress={() => { setShowMore(false); if (onRead) onRead(); else onClose(); }}>
                  <Text style={styles.sheetLabel}>▤  边听边看（阅读页）</Text>
                  <Text style={styles.sheetValue}>›</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.sheetRow}
                  onPress={() => { setShowMore(false); doCacheChapter(); }}>
                  <Text style={styles.sheetLabel}>＋  添加到听单（缓存整章）</Text>
                  <Text style={styles.sheetValue}>{caching ? '缓存中…' : '›'}</Text>
                </TouchableOpacity>
            {!!settings.featAudiobook && (
              <TouchableOpacity style={styles.sheetRow} onPress={() => doExportAudiobook(false)}>
                <Text style={styles.sheetLabel}>导出本章有声书 MP3</Text>
                <Text style={styles.sheetValue}>{advBusy === 'export' ? '导出中…' : '分集分享 ›'}</Text>
              </TouchableOpacity>
            )}
            {!!settings.featAudiobook && (
              <TouchableOpacity style={styles.sheetRow} onPress={() => doExportAudiobook(true)}>
                <Text style={styles.sheetLabel}>整本导出有声书</Text>
                <Text style={styles.sheetValue}>全部章节 ›</Text>
              </TouchableOpacity>
            )}
            {!!settings.featSleep && (
              <TouchableOpacity style={styles.sheetRow} onPress={doSleepMode}>
                <Text style={styles.sheetLabel}>睡前模式</Text>
                <Text style={styles.sheetValue}>{sleepDim > 0 ? '渐弱中，点按关闭' : '20分钟渐弱 ›'}</Text>
              </TouchableOpacity>
            )}
            {!!settings.featSummaryHead && (
              <TouchableOpacity style={styles.sheetRow} onPress={doSummaryHead}>
                <Text style={styles.sheetLabel}>章节摘要片头</Text>
                <Text style={styles.sheetValue}>{advBusy === 'summary' ? '生成中…' : 'AI 前情提要 ›'}</Text>
              </TouchableOpacity>
            )}
            {!!settings.featRoleVoicing && (
              <TouchableOpacity style={styles.sheetRow} onPress={doRoleVoicing}>
                <Text style={styles.sheetLabel}>角色配音朗读本章</Text>
                <Text style={styles.sheetValue}>{advBusy === 'role' ? '播放中，点按停止' : 'AI 标注多音色 ›'}</Text>
              </TouchableOpacity>
            )}
            {!!settings.featVoiceCompanion && (
              <View style={styles.companionBox}>
                <TouchableOpacity style={styles.sheetRow} onPress={toggleRecording}>
                  <Text style={styles.sheetLabel}>{recording ? '结束录音并提问' : '语音提问（陪读）'}</Text>
                  <Text style={styles.sheetValue}>{recording ? '● 录音中' : '开口问 ›'}</Text>
                </TouchableOpacity>
                <TextInput style={styles.companionInput} placeholder="或打字提问，如：刚才这段什么意思？"
                  placeholderTextColor="#9AA39D" value={companionText}
                  onChangeText={setCompanionText} />
                <TouchableOpacity style={styles.companionBtn}
                  onPress={() => companionText.trim() && askCompanion(companionText.trim())}>
                  <Text style={styles.companionBtnText}>{advBusy === 'companion' ? '思考中…' : '文字提问'}</Text>
                </TouchableOpacity>
                {!!companionAnswer && <Text style={styles.companionAnswer}>{companionAnswer}</Text>}
              </View>
            )}
            <Text style={styles.sheetHint}>
              {activeConfig
                ? '云端神经语音支持后台播放与锁屏控制'
                : '系统语音免费离线；锁屏听书请点上方音色切换云端配置'}
            </Text>

              </ScrollView>
            </View>
          </TouchableOpacity>
        </Modal>

        {/* 目录 */}
        <Modal visible={showCatalog} animationType="slide" transparent
          onRequestClose={() => setShowCatalog(false)}>
          <View style={styles.sheetMask}>
            <View style={styles.sheet}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>目录</Text>
                <TouchableOpacity hitSlop={10} onPress={() => setShowCatalog(false)}>
                  <Text style={styles.sheetClose}>关闭</Text>
                </TouchableOpacity>
              </View>
              <ScrollView>
                {content.chapters.map((c, i) => (
                  <TouchableOpacity key={i} style={styles.tocItem}
                    onPress={() => { setShowCatalog(false); if (onJumpChapter) onJumpChapter(i); }}>
                    <Text style={[styles.tocText, i === chapter && styles.tocTextOn]} numberOfLines={1}>
                      {i === chapter ? '▶ ' : ''}{c.title}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          </View>
        </Modal>

        {sleepDim > 0 && (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0,
            bottom: 0, backgroundColor: 'rgba(0,0,0,' + sleepDim.toFixed(2) + ')' }} />
        )}
        <VoicePicker visible={showVoicePicker} settings={settings}
          onSettingsChange={onSettingsChange} onClose={() => setShowVoicePicker(false)} />
      </View>
    </Modal>
  );
}

// 喜马拉雅式沉浸纯色背景 + 白色线性图标（品牌深绿）
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1F3D33', paddingHorizontal: 24, paddingBottom: 34 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: 54, paddingBottom: 10 },
  headerIcon: { fontSize: 30, lineHeight: 38, color: '#fff', width: 32 },
  headerText: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.85)' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 },
  title: { fontSize: 19, fontWeight: '700', color: '#fff', lineHeight: 26 },
  chapter: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.65)', marginTop: 4 },
  scriptWrap: { flex: 1, marginTop: 26 },
  scriptNow: { fontSize: 21, lineHeight: 34, color: '#fff', fontWeight: '600' },
  scriptContext: { fontSize: 16, lineHeight: 27, color: 'rgba(255,255,255,0.45)', marginVertical: 12 },
  scriptHidden: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18 },
  scriptHiddenHint: { fontSize: 13, color: 'rgba(255,255,255,0.55)' },
  hint: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.6)',
          textAlign: 'center', marginTop: 10 },
  iconRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 16, paddingHorizontal: 2 },
  iconBtn: { alignItems: 'center', minWidth: 56, paddingVertical: 4 },
  iconGlyph: { fontSize: 22, lineHeight: 28, color: '#fff' },
  iconGlyphOn: { color: '#E8C87E' },
  iconLabel: { fontSize: 11, lineHeight: 15, color: 'rgba(255,255,255,0.7)', marginTop: 3 },
  chipRow: { flexDirection: 'row', gap: 9, justifyContent: 'center', marginTop: 14, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16,
          backgroundColor: 'rgba(255,255,255,0.14)' },
  chipOn: { backgroundColor: '#fff' },
  chipText: { fontSize: 13, lineHeight: 18, color: '#fff' },
  chipTextOn: { color: '#1F3D33', fontWeight: '700' },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 20 },
  seekIcon: { fontSize: 24, lineHeight: 30, color: '#fff' },
  seekNum: { fontSize: 12, lineHeight: 16, color: '#fff' },
  progressTrack: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.28)',
                   overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: '#fff' },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  timeText: { fontSize: 12, lineHeight: 16, color: 'rgba(255,255,255,0.7)' },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              marginTop: 22, paddingHorizontal: 6 },
  ctrlIcon: { fontSize: 26, lineHeight: 34, color: '#fff' },
  playBtn: { width: 86, height: 86, borderRadius: 43,
             backgroundColor: 'rgba(255,255,255,0.20)',
             alignItems: 'center', justifyContent: 'center' },
  playIcon: { color: '#fff', fontSize: 28, lineHeight: 38, fontWeight: '700' },
  iconBox: { borderWidth: 1.4, borderColor: 'rgba(255,255,255,0.9)', borderRadius: 9,
             paddingHorizontal: 7, paddingVertical: 2, minWidth: 40, alignItems: 'center' },
  iconBoxOn: { borderColor: '#E8C87E' },
  iconBoxText: { fontSize: 14, lineHeight: 19, color: '#fff', fontWeight: '600' },
  moreSheet: { maxHeight: '78%', backgroundColor: '#FFFFFF', borderTopLeftRadius: 24,
               borderTopRightRadius: 24, paddingHorizontal: 22, paddingBottom: 30 },
  sheetHandle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3,
                 backgroundColor: '#D8DCD9', marginTop: 10, marginBottom: 20 },
  sheetTopRow: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 14 },
  sheetTopItem: { alignItems: 'center', minWidth: 72 },
  sheetCircle: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#F2F4F3',
                 alignItems: 'center', justifyContent: 'center' },
  sheetCircleIcon: { fontSize: 25, lineHeight: 32, color: '#2B3330' },
  sheetTopLabel: { fontSize: 13, lineHeight: 18, color: '#2B3330', marginTop: 9 },
  sheetRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
              paddingVertical: 17, borderBottomWidth: 0.5, borderBottomColor: '#EEF0EE' },
  sheetLabel: { fontSize: 16, lineHeight: 22, color: '#232A27', flex: 1 },
  sheetValue: { fontSize: 14, lineHeight: 20, color: '#8A938E', marginLeft: 12 },
  sheetHint: { fontSize: 12, lineHeight: 17, color: '#8A938E', textAlign: 'center', marginTop: 14 },
  switchTrack: { width: 52, height: 31, borderRadius: 16, backgroundColor: '#D9DEDB',
                 justifyContent: 'center', paddingHorizontal: 3 },
  switchOn: { backgroundColor: '#1F3D33' },
  switchThumb: { width: 25, height: 25, borderRadius: 13, backgroundColor: '#fff' },
  switchThumbOn: { alignSelf: 'flex-end' },
  voiceRow: { flexDirection: 'row', justifyContent: 'space-between',
              backgroundColor: 'rgba(255,255,255,0.10)', borderRadius: 14,
              padding: 15, marginTop: 10 },
  voiceLabel: { fontSize: 15, lineHeight: 21, color: '#fff' },
  voiceValue: { fontSize: 14, lineHeight: 21, color: 'rgba(255,255,255,0.7)' },
  companionBox: { gap: 10 },
  companionInput: { borderWidth: 0.5, borderColor: '#D8DCD9', borderRadius: 12,
                    padding: 12, fontSize: 15, color: '#232A27', marginTop: 10 },
  companionBtn: { backgroundColor: '#1F3D33', borderRadius: 12,
                  paddingVertical: 11, alignItems: 'center' },
  companionBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  companionAnswer: { fontSize: 14, lineHeight: 22, color: '#232A27' },
  sheetMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { height: '72%', backgroundColor: '#FFFDF7', borderTopLeftRadius: 20,
           borderTopRightRadius: 20, paddingBottom: 26 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                 paddingHorizontal: 22, paddingVertical: 18 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: COLORS.ink },
  sheetClose: { fontSize: 15, color: COLORS.accent },
  tocItem: { height: 52, justifyContent: 'center', paddingHorizontal: 22,
             borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  tocText: { fontSize: 15, color: COLORS.ink },
  tocTextOn: { color: COLORS.accent, fontWeight: '700' },
});
