import React, { useEffect, useState, useCallback, useRef } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Switch, RefreshControl,
  useWindowDimensions, Animated, Easing,
} from 'react-native';
import { Alert } from 'react-native';
import { listBooks, loadPlayHistory, savePlayHistory } from '../core/store';
import { normalizeHistory, removeHistory, clearHistory, historySubtitle } from '../core/playHistory';
import { listenProgressRatio } from '../core/listen';
import {
  LISTEN_UI, LISTEN_V053, nowProgressText, listenCenterBottomPadding,
  gridCoverWidth, continueListenBook, shelfGridBooks,
} from '../core/listenCenter';
import BookCover from '../components/BookCover';
import PlayerIcon from '../components/PlayerIcon';
import PodcastCenter from './PodcastCenter';
import { COLORS } from '../theme';

/**
 * 听书 Tab（v0.5.3 重设计）：
 * 顶部 Segmented Control「听书 | 播客」彻底分开，米白 + 深绿极简。
 * - 听书视图去重：只留 1 张继续收听主卡（封面/书名/当前章/细进度条/
 *   实心深绿播放钮）+ 下方听书书架 3 列封面网格（书名 + 已听%），
 *   主卡的书不在网格重复出现；删说明文案与最近收听/折叠双重分组。
 * - 「同步阅读进度」低频开关移出首屏，收进右上角「...」菜单
 *   （设置页亦有同一开关）。
 * - 播客视图见 PodcastCenter（订阅卡片/最新5期/详情页/下拉刷新/Toast）；
 *   进入播客详情页时隐藏本页标题与分段条，详情独立成页。
 * 听书进度与阅读进度独立保存；迷你播放器分工与关闭逻辑不变，
 * 底部留白随迷你条显隐动态调整。
 */
