import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Alert, Switch,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { listBooks, loadStats, loadVocab, loadBookContent } from '../core/store';
import { bookStatus, STATUS_LABEL, relativeTime, lastReadTime } from '../core/library';
import { summarize, formatDuration } from '../core/stats';
import {
  readingSpeed, estimateRemaining, inReadingBooks, goalProgress, streakCalendar,
  dailyReview, seededPick, orderQueue, moveInQueue, nextBookRecommendation,
  deriveReadingHistory, applyHistoryTombstones, groupReadingHistory, historyEntryKey,
  buildRecapInput, recapPrompt, recapCostNote,
} from '../core/reading068';
import { askAi, isAiConfigured } from '../core/ai';
import BookCover from '../components/BookCover';
import { COLORS, bookProgressRatio } from '../theme';

const KEY_RECAP = 'zhiyue068.recapEnabled';
const KEY_QUEUE = 'zhiyue068.readQueue';
const KEY_HIST_DELETED = 'zhiyue068.readingHistoryDeleted';

/**
 * 阅读 Tab（v0.6.8）：今日目标+连续日历 / 在读横滑卡（进度+预计剩余+
 * 继续阅读·续听双按钮+AI前情回顾）/ 每日回顾 / 阅读队列与下一本推荐 /
 * 历史按日期分组可删单条。
 * 可选 props（集成层可注入，缺省走本地数据）：
 * - onRecap(book)=>Promise<string>：自定义前情回顾生成（仍先弹费用确认）
 * - vocabItems / highlights：每日回顾数据（缺省 loadVocab + 书内划线）
 * - readingHistory：[{bookId,title,at,seconds,pages,ratio}]（缺省由书架派生）
 * - onDeleteHistory(entry)：删历史回调（本地墓碑照常写）
 * - onGoVocab / onGoNotes：生词到期/划线跳转
 * - settings.featRecap068：前情回顾开关初值（默认关；页内开关本地持久化）
 */
