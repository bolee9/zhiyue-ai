import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SCREEN_GEO } from './screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Modal,
  FlatList, SectionList, ActivityIndicator, PanResponder, KeyboardAvoidingView,
  Platform, useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { listBooks } from '../core/store';
import { COLORS } from '../theme';
import BookCover from './BookCover';
import { shouldDismissSheet } from '../core/sheetDismiss';
import {
  RECENT_KEY, STATUS_FILTERS, SORT_OPTIONS, applyPickerQuery, bookMetaLabel,
  categoriesOf, filterPickerBooks, groupByInitial, isSelectable, isSelected,
  parseRecent, quickPicks, recentBooks, recordRecentUse, removeSelection,
  selectionCountLabel, toggleSelection,
} from '../core/bookPicker068';

/**
 * 统一选书组件（收起式，v0.6.8）：书再多也不占屏。
 * 收起态：已选封面+书名+「换一本」一条；未选显示最近读 3 本快捷卡+「全部书籍」。
 * 点开弹半屏选书层：搜索（书名/作者）、状态/分类筛选、最近使用置顶条、
 * 封面网格（进度%+章节数）、无正文置灰、四种排序、书名排序时拼音分组+索引条。
 * 单选点选即自动收起；多选层内勾选、底部「完成」收起，收起态点小封面取消单本。
 *
 * Props:
 *   books?            书单；不传则内部 listBooks() 自取
 *   value             单选 book 对象/null；多选 book 数组
 *   onChange(next)    单选回调 book，多选回调 book 数组
 *   multiple?         多选模式（默认单选）
 *   max?              多选上限（0/不传=不限），超限层内明确提示不静默
 *   excludeIds?       完全排除的书 id（如已在别处占用）
 *   placeholder?      未选态文案（默认单选「选择一本书」/多选「添加书籍」）
 *   title?            选书层标题
 *   allowMissingContent? 无正文（syncedOnly）也可点选（默认置灰不可选；
 *                     圆桌会只用书名作者时可开，卡片仍标注「正文未下载」）
 * 最近使用存 AsyncStorage（选过即记），各入口共用同一份记录置顶。
 */
