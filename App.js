import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import BookshelfScreen from './src/screens/BookshelfScreen';
import ReaderScreen from './src/screens/ReaderScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import DiscoverScreen from './src/screens/DiscoverScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import MiniPlayer from './src/components/MiniPlayer';
import { loadSettings, saveSettings, DEFAULT_SETTINGS, loadBookContent } from './src/core/store';
import { Player } from './src/core/player';
import { COLORS } from './src/theme';

export default function App() {
  const [tab, setTab] = useState('shelf'); // shelf | settings
  const [readerBookId, setReaderBookId] = useState(null);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [session, setSession] = useState(null); // {book, content}
  const [position, setPosition] = useState({ chapter: 0, paragraph: 0 });
  const [playing, setPlaying] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const playerRef = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => { loadSettings().then(setSettings); }, []);

  const changeSettings = useCallback(s => {
    setSettings(s);
    saveSettings(s);
    if (playerRef.current) playerRef.current.settings = s;
  }, []);

  /** 打开一本书：加载正文并建立/复用播放会话（阅读与听书共用进度） */
  const openBook = useCallback(async (book, { listen = false } = {}) => {
    try {
      if (!session || session.book.id !== book.id) {
        if (playerRef.current) await playerRef.current.stop();
        const content = await loadBookContent(book.id);
        const player = new Player({
          book, content, settings: settingsRef.current,
          onPosition: pos => setPosition({ ...pos }),
          onState: (state, err) => {
            setPlaying(state === 'playing');
            if (state === 'error') Alert.alert('朗读出错', String(err?.message || err));
            if (state === 'finished') Alert.alert('已读完', '全书朗读完成');
          },
        });
        playerRef.current = player;
        setSession({ book, content });
        setPosition(player.position());
        setPlaying(false);
      } else {
        setSession(s => ({ ...s, book }));
      }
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
    else if (settingsRef.current.ttsEngine === 'cloud' && p.pausedOnce) await p.resume();
    else await p.play();
  }, [playing]);

  const closeSession = useCallback(async () => {
    if (playerRef.current) await playerRef.current.stop();
    playerRef.current = null;
    setSession(null);
    setPlaying(false);
    setShowPlayer(false);
  }, []);

  const inReader = !!readerBookId && session && session.book.id === readerBookId;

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
            onBack={() => setReaderBookId(null)}
            onListen={() => { setShowPlayer(true); if (!playing) playerRef.current?.play(); }}
            onTogglePlay={togglePlay}
            onSettingsChange={changeSettings}
            onBookChange={book => setSession(s => (s ? { ...s, book } : s))}
          />
        ) : tab === 'shelf' ? (
          <BookshelfScreen onOpen={book => openBook(book)} onListen={book => openBook(book, { listen: true })} />
        ) : tab === 'discover' ? (
          <DiscoverScreen settings={settings} onSettingsChange={changeSettings}
            onImported={() => setTab('shelf')} />
        ) : (
          <SettingsScreen settings={settings} onChange={changeSettings} />
        )}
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
          <TabButton label="书架" active={tab === 'shelf'} onPress={() => setTab('shelf')} icon="shelf" />
          <TabButton label="找书" active={tab === 'discover'} onPress={() => setTab('discover')} icon="search" />
          <TabButton label="设置" active={tab === 'settings'} onPress={() => setTab('settings')} icon="gear" />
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
          onNext={() => playerRef.current?.next()}
          onSettingsChange={changeSettings}
          onOpenSettings={() => { setShowPlayer(false); setReaderBookId(null); setTab('settings'); }}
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
      ) : (
        <View style={[styles.gearIcon, { borderColor: color }]}>
          <View style={[styles.gearDot, { backgroundColor: color }]} />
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
  tabLabel: { fontSize: 12, marginTop: 4 },
  shelfIcon: { flexDirection: 'row', alignItems: 'flex-end', height: 20 },
  shelfBar: { width: 4, borderRadius: 1, marginHorizontal: 1.5 },
  gearIcon: { width: 19, height: 19, borderRadius: 10, borderWidth: 2,
              alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  gearDot: { width: 5, height: 5, borderRadius: 3 },
  searchIconWrap: { width: 20, height: 20 },
  searchCircle: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  searchHandle: { position: 'absolute', right: 0, bottom: 1, width: 8, height: 2.5,
                  borderRadius: 2, transform: [{ rotate: '45deg' }] },
});
