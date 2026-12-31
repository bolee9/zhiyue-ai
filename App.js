import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, AppState, Linking, BackHandler } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { StatusBar } from 'expo-status-bar';
import { SCREEN_GEO } from './src/components/screenGeo';
import { decideBack } from './src/core/edgeSwipe';
import BookshelfScreen from './src/screens/BookshelfScreen';
import ReaderScreen from './src/screens/ReaderScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import DiscoverScreen from './src/screens/DiscoverScreen';
import SourcesScreen from './src/screens/SourcesScreen';
import ContinueScreen from './src/screens/ContinueScreen';
import AiPanel from './src/components/AiPanel';
import { READER_ACTIONS, BOOK_ACTIONS, buildSelectionAction } from './src/core/ai';
import MineScreen from './src/screens/MineScreen';
import VocabScreen from './src/screens/VocabScreen';
import BrainScreen from './src/screens/BrainScreen';
import StatsScreen from './src/screens/StatsScreen';
import NotesScreen from './src/screens/NotesScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import ListenScreen from './src/screens/ListenScreen';
import PodcastPlayerScreen from './src/screens/PodcastPlayerScreen';
import PodcastGenScreen from './src/screens/PodcastGenScreen';
import RoundtableScreen from './src/screens/RoundtableScreen';
import { Audio } from 'expo-av';
import { initAudioMode } from './src/core/tts';
import { setNowPlaying, clearNowPlaying, addRemoteCommandListener } from './src/core/nowPlaying';
import { saveProgress as savePodProgress, resumePosition, formatTime } from './src/core/podcast';
import AccountScreen from './src/screens/AccountScreen';
import { syncNow, scheduleSync } from './src/core/sync';
import { maybeAutoBackup } from './src/core/drive';
import { upsertHistory } from './src/core/playHistory';
import { loadPlayHistory, savePlayHistory, loadGeneratedPodcasts, saveGeneratedPodcasts } from './src/core/store';
import MiniPlayer from './src/components/MiniPlayer';
import {
  loadSettings, saveSettings, DEFAULT_SETTINGS, loadBookContent, recordReadingSeconds, listBooks,
  updateBook, loadPodcastProgress, savePodcastProgress, saveProgress, saveListenProgress,
} from './src/core/store';
import { resolveReadStart, resolveListenStart, samePos } from './src/core/listen';
import { shouldShowMini, decideMiniClose, nextSpeed, podcastPlaylistRows, listenPlaylistRows } from './src/core/miniPlayer';
import { initGenRunner, subscribeGenQueue, rerecordSegment, repairGeneratedEpisode } from './src/core/podcastGenRunner';
import { friendlyPlaybackError } from './src/core/mp3Merge';
import { queueSummary } from './src/core/podcastGen';
import { Player } from './src/core/player';
import { createSerialQueue, decidePodcastTap } from './src/core/audioGate';
import { COLORS } from './src/theme';
import {
  REMOTE_CONFIG_URL, EMPTY_CONFIG, normalizeRemoteConfig, updateAvailable,
  applyRemoteDefaults, activeAnnouncement,
} from './src/core/remoteConfig';

const TABS = [
  { key: 'shelf', label: '书架', icon: 'shelf' },
  { key: 'discover', label: '发现', icon: 'search' },
  { key: 'reading', label: '阅读', icon: 'book' },
  { key: 'listen', label: '听书', icon: 'headphone' },
  { key: 'mine', label: '我的', icon: 'mine' },
];

