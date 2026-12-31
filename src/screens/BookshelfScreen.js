import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  ActivityIndicator, ScrollView, Modal, Share, Platform, Switch, Pressable,
  PanResponder,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  listBooks, importBook, deleteBook, deleteBooks, updateBook, updateBooks, loadBookContent,
  loadStats, loadVocab,
} from '../core/store';
import { sortBooks, filterBooks, bookStatus, STATUS_LABEL, relativeTime, lastReadTime } from '../core/library';
import {
  progressBadge, syncBadge,
  groupBooksBySeries, shelfRows, seriesSummary,
  findDuplicateCandidates, createImportQueue, nextQueued, startQueueItem,
  completeQueueItem, failQueueItem, cancelQueueItem, cancelPendingQueue,
  retryFailedQueue, queueSummary, QUEUE_STATUS_LABEL,
  validateBookEdit, coverFileName, bookDetailRows,
  buildBookExportText, exportFileName,
} from '../core/shelf068';
import {
  readingSpeed, estimateRemaining, inReadingBooks,
  dailyReview, seededPick, orderQueue, moveInQueue, nextBookRecommendation,
  deriveReadingHistory, applyHistoryTombstones, groupReadingHistory, historyEntryKey,
  buildRecapInput, recapPrompt, recapCostNote,
} from '../core/reading068';
import { askAi, isAiConfigured } from '../core/ai';
import { formatDuration } from '../core/stats';
import BookCover from '../components/BookCover';
import { COLORS, formatChars, bookProgressRatio } from '../theme';

// v0.6.12 合并页持久化键（沿用阅读页旧键，队列/历史/前情回顾开关不丢）
const KEY_RECAP = 'zhiyue068.recapEnabled';
const KEY_QUEUE = 'zhiyue068.readQueue';
const KEY_HIST_DELETED = 'zhiyue068.readingHistoryDeleted';
const KEY_REVIEW_DISMISSED = 'zhiyue0612.dailyReviewDismissed';

/**
 * v0.6.12 底部卡片统一收起（本组）：点横线 / 下拉横线区 / 点空白遮罩，
 * 三种方式都关闭。onClose 只关面板，不触发面板内业务动作。
 */
function SheetShell({ visible, onClose, children }) {
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (e, g) => g.dy > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderRelease: (e, g) => { if (g.dy > 56) onClose(); },
  })).current;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.modalMask} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Pressable style={styles.sheetHandleZone} onPress={onClose} {...pan.panHandlers}>
            <View style={styles.sheetHandle} />
          </Pressable>
          {children}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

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
 * 书架+阅读合并页（v0.6.12，底部四栏之「书架」）：
 * 顶栏标题+搜索+导入 / 继续阅读横滑卡（无在读隐藏，逻辑迁自原阅读页
 * 在读卡，含预计剩余、继续阅读·续听、AI 前情回顾）/ 每日回顾条
 * （可永久关闭，持久化）/ 筛选胶囊吸顶（固定在列表上方不随滚动）/
 * 藏书网格（进度/长按/系列折叠保留，书名排序走 zh 拼音序）/
 * 阅读队列与阅读历史收右上角菜单。原阅读页顶部今日目标卡整张剔除，
 * 不带入合并页。
 * 可选 props：fileSyncedFps / syncEnabled / onExportBook /
 * onChangeCover / onDownloadBook（同 v0.6.8）；onGoDiscover /
 * onGoVocab / onGoNotes / onRecap / vocabItems / highlights /
 * readingHistory / onDeleteHistory（迁自原阅读页）。
 */
