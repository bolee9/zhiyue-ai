import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { listBooks, importBook, deleteBook, updateBook } from '../core/store';
import BookCover from '../components/BookCover';
import { COLORS, bookProgressRatio, formatChars } from '../theme';

const CATEGORIES = ['未分类', '小说', '社科', '科技', '商业', '其他'];

export default function BookshelfScreen({ onOpen, onListen }) {
  const [books, setBooks] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [importing, setImporting] = useState(false);

  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh]);

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'], copyToCacheDirectory: true, multiple: false,
    });
    if (res.canceled) return;
    const f = res.assets[0];
    setImporting(true);
    try {
      const { book, duplicate } = await importBook(f.uri, f.name);
      await refresh();
      Alert.alert(duplicate ? '已在书架中' : '导入成功',
        `《${book.title}》共 ${book.chapters} 章、${formatChars(book.chars)}`);
    } catch (e) {
      Alert.alert('导入失败', e.message);
    } finally {
      setImporting(false);
    }
  };

  const rename = book => {
    Alert.prompt('重命名', '', async name => {
      if (name) { await updateBook(book.id, { title: name }); refresh(); }
    }, 'plain-text', book.title);
  };

  const setBookCategory = book => {
    Alert.alert('设置分类', book.title, [
      ...CATEGORIES.map(c => ({
        text: c, onPress: async () => { await updateBook(book.id, { category: c }); refresh(); },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  const bookMenu = book => {
    Alert.alert(book.title,
      `${book.author || '未知作者'} · ${book.chapters} 章 · ${formatChars(book.chars)}`, [
        { text: '开始阅读', onPress: () => onOpen(book) },
        { text: '听书', onPress: () => onListen(book) },
        { text: '重命名', onPress: () => rename(book) },
        { text: '设置分类', onPress: () => setBookCategory(book) },
        { text: '删除', style: 'destructive',
          onPress: async () => { await deleteBook(book.id); refresh(); } },
        { text: '取消', style: 'cancel' },
      ]);
  };

  const cats = ['全部', ...new Set(books.map(b => b.category || '未分类'))];
  const shown = books.filter(b =>
    (category === '全部' || (b.category || '未分类') === category) &&
    (b.title.includes(query) || (b.author || '').includes(query)));

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View>
          <Text style={styles.logo}>书架</Text>
          <Text style={styles.subLogo}>知阅 AI · 共 {books.length} 本</Text>
        </View>
        <TouchableOpacity style={styles.addBtn} onPress={pickFile} disabled={importing}>
          <Text style={styles.addIcon}>＋</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchWrap}>
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput style={styles.search} placeholder="搜索书名或作者"
          placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery} />
      </View>

      {cats.length > 2 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.catRow}
          contentContainerStyle={{ paddingHorizontal: 20 }}>
          {cats.map(c => (
            <TouchableOpacity key={c} onPress={() => setCategory(c)}
              style={[styles.catChip, category === c && styles.catChipOn]}>
              <Text style={[styles.catText, category === c && styles.catTextOn]}>{c}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      <FlatList
        data={shown}
        keyExtractor={b => b.id}
        numColumns={3}
        contentContainerStyle={styles.grid}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyMark}>知</Text>
            <Text style={styles.emptyTitle}>书架还是空的</Text>
            <Text style={styles.emptyHint}>导入 EPUB / TXT / DOCX / HTML / Markdown{'\n'}书籍只保存在本地，随时阅读与听书</Text>
            <TouchableOpacity style={styles.emptyBtn} onPress={pickFile}>
              <Text style={styles.emptyBtnText}>导入第一本书</Text>
            </TouchableOpacity>
          </View>
        }
        renderItem={({ item }) => {
          const ratio = bookProgressRatio(item);
          return (
            <TouchableOpacity style={styles.cell} activeOpacity={0.85}
              onPress={() => onOpen(item)} onLongPress={() => bookMenu(item)}>
              <BookCover book={item} />
              <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
              <Text style={styles.progress}>
                {ratio > 0 ? `已读 ${Math.round(ratio * 100)}%` : '未开始'}
              </Text>
            </TouchableOpacity>
          );
        }}
      />

      {importing && (
        <View style={styles.importingMask}>
          <View style={styles.importingCard}>
            <ActivityIndicator size="large" color={COLORS.accent} />
            <Text style={styles.importingText}>正在解析书籍…</Text>
            <Text style={styles.importingHint}>识别章节与目录，请稍候</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end',
            paddingHorizontal: 22 },
  logo: { fontSize: 30, fontWeight: '700', color: COLORS.ink, letterSpacing: 1 },
  subLogo: { fontSize: 12, color: COLORS.sub, marginTop: 4 },
  addBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: COLORS.accent,
            alignItems: 'center', justifyContent: 'center' },
  addIcon: { color: '#fff', fontSize: 22, fontWeight: '600', marginTop: -2 },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 18,
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 12 },
  searchIcon: { fontSize: 17, color: COLORS.faint, marginRight: 6 },
  search: { flex: 1, paddingVertical: 11, fontSize: 15, color: COLORS.ink },
  catRow: { marginTop: 14, maxHeight: 36 },
  catChip: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16, marginRight: 8,
             backgroundColor: '#EFE9DA' },
  catChipOn: { backgroundColor: COLORS.accent },
  catText: { fontSize: 13, color: COLORS.sub },
  catTextOn: { color: '#fff', fontWeight: '600' },
  grid: { paddingHorizontal: 14, paddingTop: 18, paddingBottom: 30 },
  cell: { width: '33.3%', paddingHorizontal: 7, marginBottom: 22 },
  bookTitle: { marginTop: 8, fontSize: 13, lineHeight: 18, color: COLORS.ink },
  progress: { fontSize: 11, color: COLORS.faint, marginTop: 2 },
  emptyWrap: { alignItems: 'center', paddingTop: 90, paddingHorizontal: 40 },
  emptyMark: { fontSize: 72, fontWeight: '700', color: '#E0D6BE' },
  emptyTitle: { fontSize: 18, fontWeight: '600', color: COLORS.ink, marginTop: 14 },
  emptyHint: { fontSize: 13, lineHeight: 21, color: COLORS.sub, textAlign: 'center', marginTop: 8 },
  emptyBtn: { marginTop: 24, backgroundColor: COLORS.accent, borderRadius: 24,
              paddingHorizontal: 30, paddingVertical: 13 },
  emptyBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  importingMask: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(38,34,28,0.35)',
                   alignItems: 'center', justifyContent: 'center' },
  importingCard: { backgroundColor: '#FFFDF7', borderRadius: 18, padding: 28, alignItems: 'center',
                   width: 230 },
  importingText: { fontSize: 16, fontWeight: '600', color: COLORS.ink, marginTop: 16 },
  importingHint: { fontSize: 12, color: COLORS.sub, marginTop: 6 },
});
