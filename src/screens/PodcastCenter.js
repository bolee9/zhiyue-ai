import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, ActivityIndicator, Image,
  ScrollView, FlatList, RefreshControl, Share, Keyboard,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import { COLORS } from '../theme';
import {
  loadPodcastSubs, savePodcastSubs, loadPodcastEpisodesCache,
  savePodcastEpisodesCache, loadPlayHistory,
  loadGeneratedPodcasts, saveGeneratedPodcasts,
} from '../core/store';
import {
  generatedEpisodeRows, normalizeGeneratedEpisode, createOnceNonceGate,
} from '../core/podcastGen';
import { normalizeHistory } from '../core/playHistory';
import {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, addSubscription,
  removeSubscription, latestEpisodes, filterEpisodes, episodeMetaText,
  parseOpml, importSubscriptions,
} from '../core/podcast';
import { LISTEN_UI, LISTEN_V053, podcastAvatarText } from '../core/listenCenter';
import PlayerIcon from '../components/PlayerIcon';
import { featureOn } from '../core/remoteConfig';

/**
 * 播客视图（v0.5.3 重设计，与听书分段切换彻底分开）：
 * - 首页：订阅源圆角方形卡片（真实封面优先）+ 最新节目只展示 5 期 + 查看全部
 * - 点订阅源进独立详情页看全部期数；搜索 + 已播/未播筛选
 * - 节目行：左侧圆角小封面 + 标题 2 行 + 灰色副标题，整行点击播放，
 *   右侧极简播放/暂停图标（去掉大空心圆圈按钮）
 * - 下拉刷新；取消订阅收进详情页右上角「...」菜单，不裸露红色删除
 * - 刷新/保存提示改 Toast，2 秒自动消失不常驻占位
 * 添加订阅（保存按钮模式）、进度记忆、全局播放逻辑不变。
 * embedded=true 时（工具箱内嵌）不用 FlatList/下拉刷新，避免嵌套滚动冲突。
 */
/**
 * v0.6.8 转场/封面修复的模块级状态（跨重挂载存活）：
 * - generatedFocusGate：生成完成跳转 nonce 只消费一次。App 层不清空
 *   generatedFocus，切 Tab/进出历史页导致本组件重挂载时旧 nonce 会
 *   再触发、把用户送回「AI 生成」详情（历史页返回一次先回 AI 生成、
 *   第二次才回正常界面的根因）。
 * - lastSubs/lastEpisodes/lastGenerated：重挂载先用上次数据上屏，
 *   不再闪 spinner/0 期/封面空白，随后异步刷新覆盖。
 * - lastAutoFetchAt：自动拉取节流，重挂载不立刻重拉全部订阅
 *   （避免 coverUrl/名称更新引发封面重载与列表跳动），下拉刷新不受限。
 */
const generatedFocusGate = createOnceNonceGate();
let lastSubs = null;
let lastEpisodes = {};
let lastGenerated = [];
let lastAutoFetchAt = 0;
const AUTO_FETCH_THROTTLE_MS = 5 * 60 * 1000;

/**
 * 稳定封面：首字/规格卡兜底常驻在底层，真实封面盖在上层。
 * 封面 URL 变化时旧图保留作底图、新图加载完才盖住，加载中/失败
 * 显示兜底而非空白；force-cache + fadeDuration 0 无淡入闪烁。
 */
function StableCover({ uri, name, size, radius, fallback }) {
  const [loadedUri, setLoadedUri] = useState('');
  const [failedUri, setFailedUri] = useState('');
  const underUri = loadedUri && loadedUri !== uri ? loadedUri : '';
  const imgStyle = { position: 'absolute', top: 0, left: 0, width: size, height: size,
    borderRadius: radius, resizeMode: 'cover' };
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden',
      backgroundColor: COLORS.accentSoft }}>
      {fallback || (
        <View style={[styles.coverFallback, { width: size, height: size, borderRadius: radius }]}>
          <Text style={[styles.coverFallbackText, { fontSize: Math.round(size * 0.38) }]}>
            {podcastAvatarText(name)}
          </Text>
        </View>
      )}
      {!!underUri && (
        <Image key={'under-' + underUri} source={{ uri: underUri, cache: 'force-cache' }}
          fadeDuration={0} style={imgStyle} />
      )}
      {!!uri && uri !== failedUri && (
        <Image key={uri} source={{ uri, cache: 'force-cache' }} fadeDuration={0}
          style={imgStyle}
          onLoad={() => setLoadedUri(uri)}
          onError={() => setFailedUri(uri)} />
      )}
    </View>
  );
}

