import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView, Image, Linking, Modal,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  importBook, listBooks, loadWishlist, saveWishlist, loadSearchHistory, saveSearchHistory,
} from '../core/store';
import {
  parseOpds, normalizeOpdsEntry, availabilityOf,
  parseRestResults, restSearchUrl, sortByPriority, buildSourceList,
  fetchOpdsSearchTemplate, searchOpdsSource, opdsSearchUrl,
  pushSearchHistory, toggleWishlist, addCustomSource, recordSourceStatus,
} from '../core/sources';
import {
  mergeSearchResults, variantLabel, sourceHealthBadge, partitionSourcesByHealth,
  enqueueDownload, nextDownload, startDownload, setDownloadProgress, completeDownload,
  failDownload, cancelDownload, retryDownload, clearFinishedDownloads,
  downloadQueueSummary, DOWNLOAD_STATUS_LABEL, markInShelf, bookDetailPreview,
  searchSuggestions, removeHistoryItem, parseIsbnInput, looksLikeIsbn,
  classifyOpdsEntries, sortOpdsEntries, filterByCategory, wishlistDownloadAlerts, sameBook,
} from '../core/discover068';
import { featureOn } from '../core/remoteConfig';
import { COLORS } from '../theme';

const discoverCache = { results: [] };
/**
 * 发现页（v0.3.3 起）：无内置书源，全部为用户自己添加的书源。
 * 统一搜索只查已添加且启用的源；无书源时引导去书源中心添加。
 */
