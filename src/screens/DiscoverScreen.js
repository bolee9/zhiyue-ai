import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import { importBook } from '../core/store';
import { gutendexUrl, normalizeGutenbergBook, parseOpds } from '../core/discover';
import { COLORS } from '../theme';

const SEGMENTS = [
  { key: 'gutenberg', label: '公版书库' },
  { key: 'opds', label: 'OPDS 书源' },
  { key: 'web', label: '网页导入' },
];

export default function DiscoverScreen({ settings, onSettingsChange, onImported }) {
  const [segment, setSegment] = useState('gutenberg');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);
  const [opdsInput, setOpdsInput] = useState(settings.opdsUrl || '');
  const [opdsTitle, setOpdsTitle] = useState('');
  const [webUrl, setWebUrl] = useState('');

  const loadGutenberg = useCallback(async (q) => {
    setLoading(true); setError('');
    try {
      const res = await fetch(gutendexUrl(q, q ? 'zh,en' : 'zh'));
      if (!res.ok) throw new Error('公版书库服务返回 ' + res.status);
      const data = await res.json();
      setResults((data.results || []).map(normalizeGutenbergBook));
      if (!data.results?.length) setError('没有找到相关书籍，换个关键词试试');
    } catch (e) {
      setResults([]);
      setError('连接公版书库失败：' + e.message + '。请检查网络后重试。');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { loadGutenberg(''); }, [loadGutenberg]);

  const loadOpds = async (url) => {
    const target = (url || '').trim();
    if (!/^https?:\/\//i.test(target)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的 OPDS 目录地址');
      return;
    }
    setLoading(true); setError('');
    try {
      const res = await fetch(target);
      if (!res.ok) throw new Error('书源服务返回 ' + res.status);
      const xml = await res.text();
      const feed = parseOpds(xml, target);
      setOpdsTitle(feed.title);
      setResults(feed.entries);
      if (!feed.entries.length) setError('这个目录下没有书籍条目');
      if (target !== settings.opdsUrl) onSettingsChange({ ...settings, opdsUrl: target });
    } catch (e) {
      setResults([]);
      setError('拉取 OPDS 目录失败：' + e.message);
    } finally { setLoading(false); }
  };

  const downloadAndImport = async (item) => {
    if (!item.download) {
      if (item.navUrl) { setOpdsInput(item.navUrl); loadOpds(item.navUrl); }
      else Alert.alert('无法下载', '这本书没有提供 EPUB 或纯文本下载链接');
      return;
    }
    setDownloadingId(item.id);
    try {
      const fileName = item.title.replace(/[\\/:*?"<>|]/g, '') + '.' + item.download.ext;
      const dest = FileSystem.cacheDirectory + 'dl_' + Date.now() + '.' + item.download.ext;
      const { status } = await FileSystem.downloadAsync(item.download.url, dest);
      if (status !== 200) throw new Error('下载失败（HTTP ' + status + '）');
      const { book, duplicate } = await importBook(dest, fileName);
      Alert.alert(duplicate ? '已在书架中' : '已加入书架',
        `《${book.title}》共 ${book.chapters} 章`, [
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
      const html = await res.text();
      const dest = FileSystem.cacheDirectory + 'web_' + Date.now() + '.html';
      await FileSystem.writeAsStringAsync(dest, html);
      const name = decodeURIComponent(url.split('/').filter(Boolean).pop() || '网页文章')
        .replace(/\.(html?|php|aspx?)$/i, '') + '.html';
      const { book, duplicate } = await importBook(dest, name);
      Alert.alert(duplicate ? '已在书架中' : '已加入书架',
        `《${book.title}》共 ${book.chapters} 章`, [
          { text: '去书架', onPress: () => onImported && onImported() },
          { text: '继续找书', style: 'cancel' },
        ]);
    } catch (e) {
      setError('网页导入失败：' + e.message + '。部分网站会拦截抓取，可换个地址重试。');
    } finally { setLoading(false); }
  };

  const switchSegment = key => {
    setSegment(key); setError(''); setResults([]);
    if (key === 'gutenberg') loadGutenberg(query);
    if (key === 'opds' && settings.opdsUrl) loadOpds(settings.opdsUrl);
  };

  return (
    <View style={styles.root}>
      <Text style={styles.title}>找书</Text>
      <View style={styles.segmentRow}>
        {SEGMENTS.map(s => (
          <TouchableOpacity key={s.key} onPress={() => switchSegment(s.key)}
            style={[styles.segment, segment === s.key && styles.segmentOn]}>
            <Text style={[styles.segmentText, segment === s.key && styles.segmentTextOn]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {segment === 'gutenberg' && (
        <>
          <View style={styles.searchWrap}>
            <TextInput style={styles.search} placeholder="搜索公版书（书名或作者）"
              placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery}
              returnKeyType="search" onSubmitEditing={() => loadGutenberg(query)} />
            <TouchableOpacity onPress={() => loadGutenberg(query)}>
              <Text style={styles.searchBtn}>搜索</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.hint}>Project Gutenberg 公版书库，默认展示中文书籍，下载后自动加入书架</Text>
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

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.centerText}>加载中…</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          {segment === 'gutenberg' && (
            <TouchableOpacity style={styles.retryBtn} onPress={() => loadGutenberg(query)}>
              <Text style={styles.retryText}>重试</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <FlatList
          data={results}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            segment !== 'web'
              ? <Text style={styles.emptyText}>暂无结果</Text> : null
          }
          renderItem={({ item }) => (
            <View style={styles.item}>
              <View style={{ flex: 1 }}>
                <Text style={styles.itemTitle} numberOfLines={2}>{item.title}</Text>
                <Text style={styles.itemMeta} numberOfLines={1}>
                  {[item.author,
                    item.languages?.length ? item.languages.join('/').toUpperCase() : '',
                    item.downloadCount ? item.downloadCount + ' 次下载' : '',
                    item.summary || ''].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.dlBtn, !item.download && !item.navUrl && styles.dlBtnOff]}
                disabled={downloadingId === item.id}
                onPress={() => downloadAndImport(item)}>
                {downloadingId === item.id
                  ? <ActivityIndicator size="small" color="#fff" />
                  : <Text style={styles.dlText}>{item.download ? '下载' : item.navUrl ? '打开' : '无链接'}</Text>}
              </TouchableOpacity>
            </View>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  title: { fontSize: 30, fontWeight: '700', color: COLORS.ink, letterSpacing: 1, paddingHorizontal: 22 },
  segmentRow: { flexDirection: 'row', marginHorizontal: 20, marginTop: 18,
                backgroundColor: '#EFE9DA', borderRadius: 12, padding: 3 },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9 },
  segmentOn: { backgroundColor: '#FFFDF7' },
  segmentText: { fontSize: 14, color: COLORS.sub },
  segmentTextOn: { color: COLORS.accent, fontWeight: '700' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 16,
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 14 },
  search: { flex: 1, paddingVertical: 12, fontSize: 15, color: COLORS.ink },
  searchBtn: { color: COLORS.accent, fontSize: 15, fontWeight: '700', paddingLeft: 10 },
  hint: { fontSize: 12, color: COLORS.faint, paddingHorizontal: 22, marginTop: 10 },
  list: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 30 },
  item: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
          borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
          padding: 16, marginBottom: 12 },
  itemTitle: { fontSize: 16, fontWeight: '600', color: COLORS.ink, lineHeight: 22 },
  itemMeta: { fontSize: 12, color: COLORS.sub, marginTop: 6 },
  dlBtn: { backgroundColor: COLORS.accent, borderRadius: 18, paddingHorizontal: 18,
           paddingVertical: 9, marginLeft: 14, minWidth: 68, alignItems: 'center' },
  dlBtnOff: { backgroundColor: COLORS.faint },
  dlText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40 },
  centerText: { color: COLORS.sub, marginTop: 14, fontSize: 14 },
  errorText: { color: COLORS.sub, fontSize: 14, lineHeight: 22, textAlign: 'center' },
  retryBtn: { marginTop: 18, backgroundColor: COLORS.accent, borderRadius: 20,
              paddingHorizontal: 28, paddingVertical: 11 },
  retryText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 60, fontSize: 14 },
});
