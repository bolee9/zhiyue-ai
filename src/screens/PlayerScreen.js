import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import { useWindowDimensions } from 'react-native';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Alert, Share, TextInput } from 'react-native';
import { Audio } from 'expo-av';
import { Ionicons } from '@expo/vector-icons';
import { getCarState, addCarStateListener } from '../core/deviceEnv';
import BookCover from '../components/BookCover';
import { COLORS } from '../theme';
import VoicePicker from '../components/VoicePicker';
import PlayerChrome from '../components/PlayerChrome';
import PlayerIcon from '../components/PlayerIcon';
import Accordion from '../components/Accordion';
import { coverSize, seekBySeconds, positionFromRatio } from '../core/playerLayout';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { voicesForPlatform, resolveActiveConfig, setActiveVoice } from '../core/ttsConfig';
import {
  chapterRows, cacheBadgeText, cacheNextPlan, cacheUsageText, formatBytes,
  estimateCacheBytes, chaptersChars, sleepTickState, SLEEP_FADE_OPTIONS,
  voiceSwitchNote, normalizeAudioBookmarks, addAudioBookmark, removeAudioBookmark,
  bookmarkLabel, bookmarkToNote, carButtonSizes,
} from '../core/listen068';
import {
  chapterCacheStatus, cacheChapterAudio, exportEpisodeMp3, setTtsVolume,
  ttsCacheStats, clearTtsCache,
  speakParagraph, speakWithVoice, transcribeAudio, initAudioMode,
  initRecordingAudioMode, restorePlaybackAudioMode,
} from '../core/tts';
import { askAi, isAiConfigured, chapterContext } from '../core/ai';
import { updateBook, addNote } from '../core/store';
import {
  audiobookPlan, summaryHeadPrompt, roleAnnotatePrompt,
  parseRoleSegments, assignRoleVoices,
} from '../core/advanced';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0, 2.5];

