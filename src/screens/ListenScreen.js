import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Switch, LayoutAnimation,
} from 'react-native';
import { listBooks } from '../core/store';
import {
  listenProgressText, listenProgressRatio, recentListenBooks, listenShelfBooks,
} from '../core/listen';
import {
  LISTEN_UI, shelfProgressText, nowProgressText, listenCenterBottomPadding,
} from '../core/listenCenter';
import { formatTime } from '../core/podcast';
import BookCover from '../components/BookCover';
import Accordion from '../components/Accordion';
import PlayerIcon from '../components/PlayerIcon';
import PodcastCenter from './PodcastCenter';
import { COLORS } from '../theme';

/**
 * 听书中心（v0.4.9 整体升级，已确认方案）：
 * 米白背景 + 深绿强调，四区权重递减——
 * ①正在播放（浅绿卡片，展示内容+进入全屏播放器；与跨页快速控制的
 *   迷你播放器分工明确，不重复堆叠）
 * ②最近收听（横向滑动）③听书书架（默认折叠）④播客订阅（独立分区）。
 * 听书进度与阅读进度独立保存；同步开关默认关。
 * 滚动区底部留白随迷你播放器显隐动态调整，Tab 栏/迷你条在布局流内不遮挡。
 */
export default function ListenScreen({
  settings, onSettingsChange, refreshKey,
  listenSession, listenPosition, playing,
  podcastNow, podcastProgress, onPlayEpisode,
  onListenBook, onOpenPlayer, onTogglePlay, onOpenPodcastPlayer, onTogglePodcast,
  onGoShelf, miniPlayerVisible,
}) {
  const [books, setBooks] = useState([]);
  const [shelfOpen, setShelfOpen] = useState(false);
  const scrollRef = useRef(null);
  const shelfYRef = useRef(0);
  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const syncOn = !!settings.syncReadListenProgress;
  const speed = settings.ttsSpeed || 1;
  const recent = recentListenBooks(books, 10);
  const shelf = listenShelfBooks(books);
  const nowBook = listenSession?.book || null;
  const nowChapter = listenSession?.content?.chapters?.[listenPosition?.chapter]?.title || '';
  // 正在播放的书若不在书架列表最新元数据里，用列表中的同书算进度（听书进度实时落盘）
  const nowBookMeta = nowBook ? (books.find(b => b.id === nowBook.id) || nowBook) : null;

  const openShelfAndScroll = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setShelfOpen(true);
    setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, shelfYRef.current - 12), animated: true }), 60);
  };

  const sectionHeader = (title, rightLabel, onRight) => (
    <View style={styles.headerRow}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {!!rightLabel && (
        <TouchableOpacity style={styles.headerBtn} onPress={onRight} activeOpacity={0.75}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.headerBtnText}>{rightLabel}</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const playCircle = (size, isPlaying, onPress) => (
    <TouchableOpacity
      style={[styles.playCircle, { width: size, height: size, borderRadius: size / 2 },
        isPlaying && styles.playCircleOn]}
      activeOpacity={0.85}
      hitSlop={size < LISTEN_UI.hitMin
        ? { top: 6, bottom: 6, left: 6, right: 6 } : undefined}
      onPress={e => { e.stopPropagation(); onPress(); }}>
      <PlayerIcon name={isPlaying ? 'pause' : 'play'}
        size={Math.round(size * 0.42)} color={isPlaying ? '#fff' : COLORS.accent} />
    </TouchableOpacity>
  );

  const progressTrack = ratio => (
    <View style={styles.track}>
      <View style={[styles.fill, { width: Math.round(Math.min(1, Math.max(0, ratio)) * 100) + '%' }]} />
    </View>
  );

  // ① 正在播放 / 继续收听入口
  const renderNow = () => {
    if (podcastNow) {
      const ratio = podcastNow.durSec > 0 ? podcastNow.posSec / podcastNow.durSec : 0;
      return (
        <TouchableOpacity style={styles.nowCard} activeOpacity={0.9} onPress={onOpenPodcastPlayer}>
          <View style={styles.nowPodCover}>
            <PlayerIcon name="voice" size={30} color={COLORS.accent} />
          </View>
          <View style={styles.nowMeta}>
            <Text style={styles.nowStatus}>{podcastNow.playing ? '正在播放 · 播客' : '已暂停 · 播客'}</Text>
            <Text style={styles.nowTitle} numberOfLines={2}>{podcastNow.ep.title}</Text>
            <Text style={styles.nowSub} numberOfLines={1}>{podcastNow.subName}</Text>
            {progressTrack(ratio)}
            <Text style={styles.nowTime}>
              {formatTime(podcastNow.posSec)} / {formatTime(podcastNow.durSec)}
            </Text>
          </View>
          {playCircle(LISTEN_UI.nowPlayBtn, podcastNow.playing,
            () => onTogglePodcast && onTogglePodcast())}
        </TouchableOpacity>
      );
    }
    if (nowBook) {
      return (
        <TouchableOpacity style={styles.nowCard} activeOpacity={0.9} onPress={onOpenPlayer}>
          <BookCover book={nowBookMeta} dims={LISTEN_UI.nowCover} showProgress={false} />
          <View style={styles.nowMeta}>
            <Text style={styles.nowStatus}>{playing ? '正在朗读' : '已暂停'}</Text>
            <Text style={styles.nowTitle} numberOfLines={1}>{nowBook.title}</Text>
            <Text style={styles.nowSub} numberOfLines={1}>{nowChapter || '—'}</Text>
            {progressTrack(listenProgressRatio(nowBookMeta))}
            <Text style={styles.nowTime}>{nowProgressText(nowBookMeta, speed)}</Text>
          </View>
          {playCircle(LISTEN_UI.nowPlayBtn, playing, onTogglePlay)}
        </TouchableOpacity>
      );
    }
    const cont = recent[0];
    if (cont) {
      return (
        <TouchableOpacity style={styles.continueRow} activeOpacity={0.85}
          onPress={() => onListenBook(cont)}>
          <BookCover book={cont} dims={LISTEN_UI.shelfCover} showProgress={false} />
          <View style={styles.rowMeta}>
            <Text style={styles.continueLabel}>继续收听</Text>
            <Text style={styles.rowTitle} numberOfLines={1}>{cont.title}</Text>
            <Text style={styles.rowSub} numberOfLines={1}>{listenProgressText(cont)}</Text>
          </View>
          {playCircle(LISTEN_UI.shelfPlayBtn, false, () => onListenBook(cont))}
        </TouchableOpacity>
      );
    }
    return (
      <TouchableOpacity style={styles.emptyCard} activeOpacity={0.85} onPress={onGoShelf}>
        <Text style={styles.emptyText}>暂无正在播放，去书架选一本开始听 ›</Text>
      </TouchableOpacity>
    );
  };

  const shelfRow = (book, isLast) => {
    const isNow = nowBook && nowBook.id === book.id;
    const playingThis = isNow && playing;
    return (
      <TouchableOpacity key={book.id}
        style={[styles.shelfRow, !isLast && styles.shelfRowDivider]}
        activeOpacity={0.75}
        onPress={() => (isNow ? onOpenPlayer() : onListenBook(book))}>
        <BookCover book={book} dims={LISTEN_UI.shelfCover} showProgress={false} />
        <View style={styles.rowMeta}>
          <Text style={styles.rowTitle} numberOfLines={1}>{book.title}</Text>
          <Text style={styles.rowSub} numberOfLines={1}>
            {(book.author || '佚名') + ' · ' + shelfProgressText(book, speed)}
          </Text>
          {progressTrack(listenProgressRatio(book))}
        </View>
        {playCircle(LISTEN_UI.shelfPlayBtn, playingThis,
          () => (isNow ? onTogglePlay() : onListenBook(book)))}
      </TouchableOpacity>
    );
  };

  return (
    <ScrollView ref={scrollRef} style={styles.root}
      contentContainerStyle={[styles.content,
        { paddingBottom: listenCenterBottomPadding(!!miniPlayerVisible) }]}>
      <Text style={styles.title}>听书</Text>
      <Text style={styles.subtitle}>语音播报独立一块，听书进度与阅读进度分开保存</Text>

      {/* ① 正在播放 */}
      <View style={styles.section}>{renderNow()}</View>

      {/* 同步开关（紧凑行，不抢四区权重） */}
      <View style={styles.syncRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.syncTitle}>同步阅读进度</Text>
          <Text style={styles.syncSub}>
            {syncOn ? '已开启：听书与阅读互相跟随' : '已关闭：听书、阅读各记各的'}
          </Text>
        </View>
        <Switch value={syncOn}
          onValueChange={v => onSettingsChange({ ...settings, syncReadListenProgress: v })}
          trackColor={{ true: COLORS.accent, false: COLORS.line }} />
      </View>

      {/* ② 最近收听：横向滑动 */}
      {recent.length > 0 && (
        <View style={styles.section}>
          {sectionHeader('最近收听', '全部', openShelfAndScroll)}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.recentStrip}>
            {recent.map(book => {
              const isNow = nowBook && nowBook.id === book.id;
              return (
                <TouchableOpacity key={book.id} style={styles.recentCard} activeOpacity={0.85}
                  onPress={() => (isNow ? onOpenPlayer() : onListenBook(book))}>
                  <BookCover book={book} dims={LISTEN_UI.recentCover} showProgress={false} />
                  <Text style={styles.recentTitle} numberOfLines={2}>{book.title}</Text>
                  <Text style={styles.recentPct}>
                    {isNow && playing ? '正在朗读' :
                      '已听 ' + Math.round(listenProgressRatio(book) * 100) + '%'}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* ③ 听书书架：默认折叠 */}
      <View style={styles.section}
        onLayout={e => { shelfYRef.current = e.nativeEvent.layout.y; }}>
        {shelf.length === 0 ? (
          <>
            {sectionHeader('听书书架')}
            <TouchableOpacity style={styles.emptyCard} activeOpacity={0.85} onPress={onGoShelf}>
              <Text style={styles.emptyText}>书架还没有书，点这里去书架导入或下载 ›</Text>
            </TouchableOpacity>
          </>
        ) : (
          <Accordion title="听书书架" icon="list" count={shelf.length} flat
            open={shelfOpen} onToggle={setShelfOpen} style={{ marginTop: 0 }}>
            {shelf.map((b, i) => shelfRow(b, i === shelf.length - 1))}
          </Accordion>
        )}
      </View>

      {/* ④ 播客订阅：独立分区 */}
      <View style={[styles.section, styles.podcastSection]}>
        <PodcastCenter podcastNow={podcastNow} podcastProgress={podcastProgress}
          onPlayEpisode={onPlayEpisode} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  content: { paddingHorizontal: LISTEN_UI.pagePadding },
  title: { fontSize: 28, lineHeight: 38, fontWeight: '800', color: COLORS.ink, marginTop: 56 },
  subtitle: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 4 },
  section: { marginTop: LISTEN_UI.sectionGap },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: LISTEN_UI.hitMin, marginBottom: LISTEN_UI.titleGap - 8,
  },
  sectionTitle: { fontSize: LISTEN_UI.sectionTitleSize, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  headerBtn: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 4 },
  headerBtnText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '700' },

  // ① 正在播放：米白/浅绿背景，深绿强调（不大面积深绿实心）
  nowCard: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: COLORS.accentSoft, borderRadius: LISTEN_UI.cardRadius,
    borderWidth: 0.5, borderColor: COLORS.line, padding: 20,
  },
  nowPodCover: {
    width: LISTEN_UI.nowCover.width, height: LISTEN_UI.nowCover.height,
    borderRadius: LISTEN_UI.nowCover.radius, backgroundColor: COLORS.card,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 0.5, borderColor: COLORS.line,
  },
  nowMeta: { flex: 1, marginLeft: 16, marginRight: 12 },
  nowStatus: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  nowTitle: {
    fontSize: LISTEN_UI.nowTitleSize, lineHeight: 24, fontWeight: '800',
    color: COLORS.ink, marginTop: 4,
  },
  nowSub: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 3 },
  nowTime: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 6 },
  continueRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.card,
    borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, padding: 14,
  },
  continueLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  emptyCard: {
    backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16, minHeight: LISTEN_UI.hitMin, justifyContent: 'center',
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: COLORS.sub },

  syncRow: {
    flexDirection: 'row', alignItems: 'center', marginTop: 16,
    backgroundColor: COLORS.card, borderRadius: 16,
    borderWidth: 0.5, borderColor: COLORS.line, paddingHorizontal: 16, paddingVertical: 10,
  },
  syncTitle: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.ink },
  syncSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 2, paddingRight: 10 },

  // ② 最近收听
  recentStrip: { paddingTop: 2, paddingBottom: 4, paddingRight: 4 },
  recentCard: { width: LISTEN_UI.recentCover.width, marginRight: LISTEN_UI.recentCardGap },
  recentTitle: {
    fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink,
    marginTop: 8, minHeight: 36,
  },
  recentPct: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600', marginTop: 2 },

  // ③ 听书书架行
  shelfRow: {
    flexDirection: 'row', alignItems: 'center',
    height: LISTEN_UI.shelfRowHeight, paddingVertical: 7,
  },
  shelfRowDivider: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  rowMeta: { flex: 1, marginLeft: 12, marginRight: 10 },
  rowTitle: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: COLORS.ink },
  rowSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  track: {
    height: 4, borderRadius: 2, backgroundColor: COLORS.line,
    marginTop: 8, overflow: 'hidden',
  },
  fill: { height: 4, borderRadius: 2, backgroundColor: COLORS.accent },
  playCircle: {
    borderWidth: 1.5, borderColor: COLORS.accent, backgroundColor: COLORS.card,
    alignItems: 'center', justifyContent: 'center',
  },
  playCircleOn: { backgroundColor: COLORS.accent },

  // ④ 播客独立分区：大间距 + 顶部分隔线与听书区区分
  podcastSection: {
    borderTopWidth: 0.5, borderTopColor: COLORS.line, paddingTop: 8,
  },
});