export default function App() {
  const [tab, setTab] = useState('shelf');
  const [minePage, setMinePage] = useState(null);
  const [showSources, setShowSources] = useState(false); // null | stats | notes | settings
  const [readerBookId, setReaderBookId] = useState(null);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  // 语音播报独立成块：听书会话与阅读会话分开，进度互不覆盖
  const [listenSession, setListenSession] = useState(null); // {book, content}
  const [listenPosition, setListenPosition] = useState({ chapter: 0, paragraph: 0 });
  const readPositionRef = useRef({ chapter: 0, paragraph: 0 });
  const [readerSession, setReaderSession] = useState(null); // {book, content}
  const [readPosition, setReadPositionState] = useState({ chapter: 0, paragraph: 0 });
  const setReadPosition = pos => { readPositionRef.current = pos; setReadPositionState(pos); };
  const listenSessionRef = useRef(null);
  const readerSessionRef = useRef(null);
  const readerBookIdRef = useRef(null);
  const contentCacheRef = useRef(new Map());
  const [playing, setPlaying] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [miniHidden, setMiniHidden] = useState(false); // 旧字段保留（v0.6.7 mini ×停播，不再隐藏）
  // 全局统一播放器：播客状态在 App 层，切 Tab/切页面不中断，与听书互斥
  const [podcastNow, setPodcastNow] = useState(null);
  // 全局唯一活跃音源：迷你播放器只显示最近开始播放的源（听书时不显示旧播客）
  const [activeSource, setActiveSource] = useState(null); // 'listen' | 'podcast'
  const [showPodcastPlayer, setShowPodcastPlayer] = useState(false);
  const [podcastProgress, setPodcastProgress] = useState({});
  const podcastSoundRef = useRef(null);
  // v0.6.6 连点重音修复：播客全部操作串行队列 + 最新状态 ref 决策。
  // 加载期间 podcastNow/soundRef 尚未写入，旧版靠 state 判断同节目，
  // 连点会再建一个 shouldPlay 实例叠出重音（见 core/audioGate）。
  const podcastQueueRef = useRef(createSerialQueue());
  const podcastNowRef = useRef(null);
  const [podcastLoadingId, setPodcastLoadingId] = useState(null);
  const setPodcastNowSync = next => {
    podcastNowRef.current = typeof next === 'function'
      ? next(podcastNowRef.current) : next;
    setPodcastNow(podcastNowRef.current);
  };
  const podcastProgressRef = useRef({});
  const podcastSaveRef = useRef(0);
  useEffect(() => {
    loadPodcastProgress().then(p => { podcastProgressRef.current = p; setPodcastProgress(p); });
  }, []);
  const [pendingExplain, setPendingExplain] = useState(null); // {display,prompt,nonce}
  // AI 面板（取消独立 Tab）：阅读悬浮入口/选区解释/详情辅助共用同一面板与历史
  const [aiPanel, setAiPanel] = useState(null); // {book,content,position,actions,pendingAction}
  const [aiVisible, setAiVisible] = useState(false);
  const [showBrain, setShowBrain] = useState(false); // 脑洞版：从 AI 助手快捷区进入
  const [podcastGen, setPodcastGen] = useState(null); // {book,content} AI 生成双人播客页
  const [genBanner, setGenBanner] = useState(null); // {episode, notified} 生成完成横幅
  const [genQueueState, setGenQueueState] = useState([]);
  const [generatedFocus, setGeneratedFocus] = useState(null); // {epId, nonce} 跳播客列表该期
  const [historyFocus, setHistoryFocus] = useState(null); // {nonce} 从「我的」跳收听历史
  const [generatedEps, setGeneratedEps] = useState([]); // AI 生成播客（历史三源统一用）
  const autoNextRef = useRef({ enabled: false, queue: [] }); // 未听完自动接下一期
  const resumeHistoryRef = useRef(null);
  useEffect(() => { loadGeneratedPodcasts().then(setGeneratedEps).catch(() => {}); }, [refreshKey]);
  const [sourcesBack, setSourcesBack] = useState('settings'); // 书源中心返回目标：settings | null(我的)
  const podcastGenRef = useRef(null); podcastGenRef.current = podcastGen;
  const [showRoundtable, setShowRoundtable] = useState(false); // 书架圆桌会
  const openAiPanel = (book, content, position, actions, pendingAction) => {
    setAiPanel({ book, content, position, actions, pendingAction });
    setAiVisible(true);
  };
  // 关闭只隐藏不清空书籍状态，避免收起动画中闪「先打开一本书」
  const closeAiPanel = () => { setAiVisible(false); setPendingExplain(null); };
  const [refreshKey, setRefreshKey] = useState(0);
  const [exitHint, setExitHint] = useState(false); // 根部首次系统返回提示（二次才退出）
  const exitArmedAtRef = useRef(0);
  const [settingsSection, setSettingsSection] = useState(null); // 设置子页深链（如 AI 未配置直达 AI 服务）
  const playerRef = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sleepTimerRef = useRef(null);

  const [remoteConfig, setRemoteConfig] = useState(EMPTY_CONFIG);
  const [dismissedAnn, setDismissedAnn] = useState([]);
  const settingsLoadedRef = useRef(false);
  const remoteCfgRef = useRef(null);
  const defaultsTriedRef = useRef(false);
  const tryRemoteDefaults = cfg => {
    if (!cfg || !settingsLoadedRef.current || defaultsTriedRef.current) return;
    defaultsTriedRef.current = true;
    const { settings: next, applied } = applyRemoteDefaults(settingsRef.current, cfg, {
      ttsVoice: DEFAULT_SETTINGS.ttsVoice, ttsSpeed: DEFAULT_SETTINGS.ttsSpeed,
      theme: DEFAULT_SETTINGS.theme,
    });
    if (applied.length) { setSettings(next); saveSettings(next); }
  };
  useEffect(() => {
    loadSettings().then(s => {
      settingsLoadedRef.current = true; setSettings(s);
      settingsRef.current = s; tryRemoteDefaults(remoteCfgRef.current);
    });
  }, []); // eslint-disable-line

  // 双人播客后台生成队列：App 级运行，离开生成页继续；完成横幅/通知，点横幅跳播客列表该期
  useEffect(() => {
    initGenRunner({ getSettings: () => settingsRef.current });
    const unsub = subscribeGenQueue((q, event) => {
      setGenQueueState([...q]);
      if (event && event.type === 'done' && event.episode) {
        if (podcastGenRef.current) {
          // 还在生成页：生成完直接跳播客列表该期
          setPodcastGen(null);
          setTab('listen');
          setGeneratedFocus({ epId: event.episode.id, nonce: Date.now() });
        } else {
          setGenBanner({ episode: event.episode, notified: event.notified });
        }
      }
      if (event && event.type === 'failed') {
        Alert.alert('AI 播客生成失败', event.error || '请到生成页查看队列重试');
      }
    });
    return unsub;
  }, []); // eslint-disable-line

  // 远程配置（后台管理）：先用缓存展示，再拉取最新；失败不阻塞、不报错
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [cached, dismissed] = await Promise.all([
          AsyncStorage.getItem('zhiyue.remoteConfig.v1'),
          AsyncStorage.getItem('zhiyue.dismissedAnn.v1'),
        ]);
        if (!alive) return;
        if (dismissed) setDismissedAnn(JSON.parse(dismissed) || []);
        if (cached) {
          const cfg = normalizeRemoteConfig(JSON.parse(cached));
          remoteCfgRef.current = cfg; setRemoteConfig(cfg); tryRemoteDefaults(cfg);
        }
      } catch (e) { /* 缓存损坏忽略 */ }
      try {
        const res = await fetch(REMOTE_CONFIG_URL);
        if (!res.ok) return;
        const cfg = normalizeRemoteConfig(await res.json());
        if (!alive) return;
        remoteCfgRef.current = cfg; setRemoteConfig(cfg); tryRemoteDefaults(cfg);
        AsyncStorage.setItem('zhiyue.remoteConfig.v1', JSON.stringify(cfg)).catch(() => {});
        const current = Constants.expoConfig?.version || '0.0.0';
        if (updateAvailable(cfg, current)) {
          const prompted = await AsyncStorage.getItem('zhiyue.updatePrompted.v1');
          if (prompted !== cfg.appUpdate.latestVersion) {
            await AsyncStorage.setItem('zhiyue.updatePrompted.v1', cfg.appUpdate.latestVersion);
            Alert.alert('发现新版本 ' + cfg.appUpdate.latestVersion,
              cfg.appUpdate.notes || '后台已发布新版本，是否前往下载？',
              [{ text: '稍后', style: 'cancel' },
               { text: '去下载', onPress: () => Linking.openURL(cfg.appUpdate.downloadUrl).catch(() => {}) }]);
          }
        }
      } catch (e) { /* 离线用缓存 */ }
    })();
    return () => { alive = false; };
  }, []); // eslint-disable-line

  /** 账号同步：打开 App 拉取、切后台推送、阅读进度变化防抖推送（未登录静默跳过） */
  const syncOptionsRef = useRef(null);
  syncOptionsRef.current = {
    remoteConfig,
    onSettingsApplied: merged => { if (merged) setSettings(merged); setRefreshKey(k => k + 1); },
  };
  useEffect(() => {
    syncNow(syncOptionsRef.current).catch(() => {});
    // Google Drive 自动备份（默认关）：打开 App / 切回前台时检查是否到期
    const autoBackup = () => {
      if (settingsLoadedRef.current) maybeAutoBackup(settingsRef.current).catch(() => {});
    };
    const autoTimer = setTimeout(autoBackup, 8000);
    const sub = AppState.addEventListener('change', s => {
      if (s === 'background' || s === 'inactive') scheduleSync(syncOptionsRef.current, 0);
      if (s === 'active') { scheduleSync(syncOptionsRef.current, 1000); autoBackup(); }
    });
    return () => { clearTimeout(autoTimer); sub.remove(); };
  }, []);
  useEffect(() => {
    if (listenSession || readerSession) scheduleSync(syncOptionsRef.current, 15000);
  }, [listenPosition, readPosition, listenSession, readerSession]);

  const changeSettings = useCallback(arg => {
    // 支持函数式更新：基于最新 settingsRef 合并，防异步旧快照覆盖刚改的定时关闭等
    const s = typeof arg === 'function' ? arg(settingsRef.current) : arg;
    const wasSync = !!settingsRef.current.syncReadListenProgress;
    settingsRef.current = s;
    setSettings(s);
    saveSettings(s);
    // 刚开启「同步进度」：同一本书阅读/听书对齐到一处（播放中以听书为准，否则以阅读为准）
    if (!wasSync && s.syncReadListenProgress) {
      const ls = listenSessionRef.current; const rs = readerSessionRef.current;
      if (ls && rs && ls.book.id === rs.book.id && playerRef.current) {
        if (playerRef.current.playing) {
          const pos = playerRef.current.position();
          setReadPosition(pos);
          saveProgress(rs.book.id, pos.chapter, pos.paragraph, true).catch(() => {});
        } else {
          const pos = readPositionRef.current;
          playerRef.current.jump(pos.chapter, pos.paragraph);
          saveListenProgress(ls.book.id, pos.chapter, pos.paragraph, true).catch(() => {});
        }
      }
    }
    // 音色/配置/语速变更立即生效：播放中从当前段重合成，暂停中丢弃旧音频
    if (playerRef.current) playerRef.current.updateSettings(s);
  }, []);

  /** 定时关闭朗读：15/30/60 分钟计时，或播完本章 */
  useEffect(() => {
    if (sleepTimerRef.current) { clearTimeout(sleepTimerRef.current); sleepTimerRef.current = null; }
    const mode = settings.sleepTimer;
    if (playerRef.current) playerRef.current.sleepAtChapterEnd = mode === 'chapter' && playing;
    if (playing && ['15', '30', '60'].includes(mode)) {
      sleepTimerRef.current = setTimeout(async () => {
        if (playerRef.current) await playerRef.current.pause();
        Alert.alert('定时关闭', '已按设定暂停朗读');
      }, Number(mode) * 60 * 1000);
    }
    return () => { if (sleepTimerRef.current) clearTimeout(sleepTimerRef.current); };
  }, [settings.sleepTimer, playing]);

  /** 阅读时长统计：阅读页前台或朗读中，每 10 秒记账 */
  const inReader = !!readerBookId && readerSession && readerSession.book.id === readerBookId;
  const eyeCareStartRef = React.useRef(Date.now());
  useEffect(() => {
    if (!inReader && !playing) { eyeCareStartRef.current = Date.now(); return; }
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') {
        recordReadingSeconds(10, playing ? 'listen' : 'read').catch(() => {});
        const s = settingsRef.current;
        if (s.featEyeCare && Date.now() - eyeCareStartRef.current >= (s.eyeCareMin || 30) * 60000) {
          eyeCareStartRef.current = Date.now();
          Alert.alert('护眼提醒', '已连续阅读 ' + (s.eyeCareMin || 30) + ' 分钟，休息一下眼睛吧');
        }
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [inReader, playing]);

  const loadContentCached = useCallback(async book => {
    const cache = contentCacheRef.current;
    if (!cache.has(book.id)) cache.set(book.id, await loadBookContent(book.id));
    return cache.get(book.id);
  }, []);

  const syncedOnlyAlert = book => {
    if (!book.syncedOnly) return false;
    Alert.alert('正文未同步到本机',
      '这本书的进度与笔记已同步，但书籍文件还没到这台设备。重新导入同一本书后会自动接上进度与笔记；开启书籍文件同步后可自动下载。');
    return true;
  };

  /** 听书/播客历史记录（最近播放+续播位置，同步走 playhistory 记录） */
  const historySaveRef = useRef(0);
  const recordHistory = useCallback(async entry => {
    try {
      const cur = await loadPlayHistory();
      await savePlayHistory(upsertHistory(cur, entry, Date.now()));
    } catch (e) { /* 历史记录失败不影响播放 */ }
  }, []);

  /** 建立/复用听书会话：从独立听书进度起步（同步开关开时跟随阅读进度）。
   *  不打开阅读页、不动阅读位置。 */
  const ensureListenSession = useCallback(async (book, jumpTo) => {
    const content = await loadContentCached(book);
    if (!listenSessionRef.current || listenSessionRef.current.book.id !== book.id) {
      if (playerRef.current) await playerRef.current.stop();
      const bookSettings = book.ttsSpeed
        ? { ...settingsRef.current, ttsSpeed: book.ttsSpeed } : settingsRef.current;
      if (book.ttsSpeed && book.ttsSpeed !== settingsRef.current.ttsSpeed) {
        setSettings(bookSettings); saveSettings(bookSettings);
      }
      const player = new Player({
        book, content, settings: bookSettings,
        startPosition: jumpTo || resolveListenStart(book, !!bookSettings.syncReadListenProgress),
        onPosition: pos => {
          setListenPosition({ ...pos });
          if (Date.now() - historySaveRef.current > 15000) {
            historySaveRef.current = Date.now();
            recordHistory({ type: 'book', bookId: book.id, fingerprint: book.fingerprint,
              title: book.title, subtitle: book.author || '',
              chapter: pos.chapter || 0, paragraph: pos.paragraph || 0,
              chapterTitle: content.chapters?.[pos.chapter || 0]?.title || '' });
          }
          // 同步开关开且正打开同一本书阅读页时，阅读位置跟随听书
          const rs = readerSessionRef.current;
          if (settingsRef.current.syncReadListenProgress && rs &&
              rs.book.id === book.id && readerBookIdRef.current === book.id) {
            setReadPosition({ ...pos });
          }
        },
        onState: (state, err) => {
          setPlaying(state === 'playing');
          if (state === 'error') Alert.alert('朗读出错', String(err?.message || err));
          if (state === 'finished') Alert.alert('已读完', '全书朗读完成');
          if (state === 'sleep') Alert.alert('定时关闭', '本章已播完，朗读已暂停');
        },
      });
      playerRef.current = player;
      const sess = { book, content };
      listenSessionRef.current = sess;
      setListenSession(sess);
      setListenPosition(player.position());
      setPlaying(false);
    } else {
      const sess = { ...listenSessionRef.current, book };
      listenSessionRef.current = sess;
      setListenSession(sess);
      if (jumpTo) await playerRef.current?.jump(jumpTo.chapter, jumpTo.paragraph);
    }
  }, [loadContentCached]);

  /** 打开阅读页：从阅读进度起步，不停听书、不动听书位置（同步开关开时对齐听书）。 */
  const openReader = useCallback(async (book, jumpTo) => {
    setMiniHidden(false); // 主动进阅读页：迷你条重新显示
    if (syncedOnlyAlert(book)) return;
    try {
      const content = await loadContentCached(book);
      const sess = { book, content };
      readerSessionRef.current = sess;
      setReaderSession(sess);
      let start = jumpTo || resolveReadStart(book);
      const ls = listenSessionRef.current;
      if (!jumpTo && settingsRef.current.syncReadListenProgress &&
          ls && ls.book.id === book.id && playerRef.current) {
        start = playerRef.current.position();
      }
      setReadPosition(start);
      if (jumpTo) {
        saveProgress(book.id, start.chapter, start.paragraph,
          !!settingsRef.current.syncReadListenProgress).catch(() => {});
      }
      readerBookIdRef.current = book.id;
      setReaderBookId(book.id);
    } catch (e) { Alert.alert('打开失败', e.message); }
  }, [loadContentCached]);

  /** 开始听书：独立听书块，不打开阅读页、不改变阅读位置。 */
  const startListen = useCallback(async (book, { jumpTo = null, showPlayer = true } = {}) => {
    if (syncedOnlyAlert(book)) return;
    try {
      await ensureListenSession(book, jumpTo);
      const pos = playerRef.current ? playerRef.current.position() : (jumpTo || {});
      recordHistory({ type: 'book', bookId: book.id, fingerprint: book.fingerprint,
        title: book.title, subtitle: book.author || '',
        chapter: pos.chapter || 0, paragraph: pos.paragraph || 0,
        chapterTitle: listenSessionRef.current?.content?.chapters?.[pos.chapter || 0]?.title || '' });
      await pausePodcast();
      setActiveSource('listen');
      if (showPlayer) setShowPlayer(true);
      if (playerRef.current && !playerRef.current.playing) {
        if (playerRef.current.pausedOnce && !jumpTo) await playerRef.current.resume();
        else await playerRef.current.play();
      }
    } catch (e) { Alert.alert('打开失败', e.message); }
  }, [ensureListenSession, recordHistory]); // pausePodcast 定义在下方，调用时已初始化

  const openBook = useCallback(async (book, { listen = false, jumpTo = null } = {}) => {
    if (listen) return startListen(book, { jumpTo });
    return openReader(book, jumpTo);
  }, [startListen, openReader]);

  /** 阅读翻页/目录/搜索：只动阅读进度；同步开关开时听书跟随（同一本书）。 */
  const handleReadPosition = useCallback(pos => {
    setReadPosition(pos);
    const rs = readerSessionRef.current;
    if (!rs) return;
    const syncOn = !!settingsRef.current.syncReadListenProgress;
    saveProgress(rs.book.id, pos.chapter, pos.paragraph, syncOn).catch(() => {});
    const ls = listenSessionRef.current;
    if (syncOn && ls && ls.book.id === rs.book.id && playerRef.current &&
        !samePos(playerRef.current.position(), pos)) {
      playerRef.current.jump(pos.chapter, pos.paragraph);
    }
  }, []);

  const persistPodProgress = useCallback(next => {
    podcastProgressRef.current = next; setPodcastProgress(next);
    savePodcastProgress(next).catch(() => {});
  }, []);
  // 播客内部实现（只在串行队列里执行，决策读最新 ref 不读点击时快照）
  const pausePodcastInner = async () => {
    if (podcastSoundRef.current) {
      try { await podcastSoundRef.current.pauseAsync(); } catch (e) {}
    }
    setPodcastNowSync(prev => prev ? { ...prev, playing: false } : prev);
  };
  const pausePodcast = useCallback(
    () => podcastQueueRef.current.run(pausePodcastInner), []); // eslint-disable-line
  const stopPodcast = useCallback(() => podcastQueueRef.current.run(async () => {
    const nowStop = podcastNowRef.current;
    if (nowStop) { // ×停播不清进度：先落盘当前位
      persistPodProgress(savePodProgress(podcastProgressRef.current,
        nowStop.ep.id, nowStop.posSec || 0, nowStop.durSec || 0));
    }
    if (podcastSoundRef.current) {
      const snd = podcastSoundRef.current; podcastSoundRef.current = null;
      try { await snd.stopAsync(); await snd.unloadAsync(); } catch (e) {}
    }
    setPodcastNowSync(null); setShowPodcastPlayer(false);
  }), [persistPodProgress]);
  // 片头/片尾提示音：expo-av 顺序播放（无内置音乐、非混音），走同一串行队列不叠声
  const outroPlayedRef = useRef('');
  const playChime = async uri => {
    if (!uri) return;
    try {
      const { sound: chime } = await Audio.Sound.createAsync(
        { uri }, { shouldPlay: true, volume: 0.7 });
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2200);
        chime.setOnPlaybackStatusUpdate(st => {
          if (st.didJustFinish || st.error) { clearTimeout(timer); resolve(); }
        });
      });
      await chime.unloadAsync().catch(() => {});
    } catch (e) { /* 提示音失败不挡正片 */ }
  };
  const playPodcastInner = async (sub, ep, episodes) => {
    const now = podcastNowRef.current;
    const act = decidePodcastTap(now && now.ep.id, !!(now && now.playing), ep.id);
    if (act !== 'load' && podcastSoundRef.current) {
      if (act === 'pause') { await pausePodcastInner(); return; }
      // resume：同一实例继续，不新建；先停听书保互斥
      if (playerRef.current && playerRef.current.playing) await playerRef.current.pause();
      await initAudioMode(); // 恢复播放前重置会话，防录音后听筒残留
      await podcastSoundRef.current.playAsync();
      setPodcastNowSync(prev => prev ? { ...prev, playing: true } : prev);
      setActiveSource('podcast');
      return;
    }
    // AI 生成节目播放前自动修复：路径找回+分段净化重合并（不付费），
    // 旧版字节拼接文件 AVPlayer 报 -11800，修复后可播
    if (ep && ((ep.segmentFiles && ep.segmentFiles.length) ||
        String(ep.url || '').includes('podcast-gen/'))) {
      ep = await repairGeneratedEpisode(ep);
      if (episodes) episodes = episodes.map(e => (e.id === ep.id ? ep : e));
    }
    // load：先停听书、停并卸载旧播客实例，再建唯一新实例
    if (playerRef.current && playerRef.current.playing) await playerRef.current.pause();
    if (podcastSoundRef.current) {
      const old = podcastSoundRef.current; podcastSoundRef.current = null;
      try { await old.stopAsync(); await old.unloadAsync(); } catch (e) {}
    }
    await initAudioMode(); // 后台/锁屏继续
    const resume = resumePosition(podcastProgressRef.current, ep.id);
    setPodcastLoadingId(ep.id);
    let sound;
    try {
      ({ sound } = await Audio.Sound.createAsync(
        { uri: ep.url }, { shouldPlay: false, positionMillis: resume * 1000 }));
    } finally { setPodcastLoadingId(null); }
    podcastSoundRef.current = sound;
    recordHistory({ type: 'podcast', epId: ep.id, epUrl: ep.url,
      title: ep.title || '未命名节目', subName: sub.name || '',
      posSec: resume, durSec: ep.durationSec || 0, epDate: ep.date || '' });
    const list = episodes && episodes.length ? episodes : [ep];
    setPodcastNowSync({ ep, subName: sub.name, episodes: list,
      index: Math.max(0, list.findIndex(e => e.id === ep.id)),
      posSec: resume, durSec: ep.durationSec || 0, playing: true, speed: 1 });
    setActiveSource('podcast');
    sound.setOnPlaybackStatusUpdate(st => {
      if (!st.isLoaded || podcastSoundRef.current !== sound) return;
      if (st.didJustFinish && ep.introOutro && ep.chimeUri &&
          outroPlayedRef.current !== ep.id + ':' + Math.round(st.positionMillis || 0)) {
        outroPlayedRef.current = ep.id + ':' + Math.round(st.positionMillis || 0);
        podcastQueueRef.current.run(() => playChime(ep.chimeUri));
      }
      const posSec = (st.positionMillis || 0) / 1000;
      const durSec = (st.durationMillis || 0) / 1000;
      setPodcastNowSync(prev => prev && prev.ep.id === ep.id
        ? { ...prev, posSec, durSec: durSec || prev.durSec, playing: st.isPlaying } : prev);
      if (st.didJustFinish && autoNextRef.current.enabled) {
        const q = (autoNextRef.current.queue || [])
          .filter(e => (e.epId || e.id) !== ep.id);
        const nxt = q[0];
        if (nxt) {
          autoNextRef.current = { enabled: true, queue: q.slice(1) };
          setTimeout(() => { resumeHistoryRef.current && resumeHistoryRef.current(nxt); }, 600);
        }
      }
      if (Date.now() - podcastSaveRef.current > 5000 || st.didJustFinish) {
        podcastSaveRef.current = Date.now();
        persistPodProgress(savePodProgress(podcastProgressRef.current, ep.id, posSec, durSec));
        recordHistory({ type: 'podcast', epId: ep.id, epUrl: ep.url,
          title: ep.title || '未命名节目', subName: sub.name || '',
          posSec, durSec, epDate: ep.date || '' });
      }
    });
    if (ep.introOutro && ep.chimeUri && resume < 2) await playChime(ep.chimeUri);
    await sound.playAsync();
  };
  const playPodcastEpisode = useCallback((sub, ep, episodes) =>
    podcastQueueRef.current.run(async () => {
      try { await playPodcastInner(sub, ep, episodes); }
      catch (e) {
        const isGen = !!(ep && ((ep.segmentFiles && ep.segmentFiles.length) ||
          String(ep.url || '').includes('podcast-gen/')));
        if (isGen) {
          Alert.alert('播放失败', friendlyPlaybackError(e, true), [
            { text: '取消', style: 'cancel' },
            { text: '修复并播放', onPress: () => podcastQueueRef.current.run(async () => {
              try {
                const fixed = await repairGeneratedEpisode(ep);
                await playPodcastInner(sub, fixed, episodes);
              } catch (e2) { Alert.alert('修复失败', friendlyPlaybackError(e2, true)); }
            }) },
          ]);
        } else Alert.alert('播放失败', friendlyPlaybackError(e, false));
      }
    }), [persistPodProgress, recordHistory]); // eslint-disable-line
  // 切换按钮（迷你条/播放页/继续收听）：执行时读最新一期，连点即播/停交替
  const togglePodcast = useCallback(() => podcastQueueRef.current.run(async () => {
    const now = podcastNowRef.current;
    if (!now) return;
    try { await playPodcastInner({ name: now.subName }, now.ep, now.episodes); }
    catch (e) { Alert.alert('播放失败', e.message); }
  }), [persistPodProgress, recordHistory]); // eslint-disable-line
  const podcastSeekBy = useCallback(sec => podcastQueueRef.current.run(async () => {
    const now = podcastNowRef.current;
    if (!podcastSoundRef.current || !now) return;
    await podcastSoundRef.current
      .setPositionAsync(Math.max(0, (now.posSec + sec) * 1000)).catch(() => {});
  }), []);
  const podcastSeekTo = useCallback(ratio => podcastQueueRef.current.run(async () => {
    const now = podcastNowRef.current;
    if (!podcastSoundRef.current || !now || !now.durSec) return;
    await podcastSoundRef.current
      .setPositionAsync(ratio * now.durSec * 1000).catch(() => {});
  }), []);
  const podcastStep = useCallback(dir => podcastQueueRef.current.run(async () => {
    const now = podcastNowRef.current; // 连点上下期按最新 index 推进
    if (!now) return;
    const next = now.episodes[now.index + dir];
    if (!next) return;
    try { await playPodcastInner({ name: now.subName }, next, now.episodes); }
    catch (e) { Alert.alert('播放失败', e.message); }
  }), [persistPodProgress, recordHistory]); // eslint-disable-line
  const podcastSpeed = useCallback(sp => podcastQueueRef.current.run(async () => {
    setPodcastNowSync(prev => prev ? { ...prev, speed: sp } : prev);
    if (podcastSoundRef.current) {
      await podcastSoundRef.current.setRateAsync(sp, true).catch(() => {});
    }
  }), []);

  // 单句重录（生成节目）：替换分段并重合并；正在播该期则同位置重载
  const handleRerecordSegment = useCallback(async (ep, index) => {
    const updated = await rerecordSegment(ep, index, settingsRef.current);
    const now = podcastNowRef.current;
    if (now && now.ep.id === ep.id) {
      const pos = now.posSec || 0; const wasPlaying = now.playing;
      persistPodProgress(savePodProgress(podcastProgressRef.current, ep.id, pos, now.durSec || 0));
      await stopPodcast();
      await playPodcastEpisode({ name: now.subName }, updated, now.episodes);
      if (!wasPlaying) await pausePodcast();
    }
    return updated;
  }, [persistPodProgress, stopPodcast, playPodcastEpisode, pausePodcast]);

  const podcastStepRef = useRef(podcastStep); podcastStepRef.current = podcastStep;
  const podcastSeekByRef = useRef(podcastSeekBy); podcastSeekByRef.current = podcastSeekBy;
  // 锁屏/控制中心正在播放：听书与播客统一上报标题/章节/进度/播放态，
  // 远程命令（播放暂停/上下段/快进退/seek）回接现有播放器
  useEffect(() => {
    if (podcastNow) {
      setNowPlaying({
        title: podcastNow.ep.title, artist: podcastNow.subName, album: '播客',
        duration: podcastNow.durSec || 0, position: podcastNow.posSec || 0,
        playing: podcastNow.playing, rate: podcastNow.speed || 1,
        artworkUri: podcastNow.ep.cover || podcastNow.ep.image || null,
      });
    } else if (listenSession) {
      const ch = listenSession.content.chapters[listenPosition.chapter];
      const paras = ch ? ch.paragraphs.length : 0;
      setNowPlaying({
        title: listenSession.book.title,
        artist: ch ? ch.title : '',
        album: '听书 · 第' + (listenPosition.chapter + 1) + '章',
        duration: paras, position: listenPosition.paragraph,
        playing, rate: settings.ttsSpeed || 1,
        artworkUri: listenSession.book.coverUri || listenSession.book.cover || null,
      });
    } else clearNowPlaying();
  }, [podcastNow, listenSession, listenPosition, playing, settings.ttsSpeed]);
  useEffect(() => addRemoteCommandListener(async ({ action, position }) => {
    const p = playerRef.current;
    if (podcastNowRef.current) {
      // 锁屏命令与界面连点共用串行队列，决策在执行时按最新状态做
      if (action === 'play') {
        await podcastQueueRef.current.run(async () => {
          const now = podcastNowRef.current;
          if (!now || now.playing || !podcastSoundRef.current) return;
          if (playerRef.current && playerRef.current.playing) await playerRef.current.pause();
          await initAudioMode();
          await podcastSoundRef.current.playAsync().catch(() => {});
          setPodcastNowSync(prev => prev ? { ...prev, playing: true } : prev);
          setActiveSource('podcast');
        });
      } else if (action === 'pause') await pausePodcast();
      else if (action === 'toggle') await togglePodcast();
      else if (action === 'next') podcastStepRef.current(1);
      else if (action === 'previous') podcastStepRef.current(-1);
      else if (action === 'skipForward') podcastSeekByRef.current(15);
      else if (action === 'skipBackward') podcastSeekByRef.current(-15);
      else if (action === 'seek') {
        await podcastQueueRef.current.run(async () => {
          if (podcastSoundRef.current) {
            await podcastSoundRef.current.setPositionAsync((position || 0) * 1000).catch(() => {});
          }
        });
      }
      return;
    }
    if (!p) return;
    if (action === 'play') { if (p.pausedOnce) await p.resume(); else await p.play(); }
    else if (action === 'pause') await p.pause();
    else if (action === 'toggle') { if (p.playing) await p.pause(); else if (p.pausedOnce) await p.resume(); else await p.play(); }
    else if (action === 'next' || action === 'skipForward') await p.next();
    else if (action === 'previous' || action === 'skipBackward') await p.prev();
  }), [pausePodcast, togglePodcast]);

  const togglePlay = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    if (playing) await p.pause();
    else {
      await pausePodcast(); // 互斥：听书开始前停播客并保存进度
      setActiveSource('listen');
      if (p.pausedOnce) await p.resume();
      else await p.play();
    }
  }, [playing, pausePodcast]);

  const closeListenSession = useCallback(async () => {
    if (playerRef.current) await playerRef.current.stop();
    playerRef.current = null;
    listenSessionRef.current = null;
    setListenSession(null);
    setPlaying(false);
    setShowPlayer(false);
    setRefreshKey(k => k + 1);
  }, []);

  const goTab = key => {
    setTab(key);
    if (key !== 'mine') setMinePage(null);
    setRefreshKey(k => k + 1);
  };

  // 安卓系统返回（左右边缘手势导航/返回键）逐级 pop，永不一划退 App：
  // 旧版未注册 BackHandler，任何页面边缘划都走系统默认直接退出。
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const action = decideBack({
        aiVisible, showBrain, showRoundtable, podcastGen: !!podcastGen,
        showPlayer, showPodcastPlayer, inReader, minePage, showSources, tab,
        exitArmed: Date.now() - exitArmedAtRef.current < 2000,
      });
      if (action === 'exit') return false; // 根部二次确认，放行系统退出
      if (action === 'closeAi') closeAiPanel();
      else if (action === 'closeOverlay') {
        if (showBrain) setShowBrain(false);
        else if (showRoundtable) setShowRoundtable(false);
        else if (podcastGen) setPodcastGen(null);
        else if (showPlayer) setShowPlayer(false);
        else if (showPodcastPlayer) setShowPodcastPlayer(false);
      } else if (action === 'exitReader') {
        readerBookIdRef.current = null;
        setReaderBookId(null); setRefreshKey(k => k + 1);
      } else if (action === 'popSecondary') {
        if (showSources) setShowSources(false);
        else if (minePage === 'sources') setMinePage(sourcesBack);
        else setMinePage(null);
      } else if (action === 'goShelf') goTab('shelf');
      else if (action === 'exitHint') {
        exitArmedAtRef.current = Date.now();
        setExitHint(true);
        setTimeout(() => setExitHint(false), 2000);
      }
      return true;
    });
    return () => sub.remove();
    // closeAiPanel/goTab 为本地稳定语义函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiVisible, showBrain, showRoundtable, podcastGen, showPlayer,
      showPodcastPlayer, inReader, minePage, showSources, tab, sourcesBack]);

  const openSettings = section => { setSettingsSection(section || null); setTab('mine'); setMinePage('settings'); };

  /** 历史续播：听书跳回章节段落，播客按记录位置续播 */
  const resumeHistory = useCallback(async entry => {
    if (!entry) return;
    if (entry.kind === 'generated' || entry.type === 'generated') {
      const eps = await loadGeneratedPodcasts().catch(() => []);
      const ep = eps.find(e => e.id === entry.epId);
      if (!ep) { Alert.alert('无法续播', '这期 AI 播客已删除'); return; }
      if (entry.posSec) {
        persistPodProgress(savePodProgress(
          podcastProgressRef.current, ep.id, entry.posSec, entry.durSec || ep.durationSec || 0));
      }
      playPodcastEpisode({ name: 'AI 生成播客' }, ep, eps);
      setShowPodcastPlayer(true);
      return;
    }
    if (entry.type === 'podcast') {
      if (!entry.epUrl) { Alert.alert('无法续播', '这条历史缺少音频地址'); return; }
      const ep = { id: entry.epId, url: entry.epUrl, title: entry.title,
        durationSec: entry.durSec || 0, date: entry.epDate || '' };
      if (entry.posSec) {
        persistPodProgress(savePodProgress(
          podcastProgressRef.current, ep.id, entry.posSec, entry.durSec || 0));
      }
      playPodcastEpisode({ name: entry.subName || '' }, ep, [ep]);
      setShowPodcastPlayer(true);
      return;
    }
    const books = await listBooks();
    const book = books.find(b => b.id === entry.bookId) ||
      books.find(b => entry.fingerprint && b.fingerprint === entry.fingerprint);
    if (!book) { Alert.alert('无法续播', '这本书已不在书架'); return; }
    startListen(book, { jumpTo: { chapter: entry.chapter || 0, paragraph: entry.paragraph || 0 } });
  }, [playPodcastEpisode, persistPodProgress, startListen]);
  resumeHistoryRef.current = resumeHistory;

  const renderTab = () => {
    if (tab === 'shelf') {
      return (
        <BookshelfScreen settings={settings} onSettingsChange={changeSettings}
          refreshKey={refreshKey}
          onOpen={book => openBook(book)} onListen={book => openBook(book, { listen: true })}
          onAiAssist={async book => {
            const content = await loadContentCached(book);
            openAiPanel(book, content,
              { chapter: book.progress?.chapter || 0, paragraph: book.progress?.paragraph || 0 },
              BOOK_ACTIONS, null);
          }}
          onRoundtable={() => setShowRoundtable(true)} />
      );
    }
    if (tab === 'discover') {
      if (showSources) {
        return (
          <SourcesScreen settings={settings} onSettingsChange={changeSettings}
            onBack={() => setShowSources(false)} />
        );
      }
      return (
        <DiscoverScreen settings={settings} onSettingsChange={changeSettings} remoteConfig={remoteConfig}
          onImported={() => goTab('shelf')} onOpenSources={() => setShowSources(true)} />
      );
    }
    if (tab === 'listen') {
      return (
        <ListenScreen settings={settings} onSettingsChange={changeSettings} remoteConfig={remoteConfig}
          refreshKey={refreshKey}
          listenSession={listenSession} listenPosition={listenPosition} playing={playing}
          podcastNow={podcastNow} podcastProgress={podcastProgress} podcastLoadingId={podcastLoadingId}
          onPlayEpisode={playPodcastEpisode}
          onListenBook={book => startListen(book)}
          onOpenPlayer={() => { setMiniHidden(false); setShowPlayer(true); }}
          onTogglePlay={togglePlay}
          onOpenPodcastPlayer={() => { setMiniHidden(false); setShowPodcastPlayer(true); }}
          onTogglePodcast={togglePodcast}
          miniPlayerVisible={miniVisible}
          onGoShelf={() => goTab('shelf')}
          onPodcastGen={(book, content) => setPodcastGen({ book, content })}
          onResumeHistory={resumeHistory} generatedFocus={generatedFocus}
          historyFocus={historyFocus}
          generatedHistory={generatedEps
            .filter(ep => podcastProgress[ep.id])
            .map(ep => ({ id: ep.id, title: ep.title,
              updatedAt: podcastProgress[ep.id].at || ep.createdAt || 0,
              posSec: podcastProgress[ep.id].posSec || 0,
              durSec: podcastProgress[ep.id].durSec || ep.durationSec || 0,
              finished: !!podcastProgress[ep.id].done }))}
          onDeleteGeneratedHistory={entry => {
            const next = { ...podcastProgressRef.current };
            delete next[entry.epId];
            persistPodProgress(next);
          }}
          onAutoNextQueueChange={q => { autoNextRef.current = q; }} />
      );
    }
    if (tab === 'reading') {
      return (
        <ContinueScreen settings={settings} refreshKey={refreshKey}
          onOpen={book => openBook(book)} onListen={book => openBook(book, { listen: true })}
          onGoShelf={() => goTab('shelf')} onGoDiscover={() => goTab('discover')}
          onGoVocab={() => { setTab('mine'); setMinePage('vocab'); }}
          onGoNotes={() => { setTab('mine'); setMinePage('notes'); }} />
      );
    }
    // 我的
    if (minePage === 'stats') {
      return (
        <StatsScreen settings={settings} onSettingsChange={changeSettings}
          refreshKey={refreshKey} onBack={() => setMinePage(null)} />
      );
    }
    if (minePage === 'notes') {
      return (
        <NotesScreen refreshKey={refreshKey} onBack={() => setMinePage(null)}
          onOpenNote={(book, note) => openBook(book, { jumpTo: note })} />
      );
    }
    if (minePage === 'sources') {
      return (
        <SourcesScreen settings={settings} onSettingsChange={changeSettings}
          onBack={() => setMinePage(sourcesBack)} />
      );
    }
    if (minePage === 'account') {
      return (
        <AccountScreen onBack={() => setMinePage(null)}
          onSynced={merged => { if (merged) setSettings(merged); setRefreshKey(k => k + 1); }} />
      );
    }
    if (minePage === 'vocab') {
      return (
        <VocabScreen settings={settings} onBack={() => setMinePage(null)}
          onOpenSource={async v => {
            const books = await listBooks().catch(() => []);
            const book = books.find(b => b.id === v.bookId) ||
              books.find(b => b.title === v.bookTitle);
            if (!book) { Alert.alert('找不到原书', '《' + (v.bookTitle || '') + '》不在书架里，可能已删除。'); return; }
            openBook(book, { jumpTo: { chapter: v.chapter || 0, paragraph: v.paragraph || 0 } });
          }} />
      );
    }
    if (minePage === 'settings') {
      return (
        <SettingsScreen settings={settings} onChange={changeSettings} remoteConfig={remoteConfig} initialSection={settingsSection}
          onOpenSources={() => { setSourcesBack('settings'); setMinePage('sources'); }}
          onBack={() => setMinePage(null)}
          onDataRestored={() => { loadSettings().then(setSettings); setRefreshKey(k => k + 1); }} />
      );
    }
    return (
      <MineScreen settings={settings} refreshKey={refreshKey}
        onOpenStats={() => setMinePage('stats')}
        onOpenNotes={() => setMinePage('notes')}
        onOpenWishlist={() => goTab('discover')}
        onOpenAccount={() => setMinePage('account')}
        onOpenVocab={() => setMinePage('vocab')}
        onOpenAi={() => {
          const sess = readerSession || listenSession;
          openAiPanel(sess?.book || null, sess?.content || null,
            readerSession ? readPosition : listenPosition, READER_ACTIONS, null);
        }}
        onOpenListenHistory={() => { setHistoryFocus({ nonce: Date.now() }); goTab('listen'); }}
        onOpenPodcastGen={() => setPodcastGen({ book: null, content: null })}
        onOpenSources={() => { setSourcesBack(null); setMinePage('sources'); }}
        onOpenBackup={() => openSettings('data')}
        onOpenSettings={() => openSettings()} />
    );
  };

  // B 站式 mini 播放器（v0.6.7）：右下角悬浮窗，×停播；设置可彻底关闭；
  // 只在 5 个一级 Tab 浮窗（二级页/阅读/全屏播放不遮挡），暂停不再自动收起
  const onPrimaryTab = !inReader && !minePage && !showSources && !showBrain &&
    !podcastGen && !showRoundtable && !aiVisible;
  const miniVisible = shouldShowMini({
    enabled: settings.miniPlayerEnabled !== false,
    hasSession: !!(podcastNow || listenSession),
    fullscreenOpen: showPlayer || showPodcastPlayer,
    onPrimaryTab,
  });
  const miniIsPodcast = activeSource === 'podcast' ? !!podcastNow
    : activeSource === 'listen' ? false
    : !!(podcastNow && podcastNow.playing) || (!playing && !!podcastNow && !listenSession);
  const miniPlaying = miniIsPodcast ? podcastNow.playing : playing;
  const closeMini = () => {
    const decision = decideMiniClose(miniIsPodcast ? 'podcast' : 'listen');
    if (!decision.stopPlayback) return;
    if (miniIsPodcast) stopPodcast(); // 停播并清会话，进度已落盘
    else closeListenSession(); // 听书停播并清会话，听书进度已落盘
  };

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      {!inReader && (() => {
        const ann = activeAnnouncement(remoteConfig, dismissedAnn);
        if (!ann) return null;
        return (
          <TouchableOpacity style={styles.annBanner} activeOpacity={ann.link ? 0.8 : 1}
            onPress={() => ann.link && Linking.openURL(ann.link).catch(() => {})}>
            <View style={{ flex: 1 }}>
              {!!ann.title && <Text style={styles.annTitle} numberOfLines={1}>{ann.title}</Text>}
              {!!ann.content && <Text style={styles.annContent} numberOfLines={2}>{ann.content}</Text>}
            </View>
            <TouchableOpacity hitSlop={10} onPress={() => {
              const next = [...dismissedAnn, ann.id];
              setDismissedAnn(next);
              AsyncStorage.setItem('zhiyue.dismissedAnn.v1', JSON.stringify(next)).catch(() => {});
            }}>
              <Text style={styles.annClose}>×</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        );
      })()}
      <View style={{ flex: 1, paddingBottom: miniVisible ? 4 : 0 }}>
        {inReader ? (
          <ReaderScreen
            book={readerSession.book}
            content={readerSession.content}
            settings={settings}
            position={readPosition}
            listenPosition={listenSession && listenSession.book.id === readerSession.book.id
              ? listenPosition : null}
            playing={playing && !!listenSession && listenSession.book.id === readerSession.book.id}
            onBack={() => {
              readerBookIdRef.current = null;
              setReaderBookId(null); setRefreshKey(k => k + 1);
            }}
            onListen={() => startListen(readerSession.book)}
            onListenAt={(c, para) => startListen(readerSession.book,
              { jumpTo: { chapter: c, paragraph: para }, showPlayer: true })}
            onTogglePlay={async () => {
              if (listenSessionRef.current &&
                  listenSessionRef.current.book.id === readerSession.book.id) {
                await togglePlay();
              } else {
                await startListen(readerSession.book, { showPlayer: false });
              }
            }}
            onPositionChange={handleReadPosition}
            onSettingsChange={changeSettings}
            onBookChange={book => {
              const sess = { ...readerSessionRef.current, book };
              readerSessionRef.current = sess; setReaderSession(sess);
            }}
            onAiExplain={(text, kind) => {
              // 选区 AI 解释/对照翻译：自动发送简洁气泡，内部 Prompt 不进输入框
              const chTitle = readerSession.content.chapters[readPosition.chapter]?.title || '';
              setPendingExplain({
                ...buildSelectionAction(readerSession.book, chTitle, text, kind),
                nonce: Date.now(),
              });
              openAiPanel(readerSession.book, readerSession.content, readPosition,
                READER_ACTIONS, null);
            }}
            onOpenAi={() => {
              setPendingExplain(null);
              openAiPanel(readerSession.book, readerSession.content, readPosition,
                READER_ACTIONS, null);
            }}
          />
        ) : renderTab()}
      </View>

      {miniVisible && (
        miniIsPodcast ? (
          <MiniPlayer
            title={podcastNow.ep.title}
            subtitle={podcastNow.subName + ' · ' + (podcastNow.playing ? '播放中' : '暂停中')}
            coverUri={podcastNow.ep.coverUri || podcastNow.ep.cover || podcastNow.ep.coverUrl || ''}
            progressRatio={podcastNow.durSec ? podcastNow.posSec / podcastNow.durSec : 0}
            posLabel={formatTime(podcastNow.posSec)} durLabel={formatTime(podcastNow.durSec)}
            playing={podcastNow.playing} speed={podcastNow.speed || 1} seekable
            playlist={podcastPlaylistRows(podcastNow.episodes, podcastNow.ep.id)}
            onOpen={() => setShowPodcastPlayer(true)}
            onToggle={togglePodcast}
            onClose={closeMini}
            onSeekBy={podcastSeekBy} onSeekRatio={podcastSeekTo}
            onSpeed={() => podcastSpeed(nextSpeed(podcastNow.speed || 1))}
            onSelectItem={item => {
              const ep = podcastNow.episodes[item.index];
              if (ep) playPodcastEpisode({ name: podcastNow.subName }, ep, podcastNow.episodes);
            }}
          />
        ) : (
          <MiniPlayer
            book={listenSession.book}
            title={listenSession.book.title}
            subtitle={'第' + (listenPosition.chapter + 1) + '章 · ' +
              (listenSession.content.chapters[listenPosition.chapter]?.title || '') +
              ' · ' + (playing ? '播放中' : '暂停中')}
            progressRatio={listenSession.content.chapters.length
              ? (listenPosition.chapter + 1) / listenSession.content.chapters.length : 0}
            posLabel={'第' + (listenPosition.chapter + 1) + '章'}
            durLabel={'共' + listenSession.content.chapters.length + '章'}
            playing={playing} speed={settings.ttsSpeed || 1} seekable={false}
            playlist={listenPlaylistRows(listenSession.content.chapters, listenPosition.chapter)}
            onOpen={() => setShowPlayer(true)}
            onToggle={togglePlay}
            onClose={closeMini}
            onPrevItem={() => playerRef.current?.prev()}
            onNextItem={() => playerRef.current?.next()}
            onSpeed={() => changeSettings({ ...settingsRef.current,
              ttsSpeed: nextSpeed(settingsRef.current.ttsSpeed || 1) })}
            onSelectItem={item => playerRef.current?.jump(item.index, 0)}
          />
        )
      )}

      {!!genBanner && (
        <TouchableOpacity style={styles.genBanner} activeOpacity={0.9}
          onPress={() => {
            const ep = genBanner.episode; setGenBanner(null);
            setTab('listen');
            setGeneratedFocus({ epId: ep.id, nonce: Date.now() });
          }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.genBannerTitle} numberOfLines={1}>
              AI 播客生成完成：{genBanner.episode.title}
            </Text>
            <Text style={styles.genBannerSub}>
              点这里去播客列表收听{genBanner.notified ? '' : '（未开通知权限，仅 App 内提示）'}
            </Text>
          </View>
          <TouchableOpacity hitSlop={10} onPress={() => setGenBanner(null)}>
            <Text style={styles.genBannerClose}>×</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      )}
      {queueSummary(genQueueState).active > 0 && !podcastGen && (
        <View style={styles.genQueueHint} pointerEvents="none">
          <Text style={styles.genQueueHintText}>
            AI 播客生成中（队列 {queueSummary(genQueueState).active} 期，可离开页面）
          </Text>
        </View>
      )}

      {exitHint && (
        <View pointerEvents="none" style={styles.exitHint}>
          <Text style={styles.exitHintText}>再返回一次退出知阅 AI</Text>
        </View>
      )}
      {!inReader && (
        <View style={styles.tabBar}>
          {TABS.map(t => (
            <TabButton key={t.key} label={t.label} icon={t.icon}
              active={tab === t.key} onPress={() => goTab(t.key)} />
          ))}
        </View>
      )}

      {listenSession && (
        <PlayerScreen
          visible={showPlayer}
          book={listenSession.book}
          content={listenSession.content}
          position={listenPosition}
          playing={playing}
          settings={settings}
          onClose={() => setShowPlayer(false)}
          onToggle={togglePlay}
          onPrev={() => playerRef.current?.prev()}
          onJumpChapter={i => playerRef.current?.jump(i, 0)}
          onJump={(c, para) => playerRef.current?.jump(c, para)}
          onNext={() => playerRef.current?.next()}
          onSettingsChange={changeSettings}
          onRead={() => {
            // 边听边看：打开阅读页（阅读进度处），播放不中断、不跳阅读位置
            setShowPlayer(false);
            openReader(listenSession.book);
          }}
          onBookChange={book => {
            const sess = { ...listenSessionRef.current, book };
            listenSessionRef.current = sess; setListenSession(sess);
          }}
          onSpeedChange={speed => {
            changeSettings({ ...settings, ttsSpeed: speed });
            if (listenSession) {
              updateBook(listenSession.book.id, { ttsSpeed: speed }).catch(() => {});
              const sess = { ...listenSessionRef.current,
                book: { ...listenSessionRef.current.book, ttsSpeed: speed } };
              listenSessionRef.current = sess; setListenSession(sess);
            }
          }}
        />
      )}
      <PodcastPlayerScreen
        visible={showPodcastPlayer}
        now={podcastNow}
        onClose={() => setShowPodcastPlayer(false)}
        onToggle={togglePodcast}
        onSeekBy={podcastSeekBy}
        onSeekTo={podcastSeekTo}
        onPrevEp={() => podcastStep(-1)}
        onNextEp={() => podcastStep(1)}
        onSpeed={podcastSpeed}
        onSelectEpisode={ep => playPodcastEpisode({ name: podcastNow.subName }, ep, podcastNow.episodes)}
        onRerecordSegment={handleRerecordSegment}
      />
      <AiPanel visible={aiVisible && !showBrain && !podcastGen && !showRoundtable} settings={settings}
        book={aiPanel?.book || null} content={aiPanel?.content || null}
        position={aiPanel?.position || null}
        pendingExplain={pendingExplain} pendingAction={aiPanel?.pendingAction || null}
        actions={aiPanel?.actions || READER_ACTIONS}
        remoteConfig={remoteConfig}
        onOpenBrain={() => setShowBrain(true)}
        onVoiceCompanion={pickedBook => {
          // 语音陪读归位到听书播放页：用 AI 页当前书（含页内选的书）。
          // 先关 AI 面板、等 Modal 收起动画结束再开播放页，避免 iOS 双 Modal
          // 同帧切换导致提示/页面滞后到关闭后才在「我的」页弹出。
          const book = pickedBook || aiPanel?.book || readerSession?.book || listenSession?.book;
          if (!book) return; // 无书时 AI 页不显示该入口、改走页内选书，不在此弹滞后提示
          closeAiPanel();
          setTimeout(() => {
            if (listenSessionRef.current?.book?.id === book.id) {
              setMiniHidden(false); setShowPlayer(true);
            } else startListen(book);
          }, 380);
        }}
        onPodcastGen={(book, content) => {
          closeAiPanel();
          setTimeout(() => setPodcastGen({ book, content }), 380);
        }}
        onRoundtable={() => {
          closeAiPanel();
          setTimeout(() => setShowRoundtable(true), 380);
        }}
        onOpenSettings={() => { closeAiPanel(); openSettings('ai'); }}
        onJumpToSource={(bookId, chapter, paragraph) => {
          const book = aiPanel?.book;
          closeAiPanel();
          if (book && (!bookId || book.id === bookId)) {
            setTimeout(() => openBook(book, { jumpTo: { chapter: chapter || 0, paragraph: paragraph || 0 } }), 380);
          }
        }}
        onClose={closeAiPanel} />
      {!!podcastGen && (
        <View style={styles.brainOverlay}>
          <PodcastGenScreen settings={settings} onSettingsChange={changeSettings}
            initialBook={podcastGen.book} initialContent={podcastGen.content}
            onBack={() => setPodcastGen(null)}
            onJumpToGenerated={epId => {
              setPodcastGen(null); setTab('listen');
              setGeneratedFocus({ epId: epId || '', nonce: Date.now() });
            }}
            onOpenSettings={section => { setPodcastGen(null); openSettings(section); }}
            onPlayEpisode={(sub, ep, eps) => {
              playPodcastEpisode(sub, ep, eps);
              setShowPodcastPlayer(true);
            }} />
        </View>
      )}
      {showRoundtable && (
        <View style={styles.brainOverlay}>
          <RoundtableScreen settings={settings}
            onBack={() => setShowRoundtable(false)}
            onOpenSettings={section => { setShowRoundtable(false); openSettings(section); }}
            onPlayEpisode={(sub, ep, eps) => {
              playPodcastEpisode(sub, ep, eps);
              setShowPodcastPlayer(true);
            }} />
        </View>
      )}
      {showBrain && (
        <View style={styles.brainOverlay}>
          <BrainScreen settings={settings} onSettingsChange={changeSettings}
            remoteConfig={remoteConfig}
            session={aiPanel ? { book: aiPanel.book, content: aiPanel.content }
              : (readerSession || listenSession)}
            position={aiPanel?.position || (readerSession ? readPosition : listenPosition)}
            onBack={() => setShowBrain(false)} />
        </View>
      )}
    </View>
  );
}