export default function PlayerScreen({
  visible, book, content, position, playing, settings,
  onClose, onToggle, onPrev, onNext, onJumpChapter, onJump, onSettingsChange, onSpeedChange,
  onRead, onBookChange,
  // v0.6.8 可选（集成层注入，缺省本地实现）：章节缓存状态表
  // {index:{cached,total}}、时间戳书签转笔记回调
  chapterCacheMap, onBookmarkToNote,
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
  const [advScript, setAdvScript] = useState(null); // {label, text} 提要/角色配音当前音频文稿，与高亮同步
  const [sleepDim, setSleepDim] = useState(0);
  const [progressScope, setProgressScope] = useState('book'); // book 全书 | chapter 本章
  const sleepTimerRef = useRef(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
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
  const [panel, setPanel] = useState(null); // speed|timer|catalog|sleep|more|ask|bookmarks 统一弹出面板
  const [carMode, setCarMode] = useState(false); // 车载大按钮：自动识别进出，不手动切换（v0.6.13）
  const [sleepMin, setSleepMin] = useState(0); // 睡眠渐弱总时长（分钟，0=未开启）
  const [sleepLeftMin, setSleepLeftMin] = useState(0);
  const [chapterCache, setChapterCache] = useState({}); // index -> {cached,total}
  const [cacheUsage, setCacheUsage] = useState(null);
  const [cachingNext, setCachingNext] = useState(false);
  const [audioBookmarks, setAudioBookmarks] = useState([]);
  const bookmarkKey = 'zhiyue068.audioBookmarks.' + (book && book.id);
  const { width: screenW } = useWindowDimensions();

  useEffect(() => () => {
    if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    if (roleStopRef.current) roleStopRef.current();
  }, []);

  // 车载自动识别：打开播放页查一次 + 订阅路由/设备变化；
  // 连上车载（CarPlay/Android Auto/车载蓝牙）自动进大按钮，
  // 断开自动退出。普通蓝牙耳机不触发（路由层不可区分，不误报）。
  useEffect(() => {
    if (!visible) return undefined;
    setCarMode(!!getCarState().connected);
    const off = addCarStateListener(state => setCarMode(!!(state && state.connected)));
    return off;
  }, [visible]);

  // 切章立刻清前情提要/角色配音残留并停其音频，不串到新章
  const prevChapterRef = useRef(chapter);
  useEffect(() => {
    if (prevChapterRef.current === chapter) return;
    prevChapterRef.current = chapter;
    if (roleStopRef.current) { roleStopRef.current(); roleStopRef.current = null; }
    setAdvScript(null);
    setAdvMsg('');
    setCompanionAnswer('');
    setAdvBusy(b => (b === 'summary' || b === 'role' ? '' : b));
  }, [chapter]);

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

  // 睡眠定时音量渐弱（v0.6.8）：可选时长，末段平滑渐弱+调暗，到时暂停并恢复音量
  const stopSleepFade = (msg) => {
    if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    sleepTimerRef.current = null;
    setSleepDim(0); setSleepMin(0); setSleepLeftMin(0); setTtsVolume(1);
    if (msg) setAdvMsg(msg);
  };
  const doSleepMode = (minutes) => {
    const mins = minutes || 20;
    if (sleepTimerRef.current && sleepMin === mins) {
      stopSleepFade('睡眠渐弱已关闭');
      return;
    }
    if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    const started = Date.now();
    const totalMs = mins * 60000;
    setSleepMin(mins);
    setSleepLeftMin(mins);
    setAdvMsg('睡眠渐弱开启：' + mins + ' 分钟后暂停，末段音量渐弱、屏幕调暗');
    sleepTimerRef.current = setInterval(() => {
      const tick = sleepTickState(started, totalMs, Date.now());
      setSleepDim(tick.dim);
      setTtsVolume(tick.volume);
      setSleepLeftMin(Math.ceil(tick.remainingMs / 60000));
      if (tick.done) {
        stopSleepFade('睡眠渐弱结束，已暂停朗读');
        if (playingRef.current) onToggle();
      }
    }, 1000);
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
      setAdvMsg('正在播前情提要');
      setAdvScript({ label: '前情提要', text });
      if (playing) onToggle();
      await initAudioMode();
      roleStopRef.current = speakParagraph(text, settings, {
        onDone: () => { setAdvScript(null); setAdvMsg('提要播完，点播放继续听本章'); },
        onError: e => { setAdvScript(null); Alert.alert('朗读提要失败', e.message); },
      });
    } catch (e) { Alert.alert('生成提要失败', e.message); }
    finally { setAdvBusy(''); }
  };

  // 角色配音：AI 标注本章角色，多音色顺序朗读
  const doRoleVoicing = async () => {
    if (roleStopRef.current && advBusy === 'role') {
      roleStopRef.current(); roleStopRef.current = null; setAdvBusy('');
      setAdvScript(null);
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
      if (playing) onToggle();
      await initAudioMode();
      let idx = 0;
      const playNext = () => {
        if (idx >= segments.length) {
          setAdvBusy(''); setAdvScript(null); setAdvMsg('本章角色配音播完'); return;
        }
        const seg = segments[idx++];
        setAdvScript({ label: '角色配音 · ' + seg.role, text: seg.text });
        roleStopRef.current = speakWithVoice(seg.text, settings, voiceMap[seg.role], {
          onDone: playNext,
          onError: e => { setAdvBusy(''); setAdvScript(null); Alert.alert('角色配音出错', e.message); },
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
    } catch (e) { setAdvMsg('陪读失败：' + e.message); }
    finally { setAdvBusy(''); }
  };
  const withTimeout = (promise, ms, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label + '超时，请重试或用文字提问')), ms)),
  ]);
  const toggleRecording = async () => {
    try {
      if (recording) {
        setRecording(false);
        await withTimeout(recordingRef.current.stopAndUnloadAsync(), 10000, '停止录音');
        const uri = recordingRef.current.getURI();
        recordingRef.current = null;
        await restorePlaybackAudioMode(); // 录音一结束立即恢复扬声器，不等识别/AI
        setAdvMsg('识别中…');
        const text = await withTimeout(transcribeAudio(settings, uri), 60000, '语音识别');
        setCompanionText(text);
        await askCompanion(text);
      } else {
        const perm = await withTimeout(Audio.requestPermissionsAsync(), 15000, '麦克风权限请求');
        if (!perm.granted) {
          setAdvMsg('未获得麦克风权限：请在系统设置里允许知阅 AI 使用麦克风，或用下方文字提问');
          return;
        }
        await initRecordingAudioMode(); // 仅录音期间 PlayAndRecord，结束必恢复
        const { recording: rec } = await withTimeout(Audio.Recording.createAsync(
          Audio.RecordingOptionsPresets.HIGH_QUALITY), 10000, '启动录音');
        recordingRef.current = rec;
        setRecording(true);
        setAdvMsg('录音中，再点一次结束并提问');
      }
    } catch (e) {
      setRecording(false);
      recordingRef.current = null;
      await restorePlaybackAudioMode(); // 失败/超时也恢复，防听筒残留
      setAdvMsg('语音陪读失败：' + e.message + '（可改用下方文字提问）');
    }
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
  /* ---- v0.6.8 离线缓存管理：占用 / 清理 / 缓存接下来 5 章 ---- */
  const refreshCacheUsage = useCallback(async () => {
    setCacheUsage(await ttsCacheStats().catch(() => ({ bytes: 0, files: 0 })));
  }, []);
  useEffect(() => { if (panel === 'more') refreshCacheUsage(); }, [panel, refreshCacheUsage]);

  // 章节列表缓存状态：打开目录时从当前章向外逐章检查（不阻塞跳章）
  useEffect(() => {
    if (panel !== 'catalog' || chapterCacheMap || !resolveActiveConfig(settings)) return;
    let alive = true;
    const order = content.chapters.map((_, i) => i)
      .sort((a, b) => Math.abs(a - chapter) - Math.abs(b - chapter));
    (async () => {
      const acc = {};
      for (const i of order) {
        if (!alive) return;
        if (chapterCache[i]) { acc[i] = chapterCache[i]; continue; }
        try { acc[i] = await chapterCacheStatus(content.chapters[i], settings); }
        catch (e) { acc[i] = { cached: 0, total: 0 }; }
        if (alive && Object.keys(acc).length % 3 === 0) {
          setChapterCache(prev => ({ ...prev, ...acc }));
        }
      }
      if (alive) setChapterCache(prev => ({ ...prev, ...acc }));
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  const doCacheNext5 = () => {
    if (cachingNext) { cancelRef.current = true; return; }
    const plan = cacheNextPlan(content.chapters.length, chapter, 5);
    const chars = chaptersChars(content.chapters, plan);
    Alert.alert('缓存接下来 ' + plan.length + ' 章？',
      '约 ' + chars + ' 字，预计占用约 ' + formatBytes(estimateCacheBytes(chars)) +
      '。未缓存片段将调用云端语音合成；已缓存的不会重复合成。继续？',
      [{ text: '取消', style: 'cancel' }, { text: '开始缓存', onPress: async () => {
        cancelRef.current = false;
        setCachingNext(true);
        try {
          for (let k = 0; k < plan.length; k++) {
            if (cancelRef.current) break;
            setAdvMsg('缓存第 ' + (plan[k] + 1) + ' 章（' + (k + 1) + '/' + plan.length + '）…');
            await cacheChapterAudio(content.chapters[plan[k]], settings, null, cancelRef);
          }
          setAdvMsg(cancelRef.current ? '已取消缓存' : '接下来 ' + plan.length + ' 章已缓存，断网可听');
          setChapterCache({});
          refreshCacheUsage();
        } catch (e) { Alert.alert('缓存失败', e.message); }
        finally { setCachingNext(false); }
      } }]);
  };

  const doClearTtsCache = () => {
    Alert.alert('清理语音缓存？',
      '将删除全部已缓存的朗读音频（' + cacheUsageText(cacheUsage) +
      '），之后播放需重新合成。书籍与进度不受影响。',
      [{ text: '取消', style: 'cancel' }, { text: '清理', style: 'destructive',
        onPress: async () => {
          try {
            const removed = await clearTtsCache();
            setChapterCache({});
            await refreshCacheUsage();
            setAdvMsg('已清理 ' + removed + ' 个语音缓存片段');
          } catch (e) { Alert.alert('清理失败', e.message); }
        } }]);
  };

  /* ---- v0.6.8 时间戳书签：本地持久化 / 回听 / 转笔记 ---- */
  useEffect(() => {
    if (!visible) return;
    AsyncStorage.getItem(bookmarkKey)
      .then(raw => setAudioBookmarks(normalizeAudioBookmarks(JSON.parse(raw) || [])))
      .catch(() => setAudioBookmarks([]));
  }, [visible, bookmarkKey]);
  const persistBookmarks = list => {
    setAudioBookmarks(list);
    AsyncStorage.setItem(bookmarkKey, JSON.stringify(list)).catch(() => {});
  };
  const chapterElapsedSec = () => {
    const rate = 4.5 * (settings.ttsSpeed || 1);
    let chars = 0;
    (ch?.paragraphs || []).slice(0, paragraph).forEach(t => {
      if (!String(t).startsWith('\u0001IMG:')) chars += String(t).length;
    });
    return Math.round(chars / rate);
  };
  const addTimestampBookmark = () => {
    const { list, added } = addAudioBookmark(audioBookmarks, {
      chapter, paragraph, chapterTitle: ch?.title || '',
      excerpt: String(ch?.paragraphs[paragraph] || '').slice(0, 120),
      atSec: chapterElapsedSec(),
    });
    if (!added) { setAdvMsg('当前位置已有时间戳书签'); return; }
    persistBookmarks(list);
    setAdvMsg('已添加时间戳书签（第 ' + (chapter + 1) + ' 章）');
  };
  const bookmarkToNoteHere = async bm => {
    try {
      const note = bookmarkToNote(bm, book.title);
      const u = await addNote(book.id, note);
      if (u && onBookChange) onBookChange(u);
      if (onBookmarkToNote) onBookmarkToNote(bm, note);
      setAdvMsg('已转为笔记，可在笔记页查看');
    } catch (e) { Alert.alert('转笔记失败', e.message); }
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
    ? (voicesForPlatform(activeConfig.platform).find(v => v.id === activeConfig.voice)?.name || activeConfig.voice)
    : '系统语音';

  const shareExcerpt = async () => {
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
      color: 'gold', excerpt: text, text: '' });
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

  const seekSeconds = delta => {
    const target = seekBySeconds(content, position, delta, 4.5 * (settings.ttsSpeed || 1));
    if (onJump) onJump(target.chapter, target.paragraph);
    else if (onJumpChapter) onJumpChapter(target.chapter);
  };
  const coverDims = coverSize(screenW, 'book');
  const sheetTitle = { speed: '倍速与音色', timer: '定时关闭', catalog: '播放列表（目录）',
    sleep: '睡眠定时', more: '更多', ask: '语音提问', bookmarks: '时间戳书签' }[panel] || '';
  const catalogRows = chapterRows(content.chapters, position,
    chapterCacheMap || chapterCache, { systemVoice: !activeConfig });
  const carSizes = carButtonSizes(screenW);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <PlayerChrome
        sourceLabel={'听书 · ' + (activeConfig ? '云端语音' : '系统语音')}
        title={book.title}
        subtitle={(book.author ? book.author + ' · ' : '') +
          '第 ' + (chapter + 1) + '/' + content.chapters.length + ' 章 · ' + (ch?.title || '')}
        coverNode={<BookCover book={book} dims={coverDims} showProgress={false} />}
        scriptNode={(
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.9}
            onPress={() => setShowText(v => !v)}>
            {showText && advScript ? (
              <ScrollView showsVerticalScrollIndicator={false}>
                <Text style={styles.advScriptLabel}>{advScript.label}</Text>
                <Text style={styles.scriptNow}>{advScript.text}</Text>
              </ScrollView>
            ) : showText ? (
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
                <Text style={styles.scriptHiddenHint}>文稿已隐藏，点按显示</Text>
              </View>
            )}
          </TouchableOpacity>
        )}
        hint={advMsg}
        progressRatio={progressScope === 'chapter' ? (ch?.paragraphs.length ? paragraph / ch.paragraphs.length : 0) : percent / 100}
        posLabel={timeEst.pos}
        totalLabel={timeEst.total}
        centerLabel={progressScope === 'chapter' ? '本章 ' + Math.round((ch?.paragraphs.length ? paragraph / ch.paragraphs.length : 0) * 100) + '%（点按切换全书）' : '全书 ' + percent + '%（点按切换本章）'}
        onSeekRatio={ratio => {
          if (progressScope === 'chapter') {
            if (onJump) onJump(chapter, Math.min((ch?.paragraphs.length || 1) - 1, Math.floor(ratio * (ch?.paragraphs.length || 1))));
          } else {
            const target = positionFromRatio(content, ratio);
            if (onJump) onJump(target.chapter, target.paragraph);
          }
        }}
        onCenterLabelPress={() => setProgressScope(v => v === 'book' ? 'chapter' : 'book')}
        playing={playing}
        onToggle={onToggle}
        onPrevChapter={() => onJumpChapter && onJumpChapter(Math.max(0, chapter - 1))}
        onNextChapter={() => onJumpChapter &&
          onJumpChapter(Math.min(content.chapters.length - 1, chapter + 1))}
        onSeekBack={() => seekSeconds(-15)}
        onSeekForward={() => seekSeconds(15)}
        onClose={onClose}
        onAsk={() => setPanel('ask')}
        functions={[
          { icon: 'speed', label: '倍速 ' + settings.ttsSpeed + 'x',
            active: panel === 'speed', onPress: () => setPanel('speed') },
          { icon: 'timer', label: '定时关闭', active: settings.sleepTimer !== 'off' || sleepDim > 0,
            onPress: () => setPanel('timer') },
          { icon: 'list', label: '目录/章节', onPress: () => setPanel('catalog') },
          { icon: 'more', label: '更多', onPress: () => setPanel('more') },
        ]}
      />

      {/* 统一弹出面板：页内绝对定位浮层（非 Modal，避免 Modal 叠 Modal 卡死） */}
      {!!panel && (
        <TouchableOpacity style={[styles.sheetMask, { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 40 }]}
          activeOpacity={1} onPress={() => setPanel(null)}>
          <View style={styles.moreSheet} onStartShouldSetResponder={() => true}>
            <View style={styles.sheetHandle} />
            <Text style={styles.panelTitle}>{sheetTitle}</Text>
            <ScrollView showsVerticalScrollIndicator={false}>
              {panel === 'speed' && (
                <View>
                  <View style={styles.chipRowLight}>
                    {SPEEDS.map(sp => (
                      <TouchableOpacity key={sp}
                        onPress={() => (onSpeedChange ? onSpeedChange(sp)
                          : onSettingsChange(prev => ({ ...prev, ttsSpeed: sp })))}
                        style={[styles.chipLight, settings.ttsSpeed === sp && styles.chipLightOn]}>
                        <Text style={[styles.chipLightText,
                          settings.ttsSpeed === sp && styles.chipLightTextOn]}>{sp}x</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={styles.panelSubTitle}>快捷换音色</Text>
                  {activeConfig ? (
                    <View style={styles.chipRowLight}>
                      {voicesForPlatform(activeConfig.platform).map(v => (
                        <TouchableOpacity key={v.id}
                          onPress={() => onSettingsChange(setActiveVoice(settings, v.id))}
                          style={[styles.chipLight, activeConfig.voice === v.id && styles.chipLightOn]}>
                          <Text style={[styles.chipLightText,
                            activeConfig.voice === v.id && styles.chipLightTextOn]}
                            numberOfLines={1}>{v.name}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  ) : (
                    <TouchableOpacity style={styles.sheetRow}
                      onPress={() => { setPanel(null); setShowVoicePicker(true); }}>
                      <Text style={styles.sheetLabel}>当前为系统语音，点按选择云端音色</Text>
                      <Text style={styles.sheetValue}>›</Text>
                    </TouchableOpacity>
                  )}
                  <Text style={styles.sheetHint}>{voiceSwitchNote(!activeConfig)}</Text>
                </View>
              )}
              {panel === 'timer' && (
                <View>
                  <Text style={styles.panelSubTitle}>睡眠渐弱（末段音量渐弱、调暗，到时暂停）</Text>
                  <View style={styles.chipRowLight}>
                    {SLEEP_FADE_OPTIONS.map(min => (
                      <TouchableOpacity key={min}
                        onPress={() => { setPanel(null); doSleepMode(min); }}
                        style={[styles.chipLight, sleepMin === min && styles.chipLightOn]}>
                        <Text style={[styles.chipLightText,
                          sleepMin === min && styles.chipLightTextOn]}>
                          {sleepMin === min ? '剩 ' + sleepLeftMin + ' 分' : min + ' 分钟'}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  {sleepMin > 0 && (
                    <TouchableOpacity style={styles.sheetRow}
                      onPress={() => { setPanel(null); stopSleepFade('睡眠渐弱已关闭'); }}>
                      <Text style={styles.sheetLabel}>关闭睡眠渐弱（恢复音量）</Text>
                      <Text style={styles.sheetValue}>›</Text>
                    </TouchableOpacity>
                  )}
                  {[{ v: 'off', l: '关闭' }, { v: '15', l: '15 分钟后停止' },
                    { v: '30', l: '30 分钟后停止' }, { v: '60', l: '60 分钟后停止' },
                    { v: 'chapter', l: '播完本章停止' }].map(o => (
                    <TouchableOpacity key={o.v} style={styles.sheetRow}
                      onPress={() => onSettingsChange(prev => ({ ...prev, sleepTimer: o.v }))}>
                      <Text style={styles.sheetLabel}>{o.l}</Text>
                      {settings.sleepTimer === o.v &&
                        <PlayerIcon name="check" color="#1F3D33" size={20} />}
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              {panel === 'sleep' && (
                <View>
                  <Text style={styles.panelSubTitle}>睡眠渐弱时长</Text>
                  <View style={styles.chipRowLight}>
                    {SLEEP_FADE_OPTIONS.map(min => (
                      <TouchableOpacity key={min}
                        onPress={() => { setPanel(null); doSleepMode(min); }}
                        style={[styles.chipLight, sleepMin === min && styles.chipLightOn]}>
                        <Text style={[styles.chipLightText,
                          sleepMin === min && styles.chipLightTextOn]}>
                          {sleepMin === min ? '剩 ' + sleepLeftMin + ' 分' : min + ' 分钟'}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TouchableOpacity style={styles.sheetRow} onPress={() => setPanel('timer')}>
                    <Text style={styles.sheetLabel}>定时关闭</Text>
                    <Text style={styles.sheetValue}>
                      {settings.sleepTimer === 'off' ? '未开启 ›' : settings.sleepTimer + ' ›'}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
              {panel === 'catalog' && catalogRows.map(row => (
                <TouchableOpacity key={row.index} style={styles.sheetRow}
                  onPress={() => { setPanel(null); if (onJumpChapter) onJumpChapter(row.index); }}>
                  <Text style={[styles.sheetLabel, row.state === 'current' && styles.tocTextOn,
                    row.state === 'heard' && styles.tocTextHeard]} numberOfLines={1}>
                    {(row.state === 'heard' ? '✓ ' : row.state === 'current' ? '▶ ' : '') + row.title}
                  </Text>
                  <Text style={styles.sheetValue}>
                    {row.state === 'heard' ? '已听 · ' : row.state === 'current' ? '正在听 · ' : ''}
                    {cacheBadgeText(row.cache)}
                  </Text>
                </TouchableOpacity>
              ))}
              {panel === 'ask' && (
                <View>
                  {!!settings.featVoiceCompanion ? (
                <View style={styles.companionBox}>
                  <TouchableOpacity style={styles.sheetRow} onPress={toggleRecording}>
                    <Text style={styles.sheetLabel}>{recording ? '结束录音并提问' : '语音提问（陪读）'}</Text>
                    <Text style={styles.sheetValue}>{recording ? '录音中…' : '开口问 ›'}</Text>
                  </TouchableOpacity>
                  <TextInput style={styles.companionInput} placeholder="或打字提问，如：刚才这段什么意思？"
                    placeholderTextColor="#9AA39D" value={companionText}
                    onChangeText={setCompanionText} />
                  <TouchableOpacity style={styles.companionBtn}
                    onPress={() => companionText.trim() && askCompanion(companionText.trim())}>
                    <Text style={styles.companionBtnText}>{advBusy === 'companion' ? '思考中…' : '文字提问'}</Text>
                  </TouchableOpacity>
                  {!!advMsg && <Text style={styles.sheetHint}>{advMsg}</Text>}
                  {!!companionAnswer && <Text style={styles.companionAnswer}>{companionAnswer}</Text>}
                </View>
                  ) : (
                    <Text style={styles.sheetHint}>语音陪读未开启：到「设置 → 朗读与音色」打开「语音陪读」后可用。</Text>
                  )}
                </View>
              )}
              {panel === 'bookmarks' && (
                <View>
                  {audioBookmarks.length === 0 ? (
                    <Text style={styles.sheetHint}>
                      还没有时间戳书签。在「更多」里点「添加时间戳书签」记下当前位置，之后可一键回听或转成笔记。
                    </Text>
                  ) : audioBookmarks.map(bm => (
                    <View key={bm.id} style={styles.bookmarkRow}>
                      <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.8}
                        onPress={() => { setPanel(null); if (onJump) onJump(bm.chapter, bm.paragraph); }}>
                        <Text style={styles.sheetLabel}>{bookmarkLabel(bm)}</Text>
                        {!!bm.excerpt && (
                          <Text style={styles.bookmarkExcerpt} numberOfLines={2}>{bm.excerpt}</Text>
                        )}
                        <Text style={styles.bookmarkHint}>点按回听</Text>
                      </TouchableOpacity>
                      <TouchableOpacity hitSlop={8} onPress={() => bookmarkToNoteHere(bm)}>
                        <Text style={styles.bookmarkAction}>转笔记</Text>
                      </TouchableOpacity>
                      <TouchableOpacity hitSlop={8}
                        onPress={() => persistBookmarks(removeAudioBookmark(audioBookmarks, bm.id))}>
                        <Text style={styles.bookmarkDel}>✕</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
              {panel === 'more' && (
                <View>
                  {/* v0.6.13 分组：播放/离线/书签/更多功能，行高收紧带图标，
                      车载手动入口已删（自动识别），底部说明已删。 */}
                  <View style={styles.sheetTopRow}>
                    {[
                      { icon: 'share', label: '分享', fn: () => { setPanel(null); shareExcerpt(); } },
                      { icon: 'text', label: showText ? '隐藏文稿' : '显示文稿',
                        fn: () => { setShowText(v => !v); setPanel(null); } },
                      { icon: 'bookmark', label: '收藏书签',
                        fn: () => { addBookmarkHere(); setPanel(null); } },
                      { icon: 'heart', label: '划线本段',
                        fn: () => { highlightHere(); setPanel(null); } },
                    ].map(it => (
                      <TouchableOpacity key={it.label} style={styles.sheetTopItem} onPress={it.fn}>
                        <View style={styles.sheetCircle}>
                          <PlayerIcon name={it.icon} color="#2B3330" size={24} />
                        </View>
                        <Text style={styles.sheetTopLabel}>{it.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <Text style={styles.moreSection}>播放</Text>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { setPanel(null); setShowVoicePicker(true); }}>
                    <Ionicons name="mic-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>播放设置（音色）</Text>
                    <Text style={styles.sheetValue}>{voiceName} ›</Text>
                  </TouchableOpacity>
                  <View style={styles.sheetRow}>
                    <Ionicons name="play-skip-forward-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>自动跳过片头（章节标题）</Text>
                    <TouchableOpacity style={[styles.switchTrack, settings.ttsSkipTitle !== false && styles.switchOn]}
                      onPress={() => onSettingsChange({ ...settings, ttsSkipTitle: settings.ttsSkipTitle === false })}>
                      <View style={[styles.switchThumb, settings.ttsSkipTitle !== false && styles.switchThumbOn]} />
                    </TouchableOpacity>
                  </View>
                  <View style={styles.sheetRow}>
                    <Ionicons name="timer-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>跳过长停顿</Text>
                    <TouchableOpacity style={[styles.switchTrack, !!settings.ttsSkipLongPause && styles.switchOn]}
                      onPress={() => onSettingsChange({ ...settings, ttsSkipLongPause: !settings.ttsSkipLongPause })}>
                      <View style={[styles.switchThumb, !!settings.ttsSkipLongPause && styles.switchThumbOn]} />
                    </TouchableOpacity>
                  </View>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { setPanel(null); if (onRead) onRead(); else onClose(); }}>
                    <Ionicons name="book-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>边听边看（阅读页）</Text>
                    <Text style={styles.sheetValue}>›</Text>
                  </TouchableOpacity>

                  <Text style={styles.moreSection}>离线</Text>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { setPanel(null); doCacheChapter(); }}>
                    <Ionicons name="download-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>
                      {caching ? '取消缓存' : '缓存整章'}
                    </Text>
                    <Text style={styles.sheetValue}>
                      {caching ? Math.round(cacheProgress * 100) + '%'
                        : cacheState && cacheState.total > 0 && cacheState.cached >= cacheState.total
                          ? '已缓存' : '›'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => doCacheNext5()}>
                    <Ionicons name="albums-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>
                      {cachingNext ? '取消缓存接下来 5 章' : '缓存接下来 5 章'}
                    </Text>
                    <Text style={styles.sheetValue}>{cachingNext ? '缓存中…' : '›'}</Text>
                  </TouchableOpacity>
                  <View style={styles.sheetRow}>
                    <Ionicons name="folder-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>离线缓存占用</Text>
                    <Text style={styles.sheetValue}>{cacheUsageText(cacheUsage)}</Text>
                  </View>
                  <TouchableOpacity style={styles.sheetRow} onPress={doClearTtsCache}>
                    <Ionicons name="trash-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>清理语音缓存</Text>
                    <Text style={styles.sheetValue}>›</Text>
                  </TouchableOpacity>

                  <Text style={styles.moreSection}>书签</Text>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { addTimestampBookmark(); }}>
                    <Ionicons name="bookmark-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>添加时间戳书签</Text>
                    <Text style={styles.sheetValue}>当前位置 ›</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => setPanel('bookmarks')}>
                    <Ionicons name="list-outline" size={20} color="#5A6B62" style={styles.moreIcon} />
                    <Text style={styles.sheetLabel}>时间戳书签</Text>
                    <Text style={styles.sheetValue}>{audioBookmarks.length} 个 ›</Text>
                  </TouchableOpacity>

                  <Accordion title="更多功能" icon="voice" flat
                    count={[settings.featAudiobook, settings.featSleep, settings.featSummaryHead,
                      settings.featRoleVoicing]
                      .filter(Boolean).length}>
                  {!!settings.featSleep && (
                    <TouchableOpacity style={styles.sheetRow}
                      onPress={() => setPanel('sleep')}>
                      <Text style={styles.sheetLabel}>睡前模式</Text>
                      <Text style={styles.sheetValue}>{sleepDim > 0 ? '渐弱中 ›' : '20 分钟渐弱渐慢调暗 ›'}</Text>
                    </TouchableOpacity>
                  )}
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
                  </Accordion>
                </View>
              )}
            </ScrollView>
          </View>
        </TouchableOpacity>
      )}

      {sleepDim > 0 && (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0,
          bottom: 0, backgroundColor: 'rgba(0,0,0,' + sleepDim.toFixed(2) + ')' }} />
      )}
      {carMode && (
        <View style={styles.carWrap}>
          <Text style={styles.carTitle} numberOfLines={1}>{book.title}</Text>
          <Text style={styles.carChapter} numberOfLines={1}>
            第 {chapter + 1}/{content.chapters.length} 章 · {ch?.title || ''}
          </Text>
          <View style={styles.carRow}>
            <TouchableOpacity style={[styles.carBtn, { width: carSizes.chapter, height: carSizes.chapter, borderRadius: carSizes.chapter / 2 }]}
              activeOpacity={0.8}
              onPress={() => onJumpChapter && onJumpChapter(Math.max(0, chapter - 1))}>
              <PlayerIcon name="prev-chapter" size={44} color="#fff" />
              <Text style={styles.carBtnLabel}>上一章</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.carPlayBtn, { width: carSizes.play, height: carSizes.play, borderRadius: carSizes.play / 2 }]}
              activeOpacity={0.85} onPress={onToggle}>
              <PlayerIcon name={playing ? 'pause' : 'play'} size={72} color="#1F3D33" />
            </TouchableOpacity>
            <TouchableOpacity style={[styles.carBtn, { width: carSizes.chapter, height: carSizes.chapter, borderRadius: carSizes.chapter / 2 }]}
              activeOpacity={0.8}
              onPress={() => onJumpChapter && onJumpChapter(Math.min(content.chapters.length - 1, chapter + 1))}>
              <PlayerIcon name="next-chapter" size={44} color="#fff" />
              <Text style={styles.carBtnLabel}>下一章</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.carRow}>
            <TouchableOpacity style={[styles.carBtn, { width: carSizes.seek, height: carSizes.seek, borderRadius: carSizes.seek / 2 }]}
              activeOpacity={0.8} onPress={() => seekSeconds(-15)}>
              <PlayerIcon name="seek-back" size={40} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity style={[styles.carBtn, { width: carSizes.seek, height: carSizes.seek, borderRadius: carSizes.seek / 2 }]}
              activeOpacity={0.8} onPress={() => seekSeconds(15)}>
              <PlayerIcon name="seek-forward" size={40} color="#fff" />
            </TouchableOpacity>
          </View>
          <Text style={styles.carHint}>已连接车载 · 断开后自动退出</Text>
        </View>
      )}
      <VoicePicker visible={showVoicePicker} settings={settings}
        onSettingsChange={onSettingsChange} onClose={() => setShowVoicePicker(false)} />
    </Modal>
  );
}

// 喜马拉雅式沉浸纯色背景 + 白色线性图标（品牌深绿）
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1F3D33', paddingHorizontal: 24, paddingBottom: 34 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10 },
  headerIcon: { fontSize: 30, lineHeight: 38, color: '#fff', width: 32 },
  headerText: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.85)' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 },
  title: { fontSize: 19, fontWeight: '700', color: '#fff', lineHeight: 26 },
  chapter: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.65)', marginTop: 4 },
  scriptWrap: { flex: 1, marginTop: 26 },
  advScriptLabel: { fontSize: 13, lineHeight: 19, color: '#E8C87E', fontWeight: '700', marginBottom: 10 },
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
               borderTopRightRadius: 24, paddingHorizontal: 22, paddingBottom: SCREEN_GEO.sheetBottomPad },
  sheetHandle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3,
                 backgroundColor: '#D8DCD9', marginTop: 10, marginBottom: 12 },
  sheetTopRow: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 14 },
  sheetTopItem: { alignItems: 'center', minWidth: 72 },
  sheetCircle: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#F2F4F3',
                 alignItems: 'center', justifyContent: 'center' },
  sheetCircleIcon: { fontSize: 25, lineHeight: 32, color: '#2B3330' },
  sheetTopLabel: { fontSize: 13, lineHeight: 18, color: '#2B3330', marginTop: 9 },
  sheetRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
              paddingVertical: 12, borderBottomWidth: 0.5, borderBottomColor: '#EEF0EE' },
  sheetLabel: { fontSize: 15, lineHeight: 21, color: '#232A27', flex: 1 },
  moreSection: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: '#8A938E',
                 marginTop: 16, marginBottom: 2 },
  moreIcon: { marginRight: 12 },
  sheetValue: { fontSize: 14, lineHeight: 20, color: '#8A938E', marginLeft: 12 },
  sheetHint: { fontSize: 12, lineHeight: 17, color: '#8A938E', textAlign: 'center', marginTop: 14 },
  panelTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#232A27',
                textAlign: 'center', marginBottom: 8 },
  chipRowLight: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between',
                  flexWrap: 'wrap', paddingVertical: 14 },
  chipLight: { flexBasis: '31.5%', paddingVertical: 12, borderRadius: 14,
               backgroundColor: '#F2F4F3', alignItems: 'center' },
  chipLightOn: { backgroundColor: '#1F3D33' },
  chipLightText: { fontSize: 15, lineHeight: 21, color: '#232A27' },
  chipLightTextOn: { color: '#fff', fontWeight: '700' },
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

  panelSubTitle: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: '#232A27', marginTop: 10 },
  tocTextHeard: { color: '#8A938E' },
  bookmarkRow: { flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingVertical: 14, borderBottomWidth: 0.5, borderBottomColor: '#EEF0EE' },
  bookmarkExcerpt: { fontSize: 13, lineHeight: 19, color: '#5A645E', marginTop: 4 },
  bookmarkHint: { fontSize: 12, lineHeight: 16, color: '#8A938E', marginTop: 4 },
  bookmarkAction: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: '#1F3D33' },
  bookmarkDel: { fontSize: 15, color: '#B9B2A4', paddingHorizontal: 4 },
  carWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50,
    backgroundColor: '#1F3D33', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 20, gap: 28 },
  carTitle: { fontSize: 26, lineHeight: 36, fontWeight: '800', color: '#fff' },
  carChapter: { fontSize: 16, lineHeight: 23, color: 'rgba(255,255,255,0.7)', marginTop: -16 },
  carRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 22 },
  carBtn: { backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  carBtnLabel: { fontSize: 13, lineHeight: 18, color: '#fff', marginTop: 4, fontWeight: '600' },
  carPlayBtn: { backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  carHint: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.65)' },
  tocTextOn: { color: COLORS.accent, fontWeight: '700' },
});
