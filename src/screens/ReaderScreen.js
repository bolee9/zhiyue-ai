import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Modal, ScrollView,
  Alert, TextInput, Dimensions, Animated, PanResponder,
} from 'react-native';
import { paginateChapter, pageOfParagraph, firstParaOfPage } from '../core/pagination';
import { Clipboard } from 'react-native';
import { saveProgress, updateBook, addNote, deleteNote } from '../core/store';
import { THEMES, formatChars, resolveTheme, FONT_OPTIONS, BG_PRESETS, fontFamilyOf } from '../theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

export default function ReaderScreen({
  book, content, settings, position, playing, playerRef,
  onBack, onListen, onTogglePlay, onSettingsChange, onBookChange, onAiExplain,
}) {
  const { chapter, paragraph } = position;
  const [showBars, setShowBars] = useState(true);
  const [panel, setPanel] = useState(null); // toc | settings | search | bookmarks | notes
  const [query, setQuery] = useState('');
  const listRef = useRef(null);
  const offsetRef = useRef(0);
  const programmaticRef = useRef(0); // 程序化滚动屏蔽窗口（时间戳）
  const prevPosRef = useRef({ chapter, paragraph });
  const touchRef = useRef(null);
  const theme = resolveTheme(settings);
  const ch = content.chapters[chapter];
  const readMode = settings.readMode || 'page';
  const [layout, setLayout] = useState({ w: SCREEN_W, h: SCREEN_H });
  const [page, setPage] = useState(0);
  const pageAnim = useRef(new Animated.Value(0)).current;
  const barAnim = useRef(new Animated.Value(1)).current; // 工具栏滑入滑出
  const itemFramesRef = useRef([]); // 分页模式各段落布局，用于长按定位段落
  const viewableRef = useRef([]); // 滚动模式可见段落
  const longPressTimerRef = useRef(null);
  useEffect(() => {
    Animated.timing(barAnim, { toValue: showBars ? 1 : 0, duration: 220, useNativeDriver: true }).start();
  }, [showBars, barAnim]);

  const pages = useMemo(() => {
    const marginH = settings.marginH ?? 24;
    // 宋体字形略宽、黑体略窄，按字体档位微调每行字数估算
    const charFactor = settings.fontFamily === 'serif' ? 1.0 : 0.99;
    const charsPerLine = Math.max(8,
      Math.floor((layout.w - marginH * 2) / (settings.fontSize * charFactor)));
    const linePx = settings.fontSize * settings.lineHeight;
    // 可用高度 = 屏高 - 顶边距56 - 底边距40；只留 0.3 行余量，
    // 旧版预留150px+首页再扣3行，页底常空出大片（用户反馈上下空隙太大）
    const linesPerPage = Math.max(6, Math.floor((layout.h - 96) / linePx - 0.3));
    // 首页章节标题实际占高约 32(行高)+14(下边距)，按行折算，不再固定扣3行
    const titleLines = Math.ceil(46 / linePx);
    return paginateChapter(ch.paragraphs, {
      charsPerLine, linesPerPage,
      firstPageLines: Math.max(5, linesPerPage - titleLines),
      paraGapLines: (settings.paraSpacing ?? 16) / linePx,
    });
  }, [ch, layout, settings.fontSize, settings.lineHeight, settings.marginH, settings.paraSpacing, settings.fontFamily]);

  // 位置变化（朗读推进/目录/搜索/书签跳转/改字号重分页）时同步到段落所在页
  useEffect(() => {
    if (readMode === 'page') setPage(pageOfParagraph(pages, paragraph));
  }, [pages, paragraph, chapter, readMode]);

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

  // 滚动定位：切章确定性重置（无动画），朗读跟随只在同章段落变化时平滑滚动。
  // 旧逻辑切章后对新章做 animated scrollToIndex，从旧 offset 长距离向上滚，体验很差。
  useEffect(() => {
    const prev = prevPosRef.current;
    const chapterChanged = prev.chapter !== chapter;
    prevPosRef.current = { chapter, paragraph };
    if (readMode !== 'scroll') return;
    if (chapterChanged) {
      programmaticRef.current = Date.now() + 400;
      offsetRef.current = 0;
      requestAnimationFrame(() => {
        if (paragraph <= 0) {
          listRef.current?.scrollToOffset({ offset: 0, animated: false });
        } else {
          listRef.current?.scrollToIndex({ index: paragraph, animated: false, viewPosition: 0.1 });
        }
      });
    } else if (playing && prev.paragraph !== paragraph) {
      programmaticRef.current = Date.now() + 400;
      listRef.current?.scrollToIndex({ index: paragraph, animated: true, viewPosition: 0.3 });
    }
  }, [paragraph, chapter, playing, readMode]);

  const jump = (c, p) => playerRef.current?.jump(c, p);
  const prevChapter = () => chapter > 0 && jump(chapter - 1, 0);
  const nextChapter = () => chapter < content.chapters.length - 1 && jump(chapter + 1, 0);

  const animateTurn = dir => {
    pageAnim.setValue(dir * 36);
    Animated.timing(pageAnim, { toValue: 0, duration: 180, useNativeDriver: true }).start();
  };
  const turnPage = dir => {
    const target = page + dir;
    if (target >= 0 && target < pages.length) {
      setPage(target);
      animateTurn(dir);
      jump(chapter, firstParaOfPage(pages, target));
    } else if (dir > 0) {
      nextChapter();
    } else if (chapter > 0) {
      const prevParas = content.chapters[chapter - 1].paragraphs.length;
      jump(chapter - 1, Math.max(0, prevParas - 1));
    }
  };
  const turnRef = useRef(turnPage);
  turnRef.current = turnPage;

  // 手势统一判定（分页模式）：短按<300ms且位移小=点按（左/右翻页、中央40%呼出工具栏）；
  // 横向滑动=翻页；长按450ms=段落菜单。段落 Text 不挂 onPress/onLongPress，
  // 否则它会抢占 responder，父级收不到点按（旧版「点击不容易弹出设置」的根因）。
  const paraAtY = y => {
    const items = pages[page]?.items || [];
    const relY = y - 56; // 扣除正文 paddingTop
    for (let i = 0; i < items.length; i++) {
      const f = itemFramesRef.current[i];
      if (f && relY >= f.y && relY <= f.y + f.h) return items[i].para;
    }
    return paragraph;
  };
  const paraAtYRef = useRef(paraAtY);
  paraAtYRef.current = paraAtY;
  const menuRef = useRef(null);

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (_, g) => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (menuRef.current) menuRef.current(paraAtYRef.current(g.y0));
      }, 450);
    },
    onPanResponderMove: (_, g) => {
      if (Math.abs(g.dx) > 12 || Math.abs(g.dy) > 12) {
        if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      }
      if (Math.abs(g.dx) > Math.abs(g.dy)) {
        pageAnim.setValue(Math.max(-90, Math.min(90, g.dx * 0.55)));
      }
    },
    onPanResponderRelease: (_, g) => {
      const wasLong = !longPressTimerRef.current;
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      const quick = Math.abs(g.vx) > 0.35;
      if (g.dx < -46 || (quick && g.vx < 0 && g.dx < -14)) turnRef.current(1);
      else if (g.dx > 46 || (quick && g.vx > 0 && g.dx > 14)) turnRef.current(-1);
      else if (!wasLong && Math.abs(g.dx) < 12 && Math.abs(g.dy) < 12) {
        const x = g.x0;
        if (x < SCREEN_W * 0.3) turnRef.current(-1);
        else if (x > SCREEN_W * 0.7) turnRef.current(1);
        else setShowBars(v => !v);
      }
      Animated.timing(pageAnim, { toValue: 0, duration: 160, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => {
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      Animated.timing(pageAnim, { toValue: 0, duration: 160, useNativeDriver: true }).start();
    },
  }), [pageAnim]);

  // 滚动模式点按：短按<300ms、位移<12 才判定；中央40%呼出/隐藏工具栏，左右滚一屏；
  // 长按450ms出段落菜单；滑动阅读时取消判定。段落 Text 不挂 onPress/onLongPress 防抢 responder。
  const onTouchStart = e => {
    const { pageX, pageY } = e.nativeEvent;
    touchRef.current = { x: pageX, y: pageY, t: Date.now(), moved: false };
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      const vis = viewableRef.current;
      let para = paragraph;
      if (vis.length) {
        const idx = Math.min(vis.length - 1, Math.max(0, Math.floor((pageY / SCREEN_H) * vis.length)));
        para = vis[idx];
      }
      if (menuRef.current) menuRef.current(para);
    }, 450);
  };
  const onTouchMove = e => {
    const s0 = touchRef.current;
    if (!s0) return;
    if (Math.abs(e.nativeEvent.pageX - s0.x) > 12 || Math.abs(e.nativeEvent.pageY - s0.y) > 12) {
      s0.moved = true;
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    }
  };
  const onTouchEnd = e => {
    const s0 = touchRef.current;
    touchRef.current = null;
    const wasLong = !longPressTimerRef.current;
    if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    if (!s0 || s0.moved || wasLong) return;
    if (Date.now() - s0.t > 300) return;
    const x = e.nativeEvent.pageX;
    if (x < SCREEN_W * 0.3) {
      listRef.current?.scrollToOffset({ offset: Math.max(0, offsetRef.current - SCREEN_H * 0.8), animated: true });
    } else if (x > SCREEN_W * 0.7) {
      listRef.current?.scrollToOffset({ offset: offsetRef.current + SCREEN_H * 0.8, animated: true });
    } else {
      setShowBars(v => !v);
    }
  };
  const onTouchCancel = () => {
    touchRef.current = null;
    if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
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

  const notes = book.notes || [];
  const highlightedParas = useMemo(() => {
    const set = new Set();
    notes.forEach(n => { if (n.kind === 'highlight' && n.chapter === chapter) set.add(n.paragraph); });
    return set;
  }, [notes, chapter]);

  const paragraphMenu = (index, text) => {
    const existing = notes.find(n => n.kind === 'highlight' && n.chapter === chapter && n.paragraph === index);
    Alert.alert('第 ' + (index + 1) + ' 段', text.slice(0, 80) + (text.length > 80 ? '…' : ''), [
      existing
        ? { text: '取消划线', onPress: async () => {
            const u = await deleteNote(book.id, existing.id); if (u) onBookChange(u); } }
        : { text: '划线标记', onPress: async () => {
            const u = await addNote(book.id, { kind: 'highlight', chapter, paragraph: index,
              excerpt: text.slice(0, 120), text: '' }); if (u) onBookChange(u); } },
      { text: '写笔记', onPress: () => {
          Alert.prompt('写笔记', text.slice(0, 60), async noteText => {
            if (!noteText) return;
            const u = await addNote(book.id, { kind: 'note', chapter, paragraph: index,
              excerpt: text.slice(0, 120), text: noteText });
            if (u) onBookChange(u);
          }, 'plain-text');
        } },
      { text: '复制段落', onPress: () => { Clipboard.setString(text); Alert.alert('已复制', '段落文字已复制到剪贴板'); } },
      { text: 'AI 解释', onPress: () => onAiExplain && onAiExplain(text) },
      { text: '取消', style: 'cancel' },
    ]);
  };

  menuRef.current = idx => paragraphMenu(idx, ch.paragraphs[idx] || '');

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

  // 当前段落不做块状高亮（用户明确不要「选中状态」）；仅朗读中以文字颜色轻量提示，
  // 自动翻页/滚动跟随保留。用户主动划线仍保留金色底纹，与当前段落提示区分。
  const paraTextStyle = index => [styles.para, {
    color: playing && index === paragraph ? theme.accent : theme.text,
    fontSize: settings.fontSize,
    lineHeight: settings.fontSize * settings.lineHeight,
    fontFamily: fontFamilyOf(settings),
    fontWeight: settings.fontWeight || '400',
    marginBottom: settings.paraSpacing ?? 16,
    backgroundColor: highlightedParas.has(index) ? 'rgba(196,154,76,0.35)' : 'transparent',
  }];

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}
      onLayout={e => setLayout({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {readMode === 'page' ? (
        <View style={{ flex: 1 }} {...panResponder.panHandlers}>
          <Animated.View style={{ flex: 1, transform: [{ translateX: pageAnim }],
            paddingHorizontal: settings.marginH ?? 24, paddingTop: 56, paddingBottom: 40 }}>
            {page === 0 && (
              <Text style={[styles.chapterTitle, { color: theme.text, marginBottom: 14 }]}
                numberOfLines={2}>{ch.title}</Text>
            )}
            {(pages[page]?.items || []).map((it, i) => (
              <Text key={i}
                onLayout={e => { itemFramesRef.current[i] = e.nativeEvent.layout; }}
                style={[...paraTextStyle(it.para),
                  { marginBottom: it.last ? (settings.paraSpacing ?? 16) : 0 }]}>
                {it.text}
              </Text>
            ))}
          </Animated.View>
          <View style={styles.pageFooter}>
            <Text style={[styles.pageFooterText, { color: theme.sub }]} numberOfLines={1}>
              {ch.title}
            </Text>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {page + 1} / {pages.length} 页 · 全书 {percent}%
            </Text>
          </View>
        </View>
      ) : (
      <View style={{ flex: 1 }} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
        <FlatList
          key={'chapter-' + chapter}
          ref={listRef}
          data={ch.paragraphs}
          keyExtractor={(_, i) => chapter + '-' + i}
          contentContainerStyle={[styles.body, { paddingHorizontal: settings.marginH ?? 24 }]}
          onScroll={e => { if (Date.now() > programmaticRef.current) offsetRef.current = e.nativeEvent.contentOffset.y; }}
          scrollEventThrottle={64}
          onViewableItemsChanged={({ viewableItems }) => {
            viewableRef.current = viewableItems.map(v => v.index).filter(i => i != null);
          }}
          viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
          onScrollToIndexFailed={info => {
            // 未测量的段落先按估算高度跳近，再重试精确定位（无动画）
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index), animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({
              index: info.index, animated: false, viewPosition: 0.1 }), 60);
          }}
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
              style={[styles.para, {
                color: playing && index === paragraph ? theme.accent : theme.text,
                fontSize: settings.fontSize,
                lineHeight: settings.fontSize * settings.lineHeight,
                fontFamily: fontFamilyOf(settings),
                fontWeight: settings.fontWeight || '400',
                marginBottom: settings.paraSpacing ?? 16,
                backgroundColor: highlightedParas.has(index) ? 'rgba(196,154,76,0.35)' : 'transparent',
              }]}>
              {item}
            </Text>
          )}
        />
      </View>
      )}

      <>
          <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
            style={[styles.topBar, { backgroundColor: theme.bar + 'F2', borderBottomColor: theme.line,
              opacity: barAnim,
              transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [-110, 0] }) }] }]}>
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
          </Animated.View>

          <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
            style={[styles.bottomBar, { backgroundColor: theme.bar + 'F2', borderTopColor: theme.line,
              opacity: barAnim,
              transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [170, 0] }) }] }]}>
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
              {ch.title} · {readMode === 'page' ? `第 ${page + 1}/${pages.length} 页` : `第 ${paragraph + 1}/${ch.paragraphs.length} 段`} · 全书 {percent}%
            </Text>
            <View style={styles.actionRow}>
              <BarAction icon="☰" label="目录" theme={theme} onPress={() => setPanel('toc')} />
              <BarAction icon="✎" label="笔记" theme={theme} onPress={() => setPanel('notes')} />
              <BarAction icon="Aa" label="设置" theme={theme} onPress={() => setPanel('settings')} />
              <BarAction icon="▶" label={playing ? '听书中' : '听书'} theme={theme} onPress={onListen} />
            </View>
          </Animated.View>
      </>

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

      {/* 笔记与划线（含书签） */}
      <Sheet visible={panel === 'notes'} theme={theme} title="笔记与书签" onClose={() => setPanel(null)}>
        {notes.length === 0 && !(book.bookmarks || []).length ? (
          <Text style={[styles.emptyHint, { color: theme.sub }]}>
            还没有笔记。长按任意段落即可划线、写笔记或让 AI 解释；顶部「书签」可收藏当前位置。
          </Text>
        ) : (
          <FlatList
            data={[
              ...(book.bookmarks || []).map((m, i) => ({ ...m, id: 'mark-' + (m.at || i), kind: 'bookmark', markIndex: i })),
              ...[...notes].reverse(),
            ]}
            keyExtractor={n => n.id}
            renderItem={({ item }) => item.kind === 'bookmark' ? (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    书签 · {content.chapters[item.chapter]?.title || '第 ' + (item.chapter + 1) + ' 章'} · 第 {item.paragraph + 1} 段
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={() => deleteBookmark(item.markIndex)} hitSlop={8}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    {item.kind === 'highlight' ? '划线' : item.kind === 'ai' ? 'AI 笔记' : '笔记'}
                    {' · '}{content.chapters[item.chapter]?.title || '第 ' + (item.chapter + 1) + ' 章'}
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.sub, fontSize: 13, lineHeight: 20, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                  {!!item.text && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}>
                      {item.text}
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8}
                  onPress={async () => { const u = await deleteNote(book.id, item.id); if (u) onBookChange(u); }}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            )}
          />
        )}
      </Sheet>

      {/* 阅读设置面板 */}
      <Sheet visible={panel === 'settings'} theme={theme} title="阅读设置" onClose={() => setPanel(null)} compact>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>翻页方式</Text>
          <View style={styles.chips}>
            {[{ v: 'page', l: '滑动翻页' }, { v: 'scroll', l: '上下滚动' }].map(o => (
              <TouchableOpacity key={o.v}
                onPress={() => onSettingsChange({ ...settings, readMode: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  readMode === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: readMode === o.v ? '#fff' : theme.text, fontSize: 14, lineHeight: 20 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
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
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字体</Text>
          <View style={styles.chips}>
            {FONT_OPTIONS.map(o => (
              <TouchableOpacity key={o.key}
                onPress={() => onSettingsChange({ ...settings, fontFamily: o.key })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.fontFamily === o.key && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.fontFamily === o.key ? '#fff' : theme.text, fontSize: 14 }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字重</Text>
          <View style={styles.chips}>
            {[{ v: '400', l: '常规' }, { v: '500', l: '中等' }, { v: '700', l: '加粗' }].map(o => (
              <TouchableOpacity key={o.v}
                onPress={() => onSettingsChange({ ...settings, fontWeight: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.fontWeight === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.fontWeight === o.v ? '#fff' : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>段落间距</Text>
          <View style={styles.chips}>
            {[{ v: 8, l: '紧凑' }, { v: 16, l: '标准' }, { v: 26, l: '宽松' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, paraSpacing: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.paraSpacing === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.paraSpacing === o.v ? '#fff' : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>页面边距</Text>
          <View style={styles.chips}>
            {[{ v: 16, l: '窄' }, { v: 24, l: '标准' }, { v: 36, l: '宽' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, marginH: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.marginH === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.marginH === o.v ? '#fff' : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>背景色</Text>
          <View style={[styles.chips, { flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: 250 }]}>
            {BG_PRESETS.map(o => (
              <TouchableOpacity key={o.key || 'theme'}
                onPress={() => onSettingsChange({ ...settings, bgCustom: o.key })}
                style={[styles.swatch, { borderColor: theme.line,
                    backgroundColor: o.bg || theme.bg },
                  (settings.bgCustom || '') === o.key && { borderColor: theme.accent, borderWidth: 2 }]}>
                <Text style={{ color: theme.text, fontSize: 11 }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        </ScrollView>
      </Sheet>
    </View>
  );
}

function BarAction({ icon, label, theme, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} hitSlop={8} style={styles.barAction}>
      <Text style={{ color: theme.text, fontSize: 19, lineHeight: 26, fontWeight: '600' }}>{icon}</Text>
      <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17, marginTop: 2 }}>{label}</Text>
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
  body: { paddingHorizontal: 24, paddingTop: 58, paddingBottom: 150 },
  chapterHead: { marginBottom: 22, marginTop: 4 },
  chapterTitle: { fontSize: 23, fontWeight: '700', lineHeight: 32 },
  chapterMeta: { fontSize: 12, lineHeight: 17, marginTop: 8 },
  para: { marginBottom: 16, textAlign: 'justify', borderRadius: 4 },
  chapterFoot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 30 },
  footBtn: { borderWidth: 1, borderRadius: 22, paddingHorizontal: 34, paddingVertical: 12 },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 54, paddingBottom: 12,
            paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center',
            borderBottomWidth: 0.5 },
  topBtn: { fontSize: 15, lineHeight: 21 },
  topTitle: { flex: 1, textAlign: 'center', fontSize: 16, lineHeight: 22, fontWeight: '600', marginHorizontal: 12 },
  topActions: { flexDirection: 'row', gap: 18 },
  bottomBar: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20,
               paddingTop: 14, paddingBottom: 30, borderTopWidth: 0.5 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  slider: { flex: 1, height: 24, justifyContent: 'center' },
  sliderTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  sliderFill: { height: 3 },
  sliderThumb: { position: 'absolute', width: 14, height: 14, borderRadius: 7 },
  percent: { textAlign: 'center', fontSize: 12, lineHeight: 17, marginTop: 6 },
  actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', marginTop: 10 },
  barAction: { alignItems: 'center', minWidth: 64, paddingVertical: 4 },
  listenBtn: { borderRadius: 22, paddingHorizontal: 30, paddingVertical: 11 },
  listenText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  sheetMask: { flex: 1, backgroundColor: 'rgba(30,26,20,0.35)' },
  sheet: { height: '78%', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 26 },
  sheetCompact: { height: 'auto', maxHeight: '86%', paddingBottom: 30 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                 paddingHorizontal: 22, paddingVertical: 18 },
  sheetTitle: { fontSize: 18, lineHeight: 25, fontWeight: '700' },
  tocItem: { height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, gap: 12 },
  searchWrap: { marginHorizontal: 20, borderRadius: 12, paddingHorizontal: 14 },
  searchInput: { paddingVertical: 12, fontSize: 16 },
  searchCount: { fontSize: 12, paddingHorizontal: 22, marginTop: 10, marginBottom: 4 },
  resultItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingVertical: 13 },
  emptyHint: { fontSize: 14, lineHeight: 22, paddingHorizontal: 22, paddingTop: 20 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                paddingHorizontal: 22, paddingVertical: 10 },
  settingLabel: { fontSize: 16, lineHeight: 22 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: { borderWidth: 1, borderRadius: 19, width: 56, height: 40,
             alignItems: 'center', justifyContent: 'center' },
  stepValue: { fontSize: 17, lineHeight: 24, fontWeight: '600', minWidth: 28, textAlign: 'center' },
  chips: { flexDirection: 'row', gap: 10 },
  chip: { borderWidth: 1, borderRadius: 17, paddingHorizontal: 16, paddingVertical: 9, justifyContent: 'center' },
  pageFooter: { position: 'absolute', bottom: 16, left: 24, right: 24, flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  pageFooterText: { fontSize: 12, lineHeight: 17, flexShrink: 1 },
  swatch: { borderWidth: 1, borderRadius: 10, width: 62, height: 44,
            alignItems: 'center', justifyContent: 'center' },
});
