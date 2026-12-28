import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView, Image, Linking,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  importBook, loadWishlist, saveWishlist, loadSearchHistory, saveSearchHistory,
} from '../core/store';
import {
  parseOpds, normalizeOpdsEntry, availabilityOf,
  parseRestResults, restSearchUrl, sortByPriority, buildSourceList,
  fetchOpdsSearchTemplate, searchOpdsSource, opdsSearchUrl,
  pushSearchHistory, toggleWishlist, addCustomSource,
} from '../core/sources';
import { featureOn } from '../core/remoteConfig';
import { COLORS } from '../theme';

const discoverCache = { results: [] };
/**
 * 发现页（v0.3.3 起）：无内置书源，全部为用户自己添加的书源。
 * 统一搜索只查已添加且启用的源；无书源时引导去书源中心添加。
 */
export default function DiscoverScreen({ settings, onSettingsChange, onImported, onOpenSources, remoteConfig }) {
  const mySources = buildSourceList(settings); // 已按优先级排序
  const enabledSources = mySources.filter(s => s.enabled);
  const hasSources = mySources.length > 0;
  const segments = [
    { key: 'all', label: '统一搜索' },
    ...enabledSources.map(s => ({ key: s.key, label: s.name && s.name.length > 2 ? s.name : '书源·' + (s.name || '未命名') })),
    { key: 'web', label: '网页导入' },
    { key: 'wishlist', label: '想读' },
  ];
  const [segment, setSegment] = useState('all');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(() => discoverCache.results || []); // 缓存展示，避免空白等待
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);
  const [webUrl, setWebUrl] = useState('');
  const [wishlist, setWishlist] = useState([]);
  const [history, setHistory] = useState([]);
  const [sourceErrors, setSourceErrors] = useState([]);
  // 单个 OPDS 源浏览状态：当前目录地址/标题/搜索模板（null 未检测，'' 不支持搜索）
  const [opdsCatalogUrl, setOpdsCatalogUrl] = useState('');
  const [opdsTitle, setOpdsTitle] = useState('');
  const [opdsTemplate, setOpdsTemplate] = useState(null);

  useEffect(() => {
    loadWishlist().then(setWishlist);
    loadSearchHistory().then(setHistory);
    if (enabledSources.length) loadUnified('');
  }, []); // eslint-disable-line

  // 当前分段对应的书源被删除/停用时回退到统一搜索
  useEffect(() => {
    if (!segments.some(sg => sg.key === segment)) setSegment('all');
  }, [segments.map(sg => sg.key).join(','), segment]); // eslint-disable-line

  const recordHistory = async q => {
    if (!q.trim()) return;
    const next = pushSearchHistory(history, q);
    setHistory(next);
    saveSearchHistory(next).catch(() => {});
  };

  const headersOf = custom => (custom.headerName && custom.headerValue
    ? { [custom.headerName]: custom.headerValue } : undefined);

  /** 单个手动源抓取（统一搜索与单源搜索共用），失败抛错由调用方隔离处理 */
  const fetchSource = useCallback(async (custom, q) => {
    const headers = headersOf(custom);
    if (custom.kind === 'rest') {
      const url = restSearchUrl(custom.url, q);
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return parseRestResults(await res.json(), custom.mapping, custom.id, custom.name);
    }
    if (custom.kind === 'web') {
      return [{ id: custom.id + '-web', source: custom.id, sourceName: custom.name,
        title: custom.name, author: '', year: null, languages: [], coverUrl: '',
        summary: custom.url, download: null, pageUrl: custom.url,
        downloadable: true, webImportUrl: custom.url, note: '网页正文导入' }];
    }
    // OPDS：有关键词先真实搜索，不支持搜索则浏览目录本地过滤（明确标注）
    if (q && q.trim()) {
      try {
        const entries = await searchOpdsSource(custom.url, q, headers);
        return entries.map(e => normalizeOpdsEntry(e, custom.id, custom.name));
      } catch (e) {
        if (e.code !== 'OPDS_NO_SEARCH') throw e;
        const res = await fetch(custom.url, { headers });
        if (!res.ok) throw new Error('服务返回 ' + res.status);
        const kw = q.trim().toLowerCase();
        return parseOpds(await res.text(), custom.url).entries
          .filter(en => (en.title + ' ' + en.author).toLowerCase().includes(kw))
          .map(en => ({ ...normalizeOpdsEntry(en, custom.id, custom.name),
            note: '该源不支持搜索，仅浏览目录（本地过滤）' }));
      }
    }
    const res = await fetch(custom.url, { headers });
    if (!res.ok) throw new Error('服务返回 ' + res.status);
    return parseOpds(await res.text(), custom.url).entries
      .map(e => normalizeOpdsEntry(e, custom.id, custom.name));
  }, []);

  const loadUnified = useCallback(async q => {
    if (!enabledSources.length) { setResults([]); setSourceErrors([]); return; }
    setLoading(true); setError('');
    const settled = await Promise.allSettled(
      enabledSources.map(s => fetchSource(s.raw, q)));
    const items = []; const errs = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') items.push(...r.value);
      else errs.push(enabledSources[i].name + '：' + r.reason.message);
    });
    const sorted = sortByPriority(items, settings);
    setSourceErrors(errs);
    setResults(sorted); discoverCache.results = sorted;
    if (!sorted.length) {
      setError(q.trim() ? '你的书源里没有找到相关书籍，换个关键词试试'
        : '输入书名或作者，一次搜索你添加的全部书源');
    }
    setLoading(false);
  }, [fetchSource, settings]); // eslint-disable-line

  /** 打开单个 OPDS 源的目录（支持子目录导航与源内搜索） */
  const loadOpdsCatalog = async (custom, url) => {
    const target = (url || custom.url).trim();
    setLoading(true); setError('');
    try {
      const res = await fetch(target, { headers: headersOf(custom) });
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const feed = parseOpds(await res.text(), target);
      setOpdsTitle(feed.title);
      setOpdsCatalogUrl(target);
      setOpdsTemplate(null);
      setResults(feed.entries.map(e => normalizeOpdsEntry(e, custom.id, custom.name)));
      fetchOpdsSearchTemplate(target, headersOf(custom), feed)
        .then(t => setOpdsTemplate(t || ''))
        .catch(() => setOpdsTemplate(''));
      if (!feed.entries.length) setError('这个目录下没有书籍条目');
    } catch (e) {
      setResults([]);
      setError('拉取 OPDS 目录失败：' + e.message);
    } finally { setLoading(false); }
  };

  const searchOpdsInSource = async (custom, q) => {
    if (!q.trim()) { loadOpdsCatalog(custom, opdsCatalogUrl || custom.url); return; }
    if (opdsTemplate === '') {
      Alert.alert('该源不支持搜索', '这个 OPDS 目录没有提供搜索接口，仅浏览目录。');
      return;
    }
    setLoading(true); setError('');
    try {
      const catalog = opdsCatalogUrl || custom.url;
      let template = opdsTemplate;
      if (!template) template = await fetchOpdsSearchTemplate(catalog, headersOf(custom));
      setOpdsTemplate(template || '');
      if (!template) { setError('该源不支持搜索，仅浏览目录'); return; }
      const url = opdsSearchUrl(template, q);
      const res = await fetch(url, { headers: headersOf(custom) });
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const feed = parseOpds(await res.text(), url);
      setResults(feed.entries.map(e => {
        const n = normalizeOpdsEntry(e, custom.id, custom.name);
        return n.navUrl && !n.download
          ? { ...n, downloadable: true, note: '可下载（打开单书目录解析）' } : n;
      }));
      if (!feed.entries.length) setError('没有找到相关书籍，换个关键词试试');
      recordHistory(q);
    } catch (e) {
      setResults([]);
      setError('OPDS 搜索失败：' + e.message);
    } finally { setLoading(false); }
  };

  const currentCustom = () => (settings.customSources || []).find(c => c.id === segment);

  const search = (q, seg) => {
    const target = seg || segment;
    recordHistory(q);
    if (target === 'all') { loadUnified(q); return; }
    const custom = (settings.customSources || []).find(c => c.id === target);
    if (!custom) return;
    if ((custom.kind || 'opds') === 'opds') { searchOpdsInSource(custom, q); return; }
    setLoading(true); setError('');
    fetchSource(custom, q)
      .then(items => {
        setResults(items);
        if (!items.length) setError('没有找到相关书籍，换个关键词试试');
      })
      .catch(e => { setResults([]); setError('连接「' + custom.name + '」失败：' + e.message); })
      .finally(() => setLoading(false));
  };

  const switchSegment = key => {
    setSegment(key); setError(''); setSourceErrors([]);
    if (key === 'all') { loadUnified(query); return; }
    if (key === 'web' || key === 'wishlist') { setResults([]); return; }
    const custom = (settings.customSources || []).find(c => c.id === key);
    if (!custom) { setResults([]); return; }
    if ((custom.kind || 'opds') === 'opds') loadOpdsCatalog(custom, custom.url);
    else search(query, key);
  };

  const downloadAndImport = async item => {
    if (item.webImportUrl) { setWebUrl(item.webImportUrl); setSegment('web'); return; }
    if (item.navUrl && !item.download) {
      // 先尝试把导航链接当单书目录解析下载文件；没有则作为子目录浏览
      const custom = (settings.customSources || []).find(c => c.id === item.source);
      setDownloadingId(item.id);
      try {
        const res = await fetch(item.navUrl, { headers: custom ? headersOf(custom) : undefined });
        if (res.ok) {
          const entry = parseOpds(await res.text(), item.navUrl).entries.find(e => e.download);
          if (entry) {
            await downloadAndImport({ ...item, download: entry.download, navUrl: '' });
            return;
          }
        }
      } catch (e) { /* 落到子目录浏览 */ }
      finally { setDownloadingId(null); }
      if (custom && (custom.kind || 'opds') === 'opds') {
        setSegment(custom.id);
        loadOpdsCatalog(custom, item.navUrl);
      }
      return;
    }
    if (!item.download) { Alert.alert('无法下载', '这本书没有提供可导入的下载链接'); return; }
    setDownloadingId(item.id);
    try {
      const fileName = item.title.replace(/[\\/:*?"<>|]/g, '') + '.' + item.download.ext;
      const dest = FileSystem.cacheDirectory + 'dl_' + Date.now() + '.' + item.download.ext;
      const { status } = await FileSystem.downloadAsync(item.download.url, dest);
      if (status !== 200) throw new Error('下载失败（HTTP ' + status + '）');
      const { book, duplicate } = await importBook(dest, fileName);
      Alert.alert(duplicate ? '已在书架中' : '已加入书架',
        '《' + book.title + '》共 ' + book.chapters + ' 章', [
          { text: '去书架', onPress: () => onImported && onImported() },
          { text: '继续找书', style: 'cancel' },
        ]);
    } catch (e) {
      Alert.alert('下载导入失败', e.message);
    } finally { setDownloadingId(null); }
  };

  const importWeb = async () => {
    const url = webUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的网页地址');
      return;
    }
    setLoading(true); setError('');
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('网页返回 ' + res.status);
      const dest = FileSystem.cacheDirectory + 'web_' + Date.now() + '.html';
      await FileSystem.writeAsStringAsync(dest, await res.text());
      const name = decodeURIComponent(url.split('/').filter(Boolean).pop() || '网页文章')
        .replace(/\.(html?|php|aspx?)$/i, '') + '.html';
      const { book, duplicate } = await importBook(dest, name);
      Alert.alert(duplicate ? '已在书架中' : '已加入书架',
        '《' + book.title + '》共 ' + book.chapters + ' 章', [
          { text: '去书架', onPress: () => onImported && onImported() },
          { text: '继续找书', style: 'cancel' },
        ]);
    } catch (e) {
      setError('网页导入失败：' + e.message + '。部分网站会拦截抓取，可换个地址重试。');
    } finally { setLoading(false); }
  };

  const toggleWish = async item => {
    const next = toggleWishlist(wishlist, item);
    setWishlist(next);
    saveWishlist(next).catch(() => {});
  };

  const shownResults = segment === 'wishlist' ? wishlist : results;
  const custom = currentCustom();
  const isOpdsSegment = !!custom && (custom.kind || 'opds') === 'opds';

  const renderItem = ({ item }) => {
    const wished = wishlist.some(w => w.id === item.id);
    const canDownload = item.downloadable || item.download || item.navUrl;
    return (
      <View style={styles.item}>
        {item.coverUrl ? (
          <Image source={{ uri: item.coverUrl }} style={styles.cover} resizeMode="cover" />
        ) : (
          <View style={[styles.cover, styles.coverPlaceholder]}>
            <Text style={styles.coverPlaceholderText}>{(item.title || '书').slice(0, 1)}</Text>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0, marginLeft: 14 }}>
          <Text style={styles.itemTitle} numberOfLines={2}>{item.title}</Text>
          <Text style={styles.itemMeta} numberOfLines={2}>
            {[item.author, item.year,
              item.languages?.length ? item.languages.join('/').toUpperCase() : '',
              item.summary].filter(Boolean).join(' · ')}
          </Text>
          <View style={styles.badgeRow}>
            {!!item.sourceName && <Text style={styles.sourceBadge}>{item.sourceName}</Text>}
            <Text style={[styles.availBadge,
              availabilityOf(item).kind === 'metadata' && styles.availBadgeOff]}>
              {availabilityOf(item).label}
            </Text>
          </View>
          {!!item.note && <Text style={styles.itemNote} numberOfLines={2}>{item.note}</Text>}
          <View style={styles.itemActions}>
            <TouchableOpacity onPress={() => toggleWish(item)} hitSlop={6}>
              <Text style={[styles.wishBtn, wished && styles.wishBtnOn]}>
                {wished ? '♥ 已想读' : '♡ 想读'}
              </Text>
            </TouchableOpacity>
            {!!item.pageUrl && !item.navUrl && (
              <TouchableOpacity onPress={() => Linking.openURL(item.pageUrl)} hitSlop={6}>
                <Text style={styles.pageBtn}>官方页面</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
        <TouchableOpacity
          style={[styles.dlBtn, !canDownload && styles.dlBtnOff]}
          disabled={downloadingId === item.id}
          onPress={() => downloadAndImport(item)}>
          {downloadingId === item.id
            ? <ActivityIndicator size="small" color="#fff" />
            : <Text style={styles.dlText}>
                {item.navUrl && !item.download ? '打开' : canDownload ? '下载' : '无下载'}
              </Text>}
        </TouchableOpacity>
      </View>
    );
  };

  // 后台下发区（空则不显示，不内置推荐）：书源推荐/推荐书单/热词分类
  const remoteSourceRecs = featureOn(remoteConfig, 'discoverPodcastRec')
    ? ((remoteConfig && remoteConfig.sourceRecommendations) || []) : [];
  const remoteBookRecs = featureOn(remoteConfig, 'discoverBookRec')
    ? ((remoteConfig && remoteConfig.bookRecommendations) || []) : [];
  const hotWords = featureOn(remoteConfig, 'discoverHotWords')
    ? [...((remoteConfig && remoteConfig.hotWords) || []),
       ...((remoteConfig && remoteConfig.hotCategories) || [])] : [];
  const remoteSections = (remoteSourceRecs.length || remoteBookRecs.length || hotWords.length) ? (
    <View style={styles.remoteWrap}>
      {hotWords.length > 0 && (
        <>
          <Text style={styles.remoteTitle}>热门搜索</Text>
          <View style={styles.remoteChipRow}>
            {hotWords.map(w => (
              <TouchableOpacity key={w} style={styles.historyChip}
                onPress={() => { setSegment('all'); setQuery(w); search(w); }}>
                <Text style={styles.historyText}>{w}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </>
      )}
      {remoteSourceRecs.length > 0 && (
        <>
          <Text style={styles.remoteTitle}>书源推荐</Text>
          {remoteSourceRecs.map(rec => {
            const added = (settings.customSources || []).some(c => c.url === rec.url);
            return (
              <View key={rec.id} style={styles.remoteRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.remoteName} numberOfLines={1}>{rec.name || rec.url}</Text>
                  <Text style={styles.remoteSub} numberOfLines={1}>{rec.url}</Text>
                </View>
                <TouchableOpacity disabled={added} activeOpacity={0.8}
                  style={[styles.remoteBtn, added && styles.remoteBtnDone]}
                  onPress={() => onSettingsChange &&
                    onSettingsChange(addCustomSource(settings, rec.name, rec.url,
                      rec.kind ? { kind: rec.kind } : undefined))}>
                  <Text style={[styles.remoteBtnText, added && styles.remoteBtnTextDone]}>
                    {added ? '已添加' : '添加'}
                  </Text>
                </TouchableOpacity>
              </View>
            );
          })}
        </>
      )}
      {remoteBookRecs.length > 0 && (
        <>
          <Text style={styles.remoteTitle}>推荐书单</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingRight: 4 }}>
            {remoteBookRecs.map(b => (
              <TouchableOpacity key={b.id} style={styles.bookRecCard} activeOpacity={0.85}
                onPress={() => {
                  if (b.link) Linking.openURL(b.link).catch(() => {});
                  else { setSegment('all'); setQuery(b.title); search(b.title); }
                }}>
                {b.coverUrl ? (
                  <Image source={{ uri: b.coverUrl }} style={styles.bookRecCover} />
                ) : (
                  <View style={[styles.bookRecCover, styles.bookRecFallback]}>
                    <Text style={styles.bookRecFallbackText}>{(b.title || '书')[0]}</Text>
                  </View>
                )}
                <Text style={styles.bookRecTitle} numberOfLines={2}>{b.title}</Text>
                {!!b.author && <Text style={styles.remoteSub} numberOfLines={1}>{b.author}</Text>}
              </TouchableOpacity>
            ))}
          </ScrollView>
        </>
      )}
    </View>
  ) : null;

  // 次要区块放进列表头部随列表滚动：顶部固定区只留标题/书源/搜索，
  // 小屏（375x667）下列表区不被固定区挤压。
  const listHeaderExtra = (
    <View style={{ marginHorizontal: -20, marginTop: -6, marginBottom: 4 }}>
      {segment === 'all' && (
        <>
          {history.length > 0 && (
            <View style={styles.historyRow}>
              <Text style={styles.historyLabel}>搜索历史</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ height: 38, flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ alignItems: 'center', paddingRight: 20 }}>
                {history.map(h => (
                  <TouchableOpacity key={h} style={styles.historyChip}
                    onPress={() => { setQuery(h); search(h); }}>
                    <Text style={styles.historyText}>{h}</Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity style={styles.historyChip}
                  onPress={() => { setHistory([]); saveSearchHistory([]).catch(() => {}); }}>
                  <Text style={styles.historyText}>清空</Text>
                </TouchableOpacity>
              </ScrollView>
            </View>
          )}
          <Text style={styles.hint} numberOfLines={2}>
            {enabledSources.length
              ? '并行搜索你添加的 ' + enabledSources.length + ' 个书源，结果合并显示来源与可用状态'
              : '你添加的书源目前全部停用，去书源中心启用后再搜索'}
          </Text>
          {remoteSections}
        </>
      )}
      {isOpdsSegment && (
        <Text style={styles.hint} numberOfLines={2}>
          {opdsTitle ? '当前目录：' + opdsTitle : custom.name + '（OPDS 目录）'}
          {opdsTemplate === '' ? ' · 该源不支持搜索，仅浏览目录' : ''}
        </Text>
      )}
      {!!custom && !isOpdsSegment && (
        <Text style={styles.hint} numberOfLines={2}>
          {custom.kind === 'web' ? '网页正文导入源' : 'REST API 书源，搜索结果按你配置的字段映射解析'}
        </Text>
      )}
      {segment === 'web' && (
        <Text style={styles.hint}>抓取网页正文并解析为书籍加入书架；部分网站可能拦截抓取</Text>
      )}
      {segment === 'wishlist' && (
        <Text style={styles.hint}>想读收藏保存在本地，可随时下载加入书架</Text>
      )}
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>发现</Text>
        <TouchableOpacity onPress={onOpenSources} hitSlop={8} style={styles.sourcesBtn}>
          <Text style={styles.sourcesBtnText}>书源管理</Text>
        </TouchableOpacity>
      </View>

      {!hasSources && segment !== 'web' && segment !== 'wishlist' ? (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>还没有书源</Text>
          <Text style={styles.errorText}>
            发现页使用你自己添加的书源（OPDS / REST API / 网页导入）。{'\n'}
            添加后即可在这里统一搜索、下载加入书架。
          </Text>
          <TouchableOpacity style={styles.retryBtn} onPress={onOpenSources}>
            <Text style={styles.retryText}>添加你的第一个书源</Text>
          </TouchableOpacity>
          {remoteSections}
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
            <TouchableOpacity style={styles.altBtn} onPress={() => switchSegment('web')}>
              <Text style={styles.altBtnText}>网页导入</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.altBtn} onPress={() => switchSegment('wishlist')}>
              <Text style={styles.altBtnText}>想读</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.segmentRow}
            contentContainerStyle={styles.chipRowContent}>
            {segments.map(s => (
              <TouchableOpacity key={s.key} onPress={() => switchSegment(s.key)}
                style={[styles.segment, segment === s.key && styles.segmentOn]}>
                <Text style={[styles.segmentText, segment === s.key && styles.segmentTextOn]}>{s.label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {(segment === 'all' || !!custom) && (
            <View style={styles.searchWrap}>
              <TextInput style={styles.search}
                placeholder={segment === 'all' ? '书名 / 作者（你的全部书源）'
                  : '在「' + custom.name + '」中搜索书名/作者'}
                placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
                returnKeyType="search" onSubmitEditing={() => search(query)} />
              <TouchableOpacity onPress={() => search(query)}>
                <Text style={styles.searchBtn}>搜索</Text>
              </TouchableOpacity>
            </View>
          )}

          {segment === 'web' && (
            <View style={styles.searchWrap}>
              <TextInput style={styles.search} placeholder="粘贴文章网页地址 https://…"
                placeholderTextColor={COLORS.faint} value={webUrl} onChangeText={setWebUrl}
                autoCapitalize="none" returnKeyType="go" onSubmitEditing={importWeb} />
              <TouchableOpacity onPress={importWeb}>
                <Text style={styles.searchBtn}>导入</Text>
              </TouchableOpacity>
            </View>
          )}

          {loading && !results.length ? (
            <View style={styles.skeletonWrap}>
              {[0,1,2,3,4].map(i => (
                <View key={i} style={styles.skeletonRow}>
                  <View style={styles.skeletonCover} />
                  <View style={{ flex: 1 }}>
                    <View style={[styles.skeletonLine, { width: '72%' }]} />
                    <View style={[styles.skeletonLine, { width: '45%', marginTop: 10 }]} />
                  </View>
                </View>
              ))}
              <Text style={styles.centerText}>正在从你的书源加载…</Text>
            </View>
          ) : error && segment !== 'wishlist' ? (
            <View style={styles.center}>
              <Text style={styles.errorText}>{error}</Text>
              {(segment === 'all' || !!custom) && (
                <TouchableOpacity style={styles.retryBtn} onPress={() => search(query)}>
                  <Text style={styles.retryText}>重试</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <FlatList
              style={{ flex: 1 }}
              data={shownResults}
              ListHeaderComponent={(
                <>
                  {listHeaderExtra}
                  {segment === 'all' && sourceErrors.length > 0 && (
                    <Text style={styles.sourceErrorText}>
                      部分书源暂时不可用：{sourceErrors.join('；')}
                    </Text>
                  )}
                </>
              )}
              keyExtractor={item => item.id}
              contentContainerStyle={styles.list}
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  {segment === 'wishlist' ? '还没有想读的书，在搜索结果点「♡ 想读」收藏'
                    : segment === 'all' ? '输入书名或作者，搜索你添加的书源'
                    : '暂无结果'}
                </Text>
              }
              renderItem={renderItem}
            />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 50 },
  title: { fontSize: 27, lineHeight: 38, fontWeight: '700', color: COLORS.ink, letterSpacing: 1 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22 },
  sourcesBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#FFFDF7' },
  sourcesBtnText: { fontSize: 13, lineHeight: 19, color: COLORS.accent, fontWeight: '600' },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 7 },
  sourceBadge: { fontSize: 11, lineHeight: 16, color: COLORS.accent, backgroundColor: COLORS.accentSoft,
                 borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  availBadge: { fontSize: 11, lineHeight: 16, color: '#fff', backgroundColor: COLORS.accent,
                borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  availBadgeOff: { backgroundColor: COLORS.faint },
  sourceErrorText: { fontSize: 12, lineHeight: 18, color: COLORS.gold, marginBottom: 12 },
  loadMoreBtn: { alignItems: 'center', paddingVertical: 14 },
  loadMoreText: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '600' },
  segmentRow: { marginTop: 10, height: 48, width: '100%', flexGrow: 0, flexShrink: 0 },
  chipRowContent: { paddingHorizontal: 20, paddingVertical: 3, alignItems: 'center' },
  segment: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 19, marginRight: 8, justifyContent: 'center',
             backgroundColor: '#EFE9DA' },
  segmentOn: { backgroundColor: COLORS.accent },
  segmentText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  segmentTextOn: { color: '#fff', fontWeight: '700' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 12, flexShrink: 0,
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 14 },
  search: { flex: 1, paddingVertical: 12, fontSize: 15, color: COLORS.ink },
  searchBtn: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '700', paddingLeft: 10, paddingVertical: 8 },
  chipRow: { marginTop: 8, height: 46, width: '100%', flexGrow: 0, flexShrink: 0 },
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 16, marginRight: 8, justifyContent: 'center',
          backgroundColor: '#FFFDF7', borderWidth: 0.5, borderColor: COLORS.line },
  chipText: { fontSize: 13, lineHeight: 19, color: COLORS.accent },
  historyRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 20, marginTop: 6, height: 38, flexShrink: 0 },
  historyLabel: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginRight: 8 },
  historyChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 13, marginRight: 6, justifyContent: 'center',
                 backgroundColor: '#EFE9DA' },
  historyText: { fontSize: 12, lineHeight: 17, color: COLORS.sub },
  remoteWrap: { paddingHorizontal: 22, marginTop: 14 },
  remoteTitle: { fontSize: 15, lineHeight: 21, fontWeight: '800', color: COLORS.ink, marginTop: 10, marginBottom: 8 },
  remoteChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  remoteRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8,
    borderTopWidth: 0.5, borderTopColor: COLORS.line },
  remoteName: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink },
  remoteSub: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 2 },
  remoteBtn: { minWidth: 64, minHeight: 36, borderRadius: 18, paddingHorizontal: 14,
    backgroundColor: COLORS.accent, alignItems: 'center', justifyContent: 'center' },
  remoteBtnDone: { backgroundColor: COLORS.accentSoft },
  remoteBtnText: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: '#fff' },
  remoteBtnTextDone: { color: COLORS.accent },
  bookRecCard: { width: 96, marginRight: 14 },
  bookRecCover: { width: 96, height: 128, borderRadius: 12, resizeMode: 'cover' },
  bookRecFallback: { backgroundColor: COLORS.accentSoft, alignItems: 'center', justifyContent: 'center' },
  bookRecFallbackText: { fontSize: 34, fontWeight: '800', color: COLORS.accent },
  bookRecTitle: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink, marginTop: 8 },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, paddingHorizontal: 22, marginTop: 10 },
  list: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 120 },
  item: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
          borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
          padding: 14, marginBottom: 12 },
  cover: { flexShrink: 0, width: 48, height: 68, borderRadius: 4, backgroundColor: '#EFE9DA' },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.accentSoft },
  coverPlaceholderText: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: COLORS.accent },
  itemTitle: { fontSize: 16, fontWeight: '600', color: COLORS.ink, lineHeight: 22 },
  itemMeta: { fontSize: 12, color: COLORS.sub, marginTop: 5, lineHeight: 17 },
  itemNote: { fontSize: 11, lineHeight: 16, color: COLORS.gold, marginTop: 4 },
  itemActions: { flexDirection: 'row', gap: 18, marginTop: 8 },
  wishBtn: { fontSize: 13, lineHeight: 19, color: COLORS.sub },
  wishBtnOn: { color: COLORS.danger, fontWeight: '600' },
  pageBtn: { fontSize: 13, lineHeight: 19, color: COLORS.accent },
  dlBtn: { flexShrink: 0, backgroundColor: COLORS.accent, borderRadius: 19, paddingHorizontal: 16,
           paddingVertical: 10, justifyContent: 'center', marginLeft: 12, minWidth: 64, alignItems: 'center' },
  dlBtnOff: { backgroundColor: COLORS.faint },
  dlText: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  skeletonWrap: { paddingHorizontal: 20, paddingTop: 18 },
  skeletonRow: { flexDirection: 'row', gap: 14, marginBottom: 18 },
  skeletonCover: { width: 52, height: 70, borderRadius: 8, backgroundColor: '#E7DFCC' },
  skeletonLine: { height: 15, borderRadius: 7, backgroundColor: '#E7DFCC' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  centerText: { color: COLORS.sub, marginTop: 14, fontSize: 14 },
  errorText: { color: COLORS.sub, fontSize: 14, lineHeight: 22, textAlign: 'center' },
  retryBtn: { marginTop: 18, backgroundColor: COLORS.accent, borderRadius: 20,
              paddingHorizontal: 28, paddingVertical: 11 },
  retryText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  emptyTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: COLORS.ink, marginBottom: 12 },
  altBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 18, paddingHorizontal: 18,
            paddingVertical: 10, backgroundColor: '#FFFDF7' },
  altBtnText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 60, fontSize: 14,
               paddingHorizontal: 30, lineHeight: 21 },
});
