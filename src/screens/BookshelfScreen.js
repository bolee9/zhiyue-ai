import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { listBooks, importBook, deleteBook, deleteBooks, updateBook, updateBooks } from '../core/store';
import { sortBooks, filterBooks, bookStatus, STATUS_LABEL, relativeTime, lastReadTime } from '../core/library';
import BookCover from '../components/BookCover';
import { COLORS, bookProgressRatio, formatChars } from '../theme';

const CATEGORIES = ['未分类', '小说', '社科', '科技', '商业', '其他'];
const STATUS_FILTERS = [
  { key: 'all', label: '全部' }, { key: 'reading', label: '阅读中' },
  { key: 'finished', label: '已读完' }, { key: 'todo', label: '待读' },
];
const SORTS = [
  { key: 'recentRead', label: '最近阅读' }, { key: 'recentAdded', label: '最近添加' },
  { key: 'title', label: '书名' },
];

export default function BookshelfScreen({ settings, onSettingsChange, onOpen, onListen, onAiAssist, onRoundtable, refreshKey }) {
  const [books, setBooks] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [status, setStatus] = useState('all');
  const [importing, setImporting] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(new Set());

  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const view = settings.shelfView || 'grid';
  const sort = settings.shelfSort || 'recentRead';
  const shown = useMemo(
    () => sortBooks(filterBooks(books, { status, category, query }), sort),
    [books, status, category, query, sort]);
  const cats = [...new Set(books.map(b => b.category || '未分类'))].filter(c => c !== '全部');

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'], copyToCacheDirectory: true, multiple: true,
    });
    if (res.canceled) return;
    setImporting(true);
    let ok = 0; const failed = [];
    for (const f of res.assets) {
      try { await importBook(f.uri, f.name); ok++; }
      catch (e) { failed.push(f.name + '：' + e.message); }
    }
    await refresh();
    setImporting(false);
    Alert.alert('导入完成', '成功 ' + ok + ' 本' +
      (failed.length ? '\n失败：\n' + failed.join('\n') : ''));
  };

  const setBookCategory = (ids, after) => {
    Alert.alert('移动到分类', '', [
      ...CATEGORIES.map(c => ({
        text: c,
        onPress: async () => { await updateBooks(ids, { category: c }); after && after(); refresh(); },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  const bookMenu = book => {
    if (selectMode) return toggleSelect(book.id);
    const st = bookStatus(book);
    Alert.alert(book.title,
      (book.author || '未知作者') + ' · ' + book.chapters + ' 章 · ' + formatChars(book.chars) +
      ' · ' + STATUS_LABEL[st], [
        { text: '开始阅读', onPress: () => onOpen(book) },
        { text: '听书', onPress: () => onListen(book) },
        { text: 'AI 辅助（导读/观点/计划）', onPress: () => onAiAssist && onAiAssist(book) },
        { text: '书架圆桌会（多书辩论）', onPress: () => onRoundtable && onRoundtable() },
        { text: book.pinned ? '取消置顶' : '置顶',
          onPress: async () => { await updateBook(book.id, { pinned: !book.pinned }); refresh(); } },
        { text: book.finished ? '取消已读完标记' : '标记已读完',
          onPress: async () => { await updateBook(book.id, { finished: !book.finished }); refresh(); } },
        { text: '移动分类', onPress: () => setBookCategory([book.id]) },
        { text: '多选管理', onPress: () => { setSelectMode(true); setSelected(new Set([book.id])); } },
        { text: '删除', style: 'destructive',
          onPress: () => Alert.alert('删除《' + book.title + '》？', '正文、进度、笔记将一并删除', [
            { text: '删除', style: 'destructive',
              onPress: async () => { await deleteBook(book.id); refresh(); } },
            { text: '取消', style: 'cancel' },
          ]) },
        { text: '取消', style: 'cancel' },
      ]);
  };

  const toggleSelect = id => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); };
  const selectedIds = [...selected];

  const batchDelete = () => {
    if (!selectedIds.length) return;
    Alert.alert('删除选中的 ' + selectedIds.length + ' 本书？', '正文、进度、笔记将一并删除', [
      { text: '删除', style: 'destructive',
        onPress: async () => { await deleteBooks(selectedIds); exitSelect(); refresh(); } },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const chooseSort = () => {
    Alert.alert('排序方式', '', [
      ...SORTS.map(s => ({
        text: (sort === s.key ? '● ' : '') + s.label,
        onPress: () => onSettingsChange({ ...settings, shelfSort: s.key }),
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  const progressText = book => {
    const ratio = bookProgressRatio(book);
    const st = bookStatus(book);
    if (st === 'finished') return '已读完';
    if (ratio > 0) return '已读 ' + Math.round(ratio * 100) + '%';
    return '未开始';
  };

  const renderGridItem = ({ item }) => (
    <TouchableOpacity style={styles.cell} activeOpacity={0.85}
      onPress={() => (selectMode ? toggleSelect(item.id) : onOpen(item))}
      onLongPress={() => bookMenu(item)}>
      <View>
        <BookCover book={item} />
        {item.pinned && <Text style={styles.pinBadge}>置顶</Text>}
        {selectMode && (
          <View style={[styles.checkBadge, selected.has(item.id) && styles.checkBadgeOn]}>
            <Text style={styles.checkText}>{selected.has(item.id) ? '✓' : ''}</Text>
          </View>
        )}
      </View>
      <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
      <Text style={styles.progress}>{progressText(item)}</Text>
    </TouchableOpacity>
  );

  const renderListItem = ({ item }) => (
    <TouchableOpacity style={styles.listItem} activeOpacity={0.85}
      onPress={() => (selectMode ? toggleSelect(item.id) : onOpen(item))}
      onLongPress={() => bookMenu(item)}>
      <View style={styles.listCover}><BookCover book={item} size="mini" showProgress={false} /></View>
      <View style={{ flex: 1, marginLeft: 14 }}>
        <Text style={styles.listTitle} numberOfLines={1}>
          {item.pinned ? '📌 ' : ''}{item.title}
        </Text>
        <Text style={styles.listMeta} numberOfLines={1}>
          {[item.author || '未知作者', item.category || '未分类',
            STATUS_LABEL[bookStatus(item)], progressText(item)].join(' · ')}
        </Text>
        <Text style={styles.listMeta}>
          {lastReadTime(item) && bookStatus(item) !== 'todo'
            ? '最近阅读 ' + relativeTime(lastReadTime(item))
            : '添加于 ' + relativeTime(item.addedAt)}
        </Text>
      </View>
      {selectMode && (
        <View style={[styles.checkBadge, styles.checkBadgeList, selected.has(item.id) && styles.checkBadgeOn]}>
          <Text style={styles.checkText}>{selected.has(item.id) ? '✓' : ''}</Text>
        </View>
      )}
    </TouchableOpacity>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View>
          <Text style={styles.logo}>书架</Text>
          <Text style={styles.subLogo}>知阅 AI · 共 {books.length} 本</Text>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity style={styles.iconBtn} onPress={chooseSort} hitSlop={6}>
            <Text style={styles.iconBtnText}>排序</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.iconBtn} hitSlop={6}
            onPress={() => onSettingsChange({ ...settings, shelfView: view === 'grid' ? 'list' : 'grid' })}>
            <Text style={styles.iconBtnText}>{view === 'grid' ? '列表' : '网格'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.addBtn} onPress={pickFile} disabled={importing}>
            <Text style={styles.addIcon}>＋</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.searchWrap}>
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput style={styles.search} placeholder="搜索书名或作者"
          placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}
        contentContainerStyle={{ paddingLeft: 20, paddingRight: 36, paddingVertical: 3, alignItems: 'center' }}>
        {STATUS_FILTERS.map(s => (
          <TouchableOpacity key={s.key} onPress={() => setStatus(s.key)}
            style={[styles.catChip, status === s.key && styles.catChipOn]}>
            <Text style={[styles.catText, status === s.key && styles.catTextOn]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
        <View style={styles.chipDivider} />
        {cats.map(c => (
          <TouchableOpacity key={c} onPress={() => setCategory(category === c ? '全部' : c)}
            style={[styles.catChip, category === c && styles.catChipOn]}>
            <Text style={[styles.catText, category === c && styles.catTextOn]}>{c}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <FlatList
        key={view}
        data={shown}
        keyExtractor={b => b.id}
        numColumns={view === 'grid' ? 3 : 1}
        contentContainerStyle={view === 'grid' ? styles.grid : styles.list}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyMark}>知</Text>
            <Text style={styles.emptyTitle}>{books.length ? '没有符合条件的书' : '书架还是空的'}</Text>
            <Text style={styles.emptyHint}>
              {books.length ? '换个筛选或搜索词试试'
                : '导入 EPUB / TXT / DOCX / HTML / Markdown\n或去「发现」页用你添加的书源找书'}
            </Text>
            {!books.length && (
              <TouchableOpacity style={styles.emptyBtn} onPress={pickFile}>
                <Text style={styles.emptyBtnText}>导入第一本书</Text>
              </TouchableOpacity>
            )}
          </View>
        }
        renderItem={view === 'grid' ? renderGridItem : renderListItem}
      />

      {selectMode && (
        <View style={styles.batchBar}>
          <Text style={styles.batchCount}>已选 {selected.size} 本</Text>
          <TouchableOpacity onPress={() => setBookCategory(selectedIds, exitSelect)}
            disabled={!selected.size}>
            <Text style={[styles.batchBtn, !selected.size && styles.batchBtnOff]}>移动分类</Text>
          </TouchableOpacity>
          <TouchableOpacity disabled={!selected.size}
            onPress={async () => { await updateBooks(selectedIds, { finished: true }); exitSelect(); refresh(); }}>
            <Text style={[styles.batchBtn, !selected.size && styles.batchBtnOff]}>标记已读完</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={batchDelete} disabled={!selected.size}>
            <Text style={[styles.batchBtn, styles.batchDanger, !selected.size && styles.batchBtnOff]}>删除</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={exitSelect}>
            <Text style={styles.batchBtn}>完成</Text>
          </TouchableOpacity>
        </View>
      )}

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
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end',
            paddingHorizontal: 22 },
  logo: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1 },
  subLogo: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBtn: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 16, backgroundColor: '#EFE9DA' },
  iconBtnText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  addBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: COLORS.accent,
            alignItems: 'center', justifyContent: 'center' },
  addIcon: { color: '#fff', fontSize: 22, lineHeight: 31, fontWeight: '600' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 18,
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 12 },
  searchIcon: { fontSize: 17, lineHeight: 24, color: COLORS.faint, marginRight: 6 },
  search: { flex: 1, paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  chipRow: { marginTop: 12, height: 48, flexGrow: 0, flexShrink: 0 },
  catChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, marginRight: 8,
             backgroundColor: '#EFE9DA' },
  catChipOn: { backgroundColor: COLORS.accent },
  catText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  catTextOn: { color: '#fff', fontWeight: '600' },
  chipDivider: { width: 1, height: 20, backgroundColor: COLORS.line, marginRight: 8, alignSelf: 'center' },
  grid: { paddingHorizontal: 14, paddingTop: 18, paddingBottom: 120 },
  cell: { width: '33.3%', paddingHorizontal: 7, marginBottom: 22 },
  bookTitle: { marginTop: 8, fontSize: 13, lineHeight: 18, color: COLORS.ink },
  progress: { fontSize: 11, lineHeight: 15, color: COLORS.faint, marginTop: 2 },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 120 },
  listItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
              borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
              padding: 14, marginBottom: 12 },
  listCover: { width: 36 },
  listTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  listMeta: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  pinBadge: { position: 'absolute', top: 6, right: 6, backgroundColor: COLORS.gold, color: '#fff',
              fontSize: 10, lineHeight: 14, fontWeight: '700', paddingHorizontal: 6, paddingVertical: 3,
              borderRadius: 8, overflow: 'hidden' },
  checkBadge: { position: 'absolute', top: 6, left: 6, width: 26, height: 26, borderRadius: 13,
                borderWidth: 2, borderColor: '#fff', backgroundColor: 'rgba(38,34,28,0.35)',
                alignItems: 'center', justifyContent: 'center' },
  checkBadgeList: { position: 'relative', top: 0, left: 0, borderColor: COLORS.faint,
                    backgroundColor: 'transparent', marginLeft: 10 },
  checkBadgeOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  checkText: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '700' },
  emptyWrap: { alignItems: 'center', paddingTop: 80, paddingHorizontal: 40 },
  emptyMark: { fontSize: 72, lineHeight: 90, fontWeight: '700', color: '#E0D6BE' },
  emptyTitle: { fontSize: 18, lineHeight: 25, fontWeight: '600', color: COLORS.ink, marginTop: 14 },
  emptyHint: { fontSize: 13, lineHeight: 21, color: COLORS.sub, textAlign: 'center', marginTop: 8 },
  emptyBtn: { marginTop: 24, backgroundColor: COLORS.accent, borderRadius: 24,
              paddingHorizontal: 30, paddingVertical: 13 },
  emptyBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  batchBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              backgroundColor: '#FFFDF7', borderTopWidth: 0.5, borderTopColor: COLORS.line,
              paddingHorizontal: 18, paddingVertical: 14 },
  batchCount: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  batchBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '600' },
  batchDanger: { color: COLORS.danger },
  batchBtnOff: { color: COLORS.faint },
  importingMask: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(38,34,28,0.35)',
                   alignItems: 'center', justifyContent: 'center' },
  importingCard: { backgroundColor: '#FFFDF7', borderRadius: 18, padding: 28, alignItems: 'center',
                   width: 230 },
  importingText: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink, marginTop: 16 },
  importingHint: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 6 },
});
