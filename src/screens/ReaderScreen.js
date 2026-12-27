import React, { useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, Modal, ScrollView, Alert } from 'react-native';
import { loadBookContent, saveProgress, updateBook } from '../core/store';
import { Player } from '../core/player';

const THEMES = {
  paper: { bg: '#F7F3EA', text: '#2B2B2B', sub: '#8A8378', bar: '#FFFFFF', accent: '#1A3C34' },
  night: { bg: '#14181A', text: '#C9CFD1', sub: '#6B7478', bar: '#1E2427', accent: '#7FB69E' },
  eye: { bg: '#DCE8D4', text: '#2E3B2E', sub: '#71806E', bar: '#EDF3E6', accent: '#2F5D3A' },
};

export default function ReaderScreen({ book, settings, onBack, onSettingsChange }) {
  const [content, setContent] = useState(null);
  const [chapter, setChapter] = useState(book.progress?.chapter || 0);
  const [paragraph, setParagraph] = useState(book.progress?.paragraph || 0);
  const [playing, setPlaying] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [showBar, setShowBar] = useState(true);
  const playerRef = useRef(null);
  const listRef = useRef(null);
  const theme = THEMES[settings.theme] || THEMES.paper;

  useEffect(() => {
    loadBookContent(book.id).then(c => {
      setContent(c);
      playerRef.current = new Player({
        book, content: c, settings,
        onPosition: pos => { setChapter(pos.chapter); setParagraph(pos.paragraph); },
        onState: (state, err) => {
          setPlaying(state === 'playing');
          if (state === 'error') Alert.alert('朗读出错', String(err?.message || err));
          if (state === 'finished') Alert.alert('已读完', '全书朗读完成');
        },
      });
    });
    return () => { playerRef.current?.stop(); };
  }, [book.id]);

  useEffect(() => {
    if (playerRef.current) playerRef.current.settings = settings;
  }, [settings]);

  useEffect(() => {
    saveProgress(book.id, chapter, paragraph).catch(() => {});
    listRef.current?.scrollToIndex({ index: paragraph, animated: true, viewPosition: 0.3 });
  }, [chapter, paragraph]);

  if (!content) return <View style={[styles.root, { backgroundColor: theme.bg }]}><Text style={{ color: theme.text, margin: 40 }}>加载中…</Text></View>;
  const ch = content.chapters[chapter];

  const togglePlay = async () => {
    const p = playerRef.current;
    if (!p) return;
    if (playing) await p.pause();
    else if (p.playing === false && p.chapter === chapter && p.paragraph === paragraph && settings.ttsEngine === 'cloud') await p.resume();
    else { await p.jump(chapter, paragraph); p.playing = true; p.play(); }
  };

  const jumpChapter = async i => {
    setShowToc(false);
    await playerRef.current?.jump(i, 0);
    setChapter(i); setParagraph(0);
  };

  const addBookmark = async () => {
    const marks = [...(book.bookmarks || []), { chapter, paragraph, at: Date.now() }];
    await updateBook(book.id, { bookmarks: marks });
    Alert.alert('书签已添加', `${ch.title} · 第 ${paragraph + 1} 段`);
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <TouchableOpacity activeOpacity={1} style={{ flex: 1 }} onPress={() => setShowBar(!showBar)}>
        <Text style={[styles.chapterTitle, { color: theme.text }]}>{ch.title}</Text>
        <FlatList
          ref={listRef}
          data={ch.paragraphs}
          keyExtractor={(_, i) => String(i)}
          contentContainerStyle={styles.body}
          onScrollToIndexFailed={() => {}}
          renderItem={({ item, index }) => (
            <Text
              selectable
              onPress={() => { setParagraph(index); playerRef.current?.jump(chapter, index); }}
              style={[styles.para, {
                color: theme.text,
                fontSize: settings.fontSize,
                lineHeight: settings.fontSize * settings.lineHeight,
                backgroundColor: index === paragraph ? 'rgba(245,176,65,0.25)' : 'transparent',
              }]}>
              {item}
            </Text>
          )}
        />
      </TouchableOpacity>

      {showBar && (
        <View style={[styles.bar, { backgroundColor: theme.bar }]}>
          <TouchableOpacity onPress={onBack}><Text style={[styles.barBtn, { color: theme.accent }]}>书架</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => setShowToc(true)}><Text style={[styles.barBtn, { color: theme.accent }]}>目录</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => playerRef.current?.prev()}><Text style={[styles.barBtn, { color: theme.accent }]}>上一段</Text></TouchableOpacity>
          <TouchableOpacity style={[styles.playBtn, { backgroundColor: theme.accent }]} onPress={togglePlay}>
            <Text style={styles.playText}>{playing ? '暂停' : '朗读'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => playerRef.current?.next()}><Text style={[styles.barBtn, { color: theme.accent }]}>下一段</Text></TouchableOpacity>
          <TouchableOpacity onPress={addBookmark}><Text style={[styles.barBtn, { color: theme.accent }]}>书签</Text></TouchableOpacity>
        </View>
      )}

      <Modal visible={showToc} animationType="slide">
        <View style={[styles.root, { backgroundColor: theme.bg, paddingTop: 56 }]}>
          <View style={styles.tocHeader}>
            <Text style={[styles.tocTitle, { color: theme.text }]}>目录 · 共 {content.chapters.length} 章</Text>
            <TouchableOpacity onPress={() => setShowToc(false)}><Text style={{ color: theme.accent, fontSize: 16 }}>关闭</Text></TouchableOpacity>
          </View>
          <ScrollView>
            {content.chapters.map((c, i) => (
              <TouchableOpacity key={i} style={styles.tocItem} onPress={() => jumpChapter(i)}>
                <Text style={{ color: i === chapter ? theme.accent : theme.text, fontSize: 16,
                               fontWeight: i === chapter ? '700' : '400' }}>{c.title}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingTop: 52 },
  chapterTitle: { fontSize: 20, fontWeight: '700', paddingHorizontal: 22, paddingBottom: 10 },
  body: { paddingHorizontal: 22, paddingBottom: 110 },
  para: { marginBottom: 14, textAlign: 'justify', borderRadius: 4, paddingHorizontal: 2 },
  bar: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row',
         alignItems: 'center', justifyContent: 'space-around', paddingVertical: 14, paddingBottom: 30 },
  barBtn: { fontSize: 15 },
  playBtn: { borderRadius: 24, paddingHorizontal: 26, paddingVertical: 10 },
  playText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  tocHeader: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 12 },
  tocTitle: { fontSize: 18, fontWeight: '700' },
  tocItem: { paddingHorizontal: 20, paddingVertical: 13, borderBottomWidth: 0.5, borderBottomColor: '#0002' },
});
