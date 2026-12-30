import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView, Modal, Share, Platform,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import {
  listBooks, importBook, deleteBook, deleteBooks, updateBook, updateBooks, loadBookContent,
} from '../core/store';
import { sortBooks, filterBooks, bookStatus, STATUS_LABEL, relativeTime, lastReadTime } from '../core/library';
import {
  continueReadingBook, continueReadingModel, progressBadge, syncBadge,
  groupBooksBySeries, shelfRows, seriesSummary,
  findDuplicateCandidates, createImportQueue, nextQueued, startQueueItem,
  completeQueueItem, failQueueItem, cancelQueueItem, cancelPendingQueue,
  retryFailedQueue, queueSummary, QUEUE_STATUS_LABEL,
  activeFilterCount, validateBookEdit, coverFileName, bookDetailRows,
  buildBookExportText, exportFileName,
} from '../core/shelf068';
import BookCover from '../components/BookCover';
import { COLORS, formatChars } from '../theme';

const CATEGORIES = ['未分类', '小说', '社科', '科技', '商业', '其他'];
const STATUS_FILTERS = [
  { key: 'all', label: '全部' }, { key: 'reading', label: '阅读中' },
  { key: 'finished', label: '已读完' }, { key: 'todo', label: '待读' },
];
const SORTS = [
  { key: 'recentRead', label: '最近阅读' }, { key: 'recentAdded', label: '最近添加' },
  { key: 'title', label: '书名' },
];

/**
 * 书架（v0.6.8 八项）：继续阅读大卡 / 封面进度与同步角标 / 筛选收起 /
 * 长按菜单补全（改名作者、换封面、导出、详情）/ 系列折叠 / 重复检测 /
 * 导入队列。新增可选 props（不传也能用，见报告集成清单）：
 * - fileSyncedFps: string[] 已同步文件指纹清单（同步角标判「已同步」）
 * - syncEnabled: boolean 同步是否开启（false 时角标恒为仅本地/正文未下载）
 * - onExportBook(book): 自定义导出（如系统文件分享）；不传走内置文本导出
 * - onChangeCover(book): 自定义换封面；不传走内置选图存本地
 * - onDownloadBook(book): 正文未下载时点击继续阅读的下载回调；不传走 onOpen（App 层已有提示）
 */
