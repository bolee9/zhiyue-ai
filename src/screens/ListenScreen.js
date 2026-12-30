import React, { useEffect, useState, useCallback, useRef } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Switch, RefreshControl,
  useWindowDimensions, Animated, Easing, TextInput,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { listBooks, loadPlayHistory, savePlayHistory, loadStats } from '../core/store';
import { splitSummary, formatDuration } from '../core/stats';
import { mergedStatsText } from '../core/listenCenter';
import {
  KIND_LABEL, HISTORY_FILTERS, unifyHistory, filterHistory, searchHistory,
  groupHistory, resumeInfo, batchCleanupPlan, weekListenSeconds,
  todayListenSeconds, continueQueue, nextInQueue, entryKind,
} from '../core/history068';
import { normalizeHistory, removeHistory } from '../core/playHistory';
import { listenProgressRatio } from '../core/listen';
import {
  LISTEN_UI, LISTEN_V053, nowProgressText, listenCenterBottomPadding,
  gridCoverWidth, continueListenBook, shelfGridBooks,
} from '../core/listenCenter';
import { createOnceNonceGate } from '../core/podcastGen';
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
/**
 * v0.6.8 导航修复：App 层的 historyFocus/generatedFocus 消费后不清空，
 * 本页切 Tab 重挂载时旧 nonce 会再触发（自动重开历史页/跳播客分段）。
 * 模块级 gate 跨重挂载存活，同一 nonce 只消费一次；与 PodcastCenter
 * 各持一个 generated gate，互不影响对方消费。
 */
const historyFocusGate = createOnceNonceGate();
const generatedFocusGate = createOnceNonceGate();