export default function DiscoverScreen({ settings, onSettingsChange, onImported, onOpenSources, remoteConfig, shelfBooks: shelfBooksProp }) {
  const mySources = buildSourceList(settings); // 已按优先级排序
  const enabledSources = mySources.filter(s => s.enabled);
  const hasSources = mySources.length > 0;
  const sourceSegments = [
    { key: 'all', label: '全部书源' },
    ...enabledSources.map(s => ({ key: s.key, label: s.name && s.name.length > 2 ? s.name : '书源·' + (s.name || '未命名') })),
  ];
  const [functionTab, setFunctionTab] = useState('find'); // find 找书 | web 网页导入 | wishlist 想读
  const [segment, setSegment] = useState('all'); // all 统一搜索 | 书源 id
  const [query, setQuery] = useState('');
  // 按书源独立的列表/加载/错误状态：切 Tab 立刻显示该源缓存或骨架屏，不残留旧源列表
  const [resultsMap, setResultsMap] = useState(() => ({ all: discoverCache.results || [] }));
  const [loadingMap, setLoadingMap] = useState({});
  const [errorMap, setErrorMap] = useState({});
  const [opdsMetaMap, setOpdsMetaMap] = useState({}); // sourceId -> {title,catalogUrl,template}
  const [webUrl, setWebUrl] = useState('');
  const [wishlist, setWishlist] = useState([]);
  const [history, setHistory] = useState([]);
  const [sourceErrors, setSourceErrors] = useState([]);
  // v0.6.8 发现七项状态
  const [shelfBooks, setShelfBooks] = useState(shelfBooksProp || []);
  const [expandedGroups, setExpandedGroups] = useState(new Set());
  const [detailItem, setDetailItem] = useState(null);
  const [downloadQueue, setDownloadQueue] = useState([]);
  const [dlQueueOpen, setDlQueueOpen] = useState(false);
  const dlRef = useRef([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [wishAlerts, setWishAlerts] = useState([]);
  const [isbnOpen, setIsbnOpen] = useState(false);
  const [isbnInput, setIsbnInput] = useState('');
  const [isbnError, setIsbnError] = useState('');
  const [isbnNote, setIsbnNote] = useState('');
  const [opdsSort, setOpdsSort] = useState('default'); // default|latest|title
  const [opdsCategory, setOpdsCategory] = useState('');
  const setDlQueue = next => { dlRef.current = next; setDownloadQueue(next); };
  const dlSummary = downloadQueueSummary(downloadQueue);
  const results = resultsMap[segment] || [];
  const loading = functionTab === 'web' ? !!loadingMap.web : !!loadingMap[segment];
  const error = functionTab === 'web' ? (errorMap.web || '') : (errorMap[segment] || '');
  const opdsMeta = opdsMetaMap[segment] || {};
  const opdsCatalogUrl = opdsMeta.catalogUrl || '';
  const opdsTitle = opdsMeta.title || '';
  const opdsTemplate = opdsMeta.template === undefined ? null : opdsMeta.template;
  const putResults = (key, items) => setResultsMap(m => ({ ...m, [key]: items }));
  const putLoading = (key, v) => setLoadingMap(m => ({ ...m, [key]: v }));
  const putError = (key, v) => setErrorMap(m => ({ ...m, [key]: v }));
  const putOpdsMeta = (key, patch) =>
    setOpdsMetaMap(m => ({ ...m, [key]: { ...(m[key] || {}), ...patch } }));

  useEffect(() => {
    loadSearchHistory().then(setHistory);
    if (!shelfBooksProp) listBooks().then(setShelfBooks).catch(() => {});
    // 7 打开发现页检查想读：先拿到想读与统一搜索结果，再比对可下载版
    (async () => {
      const wish = await loadWishlist().catch(() => []);
      setWishlist(wish);
      if (enabledSources.length) {
        const items = await loadUnified('');
        if (items) setWishAlerts(wishlistDownloadAlerts(wish, items));
      }
    })();
  }, []); // eslint-disable-line
  useEffect(() => { if (shelfBooksProp) setShelfBooks(shelfBooksProp); }, [shelfBooksProp]);
  // 书架数据到位/变化后刷新结果的「已在书架」标记
  useEffect(() => {
    setResultsMap(m => Object.fromEntries(Object.entries(m)
      .map(([k, v]) => [k, markInShelf(v, shelfBooks)])));
  }, [shelfBooks]);

  // 当前分段对应的书源被删除/停用时回退到统一搜索
  useEffect(() => {
    if (!sourceSegments.some(sg => sg.key === segment)) setSegment('all');
  }, [sourceSegments.map(sg => sg.key).join(','), segment]); // eslint-disable-line

  const recordHistory = async q => {
    if (!q.trim()) return;
    const next = pushSearchHistory(history, q);
    setHistory(next);
    saveSearchHistory(next).catch(() => {});
  };

  /** 把本次真实请求的成功/失败与延迟写回书源状态（健康徽标与失效跳过的数据源） */
  const recordHealth = results => {
    if (!onSettingsChange || !results.length) return;
    let next = settingsRef.current;
    results.forEach(r => { next = recordSourceStatus(next, r.key, r.ok, r.ms, r.msg); });
    settingsRef.current = next;
    onSettingsChange(next);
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
    if (!enabledSources.length) { putResults('all', []); setSourceErrors([]); return []; }
    putLoading('all', true); putError('all', '');
    // 2 失效源自动跳过并提示；全部失效则照常全试（不无源可搜）
    const { active, skipped, fallbackAll } = partitionSourcesByHealth(enabledSources);
    const timed = active.map(src => (async () => {
      const t0 = Date.now();
      try {
        const items = await fetchSource(src.raw, q);
        const ms = Date.now() - t0;
        return { src, ok: true, ms, items: items.map(it => ({ ...it, sourceMs: ms })) };
      } catch (e) {
        return { src, ok: false, ms: Date.now() - t0, error: e };
      }
    })());
    const settled = await Promise.all(timed);
    const items = []; const errs = []; const health = [];
    settled.forEach(r => {
      health.push({ key: r.src.key, ok: r.ok, ms: r.ms,
        msg: r.ok ? '搜索成功' : r.error.message });
      if (r.ok) items.push(...r.items);
      else errs.push(r.src.name + '：' + r.error.message);
    });
    recordHealth(health);
    if (skipped.length) {
      errs.push('已跳过失效书源：' + skipped.map(x => x.source.name).join('、') +
        '（在书源管理里检测恢复后会自动重新参与）');
    }
    if (fallbackAll) errs.push('你的书源最近检测全部失效，已照常全部尝试搜索');
    const sorted = sortByPriority(items, settingsRef.current);
    // 1 多源同书合并 + 3 已在书架标记
    let merged = markInShelf(
      mergeSearchResults(sorted, { statusMap: settingsRef.current.sourceStatus || {} }),
      shelfBooks);
    // 5 ISBN 搜索：源返回了 ISBN 字段时只留精确匹配；没返回则如实说明
    if (looksLikeIsbn(q)) {
      const target = parseIsbnInput(q).isbn13;
      const exact = merged.filter(it => (it.isbn || '').replace(/-/g, '') === target ||
        (it.variants || []).some(v => (v.isbn || '').replace(/-/g, '') === target));
      if (exact.length) { merged = exact; setIsbnNote('已按 ISBN ' + target + ' 精确匹配'); }
      else setIsbnNote('书源未返回 ISBN 字段，以下为按 ISBN 关键词搜索的结果，请核对书名作者');
    } else setIsbnNote('');
    setSourceErrors(errs);
    putResults('all', merged); discoverCache.results = merged;
    if (!merged.length) {
      putError('all', q.trim() ? '你的书源里没有找到相关书籍，换个关键词试试'
        : '输入书名或作者，一次搜索你添加的全部书源');
    }
    putLoading('all', false);
    return merged;
  }, [fetchSource, shelfBooks]); // eslint-disable-line

  const presentItems = items => markInShelf(
    mergeSearchResults(items, { statusMap: settingsRef.current.sourceStatus || {} }), shelfBooks);

  /** 打开单个 OPDS 源的目录（支持子目录导航与源内搜索） */
  const loadOpdsCatalog = async (custom, url) => {
    const target = (url || custom.url).trim();
    putLoading(custom.id, true); putError(custom.id, '');
    const t0 = Date.now();
    try {
      const res = await fetch(target, { headers: headersOf(custom) });
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      recordHealth([{ key: custom.id, ok: true, ms: Date.now() - t0, msg: '目录加载成功' }]);
      const feed = parseOpds(await res.text(), target);
      putOpdsMeta(custom.id, { title: feed.title, catalogUrl: target, template: null });
      putResults(custom.id, presentItems(feed.entries.map(e => normalizeOpdsEntry(e, custom.id, custom.name))));
      fetchOpdsSearchTemplate(target, headersOf(custom), feed)
        .then(t => putOpdsMeta(custom.id, { template: t || '' }))
        .catch(() => putOpdsMeta(custom.id, { template: '' }));
      if (!feed.entries.length) putError(custom.id, '这个目录下没有书籍条目');
    } catch (e) {
      recordHealth([{ key: custom.id, ok: false, ms: Date.now() - t0, msg: e.message }]);
      putResults(custom.id, []);
      putError(custom.id, '拉取 OPDS 目录失败：' + e.message);
    } finally { putLoading(custom.id, false); }
  };

  const searchOpdsInSource = async (custom, q) => {
    if (!q.trim()) { loadOpdsCatalog(custom, opdsCatalogUrl || custom.url); return; }
    if ((opdsMetaMap[custom.id] || {}).template === '') return; // 不支持搜索：当前目录内筛选
    putLoading(custom.id, true); putError(custom.id, '');
    try {
      const catalog = opdsCatalogUrl || custom.url;
      let template = (opdsMetaMap[custom.id] || {}).template;
      if (!template) template = await fetchOpdsSearchTemplate(catalog, headersOf(custom));
      putOpdsMeta(custom.id, { template: template || '' });
      if (!template) return; // 转为当前目录内筛选
      const url = opdsSearchUrl(template, q);
      const res = await fetch(url, { headers: headersOf(custom) });
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const feed = parseOpds(await res.text(), url);
      putResults(custom.id, presentItems(feed.entries.map(e => normalizeOpdsEntry(e, custom.id, custom.name))));
      if (!feed.entries.length) putError(custom.id, '没有找到相关书籍，换个关键词试试');
      recordHistory(q);
    } catch (e) {
      putResults(custom.id, []);
      putError(custom.id, 'OPDS 搜索失败：' + e.message);
    } finally { putLoading(custom.id, false); }
  };

  const currentCustom = () => (settings.customSources || []).find(c => c.id === segment);

  const search = (q, seg) => {
    const target = seg || segment;
    recordHistory(q);
    if (target === 'all') { loadUnified(q); return; }
    const custom = (settings.customSources || []).find(c => c.id === target);
    if (!custom) return;
    if ((custom.kind || 'opds') === 'opds') { searchOpdsInSource(custom, q); return; }
    putLoading(target, true); putError(target, '');
    const t0 = Date.now();
    fetchSource(custom, q)
      .then(items => {
        const ms = Date.now() - t0;
        recordHealth([{ key: custom.id, ok: true, ms, msg: '搜索成功' }]);
        putResults(target, presentItems(items.map(it => ({ ...it, sourceMs: ms }))));
        if (!items.length) putError(target, '没有找到相关书籍，换个关键词试试');
      })
      .catch(e => {
        recordHealth([{ key: custom.id, ok: false, ms: Date.now() - t0, msg: e.message }]);
        putResults(target, []); putError(target, '连接「' + custom.name + '」失败：' + e.message);
      })
      .finally(() => putLoading(target, false));
  };

  const switchSegment = key => {
    // 立刻切到该源自己的缓存列表（无缓存则骨架屏），后台刷新，不残留旧源
    setSegment(key);
    setOpdsSort('default'); setOpdsCategory('');
    if (key === 'all') { loadUnified(query); return; }
    const custom = (settings.customSources || []).find(c => c.id === key);
    if (!custom) return;
    if ((custom.kind || 'opds') === 'opds') loadOpdsCatalog(custom, custom.url);
    else search(query, key);
  };
  const switchFunction = tab => setFunctionTab(tab);

  /* 3 下载队列：逐本下载、进度、排队、失败重试；已在书架先确认防重复下 */
  const performDownload = async item => {
    let target = item;
    if (target.navUrl && !target.download) {
      // 仅单本 partial entry 打开解析下载
      const custom = (settings.customSources || []).find(c => c.id === target.source);
      const res = await fetch(target.navUrl, { headers: custom ? headersOf(custom) : undefined });
      if (!res.ok) throw new Error('打开书籍页失败（HTTP ' + res.status + '）');
      const entry = parseOpds(await res.text(), target.navUrl).entries.find(e => e.download);
      if (!entry) throw new Error('该书页没有可导入的下载链接');
      target = { ...target, download: entry.download, navUrl: '' };
    }
    if (!target.download) throw new Error('这本书没有提供可导入的下载链接');
    const fileName = target.title.replace(/[\\/:*?"<>|]/g, '') + '.' + target.download.ext;
    const dest = FileSystem.cacheDirectory + 'dl_' + Date.now() + '.' + target.download.ext;
    if (FileSystem.createDownloadResumable) {
      let lastPct = -1;
      const task = FileSystem.createDownloadResumable(target.download.url, dest, {},
        ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
          if (totalBytesExpectedToWrite > 0) {
            const pct = Math.floor(totalBytesWritten / totalBytesExpectedToWrite * 100);
            if (pct !== lastPct) {
              lastPct = pct;
              const entry = dlRef.current.find(x => x.status === 'downloading');
              if (entry) setDlQueue(setDownloadProgress(dlRef.current, entry.id, pct / 100));
            }
          }
        });
      const result = await task.downloadAsync();
      if (!result || result.status !== 200) {
        throw new Error('下载失败（HTTP ' + (result ? result.status : '无响应') + '）');
      }
    } else {
      const { status } = await FileSystem.downloadAsync(target.download.url, dest);
      if (status !== 200) throw new Error('下载失败（HTTP ' + status + '）');
    }
    return importBook(dest, fileName);
  };

  const runDownloadQueue = async () => {
    for (;;) {
      const next = nextDownload(dlRef.current);
      if (!next) break;
      setDlQueue(startDownload(dlRef.current, next.id));
      try {
        const { book, duplicate } = await performDownload(next.item);
        setDlQueue(completeDownload(dlRef.current, next.id));
        const freshShelf = await listBooks().catch(() => shelfBooks);
        setShelfBooks(freshShelf);
        setResultsMap(m => Object.fromEntries(Object.entries(m)
          .map(([k, v]) => [k, markInShelf(v, freshShelf)])));
        if (duplicate) {
          Alert.alert('已在书架中', '《' + book.title + '》书架里已有，未重复添加');
        }
      } catch (e) {
        setDlQueue(failDownload(dlRef.current, next.id, e.message));
      }
    }
  };

  const enqueueAndRun = item => {
    const sameInQueue = dlRef.current.some(x =>
      (x.status === 'queued' || x.status === 'downloading') && sameBook(x.item, item));
    if (sameInQueue) {
      Alert.alert('已在下载队列中', '《' + item.title + '》正在排队或下载，不重复添加');
      setDlQueueOpen(true);
      return;
    }
    const { queue, added, reason } = enqueueDownload(dlRef.current, item);
    if (!added) { Alert.alert('已在下载队列中', '《' + item.title + '》' + reason); setDlQueueOpen(true); return; }
    setDlQueue(queue);
    setDlQueueOpen(true);
    runDownloadQueue();
  };

  const downloadAndImport = item => {
    if (item.webImportUrl) { setWebUrl(item.webImportUrl); setFunctionTab('web'); return; }
    if (item.kind === 'catalog' && item.navUrl) {
      // 子目录只浏览导航，绝不探下载（Unglue.it Popular 等目录误下书修复）
      const custom = (settings.customSources || []).find(c => c.id === item.source);
      if (custom) { setFunctionTab('find'); setSegment(custom.id); loadOpdsCatalog(custom, item.navUrl); }
      return;
    }
    if (item.inShelf) {
      Alert.alert('已在书架中', '《' + item.title + '》书架里已经有了，仍要重新下载吗？', [
        { text: '仍要下载', onPress: () => enqueueAndRun(item) },
        { text: '取消', style: 'cancel' },
      ]);
      return;
    }
    if (!item.download && item.kind !== 'partial') {
      Alert.alert('无法下载', '这本书没有提供可导入的下载链接');
      return;
    }
    enqueueAndRun(item);
  };

  const importWeb = async () => {
    const url = webUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的网页地址');
      return;
    }
    putLoading('web', true); putError('web', '');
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
      putError('web', '网页导入失败：' + e.message + '。部分网站会拦截抓取，可换个地址重试。');
    } finally { putLoading('web', false); }
  };

  const toggleWish = async item => {
    const next = toggleWishlist(wishlist, item);
    setWishlist(next);
    saveWishlist(next).catch(() => {});
  };

  const custom = currentCustom();
  const isOpdsSegment = !!custom && (custom.kind || 'opds') === 'opds';
  const opdsNoSearch = isOpdsSegment && opdsTemplate === '';
  const baseResults = functionTab === 'wishlist' ? markInShelf(wishlist, shelfBooks)
    : opdsNoSearch && query.trim()
      ? results.filter(it => (it.title + ' ' + (it.author || '')).toLowerCase()
          .includes(query.trim().toLowerCase()))
      : results;
  // 6 OPDS 目录按分类过滤 / 最新上架 / 书名排序（仅单源 OPDS 目录浏览时）
  const opdsClassified = useMemo(
    () => (isOpdsSegment ? classifyOpdsEntries(results) : null), [isOpdsSegment, results]);
  const shownResults = useMemo(() => {
    if (!isOpdsSegment || functionTab !== 'find') return baseResults;
    let list = filterByCategory(baseResults, opdsCategory);
    if (opdsSort === 'latest') {
      // 有日期的书按新→旧在前，目录与无日期条目保持在后（不编造日期）
      const dated = sortOpdsEntries(list.filter(it => it.updated || it.published), 'latest');
      const rest = list.filter(it => !(it.updated || it.published));
      list = [...dated, ...rest];
    } else if (opdsSort === 'title') {
      list = sortOpdsEntries(list, 'title');
    }
    return list;
  }, [baseResults, isOpdsSegment, functionTab, opdsCategory, opdsSort]);
  const suggestions = useMemo(() => (functionTab === 'find' && query.trim()
    ? searchSuggestions(query, { history, wishlist, titles: results.map(r => r.title) })
    : []), [functionTab, query, history, wishlist, results]);
  const queueStateOf = itemId => {
    const entry = downloadQueue.find(x => x.itemId === itemId &&
      (x.status === 'queued' || x.status === 'downloading'));
    return entry ? entry.status : null;
  };

  const renderItem = ({ item }) => {
    const wished = wishlist.some(w => w.id === item.id);
    const canDownload = item.downloadable || item.download || item.kind === 'partial' || item.kind === 'catalog';
    const qState = queueStateOf(item.id);
    const expanded = expandedGroups.has(item.id);
    const variants = item.variants && item.variants.length > 1 ? item.variants : null;
    const health = sourceHealthBadge((settings.sourceStatus || {})[item.source]);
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
            {!!item.sourceName && <Text style={styles.sourceBadge}>{item.sourceName.length === 1 ? '书源·' + item.sourceName : item.sourceName}</Text>}
            <Text style={[styles.availBadge,
              availabilityOf(item).kind === 'metadata' && styles.availBadgeOff]}>
              {availabilityOf(item).label}
            </Text>
            {item.sourceCount > 1 && (
              <Text style={styles.mergeBadge}>
                {item.sourceCount} 个源{item.formats && item.formats.length
                  ? ' · ' + item.formats.map(f => f.toUpperCase()).join('/') : ''}
                {item.fastestMs != null ? ' · 最快 ' + Math.round(item.fastestMs) + 'ms' : ''}
              </Text>
            )}
            {item.inShelf && <Text style={styles.inShelfBadge}>已在书架</Text>}
            {health.kind === 'failed' && <Text style={styles.healthBadBadge}>该源最近失效</Text>}
            {health.kind === 'slow' && <Text style={styles.healthSlowBadge}>{health.label}</Text>}
          </View>
          {!!item.note && <Text style={styles.itemNote} numberOfLines={2}>{item.note}</Text>}
          <View style={styles.itemActions}>
            {item.kind !== 'catalog' && (
              <TouchableOpacity onPress={() => toggleWish(item)} hitSlop={6}>
                <Text style={[styles.wishBtn, wished && styles.wishBtnOn]}>
                  {wished ? '♥ 已想读' : '♡ 想读'}
                </Text>
              </TouchableOpacity>
            )}
            {item.kind !== 'catalog' && (
              <TouchableOpacity onPress={() => setDetailItem(item)} hitSlop={6}>
                <Text style={styles.pageBtn}>详情</Text>
              </TouchableOpacity>
            )}
            {!!variants && (
              <TouchableOpacity hitSlop={6} onPress={() => setExpandedGroups(prev => {
                const next = new Set(prev);
                if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                return next;
              })}>
                <Text style={styles.pageBtn}>{expanded ? '收起各源 ▴' : '展开各源 ▾'}</Text>
              </TouchableOpacity>
            )}
            {!!item.pageUrl && !item.navUrl && (
              <TouchableOpacity onPress={() => Linking.openURL(item.pageUrl)} hitSlop={6}>
                <Text style={styles.pageBtn}>官方页面</Text>
              </TouchableOpacity>
            )}
          </View>
          {/* 1 展开各源：格式/大小/延迟，选最快的下 */}
          {expanded && variants && (
            <View style={styles.variantWrap}>
              {variants.map((v, i) => (
                <View key={v.id + '-' + i} style={styles.variantRow}>
                  <Text style={styles.variantText} numberOfLines={1}>
                    {i === 0 && (v.download || v.kind === 'partial') ? '最快 · ' : ''}
                    {variantLabel(v, settings.sourceStatus || {})}
                  </Text>
                  {(v.download || v.kind === 'partial') && (
                    <TouchableOpacity hitSlop={6}
                      onPress={() => downloadAndImport({ ...v, inShelf: item.inShelf })}>
                      <Text style={styles.variantDl}>下载此源</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </View>
          )}
        </View>
        <TouchableOpacity
          style={[styles.dlBtn, (!canDownload || item.inShelf) && styles.dlBtnOff]}
          disabled={!!qState}
          onPress={() => downloadAndImport(item)}>
          {qState
            ? <Text style={styles.dlText}>{qState === 'downloading' ? '下载中' : '排队中'}</Text>
            : <Text style={styles.dlText}>
                {item.kind === 'catalog' ? '打开目录'
                  : item.inShelf ? '已在书架'
                  : canDownload ? '下载' : '无下载'}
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
                onPress={() => { setFunctionTab('find'); setSegment('all'); setQuery(w); search(w, 'all'); }}>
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
                  else { setFunctionTab('find'); setSegment('all'); setQuery(b.title); search(b.title, 'all'); }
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
      {/* 7 想读出现可下载版提醒（打开发现页检查，无推送） */}
      {wishAlerts.map(({ wish, found }) => (
        <View key={wish.id} style={styles.wishAlert}>
          <Text style={styles.wishAlertText} numberOfLines={2}>
            想读的《{wish.title}》在你的书源里有可下载版了
            {found.sourceName ? '（' + found.sourceName + '）' : ''}
          </Text>
          <TouchableOpacity hitSlop={6} onPress={() => {
            setWishAlerts(wishAlerts.filter(a => a.wish.id !== wish.id));
            downloadAndImport(found);
          }}>
            <Text style={styles.wishAlertBtn}>下载</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={6}
            onPress={() => setWishAlerts(wishAlerts.filter(a => a.wish.id !== wish.id))}>
            <Text style={styles.wishAlertDismiss}>知道了</Text>
          </TouchableOpacity>
        </View>
      ))}
      {!!isbnNote && functionTab === 'find' && segment === 'all' && (
        <Text style={styles.hint} numberOfLines={2}>{isbnNote}</Text>
      )}
      {/* 2 书源健康/延迟徽标 */}
      {functionTab === 'find' && enabledSources.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          style={{ height: 34, flexGrow: 0, flexShrink: 0, marginTop: 8 }}
          contentContainerStyle={{ paddingHorizontal: 20, alignItems: 'center' }}>
          {enabledSources.map(src => {
            const badge = sourceHealthBadge(src.status);
            return (
              <Text key={src.key} style={[styles.healthBadge,
                badge.kind === 'failed' && styles.healthBadgeBad,
                badge.kind === 'slow' && styles.healthBadgeSlow,
                badge.kind === 'untested' && styles.healthBadgeUntested]}>
                {src.name} · {badge.label}
              </Text>
            );
          })}
        </ScrollView>
      )}
      {functionTab === 'find' && segment === 'all' && (
        <>
          {history.length > 0 && (
            <View style={styles.historyRow}>
              <Text style={styles.historyLabel}>搜索历史</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ height: 38, flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ alignItems: 'center', paddingRight: 20 }}>
                {history.map(h => (
                  <View key={h} style={[styles.historyChip, styles.historyChipRow]}>
                    <TouchableOpacity onPress={() => { setQuery(h); search(h, 'all'); }}>
                      <Text style={styles.historyText}>{h}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity hitSlop={8} onPress={() => {
                      const next = removeHistoryItem(history, h);
                      setHistory(next); saveSearchHistory(next).catch(() => {});
                    }}>
                      <Text style={styles.historyDelete}>✕</Text>
                    </TouchableOpacity>
                  </View>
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
      {functionTab === 'find' && isOpdsSegment && (
        <>
          <Text style={styles.hint} numberOfLines={2}>
            {opdsTitle ? '当前目录：' + opdsTitle : custom.name + '（OPDS 目录）'}
            {opdsTemplate === '' ? ' · 该源不支持搜索，可在当前目录内筛选' : ''}
          </Text>
          {/* 6 OPDS 按分类 / 最新上架浏览 */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            style={{ height: 42, flexGrow: 0, flexShrink: 0, marginTop: 6 }}
            contentContainerStyle={{ paddingHorizontal: 20, alignItems: 'center' }}>
            {[['default', '目录顺序'], ['latest', '最新上架'], ['title', '书名']].map(([k, label]) => (
              <TouchableOpacity key={k} style={[styles.historyChip, opdsSort === k && styles.chipOn]}
                onPress={() => {
                  if (k === 'latest' && opdsClassified && !opdsClassified.hasDates) {
                    Alert.alert('该源未提供上架日期',
                      '这个目录的条目没有更新时间，无法按最新上架排序，已保持目录顺序');
                    return;
                  }
                  setOpdsSort(k);
                }}>
                <Text style={[styles.historyText, opdsSort === k && styles.chipTextOn]}>{label}</Text>
              </TouchableOpacity>
            ))}
            {!!opdsClassified && opdsClassified.catalogs.length > 0 && (
              <Text style={styles.opdsCatHint}>含 {opdsClassified.catalogs.length} 个子目录（分类入口）</Text>
            )}
            {!!opdsClassified && opdsClassified.categories.map(c => (
              <TouchableOpacity key={c.name}
                style={[styles.historyChip, opdsCategory === c.name && styles.chipOn]}
                onPress={() => setOpdsCategory(opdsCategory === c.name ? '' : c.name)}>
                <Text style={[styles.historyText, opdsCategory === c.name && styles.chipTextOn]}>
                  {c.name} {c.count}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </>
      )}
      {functionTab === 'find' && !!custom && !isOpdsSegment && (
        <Text style={styles.hint} numberOfLines={2}>
          {custom.kind === 'web' ? '网页正文导入源' : 'REST API 书源，搜索结果按你配置的字段映射解析'}
        </Text>
      )}
      {functionTab === 'web' && (
        <Text style={styles.hint}>抓取网页正文并解析为书籍加入书架；部分网站可能拦截抓取</Text>
      )}
      {functionTab === 'wishlist' && (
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

      {!hasSources && functionTab === 'find' ? (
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
            <TouchableOpacity style={styles.altBtn} onPress={() => switchFunction('web')}>
              <Text style={styles.altBtnText}>网页导入</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.altBtn} onPress={() => switchFunction('wishlist')}>
              <Text style={styles.altBtnText}>想读</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <>
          {/* 顶栏两层：功能 Tab 与书源筛选条分开 */}
          <View style={styles.functionRow}>
            {[['find', '找书'], ['web', '网页导入'], ['wishlist', '想读']].map(([k, label]) => (
              <TouchableOpacity key={k} onPress={() => switchFunction(k)}
                style={[styles.functionTab, functionTab === k && styles.functionTabOn]}>
                <Text style={[styles.functionText, functionTab === k && styles.functionTextOn]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {functionTab === 'find' && hasSources && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.segmentRow}
              contentContainerStyle={styles.chipRowContent}>
              {sourceSegments.map(s => (
                <TouchableOpacity key={s.key} onPress={() => switchSegment(s.key)}
                  style={[styles.segment, segment === s.key && styles.segmentOn]}>
                  <Text style={[styles.segmentText, segment === s.key && styles.segmentTextOn]}>{s.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          {functionTab === 'find' && (segment === 'all' || !!custom) && (
            <View style={styles.searchWrap}>
              <TextInput style={styles.search}
                placeholder={opdsNoSearch ? '当前目录内筛选书名/作者'
                  : segment === 'all' ? '书名 / 作者（你的全部书源）'
                  : '在「' + custom.name + '」中搜索书名/作者'}
                placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
                returnKeyType="search"
                onSubmitEditing={() => { if (!opdsNoSearch) search(query); }} />
              {!opdsNoSearch && (
                <TouchableOpacity onPress={() => search(query)}>
                  <Text style={styles.searchBtn}>搜索</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* 5 搜索联想（来自你的历史/想读/当前结果） */}
          {functionTab === 'find' && suggestions.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              style={{ height: 40, flexGrow: 0, flexShrink: 0, marginTop: 8 }}
              contentContainerStyle={{ paddingHorizontal: 20, alignItems: 'center' }}>
              <Text style={styles.historyLabel}>联想</Text>
              {suggestions.map(t => (
                <TouchableOpacity key={t} style={styles.historyChip}
                  onPress={() => { setQuery(t); if (!opdsNoSearch) search(t); }}>
                  <Text style={styles.historyText}>{t}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
          {/* 5 ISBN 找书：手动输入+校验位；扫码未接入如实标注 */}
          {functionTab === 'find' && segment === 'all' && (
            <View style={styles.isbnWrap}>
              <TouchableOpacity hitSlop={6} onPress={() => { setIsbnOpen(!isbnOpen); setIsbnError(''); }}>
                <Text style={styles.isbnToggle}>{isbnOpen ? '收起 ISBN 找书 ▴' : '用 ISBN 找书 ▾'}</Text>
              </TouchableOpacity>
              {isbnOpen && (
                <>
                  <View style={styles.isbnRow}>
                    <TextInput style={styles.isbnInput} placeholder="输入 ISBN（10 或 13 位，可带连字符）"
                      placeholderTextColor={COLORS.faint} value={isbnInput}
                      onChangeText={t => { setIsbnInput(t); setIsbnError(''); }}
                      autoCapitalize="characters" returnKeyType="search"
                      onSubmitEditing={() => {
                        const r = parseIsbnInput(isbnInput);
                        if (!r.ok) { setIsbnError(r.error); return; }
                        setQuery(r.isbn13); search(r.isbn13, 'all');
                      }} />
                    <TouchableOpacity hitSlop={6} onPress={() => {
                      const r = parseIsbnInput(isbnInput);
                      if (!r.ok) { setIsbnError(r.error); return; }
                      setQuery(r.isbn13); search(r.isbn13, 'all');
                    }}>
                      <Text style={styles.searchBtn}>校验并搜索</Text>
                    </TouchableOpacity>
                  </View>
                  {!!isbnError && <Text style={styles.isbnError}>{isbnError}</Text>}
                  <Text style={styles.isbnHint}>
                    扫码找书暂未接入（需要相机组件），请手动输入书背面条形码下方的 ISBN，输入后会先校验校验位再搜索你的书源。
                  </Text>
                </>
              )}
            </View>
          )}

          {functionTab === 'web' && (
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
          ) : error && functionTab !== 'wishlist' ? (
            <View style={styles.center}>
              <Text style={styles.errorText}>{error}</Text>
              {functionTab === 'find' && (segment === 'all' || !!custom) && (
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
                  {functionTab === 'find' && segment === 'all' && sourceErrors.length > 0 && (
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
                  {functionTab === 'wishlist' ? '还没有想读的书，在搜索结果点「♡ 想读」收藏'
                    : segment === 'all' ? '输入书名或作者，搜索你添加的书源'
                    : '暂无结果'}
                </Text>
              }
              renderItem={renderItem}
            />
          )}
        </>
      )}

      {/* 3 下载队列浮条 */}
      {downloadQueue.length > 0 && !dlQueueOpen && (
        <TouchableOpacity style={styles.queueBar} activeOpacity={0.9}
          onPress={() => setDlQueueOpen(true)}>
          {dlSummary.active > 0 && <ActivityIndicator size="small" color="#fff" />}
          <Text style={styles.queueBarText}>
            {dlSummary.active > 0
              ? '下载队列：进行中 ' + dlSummary.active + ' 本，点开看进度'
              : '下载完成：成功 ' + dlSummary.done +
                (dlSummary.failed ? ' · 失败 ' + dlSummary.failed + '（可重试）' : '')}
          </Text>
        </TouchableOpacity>
      )}

      {/* 3 下载队列面板 */}
      <Modal visible={dlQueueOpen} transparent animationType="slide"
        onRequestClose={() => setDlQueueOpen(false)}>
        <View style={styles.modalMask}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>下载队列</Text>
            <Text style={styles.sheetSub}>
              排队 {dlSummary.queued} · 下载中 {dlSummary.downloading} · 已加入书架 {dlSummary.done}
              {dlSummary.failed ? ' · 失败 ' + dlSummary.failed : ''}
            </Text>
            <ScrollView style={{ maxHeight: 360 }}>
              {downloadQueue.map(entry => (
                <View key={entry.id} style={styles.queueItem}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.queueName} numberOfLines={1}>《{entry.title}》</Text>
                    <Text style={[styles.queueMeta, entry.status === 'failed' && styles.queueError]}
                      numberOfLines={2}>
                      {DOWNLOAD_STATUS_LABEL[entry.status]}
                      {entry.sourceName ? ' · ' + entry.sourceName : ''}
                      {entry.status === 'downloading' && entry.progress != null
                        ? ' · ' + Math.round(entry.progress * 100) + '%' : ''}
                      {entry.error ? ' · ' + entry.error : ''}
                    </Text>
                    {entry.status === 'downloading' && entry.progress != null && (
                      <View style={styles.queueTrack}>
                        <View style={[styles.queueFill,
                          { width: Math.round(entry.progress * 100) + '%' }]} />
                      </View>
                    )}
                  </View>
                  {entry.status === 'queued' && (
                    <TouchableOpacity hitSlop={8}
                      onPress={() => setDlQueue(cancelDownload(dlRef.current, entry.id))}>
                      <Text style={styles.queueActionDanger}>取消</Text>
                    </TouchableOpacity>
                  )}
                  {entry.status === 'failed' && (
                    <TouchableOpacity hitSlop={8} onPress={() => {
                      setDlQueue(retryDownload(dlRef.current, entry.id));
                      runDownloadQueue();
                    }}>
                      <Text style={styles.queueAction}>重试</Text>
                    </TouchableOpacity>
                  )}
                  {entry.status === 'done' && (
                    <TouchableOpacity hitSlop={8} onPress={() => onImported && onImported()}>
                      <Text style={styles.queueAction}>去书架</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </ScrollView>
            <View style={styles.sheetActions}>
              {(dlSummary.done > 0 || dlSummary.failed > 0 || dlSummary.cancelled > 0) && (
                <TouchableOpacity onPress={() => setDlQueue(clearFinishedDownloads(dlRef.current))}>
                  <Text style={styles.sheetBtnSub}>清理已结束</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={() => setDlQueueOpen(false)}>
                <Text style={styles.sheetBtn}>{dlSummary.active > 0 ? '后台继续' : '关闭'}</Text>
              </TouchableOpacity>
            </View>
            {dlSummary.active > 0 && (
              <Text style={styles.sheetHint}>正在下载的一本无法中断，排队中的可取消</Text>
            )}
          </View>
        </View>
      </Modal>

      {/* 4 书籍详情预览 */}
      <Modal visible={!!detailItem} transparent animationType="slide"
        onRequestClose={() => setDetailItem(null)}>
        <View style={styles.modalMask}>
          <View style={styles.sheet}>
            {detailItem && (() => {
              const preview = bookDetailPreview(detailItem);
              return (
                <>
                  <Text style={styles.sheetTitle} numberOfLines={2}>{preview.title}</Text>
                  <Text style={styles.sheetSub}>
                    {preview.author}
                    {preview.year ? ' · ' + preview.year : ''}
                    {preview.isbn ? ' · ISBN ' + preview.isbn : ''}
                    {detailItem.inShelf ? ' · 已在书架' : ''}
                  </Text>
                  <ScrollView style={{ maxHeight: 420 }}>
                    <Text style={styles.detailSection}>简介</Text>
                    <Text style={styles.detailBody}>{preview.summary || preview.summaryLabel}</Text>
                    <Text style={styles.detailSection}>目录</Text>
                    {preview.toc.length
                      ? preview.toc.slice(0, 50).map((t, i) => (
                          <Text key={i} style={styles.detailToc} numberOfLines={1}>{t}</Text>))
                      : <Text style={styles.detailBody}>{preview.tocLabel}</Text>}
                    <Text style={styles.detailSection}>可下载版本</Text>
                    {preview.formats.map((f, i) => (
                      <Text key={i} style={styles.detailToc}>
                        {f.sourceName} · {f.ext ? f.ext.toUpperCase() : '无格式'} · {f.sizeLabel}
                        {f.downloadable ? '' : ' · 无下载'}
                      </Text>
                    ))}
                  </ScrollView>
                  <View style={styles.sheetActions}>
                    <TouchableOpacity onPress={() => setDetailItem(null)}>
                      <Text style={styles.sheetBtnSub}>关闭</Text>
                    </TouchableOpacity>
                    {(detailItem.download || detailItem.kind === 'partial') && (
                      <TouchableOpacity onPress={() => {
                        const it = detailItem; setDetailItem(null); downloadAndImport(it);
                      }}>
                        <Text style={styles.sheetBtn}>
                          {detailItem.inShelf ? '已在书架，仍下载' : '下载加入书架'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </>
              );
            })()}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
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
  functionRow: { flexDirection: 'row', marginHorizontal: 20, marginTop: 14,
                 backgroundColor: '#EFE9DA', borderRadius: 12, padding: 3 },
  functionTab: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 10 },
  functionTabOn: { backgroundColor: COLORS.accent },
  functionText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  functionTextOn: { color: '#fff', fontWeight: '700' },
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
  mergeBadge: { fontSize: 11, lineHeight: 16, color: COLORS.gold, backgroundColor: '#F5ECD8',
                borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  inShelfBadge: { fontSize: 11, lineHeight: 16, color: '#fff', backgroundColor: COLORS.gold,
                  borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  healthBadBadge: { fontSize: 11, lineHeight: 16, color: '#fff', backgroundColor: COLORS.danger,
                    borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  healthSlowBadge: { fontSize: 11, lineHeight: 16, color: COLORS.gold, backgroundColor: '#F5ECD8',
                     borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  variantWrap: { marginTop: 10, borderTopWidth: 0.5, borderTopColor: COLORS.line, paddingTop: 6 },
  variantRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                paddingVertical: 5 },
  variantText: { flex: 1, fontSize: 12, lineHeight: 17, color: COLORS.sub },
  variantDl: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '700', marginLeft: 12 },
  historyChipRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  historyDelete: { fontSize: 11, lineHeight: 15, color: COLORS.faint, paddingHorizontal: 2 },
  chipOn: { backgroundColor: COLORS.accent },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  opdsCatHint: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginRight: 8 },
  healthBadge: { fontSize: 11, lineHeight: 16, color: COLORS.accent, backgroundColor: COLORS.accentSoft,
                 borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, marginRight: 6,
                 overflow: 'hidden' },
  healthBadgeBad: { color: '#fff', backgroundColor: COLORS.danger },
  healthBadgeSlow: { color: COLORS.gold, backgroundColor: '#F5ECD8' },
  healthBadgeUntested: { color: COLORS.sub, backgroundColor: '#EFE9DA' },
  wishAlert: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: COLORS.accentSoft,
               borderRadius: 12, marginHorizontal: 20, marginTop: 10,
               paddingHorizontal: 14, paddingVertical: 11 },
  wishAlertText: { flex: 1, fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  wishAlertBtn: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '800' },
  wishAlertDismiss: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  isbnWrap: { marginHorizontal: 20, marginTop: 10 },
  isbnToggle: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600' },
  isbnRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#EFE9DA',
             borderRadius: 12, paddingHorizontal: 14, marginTop: 8 },
  isbnInput: { flex: 1, paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  isbnError: { fontSize: 12, lineHeight: 17, color: COLORS.danger, marginTop: 6 },
  isbnHint: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 6 },
  queueBar: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: COLORS.accent,
              marginHorizontal: 16, marginBottom: 14, borderRadius: 14,
              paddingHorizontal: 16, paddingVertical: 13 },
  queueBarText: { flex: 1, color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '600' },
  modalMask: { flex: 1, backgroundColor: 'rgba(38,34,28,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#FFFDF7', borderTopLeftRadius: 20, borderTopRightRadius: 20,
           paddingHorizontal: 22, paddingTop: 20, paddingBottom: SCREEN_GEO.sheetBottomPad },
  sheetTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink },
  sheetSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4, marginBottom: 10 },
  sheetHint: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 10 },
  sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 26, marginTop: 18 },
  sheetBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '700' },
  sheetBtnSub: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
  queueItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
               borderTopWidth: 0.5, borderTopColor: COLORS.line },
  queueName: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  queueMeta: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  queueError: { color: COLORS.danger },
  queueTrack: { height: 4, borderRadius: 2, backgroundColor: '#EFE9DA', marginTop: 7 },
  queueFill: { height: 4, borderRadius: 2, backgroundColor: COLORS.accent },
  queueAction: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '700', marginLeft: 12 },
  queueActionDanger: { fontSize: 13, lineHeight: 18, color: COLORS.danger, fontWeight: '600', marginLeft: 12 },
  detailSection: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.accent,
                   marginTop: 14, marginBottom: 6 },
  detailBody: { fontSize: 13, lineHeight: 20, color: COLORS.ink },
  detailToc: { fontSize: 13, lineHeight: 20, color: COLORS.sub, paddingVertical: 2 },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 60, fontSize: 14,
               paddingHorizontal: 30, lineHeight: 21 },
});