export default function ContinueScreen({
  settings, onOpen, onListen, onGoShelf, onGoDiscover, refreshKey,
  onRecap, vocabItems, highlights, readingHistory, onDeleteHistory,
  onGoVocab, onGoNotes,
}) {
  const [books, setBooks] = useState([]);
  const [stats, setStats] = useState({ days: {} });
  const [vocab, setVocab] = useState([]);
  const [recapOn, setRecapOn] = useState(settings.featRecap068 === true);
  const [recapByBook, setRecapByBook] = useState({});
  const [queueIds, setQueueIds] = useState([]);
  const [histDeleted, setHistDeleted] = useState({});

  const refresh = useCallback(async () => {
    const [bs, st, vc, recapRaw, queueRaw, delRaw] = await Promise.all([
      listBooks(), loadStats(),
      vocabItems ? Promise.resolve(vocabItems) : loadVocab().catch(() => []),
      AsyncStorage.getItem(KEY_RECAP).catch(() => null),
      AsyncStorage.getItem(KEY_QUEUE).catch(() => null),
      AsyncStorage.getItem(KEY_HIST_DELETED).catch(() => null),
    ]);
    setBooks(bs); setStats(st); setVocab(vc || []);
    if (settings.featRecap068 == null && recapRaw != null) setRecapOn(recapRaw === '1');
    try { setQueueIds(JSON.parse(queueRaw) || []); } catch (e) { setQueueIds([]); }
    try { setHistDeleted(JSON.parse(delRaw) || {}); } catch (e) { setHistDeleted({}); }
  }, [vocabItems, settings.featRecap068]);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const sum = summarize(stats);
  const goal = goalProgress(sum.today, settings.dailyGoalMin || 30);
  const cal = streakCalendar(stats, Date.now(), 14);
  const speed = readingSpeed(stats, books);
  const reading = inReadingBooks(books, 8);
  const review = dailyReview({ books, vocab });
  const reviewHighlight = highlights
    ? (seededPick(highlights, 'hl:' + review.dateKey, 1)[0] || null)
    : review.highlight;
  const queue = orderQueue(books, queueIds);
  const hasFinished = books.some(b => bookStatus(b) === 'finished');
  const recommendation = nextBookRecommendation(books, queueIds, null);
  const histEntries = applyHistoryTombstones(
    readingHistory
      ? readingHistory.map(e => ({ ...e, key: historyEntryKey(e) }))
      : deriveReadingHistory(books),
    histDeleted);
  const histGroups = groupReadingHistory(histEntries, Date.now());

  const ProgressBar = ({ ratio }) => (
    <View style={styles.progressTrack}>
      <View style={[styles.progressFill,
        { width: Math.max(0, Math.min(100, ratio * 100)) + '%' }]} />
    </View>
  );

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

  const moveQueue = (book, dir) => {
    const ids = queue.map(b => b.id);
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
    if (book) onOpen(book);
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}
      showsVerticalScrollIndicator={false}>
      <Text style={styles.title}>阅读</Text>

      {/* 3 今日目标进度 + 连续天数小日历 */}
      <View style={styles.goalCard}>
        <View style={styles.rowBetween}>
          <Text style={styles.goalTitle}>{goal.text}</Text>
          <Text style={styles.streakText}>连续 {cal.streak} 天</Text>
        </View>
        <View style={styles.goalTrack}>
          <View style={[styles.goalFill, { width: Math.round(goal.ratio * 100) + '%' }]} />
        </View>
        <View style={styles.calRow}>
          {cal.cells.map(c => (
            <View key={c.key} style={styles.calCell}>
              <View style={[styles.calDot, c.active && styles.calDotOn,
                c.isToday && styles.calDotToday]} />
              <Text style={[styles.calDay, c.isToday && styles.calDayToday]}>{c.day}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.goalSub}>近 14 天 · 累计阅读 {formatDuration(sum.total)} · 阅读 {sum.activeDays} 天</Text>
      </View>

      {/* 2 在读多本横滑卡 + 6 双按钮 + 1 AI 前情回顾 */}
      <View style={[styles.rowBetween, styles.sectionHead]}>
        <Text style={styles.sectionLabel}>在读{reading.length > 1 ? '（' + reading.length + ' 本，左右滑动）' : ''}</Text>
        <View style={styles.recapToggle}>
          <Text style={styles.recapToggleText}>AI 前情回顾</Text>
          <Switch value={recapOn} onValueChange={toggleRecap}
            trackColor={{ true: COLORS.accent, false: COLORS.line }} />
        </View>
      </View>
      {recapOn && (
        <Text style={styles.hintLine}>前情回顾点按才生成，生成前会先确认费用；不点不调用 AI、不产生费用。</Text>
      )}
      {reading.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          snapToInterval={316} decelerationRate="fast"
          contentContainerStyle={styles.readingRow}>
          {reading.map(book => {
            const est = estimateRemaining(book, speed);
            const recap = recapByBook[book.id] || {};
            return (
              <View key={book.id} style={styles.readingCard}>
                <View style={styles.currentRow}>
                  <View style={styles.currentCover}><BookCover book={book} /></View>
                  <View style={{ flex: 1, marginLeft: 14 }}>
                    <Text style={styles.currentTitle} numberOfLines={2}>{book.title}</Text>
                    <Text style={styles.currentMeta} numberOfLines={1}>
                      {book.author || '未知作者'} · {STATUS_LABEL[bookStatus(book)]}
                    </Text>
                    <Text style={styles.currentMeta}>
                      已读 {Math.round(bookProgressRatio(book) * 100)}%
                      {lastReadTime(book) ? ' · ' + relativeTime(lastReadTime(book)) + '读过' : ''}
                    </Text>
                    {!!est.text && <Text style={styles.remainText}>{est.text}</Text>}
                  </View>
                </View>
                <ProgressBar ratio={bookProgressRatio(book)} />
                <Text style={styles.basisText}>{est.basis}</Text>
                <View style={styles.currentActions}>
                  <TouchableOpacity style={styles.readBtn} activeOpacity={0.85}
                    onPress={() => onOpen(book)}>
                    <Text style={styles.readBtnText}>继续阅读</Text>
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
      ) : (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>还没有开始阅读的书</Text>
          <Text style={styles.emptyHint}>去书架打开一本书，或在发现页用你添加的书源找书</Text>
          <View style={styles.currentActions}>
            <TouchableOpacity style={styles.readBtn} activeOpacity={0.85} onPress={onGoShelf}>
              <Text style={styles.readBtnText}>去书架</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.listenBtn} activeOpacity={0.85} onPress={onGoDiscover}>
              <Text style={styles.listenBtnText}>去发现</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 4 每日回顾：随机划线 + 生词 + 到期提醒 */}
      <Text style={[styles.sectionLabel, styles.sectionHead]}>每日回顾</Text>
      <View style={styles.card}>
        {reviewHighlight ? (
          <TouchableOpacity activeOpacity={0.85}
            onPress={() => {
              const book = books.find(b => b.id === reviewHighlight.bookId);
              if (onGoNotes) onGoNotes(reviewHighlight);
              else if (book) onOpen(book);
            }}>
            <Text style={styles.reviewQuote} numberOfLines={4}>
              「{reviewHighlight.excerpt}」
            </Text>
            <Text style={styles.currentMeta}>
              ——《{reviewHighlight.bookTitle}》划线 · 共 {review.highlightCount} 条，每天换一条
            </Text>
          </TouchableOpacity>
        ) : (
          <View>
            <Text style={styles.emptyHint}>还没有划线。阅读时选中文字划线，这里每天随机回顾一条。</Text>
            <TouchableOpacity style={[styles.listenBtn, styles.inlineBtn]} activeOpacity={0.85}
              onPress={onGoShelf}>
              <Text style={styles.listenBtnText}>去书架选书阅读 ›</Text>
            </TouchableOpacity>
          </View>
        )}
        <View style={styles.divider} />
        {review.vocabItem ? (
          <View>
            <Text style={styles.vocabWord}>
              {review.vocabItem.word}
              {!!review.vocabItem.phonetic && (
                <Text style={styles.vocabPhonetic}>  {review.vocabItem.phonetic}</Text>
              )}
            </Text>
            {!!review.vocabItem.meaning && (
              <Text style={styles.currentMeta}>{review.vocabItem.meaning}</Text>
            )}
            <Text style={styles.currentMeta}>
              今日生词 · 生词本共 {review.vocabCount} 词
              {review.vocabItem.bookTitle ? ' · 出自《' + review.vocabItem.bookTitle + '》' : ''}
            </Text>
          </View>
        ) : (
          <Text style={styles.emptyHint}>生词本还是空的。阅读时选中生词加入生词本，这里每天回顾一个。</Text>
        )}
        {review.dueCount > 0 && (
          <TouchableOpacity style={styles.dueBanner} activeOpacity={0.85}
            onPress={() => { if (onGoVocab) onGoVocab(); }}>
            <Text style={styles.dueText}>
              {review.dueCount} 个生词到期该复习了{onGoVocab ? '，点按去复习 ›' : '（到「我的 → 生词本」复习）'}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* 5 阅读队列排序 + 读完推荐下一本 */}
      {queue.length > 0 && (
        <>
          <Text style={[styles.sectionLabel, styles.sectionHead]}>阅读队列</Text>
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
                  onPress={() => onOpen(recommendation.book)}>
                  <Text style={styles.smallBtnText}>开始阅读</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
          <View style={styles.card}>
            {queue.slice(0, 10).map((book, i) => (
              <View key={book.id} style={[styles.queueRow, i > 0 && styles.queueRowBorder]}>
                <Text style={styles.queueIndex}>{i + 1}</Text>
                <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.8}
                  onPress={() => onOpen(book)}>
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
                <TouchableOpacity hitSlop={8} disabled={i === queue.length - 1}
                  onPress={() => moveQueue(book, 1)}>
                  <Text style={[styles.moveBtn,
                    i === queue.length - 1 && styles.moveBtnOff]}>↓</Text>
                </TouchableOpacity>
              </View>
            ))}
            {queue.length > 10 && (
              <Text style={styles.currentMeta}>队列共 {queue.length} 本，只显示前 10 本</Text>
            )}
          </View>
        </>
      )}

      {/* 7 历史按日期分组，时长/页数，可删单条 */}
      {histGroups.length > 0 && (
        <>
          <Text style={[styles.sectionLabel, styles.sectionHead]}>阅读历史</Text>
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
                      {entry.ratio != null && <ProgressBar ratio={entry.ratio} />}
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity hitSlop={10} onPress={() => deleteHistory(entry)}>
                    <Text style={styles.historyDel}>✕</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1, paddingHorizontal: 22 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionHead: { marginHorizontal: 22, marginTop: 28, marginBottom: 12 },
  sectionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.accent },
  hintLine: { fontSize: 12, lineHeight: 17, color: COLORS.sub, paddingHorizontal: 22, marginTop: -6, marginBottom: 10 },
  // 今日目标卡
  goalCard: { marginHorizontal: 20, marginTop: 16, backgroundColor: COLORS.accent, borderRadius: 18, padding: 20 },
  goalTitle: { fontSize: 16, lineHeight: 23, fontWeight: '700', color: '#fff', flex: 1, marginRight: 10 },
  streakText: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: '#E8C87E' },
  goalTrack: { height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.25)', marginTop: 14, overflow: 'hidden' },
  goalFill: { height: 5, backgroundColor: '#E8C87E' },
  calRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 16 },
  calCell: { alignItems: 'center', width: 20 },
  calDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.22)' },
  calDotOn: { backgroundColor: '#E8C87E' },
  calDotToday: { borderWidth: 1.5, borderColor: '#fff' },
  calDay: { fontSize: 10, lineHeight: 14, color: 'rgba(255,255,255,0.6)', marginTop: 4 },
  calDayToday: { color: '#fff', fontWeight: '700' },
  goalSub: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.75)', marginTop: 12 },
  // 在读横滑卡
  readingRow: { paddingHorizontal: 20, gap: 16 },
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
  inlineBtn: { alignSelf: 'flex-start', marginTop: 12 },
  recapToggle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recapToggleText: { fontSize: 13, lineHeight: 18, color: COLORS.sub, fontWeight: '600' },
  recapBtn: { borderWidth: 1, borderColor: COLORS.gold, borderRadius: 22,
              paddingHorizontal: 16, paddingVertical: 11 },
  recapBtnText: { color: '#8A6A2B', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  recapBox: { backgroundColor: COLORS.accentSoft, borderRadius: 12, padding: 12, marginTop: 14 },
  recapLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  recapText: { fontSize: 14, lineHeight: 21, color: COLORS.ink, marginTop: 6 },
  errorText: { fontSize: 13, lineHeight: 18, color: COLORS.danger, marginTop: 10 },
  emptyCard: { marginHorizontal: 20, backgroundColor: '#FFFDF7', borderRadius: 18,
               borderWidth: 0.5, borderColor: COLORS.line, padding: 24, alignItems: 'flex-start' },
  emptyTitle: { fontSize: 18, lineHeight: 25, fontWeight: '600', color: COLORS.ink },
  emptyHint: { fontSize: 14, color: COLORS.sub, marginTop: 8, lineHeight: 21 },
  // 通用卡片
  card: { marginHorizontal: 20, backgroundColor: '#FFFDF7', borderRadius: 18,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 18 },
  divider: { height: 0.5, backgroundColor: COLORS.line, marginVertical: 16 },
  reviewQuote: { fontSize: 16, lineHeight: 25, color: COLORS.ink, fontWeight: '600' },
  vocabWord: { fontSize: 20, lineHeight: 27, fontWeight: '700', color: COLORS.ink },
  vocabPhonetic: { fontSize: 13, color: COLORS.sub, fontWeight: '400' },
  dueBanner: { backgroundColor: '#FBF3DF', borderRadius: 12, padding: 12, marginTop: 14 },
  dueText: { fontSize: 13, lineHeight: 19, color: '#8A6A2B', fontWeight: '600' },
  // 队列
  recommendCard: { marginHorizontal: 20, marginBottom: 12, backgroundColor: COLORS.accentSoft,
                   borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, padding: 16 },
  recommendLabel: { fontSize: 12, lineHeight: 17, fontWeight: '700', color: COLORS.accent },
  smallBtn: { backgroundColor: COLORS.accent, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 8 },
  smallBtnText: { color: '#fff', fontSize: 13, lineHeight: 18, fontWeight: '700' },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  queueRowBorder: { borderTopWidth: 0.5, borderTopColor: COLORS.line },
  queueIndex: { fontSize: 14, fontWeight: '700', color: COLORS.accent, width: 22, textAlign: 'center' },
  moveBtn: { fontSize: 17, lineHeight: 24, color: COLORS.accent, paddingHorizontal: 6 },
  moveBtnOff: { color: COLORS.faint, opacity: 0.4 },
  // 历史
  groupLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.sub,
                marginHorizontal: 22, marginTop: 14, marginBottom: 8 },
  historyItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
                 borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
                 padding: 14, marginHorizontal: 20, marginBottom: 10 },
  historyMain: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  historyTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  historyDel: { fontSize: 15, color: COLORS.faint, paddingHorizontal: 6, marginLeft: 8 },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: COLORS.accentSoft,
                   marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: COLORS.accent },
});