function TabButton({ label, active, onPress, icon }) {
  const color = active ? COLORS.accent : COLORS.faint;
  return (
    <TouchableOpacity style={styles.tabBtn} onPress={onPress} activeOpacity={0.7}>
      {icon === 'shelf' ? (
        <View style={styles.shelfIcon}>
          {[0, 1, 2].map(i => (
            <View key={i} style={[styles.shelfBar, { backgroundColor: color, height: i === 1 ? 15 : 18 }]} />
          ))}
        </View>
      ) : icon === 'search' ? (
        <View style={styles.searchIconWrap}>
          <View style={[styles.searchCircle, { borderColor: color }]} />
          <View style={[styles.searchHandle, { backgroundColor: color }]} />
        </View>
      ) : icon === 'headphone' ? (
        <View style={styles.headphoneWrap}>
          <View style={[styles.headphoneBand, { borderColor: color }]} />
          <View style={[styles.headphoneCupL, { backgroundColor: color }]} />
          <View style={[styles.headphoneCupR, { backgroundColor: color }]} />
        </View>
      ) : icon === 'book' ? (
        <View style={[styles.bookIcon, { borderColor: color }]}>
          <View style={[styles.bookSpine, { backgroundColor: color }]} />
        </View>
      ) : icon === 'ai' ? (
        <View style={[styles.aiIcon, { borderColor: color }]}>
          <Text style={[styles.aiIconText, { color }]}>AI</Text>
        </View>
      ) : (
        <View style={styles.mineIconWrap}>
          <View style={[styles.mineHead, { borderColor: color }]} />
          <View style={[styles.mineBody, { borderColor: color }]} />
        </View>
      )}
      <Text style={[styles.tabLabel, { color, fontWeight: active ? '700' : '400' }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  brainOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: COLORS.paper, zIndex: 50 },
  annBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: 16, marginTop: SCREEN_GEO.bannerTop, marginBottom: 4,
    backgroundColor: COLORS.accentSoft, borderRadius: 14,
    borderWidth: 0.5, borderColor: COLORS.line, paddingHorizontal: 14, paddingVertical: 10,
  },
  annTitle: { fontSize: 14, lineHeight: 20, fontWeight: '800', color: COLORS.accent },
  annContent: { fontSize: 13, lineHeight: 18, color: COLORS.ink, marginTop: 1 },
  annClose: { fontSize: 20, lineHeight: 24, color: COLORS.sub, paddingHorizontal: 4 },
  tabBar: {
    flexDirection: 'row', backgroundColor: '#FFFDF7',
    borderTopWidth: 0.5, borderTopColor: COLORS.line,
    paddingTop: 8, paddingBottom: SCREEN_GEO.tabBarBottomPad,
  },
  exitHint: { position: 'absolute', left: 60, right: 60, bottom: 96, zIndex: 60,
              backgroundColor: 'rgba(31,61,51,0.92)', borderRadius: 20,
              paddingVertical: 10, alignItems: 'center' },
  exitHintText: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  genBanner: { position: 'absolute', left: 14, right: 14, top: SCREEN_GEO.bannerTop + 8,
    zIndex: 70, flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: COLORS.accent, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11,
    shadowColor: '#3A3226', shadowOpacity: 0.25, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  genBannerTitle: { fontSize: 14, lineHeight: 20, fontWeight: '800', color: '#fff' },
  genBannerSub: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.85)', marginTop: 1 },
  genBannerClose: { fontSize: 20, lineHeight: 24, color: '#fff', paddingHorizontal: 4 },
  genQueueHint: { position: 'absolute', left: 14, bottom: 86, zIndex: 40,
    backgroundColor: 'rgba(31,61,51,0.88)', borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 7 },
  genQueueHintText: { fontSize: 12, lineHeight: 17, color: '#fff', fontWeight: '600' },
  tabBtn: { flex: 1, alignItems: 'center' },
  tabLabel: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  shelfIcon: { flexDirection: 'row', alignItems: 'flex-end', height: 20 },
  shelfBar: { width: 4, borderRadius: 1, marginHorizontal: 1.5 },
  searchIconWrap: { width: 20, height: 20 },
  searchCircle: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  searchHandle: { position: 'absolute', right: 0, bottom: 1, width: 8, height: 2.5,
                  borderRadius: 2, transform: [{ rotate: '45deg' }] },
  headphoneWrap: { width: 20, height: 20 },
  headphoneBand: {
    position: 'absolute', left: 2, right: 2, top: 1, height: 14,
    borderWidth: 2, borderBottomWidth: 0,
    borderTopLeftRadius: 8, borderTopRightRadius: 8,
  },
  headphoneCupL: { position: 'absolute', left: 0, bottom: 1, width: 5, height: 9, borderRadius: 2.5 },
  headphoneCupR: { position: 'absolute', right: 0, bottom: 1, width: 5, height: 9, borderRadius: 2.5 },
  bookIcon: { width: 17, height: 20, borderWidth: 2, borderRadius: 2 },
  bookSpine: { position: 'absolute', left: 3, top: 0, bottom: 0, width: 1.5 },
  aiIcon: { width: 22, height: 20, borderWidth: 2, borderRadius: 6,
            alignItems: 'center', justifyContent: 'center' },
  aiIconText: { fontSize: 9, lineHeight: 13, fontWeight: '800' },
  mineIconWrap: { width: 20, height: 20, alignItems: 'center' },
  mineHead: { width: 9, height: 9, borderRadius: 5, borderWidth: 2 },
  mineBody: { width: 16, height: 8, borderTopLeftRadius: 8, borderTopRightRadius: 8,
              borderWidth: 2, borderBottomWidth: 0, marginTop: 2 },
});