export default function ListenScreen({
  settings, onSettingsChange, refreshKey,
  listenSession, listenPosition, playing,
  podcastNow, podcastProgress, podcastLoadingId, onPlayEpisode,
  onListenBook, onOpenPlayer, onTogglePlay,
  onGoShelf, miniPlayerVisible, remoteConfig, onPodcastGen, onResumeHistory, generatedFocus,
  historyFocus,
  // v0.6.8 可选（集成层注入，缺省本地数据）：AI生成播客历史条目
  // [{id,title,updatedAt,posSec,durSec,finished}]、删除其回调、
  // 未听完自动接队列开关/队列变化通知（App 在播完时据此接下一期）
  generatedHistory, onDeleteGeneratedHistory, onAutoNextQueueChange,
}) {
  const [books, setBooks] = useState([]);
  const [view, setView] = useState('listen'); // listen | podcast
  const [podcastDetail, setPodcastDetail] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { width: screenWidth } = useWindowDimensions();
  const [history, setHistory] = useState([]);
  const [playHistoryState, setPlayHistoryState] = useState({ entries: [], deleted: {} });
  const [stats, setStats] = useState({ days: {} });
  const [histQuery, setHistQuery] = useState('');
  const [histFilter, setHistFilter] = useState('all');
  const [autoNext, setAutoNext] = useState(false);
  const [genDeleted, setGenDeleted] = useState({});
  const refresh = useCallback(async () => {
    setBooks(await listBooks());
    const ph = normalizeHistory(await loadPlayHistory().catch(() => null));
    setPlayHistoryState(ph);
    setHistory(ph.entries);
    setStats(await loadStats().catch(() => ({ days: {} })));
    const [an, gd] = await Promise.all([
      AsyncStorage.getItem('zhiyue068.autoNextHistory').catch(() => null),
      AsyncStorage.getItem('zhiyue068.generatedHistoryDeleted').catch(() => null),
    ]);
    setAutoNext(an === '1');
    try { setGenDeleted(JSON.parse(gd) || {}); } catch (e) { setGenDeleted({}); }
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

  // 从「我的」跳收听历史：刷新后直接打开历史页（nonce 只消费一次，
  // 切 Tab 回来重挂载不自动重开历史页）
  useEffect(() => {
    if (historyFocus && historyFocusGate(historyFocus.nonce)) {
      refresh().then(() => setShowHistory(true)).catch(() => setShowHistory(true));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyFocus && historyFocus.nonce]);

  // 生成完成跳播客列表该期：关历史覆盖层 + 切到播客分段（详情由
  // PodcastCenter 打开；nonce 只消费一次，重挂载不重复跳转）
  useEffect(() => {
    if (generatedFocus && generatedFocusGate(generatedFocus.nonce)) {
      setShowHistory(false);
      switchView('podcast');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generatedFocus && generatedFocus.nonce]);

  // v0.6.8 播放历史：三源统一时间线（听书/订阅播客/AI生成播客）+ 去重合并
  const unified = unifyHistory({
    playHistory: playHistoryState, generated: generatedHistory || [], deleted: genDeleted,
  });
  const visibleHistory = groupHistory(
    searchHistory(filterHistory(unified, histFilter), histQuery), Date.now());
  const weekListenSec = weekListenSeconds(stats, Date.now());
  const queue = continueQueue(unified, autoNext);
  const nextUp = nextInQueue(unified, null, autoNext);

  const deleteUnified = async entry => {
    if (entryKind(entry) === 'generated') {
      const next = { ...genDeleted, [entry.key]: Date.now() };
      setGenDeleted(next);
      AsyncStorage.setItem('zhiyue068.generatedHistoryDeleted',
        JSON.stringify(next)).catch(() => {});
      if (onDeleteGeneratedHistory) onDeleteGeneratedHistory(entry);
      return;
    }
    const cur = await loadPlayHistory();
    const next = removeHistory(cur, entry.key, Date.now());
    await savePlayHistory(next);
    setPlayHistoryState(next);
    setHistory(next.entries);
  };
  const confirmDeleteUnified = entry => Alert.alert('删除这条历史？',
    '只从播放历史移除，续播位置与订阅不受影响。', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => deleteUnified(entry) },
    ]);
  // 按时间批量清理（真实现：逐条写墓碑防同步复活）
  const batchCleanup = (beforeDays, label) => {
    const plan = batchCleanupPlan(unified, { beforeDays, now: Date.now(), keepUnfinished: true });
    if (!plan.remove.length) {
      Alert.alert('没有可清理的记录', label + '范围内没有已听完的历史（未听完的会保留）。');
      return;
    }
    Alert.alert('批量清理？',
      '将删除 ' + plan.remove.length + ' 条' + label + '的已听完历史，未听完的保留。', [
        { text: '取消', style: 'cancel' },
        { text: '清理', style: 'destructive', onPress: async () => {
          let cur = await loadPlayHistory();
          const genNext = { ...genDeleted };
          for (const e of plan.remove) {
            if (entryKind(e) === 'generated') genNext[e.key] = Date.now();
            else cur = removeHistory(cur, e.key, Date.now());
          }
          await savePlayHistory(cur);
          setPlayHistoryState(cur);
          setHistory(cur.entries);
          setGenDeleted(genNext);
          AsyncStorage.setItem('zhiyue068.generatedHistoryDeleted',
            JSON.stringify(genNext)).catch(() => {});
        } },
      ]);
  };
  const toggleAutoNext = v => {
    setAutoNext(v);
    AsyncStorage.setItem('zhiyue068.autoNextHistory', v ? '1' : '0').catch(() => {});
    if (onAutoNextQueueChange) {
      onAutoNextQueueChange({ enabled: v, queue: continueQueue(unified, v) });
    }
  };

  const hideChrome = view === 'podcast' && podcastDetail;

  return (
    <View style={styles.root}>
      {/* 播放历史是不透明覆盖层，底层双视图常驻不卸载（v0.6.8 修复）：
          旧版三元切换会卸载 PodcastCenter，返回时重挂载触发旧
          generatedFocus nonce 再开「AI 生成」详情（返回一次先回
          AI 生成、第二次才回正常界面），且封面/列表重载闪烁叠影。
          覆盖层盖住底层、底层 pointerEvents none，返回一次即回到
          进入前的视图/详情原样。 */}
      {showHistory && (
        <View style={styles.historyOverlay}>
          <View style={styles.historyHead}>
            <TouchableOpacity hitSlop={8} onPress={() => setShowHistory(false)}>
              <Text style={styles.historyBack}>
                {view === 'podcast' ? '‹ 播客' : '‹ 听书'}
              </Text>
            </TouchableOpacity>
            <Text style={styles.historyPageTitle}>播放历史</Text>
            <TouchableOpacity hitSlop={8} disabled={!unified.length}
              onPress={() => Alert.alert('批量清理历史', '未听完的记录会保留。', [
                { text: '清空 7 天前的已听完', onPress: () => batchCleanup(7, '7 天前') },
                { text: '清空 30 天前的已听完', onPress: () => batchCleanup(30, '30 天前') },
                { text: '清空全部已听完', onPress: () => batchCleanup(0, '全部') },
                { text: '取消', style: 'cancel' },
              ])}>
              <Text style={[styles.countText, !unified.length && { opacity: 0.35 }]}>清理</Text>
            </TouchableOpacity>
          </View>
          {/* 本周收听时长（与听书统计同一口径）+ 未听完自动接开关 */}
          <View style={styles.historyStatsCard}>
            <Text style={styles.historyStatsText}>
              本周收听 {formatDuration(weekListenSec)} · 今日 {formatDuration(todayListenSeconds(stats, Date.now()))}
            </Text>
            <View style={styles.autoNextRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.menuTitle}>未听完自动接下一期</Text>
                <Text style={styles.menuSub}>
                  {autoNext
                    ? (nextUp ? '下一期：《' + nextUp.title + '》' : '队列里暂无未听完')
                    : '关闭时播完不自动接'}
                </Text>
              </View>
              <Switch value={autoNext} onValueChange={toggleAutoNext}
                trackColor={{ true: COLORS.accent, false: COLORS.line }} />
            </View>
            {autoNext && !!nextUp && (
              <TouchableOpacity style={styles.nextUpBtn} activeOpacity={0.85}
                onPress={() => { setShowHistory(false); onResumeHistory && onResumeHistory(nextUp); }}>
                <Text style={styles.nextUpText}>▶ 接下一期：{nextUp.title}</Text>
              </TouchableOpacity>
            )}
          </View>
          <TextInput style={styles.historySearch} placeholder="搜索历史（书名/节目/章节）"
            placeholderTextColor={COLORS.faint} value={histQuery}
            onChangeText={setHistQuery} returnKeyType="search" />
          <View style={styles.filterRow}>
            {HISTORY_FILTERS.map(f => (
              <TouchableOpacity key={f.key} activeOpacity={0.85}
                onPress={() => setHistFilter(f.key)}
                style={[styles.filterChip, histFilter === f.key && styles.filterChipOn]}>
                <Text style={[styles.filterChipText,
                  histFilter === f.key && styles.filterChipTextOn]}>{f.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <ScrollView style={styles.flex} showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.content, { paddingBottom: bottomPad, paddingTop: 6 }]}>
            {visibleHistory.length === 0 ? (
              <Text style={styles.historyEmpty}>
                {unified.length === 0
                  ? '暂无播放历史，听一本书或一期播客后会记录在这里'
                  : '没有符合筛选/搜索的历史，换个关键词或筛选试试'}
              </Text>
            ) : visibleHistory.map(group => (
              <View key={group.label}>
                <Text style={styles.historyGroupLabel}>{group.label}</Text>
                {group.items.map(e => {
                  const info = resumeInfo(e);
                  const d = new Date(e.updatedAt || 0);
                  const dateText = (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
                    String(d.getHours()).padStart(2, '0') + ':' +
                    String(d.getMinutes()).padStart(2, '0');
                  return (
                    <TouchableOpacity key={e.key} style={styles.historyRow} activeOpacity={0.8}
                      onPress={() => { setShowHistory(false); onResumeHistory && onResumeHistory(e); }}
                      onLongPress={() => confirmDeleteUnified(e)}>
                      <View style={{ flex: 1 }}>
                        <View style={styles.historyTitleRow}>
                          <Text style={styles.kindBadge}>{KIND_LABEL[entryKind(e)]}</Text>
                          <Text style={[styles.historyTitle, { flex: 1 }]} numberOfLines={1}>
                            {e.title}</Text>
                        </View>
                        <Text style={styles.historySub} numberOfLines={1}>
                          {info.label + ' · ' + info.remainingText + ' · ' + dateText +
                            (e.playCount > 1 ? ' · 听过 ' + e.playCount + ' 次' : '')}
                        </Text>
                        {info.ratio !== null && progressTrack(info.ratio)}
                      </View>
                      <Text style={styles.historyResume}>{info.finished ? '重听' : '续听'}</Text>
                      <TouchableOpacity hitSlop={10} onPress={() => confirmDeleteUnified(e)}>
                        <Text style={styles.historyDel}>✕</Text>
                      </TouchableOpacity>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
            {unified.length > 0 && (
              <Text style={styles.historyHint}>长按或点 ✕ 删除单条；「清理」可按时间批量删除已听完记录</Text>
            )}
          </ScrollView>
        </View>
      )}
      <View style={styles.flex} pointerEvents={showHistory ? 'none' : 'auto'}>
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

      {/* 双视图常驻不卸载：切换只改显隐（display none，非 opacity 0，
          隐藏视图不参与渲染叠加且 pointerEvents none），播客封面/
          列表不重挂载防空白闪烁 */}
      <View style={[styles.flex, view !== 'listen' && styles.hiddenView]}
        pointerEvents={view === 'listen' ? 'auto' : 'none'}>
        <ScrollView style={styles.flex} showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.content, { paddingBottom: bottomPad }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh}
              tintColor={COLORS.accent} colors={[COLORS.accent]} />
          }>
          {renderMainCard()}

          {/* v0.6.8 听书统计与阅读数据合并展示（同一 stats 口径） */}
          <View style={styles.statsCard}>
            <Text style={styles.statsTitle}>阅读 + 听书</Text>
            <Text style={styles.statsText}>
              {mergedStatsText(splitSummary(stats, Date.now()), formatDuration)}
            </Text>
            <Text style={styles.statsSub}>
              本周合计 {formatDuration(splitSummary(stats, Date.now()).week.total)} ·
              连续 {splitSummary(stats, Date.now()).streak} 天
            </Text>
          </View>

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
        view !== 'podcast' && styles.hiddenView]}
        pointerEvents={view === 'podcast' ? 'auto' : 'none'}>
          <PodcastCenter podcastNow={podcastNow} podcastProgress={podcastProgress} podcastLoadingId={podcastLoadingId}
            remoteConfig={remoteConfig} active={view === 'podcast' && !showHistory}
            onPlayEpisode={onPlayEpisode} onDetailChange={setPodcastDetail} generatedFocus={generatedFocus}
            bottomPadding={bottomPad} />
      </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  flex: { flex: 1 },
  hiddenView: { display: 'none' },
  // 历史覆盖层：全屏不透明，盖住常驻底层，进出无半透明叠影
  historyOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: COLORS.paper, zIndex: 10, elevation: 10,
  },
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

  // v0.6.8 合并统计卡 + 播放历史优化
  statsCard: { backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16, marginTop: 14 },
  statsTitle: { fontSize: 13, lineHeight: 18, fontWeight: '800', color: COLORS.accent },
  statsText: { fontSize: 14, lineHeight: 21, color: COLORS.ink, marginTop: 6 },
  statsSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  historyStatsCard: { marginHorizontal: LISTEN_UI.pagePadding, backgroundColor: COLORS.accentSoft,
    borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, padding: 14, marginBottom: 12 },
  historyStatsText: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.accent },
  autoNextRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  nextUpBtn: { backgroundColor: COLORS.accent, borderRadius: 20, paddingHorizontal: 16,
    paddingVertical: 10, marginTop: 12, alignSelf: 'flex-start' },
  nextUpText: { color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '700' },
  historySearch: { marginHorizontal: LISTEN_UI.pagePadding, backgroundColor: COLORS.card,
    borderRadius: 12, borderWidth: 0.5, borderColor: COLORS.line,
    paddingHorizontal: 14, paddingVertical: 10, fontSize: 14, color: COLORS.ink },
  filterRow: { flexDirection: 'row', gap: 8, marginHorizontal: LISTEN_UI.pagePadding, marginTop: 12 },
  filterChip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 16,
    paddingHorizontal: 14, paddingVertical: 7, backgroundColor: COLORS.card },
  filterChipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  filterChipText: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '600' },
  filterChipTextOn: { color: '#fff' },
  historyGroupLabel: { fontSize: 13, lineHeight: 18, fontWeight: '800', color: COLORS.accent,
    marginTop: 16, marginBottom: 4 },
  historyTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  kindBadge: { fontSize: 11, lineHeight: 15, fontWeight: '700', color: COLORS.accent,
    backgroundColor: COLORS.accentSoft, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2,
    overflow: 'hidden' },
  historyHint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, textAlign: 'center', marginTop: 20 },
  gridPct: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600', marginTop: 2 },
});