export default function PodcastCenter({
  podcastNow, podcastProgress, podcastLoadingId, onPlayEpisode, embedded, onDetailChange, bottomPadding, remoteConfig, generatedFocus, active,
}) {
  const [subs, setSubs] = useState(lastSubs);
  const progress = podcastProgress || {};
  const [episodes, setEpisodes] = useState(lastEpisodes); // subId -> 全部 episodes
  const [urlDraft, setUrlDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [toast, setToast] = useState('');
  const [busyId, setBusyId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [detail, setDetail] = useState(null); // null | {type:'sub',id} | {type:'all'}
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all'); // all | unfinished | history（查看全部）；played | unplayed（订阅详情）
  const [historyIds, setHistoryIds] = useState(new Set());
  const episodesCacheRef = useRef({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [opmlDraft, setOpmlDraft] = useState('');
  const [generated, setGenerated] = useState(lastGenerated);
  const reloadGenerated = useCallback(async () => {
    const list = await loadGeneratedPodcasts().catch(() => []);
    setGenerated((Array.isArray(list) ? list : []).map(normalizeGeneratedEpisode));
  }, []);
  useEffect(() => { reloadGenerated(); }, [reloadGenerated]);
  // 切到播客视图时强制刷新生成列表（生成在后台完成时不漏新期）
  useEffect(() => { if (active) reloadGenerated(); }, [active, reloadGenerated]);
  // 模块级缓存同步：重挂载先上屏旧数据防闪烁（见文件头注释）
  useEffect(() => { if (subs) lastSubs = subs; }, [subs]);
  useEffect(() => { lastEpisodes = episodes; }, [episodes]);
  useEffect(() => { lastGenerated = generated; }, [generated]);
  // 生成完成跳列表该期：刷新生成列表并打开「AI 生成」详情。
  // nonce 只消费一次，重挂载时旧 nonce 不再把用户送回详情页。
  useEffect(() => {
    if (generatedFocus && generatedFocusGate(generatedFocus.nonce)) {
      reloadGenerated();
      setQuery(''); setFilter('all'); setMenuOpen(false);
      setDetail({ type: 'generated', focusId: generatedFocus.epId || '' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generatedFocus && generatedFocus.nonce]);
  const [showOpmlPaste, setShowOpmlPaste] = useState(false);
  const now = podcastNow;
  const autoFetchedRef = useRef(false);
  const toastTimerRef = useRef(null);

  const showToast = useCallback(text => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), LISTEN_V053.toastMs);
  }, []);
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await loadPodcastSubs();
      setSubs(saved === null ? DEFAULT_PODCAST_SUBS : saved);
      // 本地缓存先上屏（最新节目不闪烁/消失），网络刷新后稳定排序合并
      const cache = await loadPodcastEpisodesCache().catch(() => ({}));
      episodesCacheRef.current = cache || {};
      const cached = {};
      for (const [id, v] of Object.entries(episodesCacheRef.current)) {
        if (v && Array.isArray(v.episodes)) cached[id] = v.episodes;
      }
      if (Object.keys(cached).length) {
        setEpisodes(prev => ({ ...cached, ...prev }));
      }
      const hist = normalizeHistory(await loadPlayHistory().catch(() => null));
      setHistoryIds(new Set(hist.entries.filter(e => e.type === 'podcast').map(e => e.epId)));
    })();
    // 播放状态在 App 全局，页面卸载不停止（切 Tab/切页面继续播）
  }, []);

  useEffect(() => {
    if (onDetailChange) onDetailChange(!!detail);
  }, [detail, onDetailChange]);

  const persistSubs = async next => { setSubs(next); await savePodcastSubs(next); };

  /** 拉取单个订阅全部节目；返回节目数，失败抛错由调用方决定提示方式 */
  const fetchFeed = useCallback(async (sub, list) => {
    const res = await fetch(sub.url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const xml = await res.text();
    const { title, coverUrl, episodes: eps } = parsePodcastFeed(xml);
    if (!eps.length) throw new Error('该 RSS 没有带音频附件的节目');
    setEpisodes(prev => ({ ...prev, [sub.id]: eps }));
    episodesCacheRef.current = { ...episodesCacheRef.current,
      [sub.id]: { episodes: eps.slice(0, 200), fetchedAt: Date.now() } };
    savePodcastEpisodesCache(episodesCacheRef.current).catch(() => {});
    if ((title && sub.name !== title) || (coverUrl && sub.coverUrl !== coverUrl)) {
      const next = (list || []).map(s => s.id === sub.id
        ? { ...s, name: title || s.name, coverUrl: coverUrl || s.coverUrl } : s);
      if (next.length) await persistSubs(next);
    }
    return eps.length;
  }, []);

  // 首次进入静默拉取全部订阅（最新节目合并 + 真实封面），失败不打扰；
  // 5 分钟内重挂载不重拉，避免封面/名称更新引发重载闪烁（下拉刷新不受限）
  useEffect(() => {
    if (subs && subs.length && !autoFetchedRef.current &&
        Date.now() - lastAutoFetchAt > AUTO_FETCH_THROTTLE_MS) {
      autoFetchedRef.current = true;
      lastAutoFetchAt = Date.now();
      subs.forEach(sub => fetchFeed(sub, subs).catch(() => {}));
    }
  }, [subs, fetchFeed]);

  /** 下拉刷新：详情页刷当前源，首页刷全部；结果 Toast 一闪而过 */
  const onRefresh = useCallback(async () => {
    reloadGenerated();
    if (detail && detail.type === 'generated') return;
    if (!subs || !subs.length || refreshing) return;
    setRefreshing(true);
    try {
      if (detail && detail.type === 'sub') {
        const sub = subs.find(s => s.id === detail.id);
        if (sub) showToast('已刷新 ' + (await fetchFeed(sub, subs)) + ' 期节目');
      } else {
        const counts = await Promise.all(
          subs.map(sub => fetchFeed(sub, subs).catch(() => 0)));
        const total = counts.reduce((a, b) => a + b, 0);
        showToast(total ? '已刷新 ' + total + ' 期节目' : '刷新失败，请检查网络');
      }
    } catch (e) {
      showToast('刷新失败：' + e.message);
    } finally { setRefreshing(false); }
  }, [subs, detail, refreshing, fetchFeed, showToast, reloadGenerated]);

  const openDetail = sub => {
    setQuery(''); setFilter('all'); setMenuOpen(false);
    setDetail({ type: 'sub', id: sub.id });
    if (!episodes[sub.id]) {
      setBusyId(sub.id);
      fetchFeed(sub, subs)
        .catch(e => showToast('加载失败：' + e.message))
        .finally(() => setBusyId(''));
    }
  };

  const openAll = () => {
    setQuery(''); setFilter('all'); setMenuOpen(false);
    setDetail({ type: 'all' });
  };

  const closeDetail = () => { Keyboard.dismiss(); setDetail(null); setMenuOpen(false); };

  const doAdd = async () => {
    const r = addSubscription(subs || [], urlDraft, nameDraft);
    if (!r.added) { Alert.alert('添加失败', r.error); return; }
    await persistSubs(r.subs);
    setUrlDraft(''); setNameDraft(''); setDirty(false); setShowAdd(false);
    showToast('已保存订阅：' + r.sub.name);
    fetchFeed(r.sub, r.subs).catch(() => {});
  };

  /** OPML 批量导入：解析 xmlUrl 去重订阅，逐个静默拉取封面/节目 */
  const importOpml = async text => {
    const items = parseOpml(text);
    if (!items.length) { Alert.alert('导入失败', '没有解析到订阅地址，请确认是 OPML 文件内容'); return; }
    const r = importSubscriptions(subs || [], items);
    await persistSubs(r.subs);
    setOpmlDraft(''); setShowOpmlPaste(false);
    showToast('OPML 导入 ' + r.added.length + ' 个' +
      (r.skipped ? '，跳过重复 ' + r.skipped + ' 个' : ''));
    r.added.forEach(sub => fetchFeed(sub, r.subs).catch(() => {}));
  };

  const pickOpmlFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['*/*'], copyToCacheDirectory: true });
      if (res.canceled || !res.assets || !res.assets[0]) return;
      const text = await FileSystem.readAsStringAsync(res.assets[0].uri);
      await importOpml(text);
    } catch (e) { Alert.alert('导入失败', e.message); }
  };

  const remoteRecs = featureOn(remoteConfig, 'podcastRecommendations')
    ? ((remoteConfig && remoteConfig.podcastRecommendations) || []) : [];
  const subscribeRemote = async rec => {
    if ((subs || []).some(x => x.url === rec.url)) { showToast('已订阅：' + rec.name); return; }
    const r = importSubscriptions(subs || [], [rec]);
    if (!r.added.length) { showToast('订阅失败，请重试'); return; }
    await persistSubs(r.subs);
    showToast('已订阅：' + rec.name);
    fetchFeed(r.added[0], r.subs).catch(() => showToast(rec.name + ' 暂不可达，恢复后下拉刷新'));
  };

  const doRemove = sub => {
    setMenuOpen(false);
    Alert.alert('取消订阅？', '「' + sub.name + '」将从订阅列表移除（不影响已听进度记录）', [
      {
        text: '取消订阅', style: 'destructive',
        onPress: () => {
          persistSubs(removeSubscription(subs, sub.id));
          setEpisodes(prev => {
            const next = { ...prev }; delete next[sub.id]; return next;
          });
          closeDetail();
          showToast('已取消订阅');
        },
      },
      { text: '返回', style: 'cancel' },
    ]);
  };

  // 不用 LayoutAnimation：其 easeInEaseOut 会给进出视图加透明度动画，
  // 与页面切换叠加成半透明重影；添加区直接显隐
  const toggleAdd = () => setShowAdd(v => !v);

  if (subs === null) return <ActivityIndicator color={COLORS.accent} style={{ margin: 16 }} />;

  const detailSub = detail && detail.type === 'sub'
    ? subs.find(s => s.id === detail.id) : null;
  const latest = latestEpisodes(episodes, subs, LISTEN_V053.latestLimit);
  const generatedRows = generatedEpisodeRows(generated, progress, now && now.ep.id)
    .filter(r => !query || r.title.toLowerCase().includes(query.toLowerCase()));
  const detailItems = detail && detail.type === 'generated'
    ? generatedRows.map(r => ({ ...r.ep, _sub: { name: 'AI 生成' }, _row: r }))
    : detail
    ? filterEpisodes(
        detail.type === 'all'
          ? latestEpisodes(episodes, subs, 0).map(x => ({ ...x.ep, _sub: x.sub }))
          : (episodes[detail.id] || []).map(ep => ({ ...ep, _sub: detailSub })),
        progress, { query, filter, historyIds })
    : [];

  // 订阅封面：StableCover 首字兜底常驻底层，真实封面加载中/失败不空白
  const coverBox = (sub, size, radius) => (
    <StableCover uri={(sub && sub.coverUrl) || ''} name={sub && sub.name}
      size={size} radius={radius} />
  );

  /** 节目行：小封面 + 标题/副标题，整行播放，右侧极简图标 */
  const episodeRow = (ep, sub, queue) => {
    const isNow = now && now.ep.id === ep.id;
    const playingNow = isNow && now.playing;
    return (
      <TouchableOpacity key={ep.id} style={styles.epRow} activeOpacity={0.7}
        onPress={() => onPlayEpisode && onPlayEpisode(sub, ep, queue)}>
        {coverBox(ep.coverUrl ? { ...sub, coverUrl: ep.coverUrl } : sub,
          LISTEN_V053.epCoverSize, LISTEN_V053.epCoverRadius)}
        <View style={styles.epMeta}>
          <Text style={[styles.epTitle, isNow && styles.epTitleNow]} numberOfLines={2}>
            {ep.title}
          </Text>
          <Text style={styles.epSub} numberOfLines={1}>
            {episodeMetaText(ep, sub && sub.name, progress)}
          </Text>
        </View>
        <View style={styles.epIcon}>
          {podcastLoadingId === ep.id
            ? <ActivityIndicator size="small" color={COLORS.accent} />
            : <PlayerIcon name={playingNow ? 'pause' : 'play'} size={18}
                color={isNow ? COLORS.accent : COLORS.faint} />}
        </View>
      </TouchableOpacity>
    );
  };

  const generatedCover = (ep, size, radius) => {
    const spec = ep.coverSpec || {};
    // 规格卡作兜底常驻底层，原书封面加载中/失败不空白
    const specCard = (
      <View style={{ width: size, height: size, borderRadius: radius,
        backgroundColor: spec.bg || COLORS.accent, padding: 6,
        justifyContent: 'space-between' }}>
        <Text style={{ color: spec.fg || '#E8C87E', fontSize: 9, lineHeight: 12,
          fontWeight: '800' }}>AI 生成</Text>
        <Text style={{ color: '#fff', fontSize: Math.max(10, size * 0.22),
          lineHeight: Math.max(13, size * 0.3), fontWeight: '800' }} numberOfLines={2}>
          {spec.bookTitle || ep.bookTitle || ep.title}
        </Text>
      </View>
    );
    return <StableCover uri={ep.coverUri || ''} name={ep.title}
      size={size} radius={radius} fallback={specCard} />;
  };

  const removeGenerated = ep => {
    Alert.alert('删除节目', ep.title + '\n确定删除吗？', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: async () => {
        const next = generated.filter(x => x.id !== ep.id);
        await saveGeneratedPodcasts(next);
        setGenerated(next);
        FileSystem.deleteAsync(ep.url, { idempotent: true }).catch(() => {});
        (ep.segmentFiles || []).forEach(f =>
          FileSystem.deleteAsync(f, { idempotent: true }).catch(() => {}));
      } },
    ]);
  };

  /** AI 生成每期一行：原书封面/标题/双主播/时长/日期/进度或未听圆点 */
  const generatedRow = item => {
    const r = item._row; const ep = item;
    const isNow = now && now.ep.id === ep.id;
    const focused = detail && detail.focusId === ep.id;
    return (
      <View key={ep.id} style={[styles.epRow, focused && styles.genRowFocus]}>
        <TouchableOpacity style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}
          activeOpacity={0.7}
          onPress={() => onPlayEpisode && onPlayEpisode({ name: 'AI 生成' }, ep, generated)}>
          {generatedCover(ep, LISTEN_V053.epCoverSize, LISTEN_V053.epCoverRadius)}
          <View style={styles.epMeta}>
            <Text style={[styles.epTitle, isNow && styles.epTitleNow]} numberOfLines={2}>
              {r.title}
            </Text>
            <Text style={styles.epSub} numberOfLines={1}>
              {[r.hostsLabel, r.durationLabel, r.dateLabel].filter(Boolean).join(' · ')}
            </Text>
            {!!r.costLabel && <Text style={styles.epSub} numberOfLines={1}>{r.costLabel}</Text>}
            {r.progressRatio > 0 && !r.finished ? (
              <View style={styles.genTrack}>
                <View style={[styles.genFill, { width: (r.progressRatio * 100) + '%' }]} />
              </View>
            ) : null}
          </View>
          {r.unplayed && <View style={styles.unplayedDot} />}
          <View style={styles.epIcon}>
            {podcastLoadingId === ep.id
              ? <ActivityIndicator size="small" color={COLORS.accent} />
              : <PlayerIcon name={isNow && now.playing ? 'pause' : 'play'} size={18}
                  color={isNow ? COLORS.accent : COLORS.faint} />}
          </View>
        </TouchableOpacity>
        <View style={styles.genActions}>
          <TouchableOpacity hitSlop={6} activeOpacity={0.75}
            onPress={() => Share.share({ title: ep.title, url: ep.url, message: ep.title }).catch(() => {})}>
            <Text style={styles.genActionText}>导出</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={6} activeOpacity={0.75} onPress={() => removeGenerated(ep)}>
            <Text style={[styles.genActionText, { color: COLORS.danger }]}>删除</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const searchFilterBar = (
    <View>
      <TextInput style={styles.searchInput} placeholder="搜索节目"
        placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
        autoCapitalize="none" returnKeyType="search" />
      <View style={styles.chipRow}>
        {detail && detail.type === 'generated' ? (
          <Text style={styles.countText}>{detailItems.length} 期 · 点一期播放，进继续收听与历史</Text>
        ) : (<>
        {(detail && detail.type === 'all'
          ? [['all', '全部'], ['unfinished', '未听完'], ['history', '播放历史']]
          : [['all', '全部'], ['unplayed', '未播'], ['played', '已播']]).map(([k, label]) => (
          <TouchableOpacity key={k} activeOpacity={0.8} onPress={() => setFilter(k)}
            style={[styles.chip, filter === k && styles.chipOn]}>
            <Text style={[styles.chipText, filter === k && styles.chipTextOn]}>{label}</Text>
          </TouchableOpacity>
        ))}
        <Text style={styles.countText}>{detailItems.length} 期</Text>
        </>)}
      </View>
    </View>
  );

  const detailHeader = (
    <View>
      <View style={styles.detailHead}>
        <TouchableOpacity style={styles.backBtn} activeOpacity={0.7} onPress={closeDetail}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.backText}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={styles.detailTitle} numberOfLines={1}>
          {detail && detail.type === 'all' ? '全部节目'
            : detail && detail.type === 'generated' ? 'AI 生成'
            : (detailSub && detailSub.name) || ''}
        </Text>
        {!!detailSub && (
          <TouchableOpacity style={styles.moreBtn} activeOpacity={0.7}
            onPress={() => setMenuOpen(v => !v)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <PlayerIcon name="more" size={22} color={COLORS.ink} />
          </TouchableOpacity>
        )}
      </View>
      {menuOpen && detailSub && (
        <View style={styles.menuCard}>
          <TouchableOpacity style={styles.menuItem} activeOpacity={0.7}
            onPress={() => { setMenuOpen(false); onRefresh(); }}>
            <Text style={styles.menuText}>刷新节目</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.menuItem, styles.menuItemLast]} activeOpacity={0.7}
            onPress={() => doRemove(detailSub)}>
            <Text style={[styles.menuText, { color: COLORS.danger }]}>取消订阅</Text>
          </TouchableOpacity>
        </View>
      )}
      {searchFilterBar}
      {busyId && detailSub && busyId === detailSub.id
        ? <ActivityIndicator color={COLORS.accent} style={{ margin: 20 }} /> : null}
      {!busyId && detailItems.length === 0 ? (
        <Text style={styles.emptyHint}>
          {detail && detail.type === 'generated'
            ? '还没有 AI 生成的节目，去听书页右上角菜单「AI 生成播客」生成第一期'
            : query || filter !== 'all' ? '没有符合条件的节目' : '暂无节目，下拉刷新试试'}
        </Text>
      ) : null}
    </View>
  );

  const homeHeader = (
    <View>
      <TouchableOpacity style={styles.genCard} activeOpacity={0.85}
        onPress={() => { setQuery(''); setFilter('all'); setMenuOpen(false);
          reloadGenerated(); setDetail({ type: 'generated', focusId: '' }); }}>
        {generated.length
          ? generatedCover(generated[0], 52, 12)
          : (
            <View style={[styles.coverFallback, { width: 52, height: 52, borderRadius: 12 }]}>
              <PlayerIcon name="voice" size={24} color={COLORS.accent} />
            </View>
          )}
        <View style={{ flex: 1 }}>
          <Text style={styles.genCardTitle}>AI 生成</Text>
          <Text style={styles.epSub} numberOfLines={1}>
            {generated.length
              ? generated.length + ' 期双人对话播客 · 最新：' + generated[0].title
              : '用书生成双人对话播客，生成后会出现在这里'}
          </Text>
        </View>
        <Text style={styles.genCardChevron}>›</Text>
      </TouchableOpacity>
      <View style={styles.headerRow}>
        <Text style={styles.sectionTitle}>我的订阅</Text>
        <TouchableOpacity style={styles.addBtn} onPress={toggleAdd} activeOpacity={0.75}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.addText}>{showAdd ? '收起' : '添加'}</Text>
        </TouchableOpacity>
      </View>

      {showAdd && (
        <View style={styles.addBox}>
          <Text style={styles.hint}>像苹果播客一样自己添加 RSS 订阅地址，节目在 App 内播放、支持后台与进度记忆。</Text>
          <TextInput style={styles.input} placeholder="播客 RSS 地址，如 https://…/feed.xml"
            placeholderTextColor={COLORS.faint} value={urlDraft} autoCapitalize="none"
            onChangeText={t => { setUrlDraft(t); setDirty(true); }} />
          <TextInput style={styles.input} placeholder="名称（可选，刷新后自动用播客标题）"
            placeholderTextColor={COLORS.faint} value={nameDraft}
            onChangeText={t => { setNameDraft(t); setDirty(true); }} />
          <TouchableOpacity style={[styles.saveBtn, dirty && styles.saveBtnDirty]} onPress={doAdd}
            activeOpacity={0.85}>
            <Text style={styles.saveText}>{dirty ? '保存订阅（未保存）' : '保存订阅'}</Text>
          </TouchableOpacity>

          {remoteRecs.length > 0 && (
            <>
              <Text style={styles.addSectionTitle}>后台推荐</Text>
              {remoteRecs.map(rec => {
                const subscribed = (subs || []).some(x => x.url === rec.url);
                return (
                  <View key={rec.id} style={styles.recRow}>
                    {coverBox(rec, 44, 10)}
                    <Text style={[styles.recName, { flex: 1 }]} numberOfLines={1}>{rec.name}</Text>
                    <TouchableOpacity activeOpacity={0.8} disabled={subscribed}
                      style={[styles.recBtn, subscribed && styles.recBtnDone]}
                      onPress={() => subscribeRemote(rec)}>
                      <Text style={[styles.recBtnText, subscribed && styles.recBtnTextDone]}>
                        {subscribed ? '已订阅' : '订阅'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </>
          )}

          <Text style={styles.addSectionTitle}>OPML 批量导入</Text>
          <View style={styles.opmlBtnRow}>
            <TouchableOpacity style={styles.opmlBtn} activeOpacity={0.8} onPress={pickOpmlFile}>
              <Text style={styles.opmlBtnText}>选择 OPML 文件</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.opmlBtn} activeOpacity={0.8}
              onPress={() => setShowOpmlPaste(v => !v)}>
              <Text style={styles.opmlBtnText}>{showOpmlPaste ? '收起粘贴' : '粘贴 OPML 内容'}</Text>
            </TouchableOpacity>
          </View>
          {showOpmlPaste && (
            <>
              <TextInput style={[styles.input, styles.opmlInput]} multiline
                placeholder="粘贴 OPML 文件内容（<opml>…</opml>）"
                placeholderTextColor={COLORS.faint} value={opmlDraft} autoCapitalize="none"
                onChangeText={setOpmlDraft} />
              <TouchableOpacity style={styles.saveBtn} activeOpacity={0.85}
                onPress={() => importOpml(opmlDraft)}>
                <Text style={styles.saveText}>导入 OPML 订阅</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      )}

      {subs.length === 0 ? (
        <TouchableOpacity style={styles.emptyCard} onPress={() => setShowAdd(true)} activeOpacity={0.8}>
          <Text style={styles.emptyText}>暂无订阅，点这里粘贴 RSS 地址添加 ›</Text>
        </TouchableOpacity>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.subStrip}>
          {subs.map(sub => (
            <TouchableOpacity key={sub.id} style={styles.subCard} activeOpacity={0.85}
              onPress={() => openDetail(sub)}>
              {coverBox(sub, LISTEN_V053.subCardSize, LISTEN_V053.subCardRadius)}
              <Text style={styles.subName} numberOfLines={2}>
                {busyId === sub.id ? '加载中…' : sub.name}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {latest.length > 0 && (
        <View style={styles.headerRow}>
          <Text style={styles.sectionTitle}>最新节目</Text>
          <TouchableOpacity style={styles.addBtn} onPress={openAll} activeOpacity={0.75}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Text style={styles.addText}>查看全部 ›</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  const toastView = !!toast && (
    <View style={styles.toast} pointerEvents="none">
      <Text style={styles.toastText} numberOfLines={1}>{toast}</Text>
    </View>
  );

  // 首页/详情表头双常驻不卸载，只改显隐（display none + pointerEvents none）：
  // 进详情再返回时订阅条封面不重挂载、不闪空白；隐藏表头不参与叠加渲染
  const residentHeaders = (
    <View>
      <View style={!detail && styles.hiddenHeader}
        pointerEvents={detail ? 'auto' : 'none'}>{detailHeader}</View>
      <View style={!!detail && styles.hiddenHeader}
        pointerEvents={detail ? 'none' : 'auto'}>{homeHeader}</View>
    </View>
  );

  if (embedded) {
    // 工具箱内嵌：无独立滚动容器，内容直接平铺（详情/筛选逻辑相同）
    return (
      <View style={styles.embeddedRoot}>
        {residentHeaders}
        {detail
          ? detailItems.map(ep => detail.type === 'generated'
              ? generatedRow(ep) : episodeRow(ep, ep._sub, detailItems))
          : latest.map(({ ep, sub }) => episodeRow(ep, sub, latest.map(x => x.ep)))}
        {toastView}
      </View>
    );
  }

  const listData = detail ? detailItems : latest.map(x => ({ ...x.ep, _sub: x.sub }));
  const queue = listData;
  return (
    <View style={styles.root}>
      <FlatList
        data={listData}
        keyExtractor={ep => ep.id}
        renderItem={({ item }) => detail && detail.type === 'generated'
          ? generatedRow(item) : episodeRow(item, item._sub, queue)}
        ListHeaderComponent={residentHeaders}
        contentContainerStyle={[styles.listContent,
          { paddingBottom: bottomPadding != null ? bottomPadding : 24 }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
            tintColor={COLORS.accent} colors={[COLORS.accent]} />
        }
        showsVerticalScrollIndicator={false}
      />
      {toastView}
    </View>
  );
}

const styles = StyleSheet.create({
  // 二级页根容器必须不透明：与底层页面切换时不透出半透明叠影
  root: { flex: 1, backgroundColor: COLORS.paper },
  embeddedRoot: { position: 'relative', backgroundColor: COLORS.paper },
  hiddenHeader: { display: 'none' },
  listContent: { paddingHorizontal: LISTEN_UI.pagePadding },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: LISTEN_UI.hitMin, marginTop: 6,
  },
  sectionTitle: { fontSize: LISTEN_UI.sectionTitleSize, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  addBtn: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 4 },
  addText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '700' },
  addBox: { gap: 10, marginTop: 4, marginBottom: 6 },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  input: {
    borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, padding: 12,
    fontSize: 14, color: COLORS.ink, backgroundColor: '#FFFDF7', minHeight: LISTEN_UI.hitMin,
  },
  saveBtn: {
    backgroundColor: COLORS.accent, borderRadius: 12, minHeight: LISTEN_UI.hitMin,
    alignItems: 'center', justifyContent: 'center',
  },
  saveBtnDirty: {
    shadowColor: '#C49A4C', shadowOpacity: 0.55, shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 }, elevation: 3,
  },
  saveText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  addSectionTitle: {
    fontSize: 14, lineHeight: 20, fontWeight: '800', color: COLORS.ink, marginTop: 10,
  },
  recRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  recName: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink },
  recBtn: {
    minWidth: 64, minHeight: 36, borderRadius: 18, paddingHorizontal: 14,
    backgroundColor: COLORS.accent, alignItems: 'center', justifyContent: 'center',
  },
  recBtnDone: { backgroundColor: COLORS.accentSoft },
  recBtnText: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: '#fff' },
  recBtnTextDone: { color: COLORS.accent },
  opmlBtnRow: { flexDirection: 'row', gap: 10 },
  opmlBtn: {
    flex: 1, minHeight: LISTEN_UI.hitMin, borderRadius: 12, alignItems: 'center',
    justifyContent: 'center', backgroundColor: COLORS.card,
    borderWidth: 0.5, borderColor: COLORS.line,
  },
  opmlBtnText: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.accent },
  opmlInput: { minHeight: 96, textAlignVertical: 'top' },
  emptyCard: {
    backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16, marginTop: LISTEN_UI.titleGap,
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: COLORS.sub },
  emptyHint: { fontSize: 13, lineHeight: 19, color: COLORS.faint, textAlign: 'center', margin: 20 },

  // 订阅源圆角方形卡片
  subStrip: { paddingTop: 6, paddingBottom: 10, paddingRight: 4 },
  subCard: { width: LISTEN_V053.subCardSize, marginRight: 14 },
  coverFallback: {
    backgroundColor: COLORS.accentSoft, alignItems: 'center', justifyContent: 'center',
    borderWidth: 0.5, borderColor: COLORS.line,
  },
  coverFallbackText: { fontWeight: '800', color: COLORS.accent },
  subName: {
    fontSize: 12, lineHeight: 17, color: COLORS.ink, fontWeight: '600',
    marginTop: 8, minHeight: 34,
  },

  // 节目行（降噪：小封面 + 文字 + 极简图标）
  epRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    minHeight: 68, paddingVertical: 10,
    borderTopWidth: 0.5, borderTopColor: COLORS.line,
  },
  epMeta: { flex: 1 },
  epTitle: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  epTitleNow: { color: COLORS.accent, fontWeight: '700' },
  epSub: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 3 },
  epIcon: { width: 32, height: 44, alignItems: 'center', justifyContent: 'center' },

  // 详情页
  detailHead: {
    flexDirection: 'row', alignItems: 'center', minHeight: LISTEN_UI.hitMin, gap: 8,
  },
  backBtn: { minHeight: 36, justifyContent: 'center', paddingRight: 4 },
  backText: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '600' },
  detailTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  moreBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  menuCard: {
    alignSelf: 'flex-end', minWidth: 168, backgroundColor: COLORS.card,
    borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.14, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 4, marginBottom: 8,
  },
  menuItem: {
    minHeight: LISTEN_UI.hitMin, justifyContent: 'center', paddingHorizontal: 16,
    borderBottomWidth: 0.5, borderBottomColor: COLORS.line,
  },
  menuItemLast: { borderBottomWidth: 0 },
  menuText: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  searchInput: {
    borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, paddingHorizontal: 12,
    fontSize: 14, color: COLORS.ink, backgroundColor: '#FFFDF7',
    minHeight: 40, marginTop: 4,
  },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, marginBottom: 6 },
  chip: {
    paddingHorizontal: 14, minHeight: 32, borderRadius: 16, justifyContent: 'center',
    backgroundColor: COLORS.card, borderWidth: 0.5, borderColor: COLORS.line,
  },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  countText: { flex: 1, textAlign: 'right', fontSize: 12, color: COLORS.faint },

  // Toast：2 秒自动消失，不常驻占位
  genCard: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6,
    marginBottom: 10, backgroundColor: COLORS.accentSoft, borderRadius: 16,
    borderWidth: 0.5, borderColor: COLORS.line, padding: 12 },
  genCardTitle: { fontSize: 16, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  genCardChevron: { fontSize: 22, lineHeight: 28, color: COLORS.faint },
  genRowFocus: { backgroundColor: COLORS.accentSoft, borderRadius: 12, paddingHorizontal: 8 },
  genTrack: { height: 3, borderRadius: 2, backgroundColor: COLORS.line, marginTop: 6, overflow: 'hidden' },
  genFill: { height: 3, backgroundColor: COLORS.accent },
  unplayedDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.accent },
  genActions: { gap: 10, paddingLeft: 6 },
  genActionText: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600' },
  toast: {
    position: 'absolute', bottom: 28, alignSelf: 'center', maxWidth: '86%',
    backgroundColor: COLORS.accent, borderRadius: 20,
    paddingHorizontal: 18, paddingVertical: 10,
    shadowColor: '#3A3226', shadowOpacity: 0.2, shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 }, elevation: 4,
  },
  toastText: { color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '600' },
});
