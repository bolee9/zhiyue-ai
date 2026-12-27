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
  DISCOVER_CATEGORIES, gutendexUrl, parseOpds, openLibraryUrl,
  normalizeOpenLibraryDoc, normalizeGutenbergItem, normalizeOpdsEntry,
  pickIaDownload, iaMetadataUrl, pushSearchHistory, toggleWishlist,
} from '../core/sources';
import { COLORS } from '../theme';

export default function DiscoverScreen({ settings, onSettingsChange, onImported }) {
  const enabled = settings.sourcesEnabled || {};
  const segments = [
    ...(enabled.gutenberg !== false ? [{ key: 'gutenberg', label: '公版书库' }] : []),
    ...(enabled.openlibrary !== false ? [{ key: 'openlibrary', label: 'Open Library' }] : []),
    ...(enabled.opds !== false ? [{ key: 'opds', label: 'OPDS' }] : []),
    { key: 'web', label: '网页导入' },
    { key: 'wishlist', label: '想读' },
  ];
  const [segment, setSegment] = useState(segments[0].key);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);
  const [opdsInput, setOpdsInput] = useState(settings.opdsUrl || '');
  const [opdsTitle, setOpdsTitle] = useState('');
  const [webUrl, setWebUrl] = useState('');
  const [wishlist, setWishlist] = useState([]);
  const [history, setHistory] = useState([]);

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
      setResults(feed.entries.map(normalizeOpdsEntry));
      if (!feed.entries.length) setError('这个目录下没有书籍条目');
      if (target !== settings.opdsUrl) onSettingsChange({ ...settings, opdsUrl: target });
    } catch (e) {
      setResults([]);
      setError('拉取 OPDS 目录失败：' + e.message);
    } finally { setLoading(false); }
  };

  useEffect(() => { loadGutenberg(''); }, [loadGutenberg]);

  const search = (q, seg) => {
    const target = seg || segment;
    recordHistory(q);
    if (target === 'gutenberg') loadGutenberg(q);
    else if (target === 'openlibrary') loadOpenLibrary(q);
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
    if (item.navUrl && !item.download) {
      setOpdsInput(item.navUrl); loadOpds(item.navUrl); return;
    }
    setDownloadingId(item.id);
    try {
      let download = item.download;
      if (!download && item.source === 'openlibrary') {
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
    if (key === 'gutenberg') loadGutenberg(query);
    else if (key === 'openlibrary') loadOpenLibrary(query);
    else if (key === 'opds' && settings.opdsUrl) loadOpds(settings.opdsUrl);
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
        <View style={{ flex: 1, marginLeft: 14 }}>
          <Text style={styles.itemTitle} numberOfLines={2}>{item.title}</Text>
          <Text style={styles.itemMeta} numberOfLines={2}>
            {[item.author, item.year,
              item.languages?.length ? item.languages.join('/').toUpperCase() : '',
              item.summary].filter(Boolean).join(' · ')}
          </Text>
          {!!item.note && <Text style={styles.itemNote}>{item.note}</Text>}
          <View style={styles.itemActions}>
            <TouchableOpacity onPress={() => toggleWish(item)} hitSlop={6}>
              <Text style={[styles.wishBtn, wished && styles.wishBtnOn]}>
                {wished ? '♥ 已想读' : '♡ 想读'}
              </Text>
            </TouchableOpacity>
            {!!item.pageUrl && item.source === 'openlibrary' && (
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

  return (
    <View style={styles.root}>
      <Text style={styles.title}>发现</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.segmentRow}
        contentContainerStyle={{ paddingHorizontal: 20 }}>
        {segments.map(s => (
          <TouchableOpacity key={s.key} onPress={() => switchSegment(s.key)}
            style={[styles.segment, segment === s.key && styles.segmentOn]}>
            <Text style={[styles.segmentText, segment === s.key && styles.segmentTextOn]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {(segment === 'gutenberg' || segment === 'openlibrary') && (
        <>
          <View style={styles.searchWrap}>
            <TextInput style={styles.search}
              placeholder={segment === 'gutenberg' ? '搜索公版书（书名或作者）' : '书名 / 作者 / ISBN'}
              placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
              returnKeyType="search" onSubmitEditing={() => search(query)} />
            <TouchableOpacity onPress={() => search(query)}>
              <Text style={styles.searchBtn}>搜索</Text>
            </TouchableOpacity>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}
            contentContainerStyle={{ paddingHorizontal: 20 }}>
            {DISCOVER_CATEGORIES.map(c => (
              <TouchableOpacity key={c.key} onPress={() => openCategory(c)} style={styles.chip}>
                <Text style={styles.chipText}>{c.label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          {history.length > 0 && (
            <View style={styles.historyRow}>
              <Text style={styles.historyLabel}>搜索历史</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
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
          <Text style={styles.hint}>
            {segment === 'gutenberg'
              ? 'Project Gutenberg 公版书库，下载后自动加入书架'
              : 'Open Library 全球书目；仅 Internet Archive 公版全文可下载，其余提供官方页面入口'}
          </Text>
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
          <Text style={styles.hint}>
            {opdsTitle ? '当前目录：' + opdsTitle : '粘贴任意 OPDS 书源目录地址，地址会保存，下次自动打开'}
          </Text>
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
          <Text style={styles.hint}>抓取网页正文并解析为书籍加入书架；部分网站可能拦截抓取</Text>
        </>
      )}

      {segment === 'wishlist' && (
        <Text style={styles.hint}>想读收藏保存在本地，可随时下载加入书架</Text>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.centerText}>加载中…</Text>
        </View>
      ) : error && segment !== 'wishlist' ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          {(segment === 'gutenberg' || segment === 'openlibrary') && (
            <TouchableOpacity style={styles.retryBtn} onPress={() => search(query)}>
              <Text style={styles.retryText}>重试</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <FlatList
          data={shownResults}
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
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  title: { fontSize: 30, fontWeight: '700', color: COLORS.ink, letterSpacing: 1, paddingHorizontal: 22 },
  segmentRow: { marginTop: 16, maxHeight: 38 },
  segment: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 18, marginRight: 8,
             backgroundColor: '#EFE9DA' },
  segmentOn: { backgroundColor: COLORS.accent },
  segmentText: { fontSize: 14, color: COLORS.sub },
  segmentTextOn: { color: '#fff', fontWeight: '700' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 16,
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 14 },
  search: { flex: 1, paddingVertical: 12, fontSize: 15, color: COLORS.ink },
  searchBtn: { color: COLORS.accent, fontSize: 15, fontWeight: '700', paddingLeft: 10 },
  chipRow: { marginTop: 12, maxHeight: 34 },
  chip: { paddingHorizontal: 13, paddingVertical: 6, borderRadius: 15, marginRight: 8,
          backgroundColor: '#FFFDF7', borderWidth: 0.5, borderColor: COLORS.line },
  chipText: { fontSize: 13, color: COLORS.accent },
  historyRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 20, marginTop: 10 },
  historyLabel: { fontSize: 12, color: COLORS.faint, marginRight: 8 },
  historyChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, marginRight: 6,
                 backgroundColor: '#EFE9DA' },
  historyText: { fontSize: 12, color: COLORS.sub },
  hint: { fontSize: 12, color: COLORS.faint, paddingHorizontal: 22, marginTop: 10 },
  list: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 30 },
  item: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
          borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
          padding: 14, marginBottom: 12 },
  cover: { width: 48, height: 68, borderRadius: 4, backgroundColor: '#EFE9DA' },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.accentSoft },
  coverPlaceholderText: { fontSize: 20, fontWeight: '700', color: COLORS.accent },
  itemTitle: { fontSize: 16, fontWeight: '600', color: COLORS.ink, lineHeight: 22 },
  itemMeta: { fontSize: 12, color: COLORS.sub, marginTop: 5, lineHeight: 17 },
  itemNote: { fontSize: 11, color: COLORS.gold, marginTop: 4 },
  itemActions: { flexDirection: 'row', gap: 18, marginTop: 8 },
  wishBtn: { fontSize: 13, color: COLORS.sub },
  wishBtnOn: { color: COLORS.danger, fontWeight: '600' },
  pageBtn: { fontSize: 13, color: COLORS.accent },
  dlBtn: { backgroundColor: COLORS.accent, borderRadius: 18, paddingHorizontal: 16,
           paddingVertical: 9, marginLeft: 12, minWidth: 64, alignItems: 'center' },
  dlBtnOff: { backgroundColor: COLORS.faint },
  dlText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  centerText: { color: COLORS.sub, marginTop: 14, fontSize: 14 },
  errorText: { color: COLORS.sub, fontSize: 14, lineHeight: 22, textAlign: 'center' },
  retryBtn: { marginTop: 18, backgroundColor: COLORS.accent, borderRadius: 20,
              paddingHorizontal: 28, paddingVertical: 11 },
  retryText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 60, fontSize: 14,
               paddingHorizontal: 30, lineHeight: 21 },
});
