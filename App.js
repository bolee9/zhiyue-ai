import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, AppState } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import BookshelfScreen from './src/screens/BookshelfScreen';
import ReaderScreen from './src/screens/ReaderScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import DiscoverScreen from './src/screens/DiscoverScreen';
import SourcesScreen from './src/screens/SourcesScreen';
import ContinueScreen from './src/screens/ContinueScreen';
import AiScreen from './src/screens/AiScreen';
import MineScreen from './src/screens/MineScreen';
import ToolboxScreen from './src/screens/ToolboxScreen';
import StatsScreen from './src/screens/StatsScreen';
import NotesScreen from './src/screens/NotesScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import AccountScreen from './src/screens/AccountScreen';
import { syncNow, scheduleSync } from './src/core/sync';
import MiniPlayer from './src/components/MiniPlayer';
import {
  loadSettings, saveSettings, DEFAULT_SETTINGS, loadBookContent, recordReadingSeconds,
  updateBook,
} from './src/core/store';
import { Player } from './src/core/player';
import { COLORS } from './src/theme';

const TABS = [
  { key: 'shelf', label: '书架', icon: 'shelf' },
  { key: 'discover', label: '发现', icon: 'search' },
  { key: 'reading', label: '阅读', icon: 'book' },
  { key: 'ai', label: 'AI助手', icon: 'ai' },
  { key: 'mine', label: '我的', icon: 'mine' },
];