export default function BookshelfScreen({
  settings, onSettingsChange, onOpen, onListen, onAiAssist, onRoundtable, refreshKey,
  fileSyncedFps = [], syncEnabled, onExportBook, onChangeCover, onDownloadBook,
}) {
  const [books, setBooks] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [status, setStatus] = useState('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [collapsedSeries, setCollapsedSeries] = useState(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [importQueue, setImportQueue] = useState([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const queueRef = useRef([]);
  const [editState, setEditState] = useState(null); // {book,title,author,error,saving}
  const [detailState, setDetailState] = useState(null); // {book,rows}

  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const view = settings.shelfView || 'grid';
  const sort = settings.shelfSort || 'recentRead';
  const shown = useMemo(
    () => sortBooks(filterBooks(books, { status, category, query }), sort),
    [books, status, category, query, sort]);
  const cats = [...new Set(books.map(b => b.category || '未分类'))].filter(c => c !== '全部');
  const filterCount = activeFilterCount({ status, category, query });
  const continueModel = useMemo(() => {
    if (query.trim() || status !== 'all' || category !== '全部' || selectMode) return null;
    return continueReadingModel(continueReadingBook(books));
  }, [books, query, status, category, selectMode]);
  const rows = useMemo(
    () => shelfRows(groupBooksBySeries(shown), collapsedSeries, view === 'grid' ? 3 : 1),
    [shown, collapsedSeries, view]);
  const qSummary = queueSummary(importQueue);
  const importing = qSummary.queued + qSummary.importing > 0;

  const setQueue = next => { queueRef.current = next; setImportQueue(next); };

  /* ---------- 6+7 导入：重复检测提示合并 + 队列逐本进度/失败原因/可取消 ---------- */
  const askDuplicate = (candidate, fileName) => new Promise(resolve => {
    Alert.alert('可能已在书架中',
      '《' + candidate.book.title + '》' + (candidate.book.author ? '（' + candidate.book.author + '）' : '') +
      ' 与「' + fileName + '」' + candidate.reason + '。\n合并将保留原书的进度与笔记，跳过本次导入。',
      [
        { text: '合并（跳过导入）', onPress: () => resolve('merge') },
        { text: '仍要导入', onPress: () => resolve('import') },
        { text: '跳过这本', style: 'cancel', onPress: () => resolve('skip') },
      ], { cancelable: false });
  });

  const runImportQueue = async () => {
    let localBooks = await listBooks();
    for (;;) {
      const next = nextQueued(queueRef.current);
      if (!next) break;
      setQueue(startQueueItem(queueRef.current, next.id));
      try {
        const candidates = findDuplicateCandidates({ fileName: next.name }, localBooks);
        if (candidates.length) {
          const choice = await askDuplicate(candidates[0], next.name);
          // 弹窗期间用户可能已取消排队项；本项已在导入中，仍按选择处理
          if (choice === 'merge') {
            setQueue(completeQueueItem(queueRef.current, next.id,
              { duplicate: true, bookTitle: candidates[0].book.title }));
            continue;
          }
          if (choice === 'skip') {
            setQueue(cancelQueueItem(
              queueRef.current.map(it => (it.id === next.id ? { ...it, status: 'queued' } : it)),
              next.id));
            continue;
          }
        }
        const { book, duplicate } = await importBook(next.uri, next.name);
        localBooks = await listBooks();
        setQueue(completeQueueItem(queueRef.current, next.id,
          { duplicate, bookTitle: book.title }));
      } catch (e) {
        setQueue(failQueueItem(queueRef.current, next.id, e.message));
      }
      await refresh();
    }
    await refresh();
  };

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ['*/*'], copyToCacheDirectory: true, multiple: true,
    });
    if (res.canceled) return;
    const queue = createImportQueue(res.assets.map((f, i) => ({
      id: 'imp-' + Date.now() + '-' + i, name: f.name, uri: f.uri, size: f.size,
    })));
    setQueue(queue);
    setQueueOpen(true);
    runImportQueue();
  };

  const retryFailed = () => {
    setQueue(retryFailedQueue(queueRef.current));
    runImportQueue();
  };

  /* ---------- 4 长按菜单补全 ---------- */
  const setBookCategory = (ids, after) => {
    Alert.alert('移动到分类', '', [
      ...CATEGORIES.map(c => ({
        text: c,
        onPress: async () => { await updateBooks(ids, { category: c }); after && after(); refresh(); },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  const changeCover = async book => {
    if (onChangeCover) { await onChangeCover(book); refresh(); return; }
    const res = await DocumentPicker.getDocumentAsync({
      type: ['image/*'], copyToCacheDirectory: true, multiple: false,
    });
    if (res.canceled) return;
    const asset = res.assets[0];
    const name = coverFileName(book.id, asset.name || asset.uri, asset.mimeType);
    if (!name) {
      Alert.alert('不支持的图片格式', '请选择 JPG / PNG / WebP / GIF 图片');
      return;
    }
    try {
      const dir = FileSystem.documentDirectory + 'covers/';
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
      await FileSystem.copyAsync({ from: asset.uri, to: dir + name });
      await updateBook(book.id, { coverFile: name });
      if (book.coverFile && book.coverFile !== name) {
        await FileSystem.deleteAsync(dir + book.coverFile, { idempotent: true }).catch(() => {});
      }
      await refresh();
      Alert.alert('封面已更换', '《' + book.title + '》的新封面已保存到本机');
    } catch (e) {
      Alert.alert('换封面失败', e.message);
    }
  };

  const exportBook = async book => {
    if (onExportBook) { await onExportBook(book); return; }
    if (book.syncedOnly) {
      Alert.alert('正文未下载', '这本书只有同步占位，先下载或导入正文再导出');
      return;
    }
    try {
      const content = await loadBookContent(book.id);
      const text = buildBookExportText(book, content);
      if (Platform.OS === 'ios') {
        const dest = FileSystem.cacheDirectory + exportFileName(book);
        await FileSystem.writeAsStringAsync(dest, text);
        await Share.share({ title: book.title, url: dest });
      } else if (text.length > 100000) {
        Alert.alert('整本太长，系统分享发不出',
          '安卓系统分享对文本长度有限制。这本书共 ' + formatChars(book.chars) +
          '，请用「设置 → 备份导出」整库导出，或等文件分享接入后再单本导出。');
      } else {
        await Share.share({ title: book.title, message: text });
      }
    } catch (e) {
      Alert.alert('导出失败', e.message);
    }
  };

  const showDetail = async book => {
    let fileSize = null;
    if (!book.syncedOnly) {
      try {
        const info = await FileSystem.getInfoAsync(
          FileSystem.documentDirectory + 'books/' + book.id + '.json');
        if (info.exists) fileSize = info.size;
      } catch (e) { /* 读不到就如实暂无记录 */ }
    }
    setDetailState({ book, rows: bookDetailRows(book, { fileSize, fileSyncedFps, syncEnabled }) });
  };

  const saveEdit = async () => {
    if (!editState || editState.saving) return;
    const v = validateBookEdit(editState);
    if (!v.ok) { setEditState({ ...editState, error: v.error }); return; }
    setEditState({ ...editState, saving: true, error: '' });
    try {
      await updateBook(editState.book.id, v.patch);
      setEditState(null);
      await refresh();
    } catch (e) {
      setEditState({ ...editState, saving: false, error: '保存失败：' + e.message });
    }
  };

  const bookMenu = book => {
    if (selectMode) return toggleSelect(book.id);
    const st = bookStatus(book);
    Alert.alert(book.title,
      (book.author || '未知作者') + ' · ' + (book.chapters || 0) + ' 章 · ' + formatChars(book.chars) +
      ' · ' + STATUS_LABEL[st] + ' · ' + syncBadge(book, { fileSyncedFps, syncEnabled }).label, [
        { text: '开始阅读', onPress: () => onOpen(book) },
        { text: '听书', onPress: () => onListen(book) },
        { text: '改书名 / 作者', onPress: () => setEditState({
          book, title: book.title || '', author: book.author || '', error: '', saving: false }) },
        { text: '换封面', onPress: () => changeCover(book) },
        { text: '移动分类', onPress: () => setBookCategory([book.id]) },
        { text: '导出文本', onPress: () => exportBook(book) },
        { text: '详情', onPress: () => showDetail(book) },
        { text: 'AI 辅助（导读/观点/计划）', onPress: () => onAiAssist && onAiAssist(book) },
        { text: '书架圆桌会（多书辩论）', onPress: () => onRoundtable && onRoundtable() },
        { text: book.pinned ? '取消置顶' : '置顶',
          onPress: async () => { await updateBook(book.id, { pinned: !book.pinned }); refresh(); } },
        { text: book.finished ? '取消已读完标记' : '标记已读完',
          onPress: async () => { await updateBook(book.id, { finished: !book.finished }); refresh(); } },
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

  const toggleSeries = key => {
    setCollapsedSeries(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  /* ---------- 渲染 ---------- */
  const renderGridCell = item => {
    const badge = progressBadge(item);
    const sync = syncBadge(item, { fileSyncedFps, syncEnabled });
    return (
      <TouchableOpacity key={item.id} style={styles.cell} activeOpacity={0.85}
        onPress={() => (selectMode ? toggleSelect(item.id) : onOpen(item))}
        onLongPress={() => bookMenu(item)}>
        <View>
          <BookCover book={item} showProgress={false} />
          {/* 2 封面底部进度条 + 百分比；已读完打勾；未开始不显示 */}
          {badge.showBar && (
            <View style={styles.coverProgressTrack}>
              <View style={[styles.coverProgressFill, { width: badge.percent + '%' }]} />
            </View>
          )}
          {badge.kind === 'reading' && (
            <Text style={styles.percentBadge}>{badge.percent}%</Text>
          )}
          {badge.check && <Text style={styles.doneBadge}>✓</Text>}
          {/* 8 同步状态角标 */}
          {!selectMode && (
            <Text style={[styles.syncBadge,
              sync.kind === 'missing' && styles.syncBadgeMissing,
              sync.kind === 'local' && styles.syncBadgeLocal]}>{sync.label}</Text>
          )}
          {item.pinned && <Text style={styles.pinBadge}>置顶</Text>}
          {selectMode && (
            <View style={[styles.checkBadge, selected.has(item.id) && styles.checkBadgeOn]}>
              <Text style={styles.checkText}>{selected.has(item.id) ? '✓' : ''}</Text>
            </View>
          )}
        </View>
        <Text style={styles.bookTitle} numberOfLines={2}>{item.title}</Text>
        <Text style={styles.progress}>{badge.label}</Text>
      </TouchableOpacity>
    );
  };

  const renderListItem = item => {
    const badge = progressBadge(item);
    const sync = syncBadge(item, { fileSyncedFps, syncEnabled });
    return (
      <TouchableOpacity key={item.id} style={styles.listItem} activeOpacity={0.85}
        onPress={() => (selectMode ? toggleSelect(item.id) : onOpen(item))}
        onLongPress={() => bookMenu(item)}>
        <View style={styles.listCover}><BookCover book={item} size="mini" showProgress={false} /></View>
        <View style={{ flex: 1, marginLeft: 14 }}>
          <Text style={styles.listTitle} numberOfLines={1}>
            {item.pinned ? '📌 ' : ''}{item.title}
          </Text>
          <Text style={styles.listMeta} numberOfLines={1}>
            {[item.author || '未知作者', item.category || '未分类',
              STATUS_LABEL[bookStatus(item)], badge.label, sync.label].join(' · ')}
          </Text>
          {badge.showBar && (
            <View style={styles.listProgressTrack}>
              <View style={[styles.listProgressFill, { width: badge.percent + '%' }]} />
            </View>
          )}
          <Text style={styles.listMeta}>
            {lastReadTime(item) && bookStatus(item) !== 'todo'
              ? '最近阅读 ' + relativeTime(lastReadTime(item))
              : '添加于 ' + relativeTime(item.addedAt)}
          </Text>
        </View>
        {badge.check && <Text style={styles.doneBadgeList}>✓</Text>}
        {selectMode && (
          <View style={[styles.checkBadge, styles.checkBadgeList, selected.has(item.id) && styles.checkBadgeOn]}>
            <Text style={styles.checkText}>{selected.has(item.id) ? '✓' : ''}</Text>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  const renderRow = ({ item: row }) => {
    if (row.type === 'seriesHeader') {
      const sum = seriesSummary(row.group);
      return (
        <TouchableOpacity style={styles.seriesHeader} activeOpacity={0.85}
          onPress={() => toggleSeries(row.key)}>
          <View style={{ flex: 1 }}>
            <Text style={styles.seriesName} numberOfLines={1}>
              {row.collapsed ? '▸ ' : '▾ '}{row.group.name}
            </Text>
            <Text style={styles.seriesMeta}>
              共 {sum.count} 册 · 已读完 {sum.finished} 册 · 整体 {sum.percent}%
            </Text>
          </View>
          <Text style={styles.seriesToggle}>{row.collapsed ? '展开' : '收起'}</Text>
        </TouchableOpacity>
      );
    }
    if (view === 'grid') {
      return <View style={styles.gridRow}>{row.books.map(renderGridCell)}</View>;
    }
    return <View>{row.books.map(renderListItem)}</View>;
  };

  /* 1 顶部继续阅读大卡 */
  const continueCard = continueModel ? (
    <TouchableOpacity style={styles.continueCard} activeOpacity={0.88}
      onPress={() => (continueModel.missingContent && onDownloadBook
        ? onDownloadBook(continueModel.book) : onOpen(continueModel.book))}>
      <View style={styles.continueCover}>
        <BookCover book={continueModel.book} size="small" showProgress={false} />
      </View>
      <View style={{ flex: 1, marginLeft: 16 }}>
        <Text style={styles.continueLabel}>继续阅读</Text>
        <Text style={styles.continueTitle} numberOfLines={1}>{continueModel.book.title}</Text>
        <Text style={styles.continueMeta} numberOfLines={1}>
          {continueModel.positionLabel} · {relativeTime(continueModel.lastReadAt)}
          {continueModel.missingContent ? ' · 正文未下载' : ''}
        </Text>
        <View style={styles.continueTrack}>
          <View style={[styles.continueFill, { width: continueModel.percent + '%' }]} />
        </View>
      </View>
      <View style={styles.continueBtn}>
        <Text style={styles.continueBtnText}>
          {continueModel.missingContent && onDownloadBook ? '下载' : continueModel.percent + '%'}
        </Text>
      </View>
    </TouchableOpacity>
  ) : null;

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

      {/* 3 压缩固定筛选区：搜索常驻，状态/分类收进筛选按钮 */}
      <View style={styles.searchRow}>
        <View style={styles.searchWrap}>
          <Text style={styles.searchIcon}>⌕</Text>
          <TextInput style={styles.search} placeholder="搜索书名或作者"
            placeholderTextColor={COLORS.faint} value={query} onChangeText={setQuery} />
          {!!query && (
            <TouchableOpacity onPress={() => setQuery('')} hitSlop={8}>
              <Text style={styles.clearQuery}>✕</Text>
            </TouchableOpacity>
          )}
        </View>
        <TouchableOpacity style={[styles.filterBtn, filterOpen && styles.filterBtnOn]}
          onPress={() => setFilterOpen(!filterOpen)} hitSlop={6}>
          <Text style={[styles.filterBtnText, filterOpen && styles.filterBtnTextOn]}>
            筛选{filterCount ? ' · ' + filterCount : ''} {filterOpen ? '▴' : '▾'}
          </Text>
        </TouchableOpacity>
      </View>
      {!filterOpen && (status !== 'all' || category !== '全部') && (
        <View style={styles.activeFilterRow}>
          <Text style={styles.activeFilterText} numberOfLines={1}>
            正在看：{[
              status !== 'all' ? STATUS_FILTERS.find(s => s.key === status).label : '',
              category !== '全部' ? category : '',
            ].filter(Boolean).join(' · ')}（{shown.length} 本）
          </Text>
          <TouchableOpacity hitSlop={8}
            onPress={() => { setStatus('all'); setCategory('全部'); }}>
            <Text style={styles.clearFilter}>清除</Text>
          </TouchableOpacity>
        </View>
      )}
      {filterOpen && (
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
      )}

      <FlatList
        key={view}
        data={shown.length ? rows : []}
        keyExtractor={r => r.key}
        contentContainerStyle={view === 'grid' ? styles.grid : styles.list}
        ListHeaderComponent={continueCard}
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
        renderItem={renderRow}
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

      {/* 导入队列浮条（关掉面板后仍可回看进度） */}
      {importQueue.length > 0 && !queueOpen && (
        <TouchableOpacity style={styles.queueBar} activeOpacity={0.9} onPress={() => setQueueOpen(true)}>
          {importing && <ActivityIndicator size="small" color="#fff" />}
          <Text style={styles.queueBarText}>
            {importing
              ? '导入中 ' + qSummary.settled + '/' + qSummary.total + '，点开看队列'
              : '导入完成：成功 ' + qSummary.done + ' · 已在书架 ' + qSummary.duplicate +
                (qSummary.failed ? ' · 失败 ' + qSummary.failed : '')}
          </Text>
        </TouchableOpacity>
      )}

      {/* 7 导入队列面板 */}
      <Modal visible={queueOpen} transparent animationType="slide"
        onRequestClose={() => setQueueOpen(false)}>
        <View style={styles.modalMask}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>
              导入队列 {qSummary.settled}/{qSummary.total}
            </Text>
            <Text style={styles.sheetSub}>
              成功 {qSummary.done} · 已在书架 {qSummary.duplicate} · 失败 {qSummary.failed}
              {qSummary.cancelled ? ' · 已取消 ' + qSummary.cancelled : ''}
            </Text>
            <ScrollView style={{ maxHeight: 360 }}>
              {importQueue.map(it => (
                <View key={it.id} style={styles.queueItem}>
                  {it.status === 'importing'
                    ? <ActivityIndicator size="small" color={COLORS.accent} />
                    : <Text style={[styles.queueStatus,
                        it.status === 'failed' && styles.queueStatusBad,
                        it.status === 'done' && styles.queueStatusOk]}>
                        {QUEUE_STATUS_LABEL[it.status]}
                      </Text>}
                  <View style={{ flex: 1, marginLeft: 10 }}>
                    <Text style={styles.queueName} numberOfLines={1}>
                      {it.bookTitle ? '《' + it.bookTitle + '》' : it.name}
                    </Text>
                    {!!it.error && <Text style={styles.queueError} numberOfLines={2}>{it.error}</Text>}
                  </View>
                  {it.status === 'queued' && (
                    <TouchableOpacity hitSlop={8}
                      onPress={() => setQueue(cancelQueueItem(queueRef.current, it.id))}>
                      <Text style={styles.queueCancel}>取消</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </ScrollView>
            <View style={styles.sheetActions}>
              {qSummary.queued > 0 && (
                <TouchableOpacity onPress={() => setQueue(cancelPendingQueue(queueRef.current))}>
                  <Text style={styles.sheetBtnDanger}>取消排队中的</Text>
                </TouchableOpacity>
              )}
              {qSummary.failed > 0 && !importing && (
                <TouchableOpacity onPress={retryFailed}>
                  <Text style={styles.sheetBtn}>重试失败的</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={() => { setQueueOpen(false); if (!importing) setQueue([]); }}>
                <Text style={styles.sheetBtn}>{importing ? '后台继续' : '关闭'}</Text>
              </TouchableOpacity>
            </View>
            {importing && (
              <Text style={styles.sheetHint}>正在导入的一本无法中断，排队中的可取消</Text>
            )}
          </View>
        </View>
      </Modal>

      {/* 4 改书名/作者 */}
      <Modal visible={!!editState} transparent animationType="fade"
        onRequestClose={() => setEditState(null)}>
        <View style={styles.modalMaskCenter}>
          <View style={styles.dialog}>
            <Text style={styles.sheetTitle}>改书名 / 作者</Text>
            <Text style={styles.fieldLabel}>书名</Text>
            <TextInput style={styles.field} value={editState ? editState.title : ''}
              onChangeText={t => setEditState({ ...editState, title: t, error: '' })}
              placeholder="书名" placeholderTextColor={COLORS.faint} />
            <Text style={styles.fieldLabel}>作者</Text>
            <TextInput style={styles.field} value={editState ? editState.author : ''}
              onChangeText={t => setEditState({ ...editState, author: t, error: '' })}
              placeholder="作者（可留空）" placeholderTextColor={COLORS.faint} />
            {!!(editState && editState.error) && (
              <Text style={styles.queueError}>{editState.error}</Text>
            )}
            <View style={styles.sheetActions}>
              <TouchableOpacity onPress={() => setEditState(null)} disabled={editState && editState.saving}>
                <Text style={styles.sheetBtnSub}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={saveEdit} disabled={editState && editState.saving}>
                <Text style={styles.sheetBtn}>{editState && editState.saving ? '保存中…' : '保存'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* 4 书籍详情 */}
      <Modal visible={!!detailState} transparent animationType="slide"
        onRequestClose={() => setDetailState(null)}>
        <View style={styles.modalMask}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle} numberOfLines={2}>
              {detailState ? detailState.book.title : ''}
            </Text>
            <ScrollView style={{ maxHeight: 420 }}>
              {(detailState ? detailState.rows : []).map(r => (
                <View key={r.label} style={styles.detailRow}>
                  <Text style={styles.detailLabel}>{r.label}</Text>
                  <Text style={styles.detailValue}>{r.value}</Text>
                </View>
              ))}
            </ScrollView>
            <View style={styles.sheetActions}>
              <TouchableOpacity onPress={() => setDetailState(null)}>
                <Text style={styles.sheetBtn}>关闭</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
  searchRow: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 14, gap: 10 },
  searchWrap: { flex: 1, flexDirection: 'row', alignItems: 'center',
                backgroundColor: '#EFE9DA', borderRadius: 12, paddingHorizontal: 12 },
  searchIcon: { fontSize: 17, lineHeight: 24, color: COLORS.faint, marginRight: 6 },
  search: { flex: 1, paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  clearQuery: { fontSize: 13, color: COLORS.faint, paddingHorizontal: 4 },
  filterBtn: { paddingHorizontal: 14, paddingVertical: 11, borderRadius: 12, backgroundColor: '#EFE9DA' },
  filterBtnOn: { backgroundColor: COLORS.accent },
  filterBtnText: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '600' },
  filterBtnTextOn: { color: '#fff' },
  activeFilterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                     paddingHorizontal: 22, marginTop: 8 },
  activeFilterText: { flex: 1, fontSize: 12, lineHeight: 17, color: COLORS.sub },
  clearFilter: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '600', marginLeft: 12 },
  chipRow: { marginTop: 10, height: 48, flexGrow: 0, flexShrink: 0 },
  catChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, marginRight: 8,
             backgroundColor: '#EFE9DA' },
  catChipOn: { backgroundColor: COLORS.accent },
  catText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  catTextOn: { color: '#fff', fontWeight: '600' },
  chipDivider: { width: 1, height: 20, backgroundColor: COLORS.line, marginRight: 8, alignSelf: 'center' },
  grid: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 120 },
  gridRow: { flexDirection: 'row' },
  cell: { width: '33.3%', paddingHorizontal: 7, marginBottom: 22 },
  bookTitle: { marginTop: 8, fontSize: 13, lineHeight: 18, color: COLORS.ink },
  progress: { fontSize: 11, lineHeight: 15, color: COLORS.faint, marginTop: 2 },
  coverProgressTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4,
                        backgroundColor: 'rgba(38,34,28,0.35)', borderBottomLeftRadius: 5,
                        borderBottomRightRadius: 5, overflow: 'hidden' },
  coverProgressFill: { height: 4, backgroundColor: '#E8C87E' },
  percentBadge: { position: 'absolute', right: 5, bottom: 8, backgroundColor: 'rgba(26,60,52,0.85)',
                  color: '#fff', fontSize: 10, lineHeight: 14, fontWeight: '700',
                  paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  doneBadge: { position: 'absolute', right: 5, bottom: 8, width: 22, height: 22, borderRadius: 11,
               backgroundColor: COLORS.accent, color: '#fff', fontSize: 13, lineHeight: 22,
               fontWeight: '700', textAlign: 'center', overflow: 'hidden' },
  doneBadgeList: { width: 24, height: 24, borderRadius: 12, backgroundColor: COLORS.accent,
                   color: '#fff', fontSize: 14, lineHeight: 24, fontWeight: '700',
                   textAlign: 'center', overflow: 'hidden', marginLeft: 10 },
  syncBadge: { position: 'absolute', top: 6, left: 6, backgroundColor: 'rgba(26,60,52,0.85)',
               color: '#fff', fontSize: 9, lineHeight: 13, fontWeight: '600',
               paddingHorizontal: 5, paddingVertical: 2, borderRadius: 7, overflow: 'hidden' },
  syncBadgeLocal: { backgroundColor: 'rgba(138,131,120,0.85)' },
  syncBadgeMissing: { backgroundColor: 'rgba(179,64,46,0.9)' },
  list: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 120 },
  listItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
              borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
              padding: 14, marginBottom: 12 },
  listCover: { width: 36 },
  listTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  listMeta: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  listProgressTrack: { height: 4, borderRadius: 2, backgroundColor: '#EFE9DA', marginTop: 7 },
  listProgressFill: { height: 4, borderRadius: 2, backgroundColor: COLORS.gold },
  seriesHeader: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.accentSoft,
                  borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10,
                  marginHorizontal: 6, marginBottom: 14 },
  seriesName: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: COLORS.accent },
  seriesMeta: { fontSize: 11, lineHeight: 16, color: COLORS.sub, marginTop: 2 },
  seriesToggle: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '600', marginLeft: 12 },
  continueCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
                  borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line,
                  padding: 14, marginHorizontal: 6, marginBottom: 18 },
  continueCover: { width: 54 },
  continueLabel: { fontSize: 11, lineHeight: 15, color: COLORS.gold, fontWeight: '700', letterSpacing: 1 },
  continueTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink, marginTop: 3 },
  continueMeta: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  continueTrack: { height: 5, borderRadius: 3, backgroundColor: '#EFE9DA', marginTop: 9 },
  continueFill: { height: 5, borderRadius: 3, backgroundColor: COLORS.accent },
  continueBtn: { marginLeft: 14, backgroundColor: COLORS.accent, borderRadius: 18,
                 paddingHorizontal: 14, paddingVertical: 9 },
  continueBtnText: { color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '700' },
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
  queueBar: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: COLORS.accent,
              marginHorizontal: 16, marginBottom: 14, borderRadius: 14,
              paddingHorizontal: 16, paddingVertical: 13 },
  queueBarText: { flex: 1, color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '600' },
  modalMask: { flex: 1, backgroundColor: 'rgba(38,34,28,0.4)', justifyContent: 'flex-end' },
  modalMaskCenter: { flex: 1, backgroundColor: 'rgba(38,34,28,0.4)',
                     justifyContent: 'center', paddingHorizontal: 28 },
  sheet: { backgroundColor: '#FFFDF7', borderTopLeftRadius: 20, borderTopRightRadius: 20,
           paddingHorizontal: 22, paddingTop: 20, paddingBottom: 28 },
  dialog: { backgroundColor: '#FFFDF7', borderRadius: 18, paddingHorizontal: 22,
            paddingTop: 20, paddingBottom: 20 },
  sheetTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink },
  sheetSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4, marginBottom: 10 },
  sheetHint: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 10 },
  sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 26, marginTop: 18 },
  sheetBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '700' },
  sheetBtnSub: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
  sheetBtnDanger: { fontSize: 15, lineHeight: 21, color: COLORS.danger, fontWeight: '600' },
  queueItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9,
               borderTopWidth: 0.5, borderTopColor: COLORS.line },
  queueStatus: { fontSize: 11, lineHeight: 15, color: COLORS.sub, width: 52, textAlign: 'center' },
  queueStatusOk: { color: COLORS.accent, fontWeight: '700' },
  queueStatusBad: { color: COLORS.danger, fontWeight: '700' },
  queueName: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  queueError: { fontSize: 12, lineHeight: 17, color: COLORS.danger, marginTop: 3 },
  queueCancel: { fontSize: 13, lineHeight: 18, color: COLORS.danger, fontWeight: '600', marginLeft: 10 },
  fieldLabel: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 14, marginBottom: 6 },
  field: { backgroundColor: '#EFE9DA', borderRadius: 10, paddingHorizontal: 12,
           paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 10,
               borderTopWidth: 0.5, borderTopColor: COLORS.line },
  detailLabel: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  detailValue: { fontSize: 13, lineHeight: 18, color: COLORS.ink, fontWeight: '600',
                 flexShrink: 1, textAlign: 'right', marginLeft: 20 },
});
