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
  DISCOVER_CATEGORIES, PRESET_OPDS, gutendexUrl, parseOpds, openLibraryUrl,
  normalizeOpenLibraryDoc, normalizeGutenbergItem, normalizeOpdsEntry,
  pickIaDownload, iaMetadataUrl, pushSearchHistory, toggleWishlist,
  wikisourceSearchUrl, WIKISOURCE_DEFAULT_QUERY, normalizeWikisourceHit,
  wikisourceSubpagesUrl, wikisourceExtractUrl, buildWikisourceBook,
  archiveSearchUrl, normalizeArchiveDoc,
  SOURCE_LABELS, availabilityOf, googleBooksUrl, normalizeGoogleBook,
  gutenbergOpdsSearchUrl, normalizeGutenbergOpdsEntry,
  parseRestResults, restSearchUrl, sortByPriority,
  fetchOpdsSearchTemplate, searchOpdsSource, opdsSearchUrl,
} from '../core/sources';

const SOURCE_HINTS = {
  gutenberg: 'Project Gutenberg 公版书库（中英文），下载后自动加入书架',
  wikisource: '中文维基文库：公版古籍与经典原文，分回/分章整本下载',
  openlibrary: 'Open Library 全球书目；仅 Internet Archive 公版全文可下载，其余提供官方页面入口',
  archive: 'Internet Archive 全文直搜；下载时校验授权，公版可下载、受限借阅不下载',
  googlebooks: 'Google Books 以书目信息为主，仅公版且提供下载链接时可下载（无 key 有配额）',
  all: '并行搜索全部已启用书源，结果合并显示来源与可用状态',
};
import { COLORS } from '../theme';