export default function App() {
  const [tab, setTab] = useState('shelf');
  const [minePage, setMinePage] = useState(null);
  const [showSources, setShowSources] = useState(false); // null | stats | notes | settings
  const [readerBookId, setReaderBookId] = useState(null);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [session, setSession] = useState(null); // {book, content}
  const [position, setPosition] = useState({ chapter: 0, paragraph: 0 });
  const [playing, setPlaying] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [pendingExplain, setPendingExplain] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const playerRef = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sleepTimerRef = useRef(null);

  useEffect(() => { loadSettings().then(setSettings); }, []);

  /** 账号同步：打开 App 拉取、切后台推送、阅读进度变化防抖推送（未登录静默跳过） */
  const syncOptionsRef = useRef(null);
  syncOptionsRef.current = {
    onSettingsApplied: merged => { if (merged) setSettings(merged); setRefreshKey(k => k + 1); },
  };
  useEffect(() => {
    syncNow(syncOptionsRef.current).catch(() => {});
    const sub = AppState.addEventListener('change', s => {
      if (s === 'background' || s === 'inactive') scheduleSync(syncOptionsRef.current, 0);
      if (s === 'active') scheduleSync(syncOptionsRef.current, 1000);
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (session) scheduleSync(syncOptionsRef.current, 15000);
  }, [position, session]);

  const changeSettings = useCallback(s => {
    setSettings(s);
    saveSettings(s);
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
  const inReader = !!readerBookId && session && session.book.id === readerBookId;
  const eyeCareStartRef = React.useRef(Date.now());
  useEffect(() => {
    if (!inReader && !playing) { eyeCareStartRef.current = Date.now(); return; }
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') {
        recordReadingSeconds(10).catch(() => {});
        const s = settingsRef.current;
        if (s.featEyeCare && Date.now() - eyeCareStartRef.current >= (s.eyeCareMin || 30) * 60000) {
          eyeCareStartRef.current = Date.now();
          Alert.alert('护眼提醒', '已连续阅读 ' + (s.eyeCareMin || 30) + ' 分钟，休息一下眼睛吧');
        }
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [inReader, playing]);

  /** 打开一本书：加载正文并建立/复用播放会话（阅读与听书共用进度） */
  const openBook = useCallback(async (book, { listen = false, jumpTo = null } = {}) => {
    if (book.syncedOnly) {
      Alert.alert('正文未同步到本机',
        '这本书的进度与笔记已同步，但书籍文件还没到这台设备。重新导入同一本书后会自动接上进度与笔记；开启书籍文件同步后可自动下载。');
      return;
    }
    try {
      if (!session || session.book.id !== book.id) {
        if (playerRef.current) await playerRef.current.stop();
        const content = await loadBookContent(book.id);
        // 倍速按书记忆：本书有专属倍速则覆盖全局
        const bookSettings = book.ttsSpeed
          ? { ...settingsRef.current, ttsSpeed: book.ttsSpeed } : settingsRef.current;
        if (book.ttsSpeed && book.ttsSpeed !== settingsRef.current.ttsSpeed) {
          setSettings(bookSettings); saveSettings(bookSettings);
        }
        const player = new Player({
          book, content, settings: bookSettings,
          onPosition: pos => setPosition({ ...pos }),
          onState: (state, err) => {
            setPlaying(state === 'playing');
            if (state === 'error') Alert.alert('朗读出错', String(err?.message || err));
            if (state === 'finished') Alert.alert('已读完', '全书朗读完成');
            if (state === 'sleep') Alert.alert('定时关闭', '本章已播完，朗读已暂停');
          },
        });
        playerRef.current = player;
        setSession({ book, content });
        setPosition(player.position());
        setPlaying(false);
      } else {
        setSession(s => ({ ...s, book }));
      }
      if (jumpTo) await playerRef.current?.jump(jumpTo.chapter, jumpTo.paragraph);
      setReaderBookId(book.id);
      if (listen) {
        setShowPlayer(true);
        playerRef.current?.play();
      }
    } catch (e) {
      Alert.alert('打开失败', e.message);
    }
  }, [session]);

  const togglePlay = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    if (playing) await p.pause();
    else if (p.pausedOnce) await p.resume();
    else await p.play();
  }, [playing]);

  const closeSession = useCallback(async () => {
    if (playerRef.current) await playerRef.current.stop();
    playerRef.current = null;
    setSession(null);
    setPlaying(false);
    setShowPlayer(false);
    setRefreshKey(k => k + 1);
  }, []);

  const goTab = key => {
    setTab(key);
    if (key !== 'mine') setMinePage(null);
    setRefreshKey(k => k + 1);
  };

  const openSettings = () => { setTab('mine'); setMinePage('settings'); };

  const renderTab = () => {
    if (tab === 'shelf') {
      return (
        <BookshelfScreen settings={settings} onSettingsChange={changeSettings}
          refreshKey={refreshKey}
          onOpen={book => openBook(book)} onListen={book => openBook(book, { listen: true })} />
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
        <DiscoverScreen settings={settings} onSettingsChange={changeSettings}
          onImported={() => goTab('shelf')} onOpenSources={() => setShowSources(true)} />
      );
    }
    if (tab === 'reading') {
      return (
        <ContinueScreen settings={settings} refreshKey={refreshKey}
          onOpen={book => openBook(book)} onListen={book => openBook(book, { listen: true })}
          onGoShelf={() => goTab('shelf')} onGoDiscover={() => goTab('discover')} />
      );
    }
    if (tab === 'ai') {
      return (
        <AiScreen settings={settings}
          book={session?.book || null} content={session?.content || null} position={position}
          pendingExplain={pendingExplain} onOpenSettings={openSettings} />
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
          onBack={() => setMinePage('settings')} />
      );
    }
    if (minePage === 'account') {
      return (
        <AccountScreen onBack={() => setMinePage(null)}
          onSynced={merged => { if (merged) setSettings(merged); setRefreshKey(k => k + 1); }} />
      );
    }
    if (minePage === 'toolbox') {
      return (
        <ToolboxScreen settings={settings} onSettingsChange={changeSettings}
          session={session} position={position}
          onBack={() => setMinePage(null)} />
      );
    }
    if (minePage === 'settings') {
      return (
        <SettingsScreen settings={settings} onChange={changeSettings}
          onOpenSources={() => setMinePage('sources')}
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
        onOpenToolbox={() => setMinePage('toolbox')}
        onOpenSettings={() => setMinePage('settings')} />
    );
  };

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      <View style={{ flex: 1 }}>
        {inReader ? (
          <ReaderScreen
            book={session.book}
            content={session.content}
            settings={settings}
            position={position}
            playing={playing}
            playerRef={playerRef}
            onBack={() => { setReaderBookId(null); setRefreshKey(k => k + 1); }}
            onListen={() => { setShowPlayer(true); if (!playing) playerRef.current?.play(); }}
            onTogglePlay={togglePlay}
            onSettingsChange={changeSettings}
            onBookChange={book => setSession(s => (s ? { ...s, book } : s))}
            onAiExplain={text => {
              setPendingExplain(text);
              setReaderBookId(null);
              goTab('ai');
            }}
          />
        ) : renderTab()}
      </View>

      {session && !showPlayer && !inReader && (
        <MiniPlayer
          book={session.book}
          chapterTitle={session.content.chapters[position.chapter]?.title || ''}
          playing={playing}
          onOpen={() => setShowPlayer(true)}
          onToggle={togglePlay}
          onClose={closeSession}
        />
      )}

      {!inReader && (
        <View style={styles.tabBar}>
          {TABS.map(t => (
            <TabButton key={t.key} label={t.label} icon={t.icon}
              active={tab === t.key} onPress={() => goTab(t.key)} />
          ))}
        </View>
      )}

      {session && (
        <PlayerScreen
          visible={showPlayer}
          book={session.book}
          content={session.content}
          position={position}
          playing={playing}
          settings={settings}
          onClose={() => setShowPlayer(false)}
          onToggle={togglePlay}
          onPrev={() => playerRef.current?.prev()}
          onJumpChapter={i => playerRef.current?.jump(i, 0)}
          onNext={() => playerRef.current?.next()}
          onSettingsChange={changeSettings}
          onRead={() => { setShowPlayer(false); setReaderBookId(session.book.id); }}
          onBookChange={book => setSession(prev => (prev ? { ...prev, book } : prev))}
          onSpeedChange={speed => {
            changeSettings({ ...settings, ttsSpeed: speed });
            if (session) {
              updateBook(session.book.id, { ttsSpeed: speed }).catch(() => {});
              setSession(prev => prev ? { ...prev, book: { ...prev.book, ttsSpeed: speed } } : prev);
            }
          }}
        />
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
  tabBar: {
    flexDirection: 'row', backgroundColor: '#FFFDF7',
    borderTopWidth: 0.5, borderTopColor: COLORS.line,
    paddingTop: 8, paddingBottom: 26,
  },
  tabBtn: { flex: 1, alignItems: 'center' },
  tabLabel: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  shelfIcon: { flexDirection: 'row', alignItems: 'flex-end', height: 20 },
  shelfBar: { width: 4, borderRadius: 1, marginHorizontal: 1.5 },
  searchIconWrap: { width: 20, height: 20 },
  searchCircle: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  searchHandle: { position: 'absolute', right: 0, bottom: 1, width: 8, height: 2.5,
                  borderRadius: 2, transform: [{ rotate: '45deg' }] },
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