export default function ListenScreen({
  settings, onSettingsChange, refreshKey,
  listenSession, listenPosition, playing,
  podcastNow, podcastProgress, podcastLoadingId, onPlayEpisode,
  onListenBook, onOpenPlayer, onTogglePlay,
  onGoShelf, miniPlayerVisible, remoteConfig, onPodcastGen, onResumeHistory, generatedFocus,
  historyFocus,
}) {
  const [books, setBooks] = useState([]);
  const [view, setView] = useState('listen'); // listen | podcast
  const [podcastDetail, setPodcastDetail] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { width: screenWidth } = useWindowDimensions();
  const [history, setHistory] = useState([]);
  const refresh = useCallback(async () => {
    setBooks(await listBooks());
    setHistory(normalizeHistory(await loadPlayHistory().catch(() => null)).entries);
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const syncOn = !!settings.syncReadListenProgress;
  const speed = settings.ttsSpeed || 1;
  const nowBook = listenSession?.book || null;
  const nowChapter = listenSession?.content?.chapters?.[listenPosition?.chapter]?.title || '';
  const mainBook = continueListenBook(books, nowBook && nowBook.id);
  const grid = shelfGridBooks(books, mainBook && mainBook.id);
  const coverW = gridCoverWidth(screenWidth);
  const coverH = Math.round(coverW * 4 / 3);
  const bottomPad = listenCenterBottomPadding(!!miniPlayerVisible);

  // v0.6.2 分段滑块：Animated 原生驱动 translateX，200ms ease-out，
  // 单段宽按容器实测精确计算；去掉 LayoutAnimation 整页布局动画的跳动
  const segAnim = useRef(new Animated.Value(0)).current;
  const [segW, setSegW] = useState(0);
  const segItemW = segW > 0 ? (segW - 6) / 2 : 0;
  const switchView = v => {
    if (v === view) return;
    setMenuOpen(false);
    setView(v);
    Animated.timing(segAnim, {
      toValue: v === 'podcast' ? 1 : 0, duration: 200,
      easing: Easing.out(Easing.cubic), useNativeDriver: true,
    }).start();
  };

  const onPullRefresh = async () => {
    setRefreshing(true);
    try { await refresh(); } finally { setRefreshing(false); }
  };

  const progressTrack = ratio => (
    <View style={styles.track}>
      <View style={[styles.fill, { width: Math.round(Math.min(1, Math.max(0, ratio)) * 100) + '%' }]} />
    </View>
  );

  /** 继续收听主卡：正在朗读 / 已暂停 / 最近一本，三态同一张卡 */
  const renderMainCard = () => {
    if (!mainBook) {
      return (
        <TouchableOpacity style={styles.emptyCard} activeOpacity={0.85} onPress={onGoShelf}>
          <Text style={styles.emptyText}>暂无正在播放，去书架选一本开始听 ›</Text>
        </TouchableOpacity>
      );
    }
    const isNow = nowBook && nowBook.id === mainBook.id;
    const status = isNow ? (playing ? '正在朗读' : '已暂停') : '继续收听';
    const sub = isNow && nowChapter ? nowChapter : '';
    const timeText = nowProgressText(mainBook, speed); // 完整文案不精简
    return (
      <TouchableOpacity style={styles.nowCard} activeOpacity={0.9}
        onPress={() => (isNow ? onOpenPlayer() : onListenBook(mainBook))}>
        <View style={styles.nowRow}>
          <BookCover book={mainBook} size="small" dims={LISTEN_UI.nowCover} showProgress={false} />
          <View style={styles.nowMeta}>
            <Text style={styles.nowStatus}>{status}</Text>
            <Text style={styles.nowTitle} numberOfLines={1}>{mainBook.title}</Text>
            {!!sub && <Text style={styles.nowSub} numberOfLines={1}>{sub}</Text>}
          </View>
          <TouchableOpacity style={styles.mainPlayBtn} activeOpacity={0.85}
            onPress={e => {
              e.stopPropagation();
              if (isNow) onTogglePlay(); else onListenBook(mainBook);
            }}>
            <PlayerIcon name={isNow && playing ? 'pause' : 'play'} size={24} color="#fff" />
          </TouchableOpacity>
        </View>
        <Text style={styles.nowTime} allowFontScaling={false}>{timeText}</Text>
        {progressTrack(listenProgressRatio(mainBook))}
      </TouchableOpacity>
    );
  };

  const gridItem = book => {
    const isNow = nowBook && nowBook.id === book.id;
    return (
      <TouchableOpacity key={book.id} style={[styles.gridItem, { width: coverW }]}
        activeOpacity={0.85}
        onPress={() => (isNow ? onOpenPlayer() : onListenBook(book))}>
        <BookCover book={book} size="small" showProgress={false}
          dims={{ width: coverW, height: coverH, radius: LISTEN_V053.gridCoverRadius }} />
        <Text style={styles.gridTitle} numberOfLines={2}>{book.title}</Text>
        <Text style={styles.gridPct}>
          {isNow && playing ? '正在朗读'
            : '已听 ' + Math.round(listenProgressRatio(book) * 100) + '%'}
        </Text>
      </TouchableOpacity>
    );
  };

  // 从「我的」跳收听历史：刷新后直接打开历史页
  useEffect(() => {
    if (historyFocus && historyFocus.nonce) {
      refresh().then(() => setShowHistory(true)).catch(() => setShowHistory(true));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyFocus && historyFocus.nonce]);

  // 生成完成跳播客列表该期：切到播客分段（详情由 PodcastCenter 打开）
  useEffect(() => {
    if (generatedFocus && generatedFocus.nonce) switchView('podcast');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generatedFocus && generatedFocus.nonce]);

  const hideChrome = view === 'podcast' && podcastDetail;

  return (
    <View style={styles.root}>
      {showHistory ? (
        <View style={styles.flex}>
          <View style={styles.historyHead}>
            <TouchableOpacity hitSlop={8} onPress={() => setShowHistory(false)}>
              <Text style={styles.historyBack}>‹ 听书</Text>
            </TouchableOpacity>
            <Text style={styles.historyPageTitle}>播放历史</Text>
            <TouchableOpacity hitSlop={8} disabled={!history.length}
              onPress={() => Alert.alert('清空历史记录？',
                '将清除全部听书与播客播放历史，续播位置不受影响。', [
                  { text: '清空', style: 'destructive', onPress: async () => {
                      const cur = await loadPlayHistory();
                      await savePlayHistory(clearHistory(cur, Date.now()));
                      setHistory([]);
                    } },
                  { text: '取消', style: 'cancel' },
                ])}>
              <Text style={[styles.countText, !history.length && { opacity: 0.35 }]}>清空</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.flex} showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.content, { paddingBottom: bottomPad, paddingTop: 6 }]}>
            {history.length === 0 ? (
              <Text style={styles.historyEmpty}>暂无播放历史，听一本书或一期播客后会记录在这里</Text>
            ) : history.map(e => {
              const d = new Date(e.updatedAt || 0);
              const dateText = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
                String(d.getHours()).padStart(2, '0') + ':' +
                String(d.getMinutes()).padStart(2, '0');
              const ratio = e.type === 'podcast'
                ? (e.durSec ? Math.min(1, (e.posSec || 0) / e.durSec) : 0)
                : null;
              return (
                <TouchableOpacity key={e.key} style={styles.historyRow} activeOpacity={0.8}
                  onPress={() => { setShowHistory(false); onResumeHistory && onResumeHistory(e); }}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.historyTitle} numberOfLines={1}>
                      {(e.type === 'podcast' ? '播客 · ' : '听书 · ') + e.title}</Text>
                    <Text style={styles.historySub} numberOfLines={1}>
                      {historySubtitle(e) + ' · ' + dateText}</Text>
                    {ratio !== null && progressTrack(ratio)}
                  </View>
                  <Text style={styles.historyResume}>续听</Text>
                  <TouchableOpacity hitSlop={10} onPress={async () => {
                      const cur = await loadPlayHistory();
                      const next = removeHistory(cur, e.key, Date.now());
                      await savePlayHistory(next);
                      setHistory(next.entries);
                    }}>
                    <Text style={styles.historyDel}>✕</Text>
                  </TouchableOpacity>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      ) : (<>
      {!hideChrome && (
        <View style={styles.chrome}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>听书</Text>
            <View style={{ flex: 1 }} />
            <TouchableOpacity activeOpacity={0.7} hitSlop={8}
              onPress={async () => { await refresh(); setShowHistory(true); }}
              style={styles.historyBtn}>
              <Text style={{ fontSize: 15, fontWeight: '600', color: COLORS.accent }}>历史</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.moreBtn} activeOpacity={0.7}
              onPress={() => setMenuOpen(v => !v)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <PlayerIcon name="more" size={24} color={COLORS.ink} />
            </TouchableOpacity>
          </View>

          {menuOpen && (
            <View style={styles.menuCard}>
              {!!onPodcastGen && (
                <TouchableOpacity style={styles.menuRow} activeOpacity={0.7}
                  onPress={() => { setMenuOpen(false); onPodcastGen(null, null); }}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.menuTitle}>AI 生成播客</Text>
                    <Text style={styles.menuSub}>用 AI 生成一期双人对话播客</Text>
                  </View>
                  <Text style={styles.countText}>›</Text>
                </TouchableOpacity>
              )}
              <View style={styles.menuRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.menuTitle}>同步阅读进度</Text>
                  <Text style={styles.menuSub}>
                    {syncOn ? '听书与阅读互相跟随' : '听书、阅读各记各的'}
                  </Text>
                </View>
                <Switch value={syncOn}
                  onValueChange={v =>
                    onSettingsChange({ ...settings, syncReadListenProgress: v })}
                  trackColor={{ true: COLORS.accent, false: COLORS.line }} />
              </View>
            </View>
          )}

          {/* Segmented Control：听书 | 播客 */}
          <View style={styles.segment}
            onLayout={e => setSegW(e.nativeEvent.layout.width)}>
            {segItemW > 0 && (
              <Animated.View pointerEvents="none" style={[styles.segmentThumb,
                { width: segItemW, transform: [{ translateX: segAnim.interpolate({
                  inputRange: [0, 1], outputRange: [0, segItemW] }) }] }]} />
            )}
            {[['listen', '听书'], ['podcast', '播客']].map(([k, label]) => (
              <TouchableOpacity key={k} activeOpacity={0.85} onPress={() => switchView(k)}
                style={styles.segmentItem}>
                <Text style={[styles.segmentText, view === k && styles.segmentTextOn]}>
                  {label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      {/* 双视图常驻不卸载：切换只改显隐，播客封面/列表不重挂载防空白闪烁 */}
      <View style={[styles.flex, view !== 'listen' && styles.hiddenView]}>
        <ScrollView style={styles.flex} showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.content, { paddingBottom: bottomPad }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh}
              tintColor={COLORS.accent} colors={[COLORS.accent]} />
          }>
          {renderMainCard()}

          {grid.length > 0 && (
            <View style={styles.shelfSection}>
              <View style={styles.headerRow}>
                <Text style={styles.sectionTitle}>听书书架</Text>
                <Text style={styles.countText}>{grid.length} 本</Text>
              </View>
              <View style={styles.grid}>{grid.map(gridItem)}</View>
            </View>
          )}
          {grid.length === 0 && !mainBook && (
            <TouchableOpacity style={[styles.emptyCard, styles.shelfSection]}
              activeOpacity={0.85} onPress={onGoShelf}>
              <Text style={styles.emptyText}>书架还没有书，点这里去书架导入或下载 ›</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </View>
      <View style={[styles.flex, hideChrome && styles.detailWrap,
        view !== 'podcast' && styles.hiddenView]}>
          <PodcastCenter podcastNow={podcastNow} podcastProgress={podcastProgress} podcastLoadingId={podcastLoadingId}
            remoteConfig={remoteConfig}
            onPlayEpisode={onPlayEpisode} onDetailChange={setPodcastDetail} generatedFocus={generatedFocus}
            bottomPadding={bottomPad} />
      </View>
      </>)}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  flex: { flex: 1 },
  hiddenView: { display: 'none' },
  detailWrap: { paddingTop: SCREEN_GEO.detailTopPad },
  chrome: { paddingHorizontal: LISTEN_UI.pagePadding },
  content: { paddingHorizontal: LISTEN_UI.pagePadding, paddingTop: 18 },
  titleRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginTop: SCREEN_GEO.detailTopPad,
  },
  title: { fontSize: 28, lineHeight: 38, fontWeight: '800', color: COLORS.ink },
  moreBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  // 右上角菜单（同步开关收纳处）
  menuCard: {
    alignSelf: 'flex-end', minWidth: 260, backgroundColor: COLORS.card,
    borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.14, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 4, marginBottom: 10,
  },
  menuRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 12,
  },
  menuTitle: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.ink },
  menuSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 2, paddingRight: 10 },

  // Segmented Control
  segment: {
    flexDirection: 'row', height: LISTEN_V053.segmentHeight,
    borderRadius: LISTEN_V053.segmentRadius, backgroundColor: COLORS.accentSoft,
    padding: 3, marginTop: 14,
  },
  segmentItem: {
    flex: 1, borderRadius: LISTEN_V053.segmentRadius - 3,
    alignItems: 'center', justifyContent: 'center',
  },
  segmentThumb: {
    position: 'absolute', left: 3, top: 3, bottom: 3,
    borderRadius: LISTEN_V053.segmentRadius - 3, backgroundColor: COLORS.card,
    shadowColor: '#3A3226', shadowOpacity: 0.12, shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 }, elevation: 2,
  },
  segmentText: { fontSize: 15, lineHeight: 21, color: COLORS.sub, fontWeight: '600' },
  segmentTextOn: { color: COLORS.accent, fontWeight: '800' },

  // 继续收听主卡：浅绿底、深绿强调、实心播放钮
  nowCard: {
    backgroundColor: COLORS.accentSoft, borderRadius: LISTEN_UI.cardRadius,
    borderWidth: 0.5, borderColor: COLORS.line, padding: 16,
  },
  nowRow: { flexDirection: 'row', alignItems: 'center' },
  nowMeta: { flex: 1, minWidth: 0, marginLeft: 14, marginRight: 10 },
  historyBtn: { width: 52, height: 44, alignItems: 'center', justifyContent: 'center' },
  nowStatus: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  nowTitle: {
    fontSize: LISTEN_UI.nowTitleSize, lineHeight: 24, fontWeight: '800',
    color: COLORS.ink, marginTop: 4,
  },
  nowSub: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 3 },
  nowTime: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 12 },
  mainPlayBtn: {
    flexShrink: 0,
    width: LISTEN_UI.nowPlayBtn, height: LISTEN_UI.nowPlayBtn,
    borderRadius: LISTEN_UI.nowPlayBtn / 2, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  emptyCard: {
    backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16, minHeight: LISTEN_UI.hitMin, justifyContent: 'center',
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: COLORS.sub },
  track: {
    height: 3, borderRadius: 2, backgroundColor: COLORS.line,
    marginTop: 10, overflow: 'hidden',
  },
  fill: { height: 3, borderRadius: 2, backgroundColor: COLORS.accent },

  // 听书书架 3 列网格
  shelfSection: { marginTop: LISTEN_UI.sectionGap },
  historyRow: { flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 11, borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  historyTitle: { fontSize: 15, fontWeight: '600', color: COLORS.ink },
  historySub: { fontSize: 12.5, color: COLORS.sub, marginTop: 2 },
  historyDel: { fontSize: 15, color: COLORS.faint, paddingHorizontal: 4 },
  historyHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: LISTEN_UI.pagePadding, marginTop: SCREEN_GEO.detailTopPad, marginBottom: 8 },
  historyBack: { fontSize: 16, color: COLORS.accent, fontWeight: '600' },
  historyPageTitle: { fontSize: 19, fontWeight: '800', color: COLORS.ink },
  historyResume: { fontSize: 13, fontWeight: '700', color: COLORS.accent },
  historyEmpty: { fontSize: 14, color: COLORS.sub, textAlign: 'center', marginTop: 60 },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: 36, marginBottom: LISTEN_UI.titleGap - 4,
  },
  sectionTitle: { fontSize: LISTEN_UI.sectionTitleSize, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  countText: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  grid: {
    flexDirection: 'row', flexWrap: 'wrap',
    columnGap: LISTEN_V053.gridGap, rowGap: 20,
  },
  gridItem: {},
  gridTitle: {
    fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink,
    marginTop: 8, minHeight: 36,
  },
  gridPct: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600', marginTop: 2 },
});