export default function DiscoverScreen({ settings, onSettingsChange, onImported, onOpenSources }) {
  const enabled = settings.sourcesEnabled || {};
  const segments = [
    { key: 'all', label: '统一搜索' },
    ...(enabled.gutenberg !== false ? [{ key: 'gutenberg', label: '公版书库' }] : []),
    ...(enabled.wikisource !== false ? [{ key: 'wikisource', label: '维基文库' }] : []),
    ...(enabled.openlibrary !== false ? [{ key: 'openlibrary', label: 'Open Library' }] : []),
    ...(enabled.archive !== false ? [{ key: 'archive', label: '档案馆' }] : []),
    ...(enabled.googlebooks !== false ? [{ key: 'googlebooks', label: 'Google Books' }] : []),
    ...(enabled.opds !== false ? [{ key: 'opds', label: 'OPDS' }] : []),
    { key: 'web', label: '网页导入' },
    { key: 'wishlist', label: '想读' },
  ];
  const [segment, setSegment] = useState('all');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);
  const [opdsInput, setOpdsInput] = useState(settings.opdsUrl || '');
  const [opdsTitle, setOpdsTitle] = useState('');
  const [opdsQuery, setOpdsQuery] = useState('');
  // null=尚未检测, ''=该源不支持搜索, 字符串=搜索模板
  const [opdsTemplate, setOpdsTemplate] = useState(null);
  const [opdsCatalogUrl, setOpdsCatalogUrl] = useState('');
  const [webUrl, setWebUrl] = useState('');
  const [wishlist, setWishlist] = useState([]);
  const [history, setHistory] = useState([]);
  const [sourceErrors, setSourceErrors] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  useEffect(() => {
    loadWishlist().then(setWishlist);
    loadSearchHistory().then(setHistory);
  }, []);

  const recordHistory = async q => {
    if (!q.trim()) return;
    const next = pushSearchHistory(history, q);
    setHistory(next);
    saveSearchHistory(next).catch(() => {});
  };

  /** 单源抓取（统一搜索与单源搜索共用），失败抛错由调用方隔离处理 */
  const fetchSource = useCallback(async (key, q, pageNum) => {
    const pg = pageNum || 1;
    if (key === 'gutenberg') {
      const res = await fetch(gutendexUrl(q, q ? 'zh,en' : 'zh', pg));
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return ((await res.json()).results || []).map(normalizeGutenbergItem);
    }
    if (key === 'gutenbergOpds') {
      if (!q.trim() || pg > 1) return [];
      const url = gutenbergOpdsSearchUrl(q);
      const res = await fetch(url);
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return parseOpds(await res.text(), url).entries.map(normalizeGutenbergOpdsEntry);
    }
    if (key === 'wikisource') {
      const res = await fetch(wikisourceSearchUrl(q.trim() || WIKISOURCE_DEFAULT_QUERY, 30, (pg - 1) * 30));
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      const hits = (await res.json())?.query?.search || [];
      const seen = new Set(); const items = [];
      for (const h of hits) {
        const main = h.title.split('/')[0];
        if (seen.has(main)) continue;
        seen.add(main);
        items.push(normalizeWikisourceHit({ ...h, title: main }));
      }
      return items;
    }
    if (key === 'openlibrary') {
      if (!q.trim()) return [];
      const res = await fetch(openLibraryUrl(q, 20, (pg - 1) * 20));
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return ((await res.json()).docs || []).map(normalizeOpenLibraryDoc);
    }
    if (key === 'archive') {
      if (!q.trim()) return [];
      const res = await fetch(archiveSearchUrl(q, 20, pg));
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return ((await res.json())?.response?.docs || []).map(normalizeArchiveDoc);
    }
    if (key === 'googlebooks') {
      if (!q.trim()) return [];
      const res = await fetch(googleBooksUrl(q, (pg - 1) * 20));
      if (res.status === 429) throw new Error('无 key 配额已用完（429），稍后再试');
      if (!res.ok) throw new Error('服务返回 ' + res.status);
      return ((await res.json()).items || []).map(normalizeGoogleBook);
    }
    const custom = (settings.customSources || []).find(c => c.id === key);
    if (custom) {
      if (pg > 1) return [];
      const headers = custom.headerName && custom.headerValue
        ? { [custom.headerName]: custom.headerValue } : undefined;
      if (custom.kind === 'rest') {
        const url = restSearchUrl(custom.url, q);
        const res = await fetch(url, { headers });
        if (!res.ok) throw new Error('服务返回 ' + res.status);
        return parseRestResults(await res.json(), custom.mapping, key, custom.name);
      }
      if (custom.kind === 'web') {
        // 网页导入地址：作为一条可导入条目，点击走网页正文解析
        return [{ id: key + '-web', source: key, sourceName: custom.name,
          title: custom.name, author: '', year: null, languages: [], coverUrl: '',
          summary: custom.url, download: null, iaIds: [], pageUrl: custom.url,
          downloadable: true, webImportUrl: custom.url, note: '网页正文导入' }];
      }
      let entries;
      if (q && q.trim()) {
        try {
          entries = await searchOpdsSource(custom.url, q, headers);
        } catch (e) {
          if (e.code !== 'OPDS_NO_SEARCH') throw e;
          // 该源不支持搜索：浏览目录并按书名/作者本地过滤（明确标注）
          const res = await fetch(custom.url, { headers });
          if (!res.ok) throw new Error('服务返回 ' + res.status);
          const kw = q.trim().toLowerCase();
          entries = parseOpds(await res.text(), custom.url).entries
            .filter(e => (e.title + ' ' + e.author).toLowerCase().includes(kw));
          return entries.map(e => ({
            ...normalizeOpdsEntry(e), id: key + '-' + e.id, source: key, sourceName: custom.name,
            note: '该源不支持搜索，仅浏览目录（本地过滤）',
          }));
        }
      } else {
        const res = await fetch(custom.url, { headers });
        if (!res.ok) throw new Error('服务返回 ' + res.status);
        entries = parseOpds(await res.text(), custom.url).entries;
      }
      return entries.map(e => ({
        ...normalizeOpdsEntry(e), id: key + '-' + e.id, source: key, sourceName: custom.name,
      }));
    }
    return [];
  }, [settings.customSources]);

  const unifiedKeys = useCallback(() => {
    const keys = ['gutenberg', 'gutenbergOpds', 'wikisource', 'openlibrary', 'archive', 'googlebooks']
      .filter(k => enabled[k] !== false);
    (settings.customSources || []).forEach(c => { if (enabled[c.id] !== false) keys.push(c.id); });
    return keys;
  }, [settings.customSources, settings.sourcesEnabled]);

  const loadUnified = useCallback(async (q, pageNum, append) => {
    setLoading(true); setError('');
    const keys = unifiedKeys();
    const settled = await Promise.allSettled(keys.map(k => fetchSource(k, q, pageNum)));
    const items = []; const errs = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') items.push(...r.value);
      else errs.push((SOURCE_LABELS[keys[i]] || keys[i]) + '：' + r.reason.message);
    });
    const sorted = sortByPriority(items, settings);
    setSourceErrors(errs);
    setResults(prev => append ? [...prev, ...sorted] : sorted);
    setHasMore(sorted.length >= 10);
    setPage(pageNum);
    if (!sorted.length && !append) {
      setError(q.trim() ? '所有书源都没有找到相关书籍，换个关键词试试'
        : '输入书名、作者或 ISBN，一次搜索全部书源');
    }
    setLoading(false);
  }, [fetchSource, unifiedKeys]);

  const loadGutenberg = useCallback(async (q, languages) => {
    setLoading(true); setError('');
    try {
      const res = await fetch(gutendexUrl(q, languages || (q ? 'zh,en' : 'zh')));
      if (!res.ok) throw new Error('公版书库服务返回 ' + res.status);
      const data = await res.json();
      setResults((data.results || []).map(normalizeGutenbergItem));
      if (!data.results?.length) setError('没有找到相关书籍，换个关键词试试');
    } catch (e) {
      setResults([]);
      setError('连接公版书库失败：' + e.message + '。请检查网络后重试。');
    } finally { setLoading(false); }
  }, []);

  const loadOpenLibrary = useCallback(async q => {
    if (!q.trim()) {
      setResults([]); setError('输入书名、作者或 ISBN 搜索全球书目');
      return;
    }
    setLoading(true); setError('');
    try {
      const res = await fetch(openLibraryUrl(q, 30));
      if (!res.ok) throw new Error('Open Library 服务返回 ' + res.status);
      const data = await res.json();
      setResults((data.docs || []).map(normalizeOpenLibraryDoc));
      if (!data.docs?.length) setError('没有找到相关书籍，换个关键词试试（英文书名命中率更高）');
    } catch (e) {
      setResults([]);
      setError('连接 Open Library 失败：' + e.message + '。请检查网络后重试。');
    } finally { setLoading(false); }
  }, []);

  const loadOpds = async url => {
    const target = (url || '').trim();
    if (!/^https?:\/\//i.test(target)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的 OPDS 目录地址');
      return;
    }
    setLoading(true); setError('');
    try {
      const res = await fetch(target);
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const feed = parseOpds(await res.text(), target);
      setOpdsTitle(feed.title);
      setOpdsCatalogUrl(target);
      setOpdsTemplate(null);
      setResults(feed.entries.map(normalizeOpdsEntry));
      // 异步解析 rel="search" 模板，决定是否显示搜索框
      fetchOpdsSearchTemplate(target, undefined, feed)
        .then(t => setOpdsTemplate(t || ''))
        .catch(() => setOpdsTemplate(''));
      if (!feed.entries.length) setError('这个目录下没有书籍条目');
      if (target !== settings.opdsUrl) onSettingsChange({ ...settings, opdsUrl: target });
    } catch (e) {
      setResults([]);
      setError('拉取 OPDS 目录失败：' + e.message);
    } finally { setLoading(false); }
  };

  /** OPDS 源内搜索：用目录 rel="search" 解析出的模板真实搜索 */
  const searchOpds = async () => {
    const q = opdsQuery.trim();
    if (!q) { loadOpds(opdsCatalogUrl || opdsInput); return; }
    if (opdsTemplate === '') {
      Alert.alert('该源不支持搜索', '这个 OPDS 目录没有提供搜索接口，仅浏览目录。');
      return;
    }
    setLoading(true); setError('');
    try {
      const catalog = opdsCatalogUrl || opdsInput.trim();
      let template = opdsTemplate;
      if (!template) template = await fetchOpdsSearchTemplate(catalog);
      setOpdsTemplate(template || '');
      if (!template) {
        setError('该源不支持搜索，仅浏览目录');
        return;
      }
      const url = opdsSearchUrl(template, q);
      const res = await fetch(url);
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const feed = parseOpds(await res.text(), url);
      setResults(feed.entries.map(e => {
        const n = normalizeOpdsEntry(e);
        // 搜索结果常为单书目录导航链接（如 Gutenberg），下载时再解析 epub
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

  const loadWikisource = useCallback(async q => {
    setLoading(true); setError('');
    try {
      const res = await fetch(wikisourceSearchUrl(q.trim() || WIKISOURCE_DEFAULT_QUERY));
      if (!res.ok) throw new Error('维基文库服务返回 ' + res.status);
      const data = await res.json();
      const hits = data?.query?.search || [];
      // 只保留主条目（分回子页面不单独列出，下载时整本组装）
      const seen = new Set();
      const items = [];
      for (const h of hits) {
        const main = h.title.split('/')[0];
        if (seen.has(main)) continue;
        seen.add(main);
        items.push(normalizeWikisourceHit({ ...h, title: main }));
      }
      setResults(items);
      if (!items.length) setError('没有找到相关条目，换个关键词试试（繁体书名命中率更高）');
    } catch (e) {
      setResults([]);
      setError('连接维基文库失败：' + e.message + '。请检查网络后重试。');
    } finally { setLoading(false); }
  }, []);

  const loadArchive = useCallback(async q => {
    if (!q.trim()) {
      setResults([]); setError('输入书名或作者搜索 Internet Archive 全文');
      return;
    }
    setLoading(true); setError('');
    try {
      const res = await fetch(archiveSearchUrl(q, 30));
      if (!res.ok) throw new Error('Internet Archive 服务返回 ' + res.status);
      const data = await res.json();
      const docs = data?.response?.docs || [];
      setResults(docs.map(normalizeArchiveDoc));
      if (!docs.length) setError('没有找到相关书籍，换个关键词试试');
    } catch (e) {
      setResults([]);
      setError('连接 Internet Archive 失败：' + e.message + '。请检查网络后重试。');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { loadUnified('', 1, false); }, []); // eslint-disable-line

  const search = (q, seg) => {
    const target = seg || segment;
    recordHistory(q);
    if (target === 'all') loadUnified(q, 1, false);
    else if (target === 'gutenberg') loadGutenberg(q);
    else if (target === 'openlibrary') loadOpenLibrary(q);
    else if (target === 'wikisource') loadWikisource(q);
    else if (target === 'archive') loadArchive(q);
    else if (target === 'googlebooks') loadSingle('googlebooks', q);
  };

  const loadSingle = async (key, q) => {
    setLoading(true); setError('');
    try {
      const items = await fetchSource(key, q, 1);
      setResults(items);
      if (!items.length) setError('没有找到相关书籍，换个关键词试试');
    } catch (e) {
      setResults([]);
      setError('连接' + (SOURCE_LABELS[key] || key) + '失败：' + e.message);
    } finally { setLoading(false); }
  };

  const openCategory = cat => {
    setSegment(cat.source);
    setQuery(cat.query);
    if (cat.source === 'gutenberg') loadGutenberg(cat.query, cat.languages);
    else loadOpenLibrary(cat.query);
  };

  /** Open Library 条目：逐个查 IA 元数据，找公版可下载文件（受限借阅书跳过） */
  const resolveIaDownload = async item => {
    for (const iaId of (item.iaIds || []).slice(0, 6)) {
      try {
        const res = await fetch(iaMetadataUrl(iaId));
        if (!res.ok) continue;
        const dl = pickIaDownload(await res.json());
        if (dl) return dl;
      } catch (e) { /* 继续试下一个版本 */ }
    }
    return null;
  };

  const downloadAndImport = async item => {
    if (item.webImportUrl) { setWebUrl(item.webImportUrl); setSegment('web'); return; }
    if (item.source === 'gutenbergOpds' && item.navUrl && !item.download) {
      setDownloadingId(item.id);
      try {
        const res = await fetch(item.navUrl);
        if (!res.ok) throw new Error('Gutenberg OPDS 返回 ' + res.status);
        const entry = parseOpds(await res.text(), item.navUrl).entries.find(e => e.download);
        if (!entry) throw new Error('该书 OPDS 目录没有 epub 下载链接');
        await downloadAndImport({ ...item, download: entry.download, navUrl: '' });
      } catch (e) { Alert.alert('下载导入失败', e.message); }
      finally { setDownloadingId(null); }
      return;
    }
    if (item.navUrl && !item.download) {
      // 先尝试把导航链接当单书目录解析下载文件；没有则作为子目录浏览
      setDownloadingId(item.id);
      try {
        const res = await fetch(item.navUrl);
        if (res.ok) {
          const entry = parseOpds(await res.text(), item.navUrl).entries.find(e => e.download);
          if (entry) {
            await downloadAndImport({ ...item, download: entry.download, navUrl: '' });
            return;
          }
        }
      } catch (e) { /* 落到子目录浏览 */ }
      finally { setDownloadingId(null); }
      setSegment('opds'); setOpdsInput(item.navUrl); loadOpds(item.navUrl); return;
    }
    setDownloadingId(item.id);
    try {
      if (item.source === 'wikisource') {
        const title = item.wikisourceTitle || item.title;
        const subRes = await fetch(wikisourceSubpagesUrl(title));
        const subData = subRes.ok ? await subRes.json() : null;
        const subs = (subData?.query?.allpages || []).map(p => p.title)
          .sort((a, b) => a.localeCompare(b, 'zh'));
        const titles = subs.length >= 2 ? subs.slice(0, 300) : [title];
        const extracts = {};
        for (let i = 0; i < titles.length; i += 20) {
          const r = await fetch(wikisourceExtractUrl(titles.slice(i, i + 20)));
          if (!r.ok) throw new Error('维基文库服务返回 ' + r.status);
          const d = await r.json();
          Object.values(d?.query?.pages || {}).forEach(p => { extracts[p.title] = p.extract || ''; });
        }
        const text = buildWikisourceBook(title, titles, extracts);
        if (text.replace(/\s/g, '').length < 200) throw new Error('该条目正文太短，无法组装成书');
        const dest = FileSystem.cacheDirectory + 'ws_' + Date.now() + '.txt';
        await FileSystem.writeAsStringAsync(dest, text);
        const { book, duplicate } = await importBook(dest, title + '.txt');
        Alert.alert(duplicate ? '已在书架中' : '已加入书架',
          '《' + book.title + '》共 ' + book.chapters + ' 章', [
            { text: '去书架', onPress: () => onImported && onImported() },
            { text: '继续找书', style: 'cancel' },
          ]);
        return;
      }
      let download = item.download;
      if (!download && (item.source === 'openlibrary' || item.source === 'archive')) {
        download = await resolveIaDownload(item);
        if (!download) {
          Alert.alert('无开放下载',
            '这本书在 Internet Archive 没有公版全文（可能为受限借阅）。可打开官方页面查看借阅/购买入口。',
            [
              { text: '打开官方页面', onPress: () => Linking.openURL(item.pageUrl) },
              { text: '知道了', style: 'cancel' },
            ]);
          return;
        }
      }
      if (!download) { Alert.alert('无法下载', '这本书没有提供可导入的下载链接'); return; }
      const fileName = item.title.replace(/[\\/:*?"<>|]/g, '') + '.' + download.ext;
      const dest = FileSystem.cacheDirectory + 'dl_' + Date.now() + '.' + download.ext;
      const { status } = await FileSystem.downloadAsync(download.url, dest);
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

  const switchSegment = key => {
    setSegment(key); setError('');
    if (key === 'all') loadUnified(query, 1, false);
    else if (key === 'gutenberg') loadGutenberg(query);
    else if (key === 'openlibrary') loadOpenLibrary(query);
    else if (key === 'wikisource') loadWikisource(query);
    else if (key === 'archive') loadArchive(query);
    else if (key === 'googlebooks') loadSingle('googlebooks', query);
    else if (key === 'opds') loadOpds(settings.opdsUrl || PRESET_OPDS[0].url);
    else setResults([]);
  };

  const shownResults = segment === 'wishlist' ? wishlist : results;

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
            <Text style={styles.sourceBadge}>{item.sourceName || SOURCE_LABELS[item.source] || item.source}</Text>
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
            {!!item.pageUrl && ['openlibrary', 'googlebooks', 'archive'].includes(item.source) && (
              <TouchableOpacity onPress={() => Linking.openURL(item.pageUrl)} hitSlop={6}>
                <Text style={styles.pageBtn}>{item.source === 'googlebooks' ? '官方预览/购买' : '官方页面'}</Text>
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

  // 次要区块放进列表头部随列表滚动：顶部固定区只留标题/书源/搜索，
  // 小屏（375x667）下列表区不再被固定区挤压到只剩一小条。
  const listHeaderExtra = (
    <View style={{ marginHorizontal: -20, marginTop: -6, marginBottom: 4 }}>
      {['all', 'gutenberg', 'openlibrary', 'wikisource', 'archive', 'googlebooks'].includes(segment) && (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}
            contentContainerStyle={styles.chipRowContent}>
            {DISCOVER_CATEGORIES.map(c => (
              <TouchableOpacity key={c.key} onPress={() => openCategory(c)} style={styles.chip}>
                <Text style={styles.chipText}>{c.label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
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
          <Text style={styles.hint} numberOfLines={1}>{SOURCE_HINTS[segment]}</Text>
        </>
      )}
      {segment === 'opds' && (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}
            contentContainerStyle={styles.chipRowContent}>
            {PRESET_OPDS.map(p => (
              <TouchableOpacity key={p.url} style={styles.chip}
                onPress={() => { setOpdsInput(p.url); loadOpds(p.url); }}>
                <Text style={styles.chipText}>预置：{p.label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <Text style={styles.hint} numberOfLines={1}>
            {opdsTitle ? '当前目录：' + opdsTitle : '预置 Gutenberg 公版目录，也可粘贴你自己的 OPDS 地址（会保存）'}
          </Text>
        </>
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
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.segmentRow}
        contentContainerStyle={styles.chipRowContent}>
        {segments.map(s => (
          <TouchableOpacity key={s.key} onPress={() => switchSegment(s.key)}
            style={[styles.segment, segment === s.key && styles.segmentOn]}>
            <Text style={[styles.segmentText, segment === s.key && styles.segmentTextOn]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {['all', 'gutenberg', 'openlibrary', 'wikisource', 'archive', 'googlebooks'].includes(segment) && (
        <>
          <View style={styles.searchWrap}>
            <TextInput style={styles.search}
              placeholder={
                segment === 'all' ? '书名 / 作者 / ISBN（全部书源）'
                : segment === 'gutenberg' ? '搜索公版书（书名或作者）'
                : segment === 'wikisource' ? '搜索维基文库（书名，繁体更佳）'
                : segment === 'archive' ? '搜索档案馆全文（书名或作者）'
                : '书名 / 作者 / ISBN'}
              placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
              returnKeyType="search" onSubmitEditing={() => search(query)} />
            <TouchableOpacity onPress={() => search(query)}>
              <Text style={styles.searchBtn}>搜索</Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      {segment === 'opds' && (
        <>
          <View style={styles.searchWrap}>
            <TextInput style={styles.search} placeholder="OPDS 目录地址 https://…"
              placeholderTextColor={COLORS.faint} value={opdsInput} onChangeText={setOpdsInput}
              autoCapitalize="none" returnKeyType="go" onSubmitEditing={() => loadOpds(opdsInput)} />
            <TouchableOpacity onPress={() => loadOpds(opdsInput)}>
              <Text style={styles.searchBtn}>打开</Text>
            </TouchableOpacity>
          </View>
          {opdsTemplate === '' ? (
            <Text style={styles.hint}>该源不支持搜索，仅浏览目录（点条目进入子目录）</Text>
          ) : (
            <View style={[styles.searchWrap, { marginTop: 10 }]}>
              <TextInput style={styles.search} placeholder="在此 OPDS 源内搜索书名/作者"
                placeholderTextColor={COLORS.faint} value={opdsQuery} onChangeText={setOpdsQuery}
                returnKeyType="search" onSubmitEditing={searchOpds} />
              <TouchableOpacity onPress={searchOpds}>
                <Text style={styles.searchBtn}>搜索</Text>
              </TouchableOpacity>
            </View>
          )}
        </>
      )}

      {segment === 'web' && (
        <>
          <View style={styles.searchWrap}>
            <TextInput style={styles.search} placeholder="粘贴文章网页地址 https://…"
              placeholderTextColor={COLORS.faint} value={webUrl} onChangeText={setWebUrl}
              autoCapitalize="none" returnKeyType="go" onSubmitEditing={importWeb} />
            <TouchableOpacity onPress={importWeb}>
              <Text style={styles.searchBtn}>导入</Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.centerText}>加载中…</Text>
        </View>
      ) : error && segment !== 'wishlist' ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          {['all', 'gutenberg', 'openlibrary', 'wikisource', 'archive', 'googlebooks'].includes(segment) && (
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
          ListFooterComponent={segment === 'all' && hasMore && shownResults.length ? (
            <TouchableOpacity style={styles.loadMoreBtn}
              onPress={() => loadUnified(query, page + 1, true)}>
              <Text style={styles.loadMoreText}>加载更多</Text>
            </TouchableOpacity>
          ) : null}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={styles.emptyText}>
              {segment === 'wishlist' ? '还没有想读的书，在搜索结果点「♡ 想读」收藏' : '暂无结果'}
            </Text>
          }
          renderItem={renderItem}
        />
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
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  centerText: { color: COLORS.sub, marginTop: 14, fontSize: 14 },
  errorText: { color: COLORS.sub, fontSize: 14, lineHeight: 22, textAlign: 'center' },
  retryBtn: { marginTop: 18, backgroundColor: COLORS.accent, borderRadius: 20,
              paddingHorizontal: 28, paddingVertical: 11 },
  retryText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 60, fontSize: 14,
               paddingHorizontal: 30, lineHeight: 21 },
});