export default function BookPicker({
  books: booksProp, value, onChange, multiple = false, max = 0,
  excludeIds = [], placeholder, title, allowMissingContent = false,
}) {
  const { width: screenW } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [ownBooks, setOwnBooks] = useState(null); // null=自取中
  const [recentMap, setRecentMap] = useState({});
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('全部');
  const [sortKey, setSortKey] = useState('recentUse');
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef(null);
  const sectionRef = useRef(null);
  const openRef = useRef(false);
  openRef.current = open;

  const showNotice = msg => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2600);
  };

  useEffect(() => {
    AsyncStorage.getItem(RECENT_KEY)
      .then(raw => setRecentMap(parseRecent(raw))).catch(() => {});
    if (booksProp === undefined) {
      listBooks().then(setOwnBooks).catch(() => setOwnBooks([]));
    }
    return () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); };
  }, []); // eslint-disable-line

  const allBooks = booksProp !== undefined ? (booksProp || []) : (ownBooks || []);
  const loading = booksProp === undefined && ownBooks === null;
  const selected = multiple ? (value || []) : (value ? [value] : []);
  const available = useMemo(
    () => filterPickerBooks(allBooks, { excludeIds }), [allBooks, excludeIds]);
  const categories = useMemo(() => categoriesOf(available), [available]);
  const visible = useMemo(() => applyPickerQuery(allBooks, {
    query, status, category, excludeIds, sortKey, recentMap,
  }), [allBooks, query, status, category, excludeIds, sortKey, recentMap]);
  const recentStrip = useMemo(() => (
    !query.trim() && status === 'all' && category === '全部'
      ? recentBooks(available, recentMap, 8) : []
  ), [available, recentMap, query, status, category]);
  const quick = useMemo(
    () => quickPicks(allBooks, 3, excludeIds), [allBooks, excludeIds]);

  const recordUse = bookId => {
    setRecentMap(prev => {
      const next = recordRecentUse(prev, bookId);
      AsyncStorage.setItem(RECENT_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  /** 点选一本（快捷卡/最近条/网格共用）：不可选与超限都有明确反馈 */
  const pick = book => {
    if (!isSelectable(book, allowMissingContent)) {
      showNotice('《' + book.title + '》正文未下载，先到书架下载正文再选。');
      return;
    }
    if (!multiple) {
      recordUse(book.id);
      onChange && onChange(book);
      setOpen(false);
      return;
    }
    const r = toggleSelection(selected, book, { max, allowMissingContent });
    if (r.rejected === 'max') {
      showNotice('最多选 ' + max + ' 本，先取消一本再添加。');
      return;
    }
    if (r.rejected) { showNotice('这本书暂时选不了。'); return; }
    if (r.action === 'added') recordUse(book.id);
    onChange && onChange(r.selected);
  };

  const openSheet = () => {
    if (!allBooks.length) { showNotice('书架还没有书，先到书架导入一本。'); return; }
    setNotice('');
    setOpen(true);
  };

  const sheetPan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6,
    onPanResponderRelease: (_, g) => {
      if (shouldDismissSheet(g) || Math.abs(g.dy) < 10) setOpen(false);
    },
  }), []);

  /* ---------- 收起态 ---------- */
  const renderQuick = () => (
    <View>
      <Text style={styles.quickLabel}>
        {placeholder || (multiple ? '添加书籍' : '选择一本书')}
        {quick.books.length ? ' · ' + (quick.kind === 'read' ? '最近阅读' : '最近添加') : ''}
      </Text>
      {!!quick.books.length && (
        <View style={styles.quickRow}>
          {quick.books.map(b => (
            <TouchableOpacity key={b.id} style={styles.quickCard} activeOpacity={0.75}
              accessibilityLabel={'选《' + b.title + '》'} onPress={() => pick(b)}>
              <BookCover book={b} dims={{ width: 52, height: 72 }} showProgress={false} />
              <Text style={styles.quickTitle} numberOfLines={2}>{b.title}</Text>
              <Text style={styles.meta} numberOfLines={1}>{bookMetaLabel(b)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      <TouchableOpacity style={styles.allBtn} activeOpacity={0.75} onPress={openSheet}>
        <Text style={styles.allBtnText}>
          全部书籍{allBooks.length ? '（共 ' + available.length + ' 本）' : ''} ›
        </Text>
      </TouchableOpacity>
    </View>
  );

  const renderCollapsed = () => {
    if (loading) {
      return (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={COLORS.accent} />
          <Text style={styles.meta}>加载书架中…</Text>
        </View>
      );
    }
    if (multiple && selected.length) {
      return (
        <View>
          <View style={styles.barHead}>
            <Text style={styles.countLabel}>{selectionCountLabel(selected, max)}</Text>
            <TouchableOpacity activeOpacity={0.75} hitSlop={8} onPress={openSheet}>
              <Text style={styles.changeBtn}>＋ 添加书籍</Text>
            </TouchableOpacity>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.selectedRow}>
            {selected.map(b => (
              <TouchableOpacity key={b.id} style={styles.selectedItem} activeOpacity={0.75}
                accessibilityLabel={'取消《' + b.title + '》'}
                onPress={() => onChange && onChange(removeSelection(selected, b.id))}>
                <BookCover book={b} dims={{ width: 46, height: 64 }} showProgress={false} />
                <View style={styles.removeBadge}><Text style={styles.removeBadgeText}>×</Text></View>
                <Text style={styles.selectedTitle} numberOfLines={1}>{b.title}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <Text style={styles.meta}>点小封面取消这一本</Text>
        </View>
      );
    }
    if (!multiple && value) {
      return (
        <TouchableOpacity style={styles.singleBar} activeOpacity={0.8} onPress={openSheet}
          accessibilityLabel={'已选《' + value.title + '》，点按换一本'}>
          <BookCover book={value} dims={{ width: 40, height: 56 }} showProgress={false} />
          <View style={{ flex: 1 }}>
            <Text style={styles.singleTitle} numberOfLines={1}>{value.title}</Text>
            <Text style={styles.meta} numberOfLines={1}>
              {[value.author, bookMetaLabel(value), value.syncedOnly ? '正文未下载' : '']
                .filter(Boolean).join(' · ')}
            </Text>
          </View>
          <Text style={styles.changeBtn}>换一本 ›</Text>
        </TouchableOpacity>
      );
    }
    return renderQuick();
  };

  /* ---------- 选书层 ---------- */
  const showIndex = sortKey === 'title';
  const cellW = Math.floor((screenW - 32 - 24 - (showIndex ? 24 : 0)) / 3);
  const coverH = Math.round(cellW / 0.72);
  const rowH = coverH + 94; // 封面+书名两行+作者+元信息+未下载标（固定高供索引跳转）
  const chunk = list => {
    const rows = [];
    for (let i = 0; i < list.length; i += 3) rows.push(list.slice(i, i + 3));
    return rows;
  };
  const sections = useMemo(() => (showIndex
    ? groupByInitial(visible).map(g => ({ letter: g.letter, data: chunk(g.books) }))
    : []), [visible, showIndex]); // eslint-disable-line

  const renderCell = b => {
    const picked = isSelected(selected, b.id);
    const disabled = !isSelectable(b, allowMissingContent);
    return (
      <TouchableOpacity key={b.id} style={[styles.cell, { width: cellW }]}
        activeOpacity={0.75} onPress={() => pick(b)}
        accessibilityLabel={(picked ? '已选《' : '选《') + b.title + '》' +
          (b.syncedOnly ? '，正文未下载' : '')}>
        <View style={disabled && styles.cellDisabled}>
          <BookCover book={b} dims={{ width: cellW, height: coverH }} />
          {picked && <View style={styles.cellRing} />}
          {picked && <View style={styles.checkBadge}><Text style={styles.checkText}>✓</Text></View>}
        </View>
        <Text style={[styles.cellTitle, disabled && styles.textDisabled]} numberOfLines={2}>
          {b.title}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>{b.author || '佚名'}</Text>
        <Text style={styles.meta} numberOfLines={1}>{bookMetaLabel(b)}</Text>
        {!!b.syncedOnly && <Text style={styles.missingTag}>正文未下载</Text>}
      </TouchableOpacity>
    );
  };
  const renderRow = ({ item }) => (
    <View style={[styles.gridRow, { height: rowH }]}>{item.map(renderCell)}</View>
  );

  const chipRow = (options, current, onPick) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}
      style={styles.chipScroll} contentContainerStyle={styles.chipRow}>
      {options.map(o => (
        <TouchableOpacity key={o.key} activeOpacity={0.75} onPress={() => onPick(o.key)}
          style={[styles.chip, current === o.key && styles.chipOn]}>
          <Text style={[styles.chipText, current === o.key && styles.chipTextOn]}>
            {o.label}
          </Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );

  const clearFilters = () => { setQuery(''); setStatus('all'); setCategory('全部'); };
  const emptyList = (
    <View style={styles.emptyWrap}>
      <Text style={styles.emptyText}>
        {allBooks.length ? '没有符合条件的书，换个关键词或筛选试试。' : '书架还没有书，先到书架导入一本。'}
      </Text>
      {!!allBooks.length && (
        <TouchableOpacity style={styles.allBtn} activeOpacity={0.75} onPress={clearFilters}>
          <Text style={styles.allBtnText}>清除筛选</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const jumpToLetter = sectionIndex => {
    if (sectionRef.current) {
      try {
        sectionRef.current.scrollToLocation({
          sectionIndex, itemIndex: 0, viewOffset: 0, animated: true,
        });
      } catch (e) { /* 索引跳转失败不影响手动滚动 */ }
    }
  };
  const sectionLayout = (data, index) => {
    // SectionList 扁平下标：每节 = 1 个节头 + 若干行（+节尾占位）
    let offset = 0; let i = 0;
    for (const sec of sections) {
      if (i === index) return { length: 30, offset, index };
      offset += 30; i += 1;
      for (let r = 0; r < sec.data.length; r++) {
        if (i === index) return { length: rowH, offset, index };
        offset += rowH; i += 1;
      }
      if (i === index) return { length: 0, offset, index };
      i += 1; // 节尾
    }
    return { length: rowH, offset, index };
  };

  return (
    <View>
      {renderCollapsed()}
      {!!notice && !open && <Text style={styles.notice}>{notice}</Text>}

      <Modal visible={open} transparent animationType="slide"
        onRequestClose={() => setOpen(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <TouchableOpacity style={styles.mask} activeOpacity={1}
            onPress={() => setOpen(false)} accessibilityLabel="收起选书" />
          <View style={styles.sheet}>
            <View style={styles.handleWrap} {...sheetPan.panHandlers}>
              <View style={styles.handle} />
            </View>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>
                {title || (multiple ? '选择书籍' : '选择一本书')}
              </Text>
              {multiple && (
                <Text style={styles.countLabel}>{selectionCountLabel(selected, max)}</Text>
              )}
              <TouchableOpacity activeOpacity={0.75} hitSlop={10}
                onPress={() => setOpen(false)}>
                <Text style={styles.doneBtn}>{multiple ? '完成' : '关闭'}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.searchRow}>
              <TextInput style={styles.searchInput} value={query} onChangeText={setQuery}
                placeholder="搜索书名 / 作者" placeholderTextColor={COLORS.faint}
                returnKeyType="search" clearButtonMode="while-editing" />
              {!!query && (
                <TouchableOpacity activeOpacity={0.75} hitSlop={8}
                  onPress={() => setQuery('')}>
                  <Text style={styles.clearBtn}>清除</Text>
                </TouchableOpacity>
              )}
            </View>

            {chipRow(STATUS_FILTERS, status, setStatus)}
            {categories.length > 1 && chipRow(
              [{ key: '全部', label: '全部分类' },
               ...categories.map(c => ({ key: c, label: c }))],
              category, setCategory)}
            {chipRow(SORT_OPTIONS, sortKey, setSortKey)}

            {!!recentStrip.length && (
              <View>
                <Text style={styles.stripLabel}>最近使用</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}
                  style={styles.stripScroll} contentContainerStyle={styles.stripRow}>
                  {recentStrip.map(b => (
                    <TouchableOpacity key={b.id} style={styles.stripItem}
                      activeOpacity={0.75} onPress={() => pick(b)}
                      accessibilityLabel={'选《' + b.title + '》'}>
                      <View>
                        <BookCover book={b} dims={{ width: 46, height: 64 }}
                          showProgress={false} />
                        {isSelected(selected, b.id) && (
                          <View style={styles.checkBadge}>
                            <Text style={styles.checkText}>✓</Text>
                          </View>
                        )}
                      </View>
                      <Text style={styles.stripTitle} numberOfLines={1}>{b.title}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            )}

            {!!notice && <Text style={styles.notice}>{notice}</Text>}

            <View style={{ flex: 1 }}>
              {showIndex ? (
                <SectionList ref={sectionRef} sections={sections}
                  keyExtractor={(row, i) => 'r' + i}
                  renderItem={renderRow}
                  renderSectionHeader={({ section }) => (
                    <Text style={styles.sectionHead}>{section.letter}</Text>
                  )}
                  getItemLayout={sectionLayout}
                  ListEmptyComponent={emptyList}
                  contentContainerStyle={[styles.gridContent, { paddingRight: 40 }]}
                  keyboardShouldPersistTaps="handled" />
              ) : (
                <FlatList data={chunk(visible)} keyExtractor={(row, i) => 'r' + i}
                  renderItem={renderRow}
                  getItemLayout={(_, index) => (
                    { length: rowH, offset: rowH * index, index })}
                  ListEmptyComponent={emptyList}
                  contentContainerStyle={styles.gridContent}
                  keyboardShouldPersistTaps="handled" />
              )}
              {showIndex && sections.length > 1 && (
                <View style={styles.indexBar}>
                  {sections.map((sec, i) => (
                    <TouchableOpacity key={sec.letter} activeOpacity={0.6} hitSlop={4}
                      onPress={() => jumpToLetter(i)}
                      accessibilityLabel={'跳到 ' + sec.letter + ' 开头'}>
                      <Text style={styles.indexLetter}>{sec.letter}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>

            {multiple && (
              <TouchableOpacity style={styles.footerBtn} activeOpacity={0.85}
                onPress={() => setOpen(false)}>
                <Text style={styles.footerBtnText}>
                  完成（{selectionCountLabel(selected, max)}）
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  meta: { fontSize: 12, lineHeight: 17, color: COLORS.sub },
  notice: { fontSize: 13, lineHeight: 19, color: COLORS.danger, marginTop: 8 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  quickLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink },
  quickRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  quickCard: {
    flex: 1, alignItems: 'center', gap: 4,
    backgroundColor: COLORS.paper, borderWidth: 0.5, borderColor: COLORS.line,
    borderRadius: 12, padding: 8,
  },
  quickTitle: {
    fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink,
    textAlign: 'center', minHeight: 36,
  },
  allBtn: {
    marginTop: 10, paddingVertical: 11, alignItems: 'center', borderRadius: 10,
    borderWidth: 0.5, borderColor: COLORS.line, backgroundColor: '#FFFDF7',
  },
  allBtnText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  barHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  countLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink },
  changeBtn: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  selectedRow: { gap: 12, paddingVertical: 10, paddingRight: 4 },
  selectedItem: { width: 52, alignItems: 'center' },
  selectedTitle: { fontSize: 11, lineHeight: 15, color: COLORS.sub, marginTop: 4, width: 52, textAlign: 'center' },
  removeBadge: {
    position: 'absolute', top: -5, right: 0, width: 18, height: 18, borderRadius: 9,
    backgroundColor: COLORS.danger, alignItems: 'center', justifyContent: 'center',
  },
  removeBadgeText: { color: '#fff', fontSize: 12, lineHeight: 14, fontWeight: '700' },
  singleBar: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: COLORS.paper, borderWidth: 0.5, borderColor: COLORS.line,
    borderRadius: 12, padding: 10,
  },
  singleTitle: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: COLORS.ink },
  mask: { flex: 1, backgroundColor: 'rgba(38,34,28,0.45)' },
  sheet: {
    height: '88%', backgroundColor: COLORS.paper,
    borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16,
    paddingBottom: SCREEN_GEO.sheetBottomPad,
  },
  handleWrap: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 44, height: 5, borderRadius: 3, backgroundColor: COLORS.faint },
  sheetHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingBottom: 10,
  },
  sheetTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink },
  doneBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '700' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchInput: {
    flex: 1, borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, lineHeight: 21,
    color: COLORS.ink, backgroundColor: '#fff',
  },
  clearBtn: { fontSize: 14, lineHeight: 20, color: COLORS.accent },
  // 定高弹层 flex 列中横向 ScrollView 必须约束高度，否则被纵向拉伸成长条
  chipScroll: { height: 42, flexGrow: 0, flexShrink: 0 },
  chipRow: { gap: 8, paddingVertical: 6, paddingRight: 4, alignItems: 'center' },
  chip: {
    height: 30, justifyContent: 'center', alignSelf: 'flex-start',
    paddingHorizontal: 12, borderRadius: 15,
    backgroundColor: '#EFE9DA',
  },
  chipOn: { backgroundColor: COLORS.accent },
  chipText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  stripLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.ink, marginTop: 6 },
  stripScroll: { height: 104, flexGrow: 0, flexShrink: 0 },
  stripRow: { gap: 12, paddingVertical: 8, paddingRight: 4, alignItems: 'flex-start' },
  stripItem: { width: 52, alignItems: 'center' },
  stripTitle: { fontSize: 11, lineHeight: 15, color: COLORS.sub, marginTop: 4, width: 52, textAlign: 'center' },
  gridContent: { paddingTop: 8, paddingBottom: 20 },
  gridRow: { flexDirection: 'row', gap: 12 },
  cell: { paddingBottom: 6 },
  cellDisabled: { opacity: 0.4 },
  cellRing: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    borderWidth: 2, borderColor: COLORS.accent, borderRadius: 7,
  },
  textDisabled: { color: COLORS.faint },
  cellTitle: {
    fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.ink,
    marginTop: 6, minHeight: 36,
  },
  missingTag: { fontSize: 11, lineHeight: 15, color: COLORS.danger, fontWeight: '600' },
  checkBadge: {
    position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: 10,
    backgroundColor: COLORS.accent, alignItems: 'center', justifyContent: 'center',
  },
  checkText: { color: '#fff', fontSize: 12, lineHeight: 15, fontWeight: '700' },
  sectionHead: {
    fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.accent,
    height: 30, paddingTop: 8,
  },
  indexBar: {
    position: 'absolute', right: 0, top: 8, bottom: 8, width: 22,
    alignItems: 'center', justifyContent: 'center', gap: 2,
  },
  indexLetter: { fontSize: 11, lineHeight: 14, color: COLORS.accent, fontWeight: '600' },
  emptyWrap: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20 },
  emptyText: { fontSize: 14, lineHeight: 21, color: COLORS.sub, textAlign: 'center' },
  footerBtn: {
    backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 13,
    alignItems: 'center', marginTop: 8,
  },
  footerBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
});
