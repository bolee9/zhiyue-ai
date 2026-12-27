import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Modal, ScrollView,
  Alert, TextInput, Dimensions,
} from 'react-native';
import { saveProgress, updateBook } from '../core/store';
import { THEMES, formatChars } from '../theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

export default function ReaderScreen({
  book, content, settings, position, playing, playerRef,
  onBack, onListen, onTogglePlay, onSettingsChange, onBookChange,
}) {
  const { chapter, paragraph } = position;
  const [showBars, setShowBars] = useState(true);
  const [panel, setPanel] = useState(null); // toc | settings | search | bookmarks
  const [query, setQuery] = useState('');
  const listRef = useRef(null);
  const offsetRef = useRef(0);
  const touchRef = useRef(null);
  const theme = THEMES[settings.theme] || THEMES.paper;
  const ch = content.chapters[chapter];

  const chapterChars = useMemo(
    () => content.chapters.map(c => c.paragraphs.reduce((n, p) => n + p.length, 0)),
    [content]);
  const totalParas = useMemo(
    () => content.chapters.reduce((n, c) => n + c.paragraphs.length, 0), [content]);
  const doneParas = useMemo(() => {
    let n = paragraph;
    for (let i = 0; i < chapter; i++) n += content.chapters[i].paragraphs.length;
    return n;
  }, [content, chapter, paragraph]);
  const percent = totalParas ? Math.round((doneParas / totalParas) * 100) : 0;

  useEffect(() => {
    saveProgress(book.id, chapter, paragraph).catch(() => {});
  }, [book.id, chapter, paragraph]);

  // 朗读/跳转时把当前段滚动到可视区
  useEffect(() => {
    if (playing || panel) {
      listRef.current?.scrollToIndex({ index: paragraph, animated: true, viewPosition: 0.3 });
    }
  }, [paragraph, chapter]);

  const jump = (c, p) => playerRef.current?.jump(c, p);
  const prevChapter = () => chapter > 0 && jump(chapter - 1, 0);
  const nextChapter = () => chapter < content.chapters.length - 1 && jump(chapter + 1, 0);

  // 点按区域：左 30% 上滚一屏，右 30% 下滚一屏，中央呼出/隐藏工具栏
  const onTouchStart = e => {
    touchRef.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, t: Date.now() };
  };
  const onTouchEnd = e => {
    const s = touchRef.current;
    if (!s) return;
    const dx = Math.abs(e.nativeEvent.pageX - s.x);
    const dy = Math.abs(e.nativeEvent.pageY - s.y);
    if (dx > 12 || dy > 12 || Date.now() - s.t > 350) return; // 滑动手势不处理
    const x = e.nativeEvent.pageX;
    if (x < SCREEN_W * 0.3) {
      listRef.current?.scrollToOffset({ offset: Math.max(0, offsetRef.current - SCREEN_H * 0.8), animated: true });
    } else if (x > SCREEN_W * 0.7) {
      listRef.current?.scrollToOffset({ offset: offsetRef.current + SCREEN_H * 0.8, animated: true });
    } else {
      setShowBars(v => !v);
    }
  };

  const addBookmark = async () => {
    const marks = [...(book.bookmarks || [])];
    if (marks.some(m => m.chapter === chapter && m.paragraph === paragraph)) {
      Alert.alert('书签已存在', '当前位置已经有书签了');
      return;
    }
    marks.push({ chapter, paragraph, at: Date.now(),
                 excerpt: (ch.paragraphs[paragraph] || '').slice(0, 60) });
    const updated = await updateBook(book.id, { bookmarks: marks });
    if (updated) onBookChange(updated);
    Alert.alert('书签已添加', `${ch.title} · 第 ${paragraph + 1} 段`);
  };

  const deleteBookmark = async idx => {
    const marks = (book.bookmarks || []).filter((_, i) => i !== idx);
    const updated = await updateBook(book.id, { bookmarks: marks });
    if (updated) onBookChange(updated);
  };

  const searchResults = useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return [];
    const out = [];
    content.chapters.forEach((c, ci) => {
      c.paragraphs.forEach((p, pi) => {
        const at = p.indexOf(q);
        if (at >= 0 && out.length < 200) {
          out.push({ chapter: ci, paragraph: pi, chapterTitle: c.title,
                     snippet: '…' + p.slice(Math.max(0, at - 18), at + q.length + 30) + '…' });
        }
      });
    });
    return out;
  }, [query, content]);

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <View style={{ flex: 1 }} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <FlatList
          ref={listRef}
          data={ch.paragraphs}
          keyExtractor={(_, i) => chapter + '-' + i}
          contentContainerStyle={styles.body}
          onScroll={e => { offsetRef.current = e.nativeEvent.contentOffset.y; }}
          scrollEventThrottle={64}
          onScrollToIndexFailed={() => {}}
          ListHeaderComponent={
            <View style={styles.chapterHead}>
              <Text style={[styles.chapterTitle, { color: theme.text }]}>{ch.title}</Text>
              <Text style={[styles.chapterMeta, { color: theme.sub }]}>
                {book.title} · 全书进度 {percent}%
              </Text>
            </View>
          }
          ListFooterComponent={
            <View style={styles.chapterFoot}>
              <TouchableOpacity style={[styles.footBtn, { borderColor: theme.line }]}
                disabled={chapter === 0} onPress={prevChapter}>
                <Text style={{ color: chapter === 0 ? theme.sub : theme.accent, fontSize: 15 }}>上一章</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.footBtn, { borderColor: theme.line }]}
                disabled={chapter >= content.chapters.length - 1} onPress={nextChapter}>
                <Text style={{ color: chapter >= content.chapters.length - 1 ? theme.sub : theme.accent, fontSize: 15 }}>下一章</Text>
              </TouchableOpacity>
            </View>
          }
          renderItem={({ item, index }) => (
            <Text
              selectable
              onPress={() => jump(chapter, index)}
              style={[styles.para, {
                color: theme.text,
                fontSize: settings.fontSize,
                lineHeight: settings.fontSize * settings.lineHeight,
                backgroundColor: index === paragraph ? theme.highlight : 'transparent',
              }]}>
              {item}
            </Text>
          )}
        />
      </View>

      {showBars && (
        <>
          <View style={[styles.topBar, { backgroundColor: theme.bar, borderBottomColor: theme.line }]}>
            <TouchableOpacity onPress={onBack} hitSlop={10}>
              <Text style={[styles.topBtn, { color: theme.accent }]}>‹ 书架</Text>
            </TouchableOpacity>
            <Text style={[styles.topTitle, { color: theme.text }]} numberOfLines={1}>{book.title}</Text>
            <View style={styles.topActions}>
              <TouchableOpacity onPress={() => setPanel('search')} hitSlop={8}>
                <Text style={[styles.topBtn, { color: theme.accent }]}>搜索</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={addBookmark} hitSlop={8}>
                <Text style={[styles.topBtn, { color: theme.accent }]}>书签</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[styles.bottomBar, { backgroundColor: theme.bar, borderTopColor: theme.line }]}>
            <View style={styles.progressRow}>
              <TouchableOpacity onPress={prevChapter} disabled={chapter === 0}>
                <Text style={{ color: chapter === 0 ? theme.sub : theme.accent, fontSize: 13 }}>上一章</Text>
              </TouchableOpacity>
              <ChapterSlider
                ratio={ch.paragraphs.length ? paragraph / ch.paragraphs.length : 0}
                theme={theme}
                onSeek={r => jump(chapter, Math.min(ch.paragraphs.length - 1,
                  Math.floor(r * ch.paragraphs.length)))}
              />
              <TouchableOpacity onPress={nextChapter} disabled={chapter >= content.chapters.length - 1}>
                <Text style={{ color: chapter >= content.chapters.length - 1 ? theme.sub : theme.accent, fontSize: 13 }}>下一章</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.percent, { color: theme.sub }]}>
              {ch.title} · 第 {paragraph + 1}/{ch.paragraphs.length} 段 · 全书 {percent}%
            </Text>
            <View style={styles.actionRow}>
              <BarAction label="目录" theme={theme} onPress={() => setPanel('toc')} />
              <BarAction label="书签" theme={theme} onPress={() => setPanel('bookmarks')} />
              <BarAction label="设置" theme={theme} onPress={() => setPanel('settings')} />
              <TouchableOpacity style={[styles.listenBtn, { backgroundColor: theme.accent }]} onPress={onListen}>
                <Text style={styles.listenText}>{playing ? '▶ 听书中' : '▶ 听书'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </>
      )}

      {/* 目录 */}
      <Sheet visible={panel === 'toc'} theme={theme} title={`目录 · 共 ${content.chapters.length} 章`}
        onClose={() => setPanel(null)}>
        <FlatList
          data={content.chapters}
          keyExtractor={(_, i) => String(i)}
          initialScrollIndex={Math.max(0, chapter - 2)}
          getItemLayout={(_, i) => ({ length: 54, offset: 54 * i, index: i })}
          onScrollToIndexFailed={() => {}}
          renderItem={({ item, index }) => (
            <TouchableOpacity style={styles.tocItem}
              onPress={() => { setPanel(null); jump(index, 0); }}>
              <Text numberOfLines={1} style={{
                flex: 1, fontSize: 15,
                color: index === chapter ? theme.accent : index < chapter ? theme.sub : theme.text,
                fontWeight: index === chapter ? '700' : '400',
              }}>
                {index === chapter ? '● ' : ''}{item.title}
              </Text>
              <Text style={{ color: theme.sub, fontSize: 12 }}>{formatChars(chapterChars[index])}</Text>
            </TouchableOpacity>
          )}
        />
      </Sheet>

      {/* 书内搜索 */}
      <Sheet visible={panel === 'search'} theme={theme} title="书内搜索" onClose={() => setPanel(null)}>
        <View style={[styles.searchWrap, { backgroundColor: theme.bg }]}>
          <TextInput style={[styles.searchInput, { color: theme.text }]}
            placeholder="输入关键词（至少 2 个字）" placeholderTextColor={theme.sub}
            value={query} onChangeText={setQuery} autoFocus returnKeyType="search" />
        </View>
        <Text style={[styles.searchCount, { color: theme.sub }]}>
          {query.trim().length >= 2 ? `共 ${searchResults.length} 处命中` : ''}
        </Text>
        <FlatList
          data={searchResults}
          keyExtractor={(r, i) => r.chapter + '-' + r.paragraph + '-' + i}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.resultItem}
              onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
              <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>{item.chapterTitle}</Text>
              <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                numberOfLines={2}>{item.snippet}</Text>
            </TouchableOpacity>
          )}
        />
      </Sheet>

      {/* 书签列表 */}
      <Sheet visible={panel === 'bookmarks'} theme={theme} title="我的书签" onClose={() => setPanel(null)}>
        {(book.bookmarks || []).length === 0 ? (
          <Text style={[styles.emptyHint, { color: theme.sub }]}>
            还没有书签。在阅读页点顶部「书签」即可添加。
          </Text>
        ) : (
          <FlatList
            data={book.bookmarks}
            keyExtractor={(m, i) => String(m.at || i)}
            renderItem={({ item, index }) => (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    {content.chapters[item.chapter]?.title || `第 ${item.chapter + 1} 章`} · 第 {item.paragraph + 1} 段
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={() => deleteBookmark(index)} hitSlop={8}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            )}
          />
        )}
      </Sheet>

      {/* 阅读设置面板 */}
      <Sheet visible={panel === 'settings'} theme={theme} title="阅读设置" onClose={() => setPanel(null)} compact>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字号</Text>
          <View style={styles.stepper}>
            <TouchableOpacity style={[styles.stepBtn, { borderColor: theme.line }]}
              onPress={() => onSettingsChange({ ...settings, fontSize: Math.max(14, settings.fontSize - 1) })}>
              <Text style={{ color: theme.text, fontSize: 15 }}>A−</Text>
            </TouchableOpacity>
            <Text style={[styles.stepValue, { color: theme.text }]}>{settings.fontSize}</Text>
            <TouchableOpacity style={[styles.stepBtn, { borderColor: theme.line }]}
              onPress={() => onSettingsChange({ ...settings, fontSize: Math.min(28, settings.fontSize + 1) })}>
              <Text style={{ color: theme.text, fontSize: 18 }}>A＋</Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>行距</Text>
          <View style={styles.chips}>
            {[{ v: 1.6, l: '紧凑' }, { v: 1.9, l: '标准' }, { v: 2.2, l: '宽松' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, lineHeight: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.lineHeight === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.lineHeight === o.v ? '#fff' : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>主题</Text>
          <View style={styles.chips}>
            {Object.values(THEMES).map(t => (
              <TouchableOpacity key={t.key}
                onPress={() => onSettingsChange({ ...settings, theme: t.key })}
                style={[styles.swatch, { backgroundColor: t.bg, borderColor: theme.line },
                  settings.theme === t.key && { borderColor: theme.accent, borderWidth: 2 }]}>
                <Text style={{ color: t.text, fontSize: 13 }}>{t.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Sheet>
    </View>
  );
}

function BarAction({ label, theme, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} hitSlop={8} style={{ paddingHorizontal: 6 }}>
      <Text style={{ color: theme.text, fontSize: 15 }}>{label}</Text>
    </TouchableOpacity>
  );
}

/** 自绘章节进度滑杆：点按任意位置跳转到对应段落 */
function ChapterSlider({ ratio, theme, onSeek }) {
  const [width, setWidth] = useState(0);
  return (
    <TouchableOpacity
      activeOpacity={1}
      style={styles.slider}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      onPress={e => { if (width > 0) onSeek(Math.min(1, Math.max(0, e.nativeEvent.locationX / width))); }}>
      <View style={[styles.sliderTrack, { backgroundColor: theme.line }]}>
        <View style={[styles.sliderFill, { backgroundColor: theme.accent, width: Math.round(ratio * 100) + '%' }]} />
      </View>
      <View style={[styles.sliderThumb, { backgroundColor: theme.accent, left: Math.max(0, ratio * width - 7) }]} />
    </TouchableOpacity>
  );
}

function Sheet({ visible, theme, title, onClose, compact, children }) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <TouchableOpacity style={styles.sheetMask} activeOpacity={1} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: theme.bar }, compact && styles.sheetCompact]}>
        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: theme.text }]}>{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Text style={{ color: theme.accent, fontSize: 16 }}>完成</Text>
          </TouchableOpacity>
        </View>
        {children}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { paddingHorizontal: 24, paddingTop: 76, paddingBottom: 170 },
  chapterHead: { marginBottom: 26, marginTop: 10 },
  chapterTitle: { fontSize: 23, fontWeight: '700', lineHeight: 32 },
  chapterMeta: { fontSize: 12, marginTop: 8 },
  para: { marginBottom: 16, textAlign: 'justify', borderRadius: 4, paddingHorizontal: 3 },
  chapterFoot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 30 },
  footBtn: { borderWidth: 1, borderRadius: 22, paddingHorizontal: 34, paddingVertical: 12 },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 54, paddingBottom: 12,
            paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center',
            borderBottomWidth: 0.5 },
  topBtn: { fontSize: 15 },
  topTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '600', marginHorizontal: 12 },
  topActions: { flexDirection: 'row', gap: 18 },
  bottomBar: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20,
               paddingTop: 14, paddingBottom: 30, borderTopWidth: 0.5 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  slider: { flex: 1, height: 24, justifyContent: 'center' },
  sliderTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  sliderFill: { height: 3 },
  sliderThumb: { position: 'absolute', width: 14, height: 14, borderRadius: 7 },
  percent: { textAlign: 'center', fontSize: 12, marginTop: 6 },
  actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
  listenBtn: { borderRadius: 22, paddingHorizontal: 30, paddingVertical: 11 },
  listenText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  sheetMask: { flex: 1, backgroundColor: 'rgba(30,26,20,0.35)' },
  sheet: { height: '78%', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 26 },
  sheetCompact: { height: 'auto', paddingBottom: 36 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                 paddingHorizontal: 22, paddingVertical: 18 },
  sheetTitle: { fontSize: 18, fontWeight: '700' },
  tocItem: { height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, gap: 12 },
  searchWrap: { marginHorizontal: 20, borderRadius: 12, paddingHorizontal: 14 },
  searchInput: { paddingVertical: 12, fontSize: 16 },
  searchCount: { fontSize: 12, paddingHorizontal: 22, marginTop: 10, marginBottom: 4 },
  resultItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingVertical: 13 },
  emptyHint: { fontSize: 14, lineHeight: 22, paddingHorizontal: 22, paddingTop: 20 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                paddingHorizontal: 22, paddingVertical: 14 },
  settingLabel: { fontSize: 16 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: { borderWidth: 1, borderRadius: 18, width: 56, height: 36,
             alignItems: 'center', justifyContent: 'center' },
  stepValue: { fontSize: 17, fontWeight: '600', minWidth: 28, textAlign: 'center' },
  chips: { flexDirection: 'row', gap: 10 },
  chip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 8 },
  swatch: { borderWidth: 1, borderRadius: 10, width: 62, height: 40,
            alignItems: 'center', justifyContent: 'center' },
});
