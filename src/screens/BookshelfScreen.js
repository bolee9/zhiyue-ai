import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { listBooks, importBook, deleteBook, updateBook, loadSettings } from '../core/store';

const COVER_COLORS = ['#1A3C34', '#5B4A2F', '#31456B', '#6B3131', '#3D5A45', '#4A3B5C'];

export default function BookshelfScreen({ onOpen, onSettings }) {
  const [books, setBooks] = useState([]);
  const [query, setQuery] = useState('');
  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh]);

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'], copyToCacheDirectory: true, multiple: false,
    });
    if (res.canceled) return;
    const f = res.assets[0];
    try {
      const { book, duplicate } = await importBook(f.uri, f.name);
      await refresh();
      Alert.alert(duplicate ? '已在书架中' : '导入成功',
        `《${book.title}》共 ${book.chapters} 章、${(book.chars / 10000).toFixed(1)} 万字`);
    } catch (e) {
      Alert.alert('导入失败', e.message);
    }
  };

  const bookMenu = book => {
    Alert.alert(book.title, `${book.author || '未知作者'} · ${book.chapters} 章`, [
      { text: '开始阅读', onPress: () => onOpen(book) },
      { text: '重命名', onPress: () => rename(book) },
      { text: '删除', style: 'destructive', onPress: async () => { await deleteBook(book.id); refresh(); } },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const rename = book => {
    Alert.prompt('重命名', '', async name => {
      if (name) { await updateBook(book.id, { title: name }); refresh(); }
    }, 'plain-text', book.title);
  };

  const shown = books.filter(b => b.title.includes(query) || (b.author || '').includes(query));

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.logo}>知阅 AI</Text>
        <TouchableOpacity onPress={onSettings}><Text style={styles.headerBtn}>设置</Text></TouchableOpacity>
      </View>
      <TextInput style={styles.search} placeholder="搜索书名或作者" value={query} onChangeText={setQuery} />
      <FlatList
        data={shown}
        keyExtractor={b => b.id}
        numColumns={3}
        contentContainerStyle={styles.grid}
        ListEmptyComponent={<Text style={styles.empty}>书架是空的，点下方按钮导入第一本书</Text>}
        renderItem={({ item, index }) => (
          <TouchableOpacity style={styles.cell} onPress={() => onOpen(item)}
            onLongPress={() => bookMenu(item)}>
            <View style={[styles.cover, { backgroundColor: COVER_COLORS[index % COVER_COLORS.length] }]}>
              <Text style={styles.coverTitle} numberOfLines={4}>{item.title}</Text>
              <Text style={styles.coverAuthor} numberOfLines={1}>{item.author}</Text>
            </View>
            <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
            <Text style={styles.progress}>
              {item.progress.chapter > 0 ? `读到第 ${item.progress.chapter + 1} 章` : '未开始'}
            </Text>
          </TouchableOpacity>
        )}
      />
      <TouchableOpacity style={styles.importBtn} onPress={pickFile}>
        <Text style={styles.importText}>＋ 导入书籍（EPUB / TXT / DOCX / HTML / MD）</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F7F3EA', paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20 },
  logo: { fontSize: 26, fontWeight: '700', color: '#1A3C34' },
  headerBtn: { fontSize: 16, color: '#1A3C34' },
  search: { margin: 16, backgroundColor: '#fff', borderRadius: 10, padding: 12, fontSize: 15 },
  grid: { paddingHorizontal: 12, paddingBottom: 90 },
  cell: { width: '33.3%', padding: 8 },
  cover: { height: 150, borderRadius: 6, padding: 10, justifyContent: 'space-between' },
  coverTitle: { color: '#F5EFE0', fontSize: 16, fontWeight: '600', lineHeight: 22 },
  coverAuthor: { color: '#D8CFBB', fontSize: 12 },
  bookTitle: { marginTop: 6, fontSize: 13, color: '#333' },
  progress: { fontSize: 11, color: '#999', marginTop: 2 },
  empty: { textAlign: 'center', color: '#999', marginTop: 80, fontSize: 15 },
  importBtn: { position: 'absolute', bottom: 28, left: 20, right: 20, backgroundColor: '#1A3C34',
               borderRadius: 14, padding: 16, alignItems: 'center' },
  importText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