export default function BookshelfScreen({
  settings, onSettingsChange, onOpen, onListen, onAiAssist, onRoundtable, refreshKey,
  fileSyncedFps = [], syncEnabled, onExportBook, onChangeCover, onDownloadBook,
  onGoDiscover, onGoVocab, onGoNotes,
  onRecap, vocabItems, highlights, readingHistory, onDeleteHistory,
}) {
  const [books, setBooks] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [status, setStatus] = useState('all');
  const [collapsedSeries, setCollapsedSeries] = useState(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [importQueue, setImportQueue] = useState([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const queueRef = useRef([]);
  const [editState, setEditState] = useState(null); // {book,title,author,error,saving}
  const [detailState, setDetailState] = useState(null); // {book,rows}
  // —— 迁自原阅读页的状态 ——
  const [stats, setStats] = useState({ days: {} });
  const [vocab, setVocab] = useState([]);
  const [recapOn, setRecapOn] = useState(settings.featRecap068 === true);
  const [recapByBook, setRecapByBook] = useState({});
  const [queueIds, setQueueIds] = useState([]);
  const [histDeleted, setHistDeleted] = useState({});
  const [reviewDismissed, setReviewDismissed] = useState(true); // 读到持久化前先不闪现
  const [panel, setPanel] = useState(null); // null | menu | readQueue | history

  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  const refreshContinue = useCallback(async () => {
    const [st, vc, recapRaw, queueRaw, delRaw, dismissedRaw] = await Promise.all([
      loadStats().catch(() => ({ days: {} })),
      vocabItems ? Promise.resolve(vocabItems) : loadVocab().catch(() => []),
      AsyncStorage.getItem(KEY_RECAP).catch(() => null),
      AsyncStorage.getItem(KEY_QUEUE).catch(() => null),
      AsyncStorage.getItem(KEY_HIST_DELETED).catch(() => null),
      AsyncStorage.getItem(KEY_REVIEW_DISMISSED).catch(() => null),
    ]);
    setStats(st); setVocab(vc || []);
    if (settings.featRecap068 == null && recapRaw != null) setRecapOn(recapRaw === '1');
    try { setQueueIds(JSON.parse(queueRaw) || []); } catch (e) { setQueueIds([]); }
    try { setHistDeleted(JSON.parse(delRaw) || {}); } catch (e) { setHistDeleted({}); }
    setReviewDismissed(dismissedRaw === '1');
  }, [vocabItems, settings.featRecap068]);
  useEffect(() => { refresh(); refreshContinue(); }, [refresh, refreshContinue, refreshKey]);

  const view = settings.shelfView || 'grid';
  const sort = settings.shelfSort || 'recentRead';
  const shown = useMemo(
    () => sortBooks(filterBooks(books, { status, category, query }), sort),
    [books, status, category, query, sort]);
  const cats = [...new Set(books.map(b => b.category || '未分类'))].filter(c => c !== '全部');
  const filtering = !!(query.trim() || status !== 'all' || category !== '全部' || selectMode);
  // 继续阅读横滑卡（原阅读页在读卡逻辑）：无在读隐藏；搜索/筛选/多选时让位结果
  const reading = filtering ? [] : inReadingBooks(books, 8);
  const speed = readingSpeed(stats, books);
  const review = dailyReview({ books, vocab });
  const reviewHighlight = highlights
    ? (seededPick(highlights, 'hl:' + review.dateKey, 1)[0] || null)
    : review.highlight;
  const showReview = !filtering && !reviewDismissed &&
    !!(reviewHighlight || review.vocabItem || review.dueCount > 0);
  const readQueue = orderQueue(books, queueIds);
  const hasFinished = books.some(b => bookStatus(b) === 'finished');
  const recommendation = nextBookRecommendation(books, queueIds, null);
  const histEntries = applyHistoryTombstones(
    readingHistory
      ? readingHistory.map(e => ({ ...e, key: historyEntryKey(e) }))
      : deriveReadingHistory(books),
    histDeleted);
  const histGroups = groupReadingHistory(histEntries, Date.now());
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

  /* ---------- 迁自原阅读页：前情回顾 / 每日回顾关闭 / 队列 / 历史 ---------- */
  const toggleRecap = v => {
    setRecapOn(v);
    AsyncStorage.setItem(KEY_RECAP, v ? '1' : '0').catch(() => {});
  };

  /* AI 前情回顾：默认关；开启后点按先费用确认，再调用 AI（付费调用前必确认） */
  const doRecap = async book => {
    const setState = patch => setRecapByBook(prev => ({
      ...prev, [book.id]: { ...(prev[book.id] || {}), ...patch },
    }));
    let input = null;
    if (!onRecap) {
      let content = null;
      try { content = await loadBookContent(book.id); } catch (e) { /* 下方统一提示 */ }
      input = buildRecapInput(book, content);
      if (!input) {
        Alert.alert('暂无可回顾内容', '这本书刚开始读（第一章开头），读过一些后再来生成前情回顾。');
        return;
      }
      if (!isAiConfigured(settings)) {
        Alert.alert('未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名后再生成前情回顾。');
        return;
      }
    }
    Alert.alert('生成 AI 前情回顾？',
      onRecap
        ? '将调用 AI 服务生成《' + book.title + '》的前情回顾，按服务商 token 价格计费（通常一次几分钱以内，以服务商账单为准）。继续？'
        : recapCostNote(input),
      [
        { text: '取消', style: 'cancel' },
        { text: '生成', onPress: async () => {
          setState({ loading: true, error: '' });
          try {
            const text = onRecap
              ? await onRecap(book)
              : await askAi(settings, [{ role: 'user', content: recapPrompt(book, input) }]);
            setState({ loading: false, text: String(text || '').trim() });
          } catch (e) {
            setState({ loading: false, error: '生成失败：' + (e.message || e) });
          }
        } },
      ]);
  };

  const dismissReviewForever = () => {
    Alert.alert('永久关闭每日回顾？', '关闭后书架页不再显示每日回顾条。', [
      { text: '取消', style: 'cancel' },
      { text: '永久关闭', style: 'destructive', onPress: () => {
        setReviewDismissed(true);
        AsyncStorage.setItem(KEY_REVIEW_DISMISSED, '1').catch(() => {});
      } },
    ]);
  };

  const moveQueue = (book, dir) => {
    const ids = readQueue.map(b => b.id);
    const next = moveInQueue(ids, book.id, dir);
    setQueueIds(next);
    AsyncStorage.setItem(KEY_QUEUE, JSON.stringify(next)).catch(() => {});
  };

  const deleteHistory = entry => {
    Alert.alert('删除这条阅读历史？', '只从历史列表移除，不删书、不清阅读进度。', [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => {
        const next = { ...histDeleted, [historyEntryKey(entry)]: Date.now() };
        setHistDeleted(next);
        AsyncStorage.setItem(KEY_HIST_DELETED, JSON.stringify(next)).catch(() => {});
        if (onDeleteHistory) onDeleteHistory(entry);
      } },
    ]);
  };

  const openHistoryBook = entry => {
    const book = entry.book || books.find(b => b.id === (entry.bookId || entry.key));
    if (book) { setPanel(null); onOpen(book); }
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

  /* 继续阅读横滑卡（迁自原阅读页在读卡）：无在读整段隐藏 */
  const continueSection = reading.length ? (
    <View style={styles.continueSection}>
      <View style={styles.continueHead}>
        <Text style={styles.sectionLabel}>
          继续阅读{reading.length > 1 ? '（' + reading.length + ' 本，左右滑动）' : ''}
        </Text>
        <View style={styles.recapToggle}>
          <Text style={styles.recapToggleText}>AI 前情回顾</Text>
          <Switch value={recapOn} onValueChange={toggleRecap}
            trackColor={{ true: COLORS.accent, false: COLORS.line }} />
        </View>
      </View>
      {recapOn && (
        <Text style={styles.hintLine}>前情回顾点按才生成，生成前会先确认费用；不点不调用 AI、不产生费用。</Text>
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}
        snapToInterval={316} decelerationRate="fast"
        contentContainerStyle={styles.readingRow}>
        {reading.map(book => {
          const est = estimateRemaining(book, speed);
          const recap = recapByBook[book.id] || {};
          const missing = !!book.syncedOnly;
          return (
            <View key={book.id} style={styles.readingCard}>
              <View style={styles.currentRow}>
                <View style={styles.currentCover}><BookCover book={book} /></View>
                <View style={{ flex: 1, marginLeft: 14 }}>
                  <Text style={styles.currentTitle} numberOfLines={2}>{book.title}</Text>
                  <Text style={styles.currentMeta} numberOfLines={1}>
                    {book.author || '未知作者'} · {STATUS_LABEL[bookStatus(book)]}
                    {missing ? ' · 正文未下载' : ''}
                  </Text>
                  <Text style={styles.currentMeta}>
                    已读 {Math.round(bookProgressRatio(book) * 100)}%
                    {lastReadTime(book) ? ' · ' + relativeTime(lastReadTime(book)) + '读过' : ''}
                  </Text>
                  {!!est.text && <Text style={styles.remainText}>{est.text}</Text>}
                </View>
              </View>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill,
                  { width: Math.round(bookProgressRatio(book) * 100) + '%' }]} />
              </View>
              <Text style={styles.basisText}>{est.basis}</Text>
              <View style={styles.currentActions}>
                <TouchableOpacity style={styles.readBtn} activeOpacity={0.85}
                  onPress={() => (missing && onDownloadBook
                    ? onDownloadBook(book) : onOpen(book))}>
                  <Text style={styles.readBtnText}>
                    {missing && onDownloadBook ? '下载正文' : '继续阅读'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.listenBtn} activeOpacity={0.85}
                  onPress={() => onListen(book)}>
                  <Text style={styles.listenBtnText}>▶ 续听</Text>
                </TouchableOpacity>
                {recapOn && (
                  <TouchableOpacity style={styles.recapBtn} activeOpacity={0.85}
                    disabled={recap.loading} onPress={() => doRecap(book)}>
                    <Text style={styles.recapBtnText}>
                      {recap.loading ? '生成中…' : (recap.text ? '重新回顾' : '前情回顾')}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
              {recapOn && !!recap.text && (
                <View style={styles.recapBox}>
                  <Text style={styles.recapLabel}>AI 前情回顾</Text>
                  <Text style={styles.recapText}>{recap.text}</Text>
                </View>
              )}
              {recapOn && !!recap.error && <Text style={styles.errorText}>{recap.error}</Text>}
            </View>
          );
        })}
      </ScrollView>
    </View>
  ) : null;

  /* 每日回顾条：随机划线 / 今日生词 / 到期提醒，× 永久关闭（持久化） */
  const reviewStrip = showReview ? (
    <View style={styles.reviewStrip}>
      <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.85}
        onPress={() => {
          if (review.dueCount > 0 && onGoVocab) { onGoVocab(); return; }
          if (reviewHighlight) {
            const book = books.find(b => b.id === reviewHighlight.bookId);
            if (onGoNotes) onGoNotes(reviewHighlight);
            else if (book) onOpen(book);
          } else if (onGoVocab) onGoVocab();
        }}>
        <Text style={styles.reviewLabel}>
          每日回顾{review.dueCount > 0 ? ' · ' + review.dueCount + ' 个生词到期' : ''}
        </Text>
        {!!reviewHighlight && (
          <Text style={styles.reviewQuote} numberOfLines={2}>
            「{reviewHighlight.excerpt}」——《{reviewHighlight.bookTitle}》
          </Text>
        )}
        {!reviewHighlight && !!review.vocabItem && (
          <Text style={styles.reviewQuote} numberOfLines={2}>
            今日生词：{review.vocabItem.word}
            {review.vocabItem.meaning ? ' · ' + review.vocabItem.meaning : ''}
          </Text>
        )}
        {!!reviewHighlight && !!review.vocabItem && (
          <Text style={styles.reviewSub} numberOfLines={1}>
            今日生词：{review.vocabItem.word} · 生词本共 {review.vocabCount} 词
          </Text>
        )}
      </TouchableOpacity>
      <TouchableOpacity hitSlop={10} onPress={dismissReviewForever}>
        <Text style={styles.reviewClose}>×</Text>
      </TouchableOpacity>
    </View>
  ) : null;

  const listHeader = (continueSection || reviewStrip) ? (
    <View>{continueSection}{reviewStrip}</View>
  ) : null;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View>
          <Text style={styles.logo}>书架</Text>
          <Text style={styles.subLogo}>知阅 AI · 共 {books.length} 本</Text>
        </View>
        <View style={styles.headerActions}>
          {/* 右上角菜单：阅读队列 / 阅读历史 / 排序 / 网格切换 */}
          <TouchableOpacity style={styles.iconBtn} hitSlop={6}
            onPress={() => setPanel('menu')}>
            <Text style={styles.iconBtnText}>···</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.addBtn} onPress={pickFile} disabled={importing}>
            <Text style={styles.addIcon}>＋</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* 顶栏搜索常驻；筛选胶囊吸顶（固定在列表上方，不随藏书滚动） */}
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
        data={shown.length ? rows : []}
        keyExtractor={r => r.key}
        contentContainerStyle={view === 'grid' ? styles.grid : styles.list}
        ListHeaderComponent={listHeader}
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

      {/* 右上角菜单（阅读队列/历史收纳处） */}
      <SheetShell visible={panel === 'menu'} onClose={() => setPanel(null)}>
        <Text style={styles.sheetTitle}>书架菜单</Text>
        <TouchableOpacity style={styles.menuRow} activeOpacity={0.8}
          onPress={() => setPanel('readQueue')}>
          <Text style={styles.menuRowText}>阅读队列</Text>
          <Text style={styles.menuRowSub}>{readQueue.length} 本 ›</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.menuRow} activeOpacity={0.8}
          onPress={() => setPanel('history')}>
          <Text style={styles.menuRowText}>阅读历史</Text>
          <Text style={styles.menuRowSub}>{histEntries.length} 条 ›</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.menuRow} activeOpacity={0.8}
          onPress={() => { setPanel(null); chooseSort(); }}>
          <Text style={styles.menuRowText}>排序方式</Text>
          <Text style={styles.menuRowSub}>
            {(SORTS.find(s => s.key === sort) || {}).label} ›
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.menuRow} activeOpacity={0.8}
          onPress={() => {
            onSettingsChange({ ...settings, shelfView: view === 'grid' ? 'list' : 'grid' });
            setPanel(null);
          }}>
          <Text style={styles.menuRowText}>{view === 'grid' ? '切换为列表' : '切换为网格'}</Text>
          <Text style={styles.menuRowSub}>›</Text>
        </TouchableOpacity>
        {!!onGoDiscover && (
          <TouchableOpacity style={styles.menuRow} activeOpacity={0.8}
            onPress={() => { setPanel(null); onGoDiscover(); }}>
            <Text style={styles.menuRowText}>去发现找书</Text>
            <Text style={styles.menuRowSub}>›</Text>
          </TouchableOpacity>
        )}
      </SheetShell>

      {/* 阅读队列（迁自原阅读页，含下一本推荐） */}
      <SheetShell visible={panel === 'readQueue'} onClose={() => setPanel(null)}>
        <Text style={styles.sheetTitle}>阅读队列</Text>
        {!!recommendation && (hasFinished || bookStatus(recommendation.book) === 'todo') && (
          <View style={styles.recommendCard}>
            <Text style={styles.recommendLabel}>
              {hasFinished ? '读完一本，下一本推荐' : '下一本推荐'} · {recommendation.reason}
            </Text>
            <View style={[styles.rowBetween, { marginTop: 8 }]}>
              <Text style={[styles.historyTitle, { flex: 1 }]} numberOfLines={1}>
                《{recommendation.book.title}》
              </Text>
              <TouchableOpacity style={styles.smallBtn} activeOpacity={0.85}
                onPress={() => { setPanel(null); onOpen(recommendation.book); }}>
                <Text style={styles.smallBtnText}>开始阅读</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        {readQueue.length ? (
          <ScrollView style={{ maxHeight: 420 }}>
            {readQueue.slice(0, 10).map((book, i) => (
              <View key={book.id} style={[styles.queueRow2, i > 0 && styles.queueRowBorder]}>
                <Text style={styles.queueIndex}>{i + 1}</Text>
                <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.8}
                  onPress={() => { setPanel(null); onOpen(book); }}>
                  <Text style={styles.historyTitle} numberOfLines={1}>{book.title}</Text>
                  <Text style={styles.currentMeta}>
                    {STATUS_LABEL[bookStatus(book)]}
                    {bookStatus(book) === 'reading'
                      ? ' · 已读 ' + Math.round(bookProgressRatio(book) * 100) + '%'
                      : ''}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8} disabled={i === 0}
                  onPress={() => moveQueue(book, -1)}>
                  <Text style={[styles.moveBtn, i === 0 && styles.moveBtnOff]}>↑</Text>
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8} disabled={i === readQueue.length - 1}
                  onPress={() => moveQueue(book, 1)}>
                  <Text style={[styles.moveBtn,
                    i === readQueue.length - 1 && styles.moveBtnOff]}>↓</Text>
                </TouchableOpacity>
              </View>
            ))}
            {readQueue.length > 10 && (
              <Text style={styles.currentMeta}>队列共 {readQueue.length} 本，只显示前 10 本</Text>
            )}
          </ScrollView>
        ) : (
          <Text style={styles.sheetEmpty}>阅读队列还是空的。</Text>
        )}
      </SheetShell>

      {/* 阅读历史（迁自原阅读页，按日期分组可删单条） */}
      <SheetShell visible={panel === 'history'} onClose={() => setPanel(null)}>
        <Text style={styles.sheetTitle}>阅读历史</Text>
        {histGroups.length ? (
          <ScrollView style={{ maxHeight: 480 }}>
            {histGroups.map(group => (
              <View key={group.label}>
                <Text style={styles.groupLabel}>
                  {group.label}
                  {group.totalSeconds != null ? ' · 共 ' + formatDuration(group.totalSeconds) : ''}
                  {group.totalPages != null ? ' · ' + group.totalPages + ' 页' : ''}
                </Text>
                {group.items.map(entry => (
                  <View key={historyEntryKey(entry)} style={styles.historyItem}>
                    <TouchableOpacity style={styles.historyMain} activeOpacity={0.8}
                      onPress={() => openHistoryBook(entry)}>
                      {!!entry.book && (
                        <View style={{ width: 36 }}>
                          <BookCover book={entry.book} size="mini" showProgress={false} />
                        </View>
                      )}
                      <View style={{ flex: 1, marginLeft: entry.book ? 14 : 0 }}>
                        <Text style={styles.historyTitle} numberOfLines={1}>{entry.title}</Text>
                        <Text style={styles.currentMeta}>
                          {[
                            entry.status ? STATUS_LABEL[entry.status] : null,
                            entry.ratio != null
                              ? '已读 ' + Math.round(entry.ratio * 100) + '%' : null,
                            entry.seconds != null ? formatDuration(entry.seconds) : null,
                            entry.pages != null ? entry.pages + ' 页' : null,
                            entry.at ? relativeTime(entry.at) : null,
                          ].filter(Boolean).join(' · ')}
                        </Text>
                        {entry.ratio != null && (
                          <View style={styles.progressTrack}>
                            <View style={[styles.progressFill,
                              { width: Math.round(entry.ratio * 100) + '%' }]} />
                          </View>
                        )}
                      </View>
                    </TouchableOpacity>
                    <TouchableOpacity hitSlop={10} onPress={() => deleteHistory(entry)}>
                      <Text style={styles.historyDel}>✕</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ))}
          </ScrollView>
        ) : (
          <Text style={styles.sheetEmpty}>还没有阅读历史，打开一本书读一会儿就会记录在这里。</Text>
        )}
      </SheetShell>

      {/* 7 导入队列面板 */}
      <SheetShell visible={queueOpen} onClose={() => setQueueOpen(false)}>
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
      </SheetShell>

      {/* 4 改书名/作者（点空白收起） */}
      <Modal visible={!!editState} transparent animationType="fade"
        onRequestClose={() => setEditState(null)}>
        <Pressable style={styles.modalMaskCenter} onPress={() => setEditState(null)}>
          <Pressable style={styles.dialog} onPress={() => {}}>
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
          </Pressable>
        </Pressable>
      </Modal>

      {/* 4 书籍详情 */}
      <SheetShell visible={!!detailState} onClose={() => setDetailState(null)}>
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
      </SheetShell>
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
  // v0.6.12 合并页：继续阅读横滑卡 / 每日回顾条 / 菜单与队列历史面板
  sheetHandleZone: { alignItems: 'center', paddingTop: 2, paddingBottom: 12,
                     marginTop: -8 },
  sheetHandle: { width: 42, height: 5, borderRadius: 3, backgroundColor: COLORS.line },
  sheetEmpty: { fontSize: 14, lineHeight: 21, color: COLORS.sub, marginTop: 14 },
  menuRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
             paddingVertical: 15, borderTopWidth: 0.5, borderTopColor: COLORS.line },
  menuRowText: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  menuRowSub: { fontSize: 13, lineHeight: 18, color: COLORS.faint },
  continueSection: { marginBottom: 6 },
  continueHead: { flexDirection: 'row', alignItems: 'center',
                  justifyContent: 'space-between', marginHorizontal: 8, marginBottom: 10 },
  sectionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.accent },
  hintLine: { fontSize: 12, lineHeight: 17, color: COLORS.sub,
              marginHorizontal: 8, marginTop: -4, marginBottom: 10 },
  recapToggle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recapToggleText: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '600' },
  readingRow: { paddingHorizontal: 6, gap: 16, paddingBottom: 4 },
  readingCard: { width: 300, backgroundColor: '#FFFDF7', borderRadius: 18,
                 borderWidth: 0.5, borderColor: COLORS.line, padding: 18 },
  currentRow: { flexDirection: 'row' },
  currentCover: { width: 76 },
  currentTitle: { fontSize: 18, fontWeight: '700', color: COLORS.ink, lineHeight: 25 },
  currentMeta: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginTop: 6 },
  remainText: { fontSize: 13, lineHeight: 18, color: COLORS.accent, fontWeight: '700', marginTop: 6 },
  basisText: { fontSize: 11, lineHeight: 15, color: COLORS.faint, marginTop: 6 },
  currentActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
  readBtn: { backgroundColor: COLORS.accent, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 11 },
  readBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  listenBtn: { borderWidth: 1, borderColor: COLORS.accent, borderRadius: 22,
               paddingHorizontal: 18, paddingVertical: 11 },
  listenBtnText: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  recapBtn: { borderWidth: 1, borderColor: COLORS.gold, borderRadius: 22,
              paddingHorizontal: 16, paddingVertical: 11 },
  recapBtnText: { color: '#8A6A2B', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  recapBox: { backgroundColor: COLORS.accentSoft, borderRadius: 12, padding: 12, marginTop: 14 },
  recapLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  recapText: { fontSize: 14, lineHeight: 21, color: COLORS.ink, marginTop: 6 },
  errorText: { fontSize: 13, lineHeight: 18, color: COLORS.danger, marginTop: 10 },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: COLORS.accentSoft,
                   marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: COLORS.accent },
  reviewStrip: { flexDirection: 'row', alignItems: 'flex-start',
                 backgroundColor: '#FBF3DF', borderRadius: 14,
                 borderWidth: 0.5, borderColor: COLORS.line,
                 paddingHorizontal: 14, paddingVertical: 12,
                 marginHorizontal: 6, marginTop: 12, marginBottom: 14 },
  reviewLabel: { fontSize: 11, lineHeight: 15, fontWeight: '700',
                 color: '#8A6A2B', letterSpacing: 1 },
  reviewQuote: { fontSize: 14, lineHeight: 20, color: COLORS.ink,
                 fontWeight: '600', marginTop: 4 },
  reviewSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4 },
  reviewClose: { fontSize: 20, lineHeight: 24, color: COLORS.faint,
                 paddingHorizontal: 6, marginLeft: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  recommendCard: { marginTop: 14, marginBottom: 6, backgroundColor: COLORS.accentSoft,
                   borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, padding: 16 },
  recommendLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  smallBtn: { backgroundColor: COLORS.accent, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 8 },
  smallBtnText: { color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '700' },
  queueRow2: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  queueRowBorder: { borderTopWidth: 0.5, borderTopColor: COLORS.line },
  queueIndex: { fontSize: 14, fontWeight: '700', color: COLORS.accent, width: 22, textAlign: 'center' },
  moveBtn: { fontSize: 17, lineHeight: 24, color: COLORS.accent, paddingHorizontal: 6 },
  moveBtnOff: { color: COLORS.faint, opacity: 0.4 },
  groupLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.sub,
                marginTop: 16, marginBottom: 8 },
  historyItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
                 borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
                 padding: 14, marginBottom: 10 },
  historyMain: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  historyTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  historyDel: { fontSize: 15, color: COLORS.faint, paddingHorizontal: 6, marginLeft: 8 },
});
