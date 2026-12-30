import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { listBooks, deleteNote } from '../core/store';
import { COLORS } from '../theme';

const KIND_LABEL = { highlight: '划线', note: '笔记', ai: 'AI 笔记' };

/** 全部笔记与划线（跨书汇总），点击打开对应书籍位置 */
export default function NotesScreen({ onBack, onOpenNote, refreshKey }) {
  const [items, setItems] = useState([]);

  const refresh = useCallback(async () => {
    const books = await listBooks();
    const all = [];
    books.forEach(book => (book.notes || []).forEach(note => all.push({ book, note })));
    all.sort((a, b) => (b.note.at || 0) - (a.note.at || 0));
    setItems(all);
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}>
          <Text style={styles.back}>‹ 我的</Text>
        </TouchableOpacity>
        <Text style={styles.title}>笔记与划线</Text>
        <View style={{ width: 52 }} />
      </View>
      <FlatList
        data={items}
        keyExtractor={({ book, note }) => book.id + note.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            还没有笔记。在阅读页长按段落即可划线、写笔记；AI 回答也可保存为笔记。
          </Text>
        }
        renderItem={({ item: { book, note } }) => (
          <View style={styles.item}>
            <TouchableOpacity style={{ flex: 1 }} onPress={() => onOpenNote(book, note)}>
              <Text style={styles.itemHead}>
                {KIND_LABEL[note.kind] || '笔记'} · 《{book.title}》
              </Text>
              {!!note.excerpt && (
                <Text style={styles.excerpt} numberOfLines={2}>{note.excerpt}…</Text>
              )}
              {!!note.text && <Text style={styles.noteText}>{note.text}</Text>}
            </TouchableOpacity>
            <TouchableOpacity hitSlop={8}
              onPress={() => Alert.alert('删除' + (KIND_LABEL[note.kind] || '笔记'),
                '确定删除这条吗？删除后同步到其他设备，云端回收站保留 30 天。', [
                  { text: '删除', style: 'destructive',
                    onPress: async () => { await deleteNote(book.id, note.id); refresh(); } },
                  { text: '取消', style: 'cancel' },
                ])}>
              <Text style={styles.deleteBtn}>删除</Text>
            </TouchableOpacity>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  list: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 120 },
  item: { flexDirection: 'row', backgroundColor: '#FFFDF7', borderRadius: 14,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 16, marginBottom: 12 },
  itemHead: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.accent },
  excerpt: { fontSize: 13, lineHeight: 20, color: COLORS.sub, marginTop: 6 },
  noteText: { fontSize: 15, lineHeight: 23, color: COLORS.ink, marginTop: 6 },
  deleteBtn: { color: COLORS.danger, fontSize: 14, lineHeight: 20, marginLeft: 12 },
  emptyText: { textAlign: 'center', color: COLORS.faint, marginTop: 70, fontSize: 14,
               lineHeight: 22, paddingHorizontal: 30 },
});
