import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';
import { listBooks, loadStats } from '../core/store';
import { sortBooks, bookStatus, STATUS_LABEL, relativeTime, lastReadTime } from '../core/library';
import { summarize } from '../core/stats';
import BookCover from '../components/BookCover';
import { COLORS, bookProgressRatio } from '../theme';

/** 阅读 Tab：继续阅读入口 + 今日阅读概览 + 阅读历史 */
export default function ContinueScreen({ settings, onOpen, onListen, onGoShelf, onGoDiscover, refreshKey }) {
  const [books, setBooks] = useState([]);
  const [todaySec, setTodaySec] = useState(0);

  const refresh = useCallback(async () => {
    setBooks(await listBooks());
    setTodaySec(summarize(await loadStats()).today);
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const byRecent = sortBooks(books.filter(b => bookStatus(b) !== 'todo'), 'recentRead');
  const current = byRecent.find(b => bookStatus(b) === 'reading') || byRecent[0];
  const history = byRecent.filter(b => !current || b.id !== current.id).slice(0, 20); // 历史不重复主卡那本
  const goalMin = settings.dailyGoalMin || 30;
  const todayMin = Math.floor(todaySec / 60);
  const ProgressBar = ({ ratio }) => (
    <View style={styles.progressTrack}>
      <View style={[styles.progressFill,
        { width: Math.max(0, Math.min(100, ratio * 100)) + '%' }]} />
    </View>
  );

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <Text style={styles.title}>阅读</Text>
      <Text style={styles.todayLine}>
        今日已读 {todaySec > 0 && todayMin === 0 ? '不足 1' : todayMin} / {goalMin} 分钟
      </Text>


      {current ? (
        <View style={styles.currentCard}>
          <Text style={styles.sectionLabel}>上次读到</Text>
          <View style={styles.currentRow}>
            <View style={styles.currentCover}><BookCover book={current} /></View>
            <View style={{ flex: 1, marginLeft: 16 }}>
              <Text style={styles.currentTitle} numberOfLines={2}>{current.title}</Text>
              <Text style={styles.currentMeta} numberOfLines={1}>
                {current.author || '未知作者'} · {STATUS_LABEL[bookStatus(current)]}
              </Text>
              <Text style={styles.currentMeta}>
                已读 {Math.round(bookProgressRatio(current) * 100)}%
                {lastReadTime(current) ? ' · ' + relativeTime(lastReadTime(current)) + '读过' : ''}
              </Text>
              <ProgressBar ratio={bookProgressRatio(current)} />
              <View style={styles.currentActions}>
                <TouchableOpacity style={styles.readBtn} onPress={() => onOpen(current)}>
                  <Text style={styles.readBtnText}>继续阅读</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.listenBtn} onPress={() => onListen(current)}>
                  <Text style={styles.listenBtnText}>▶ 续听</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>还没有开始阅读的书</Text>
          <Text style={styles.emptyHint}>去书架打开一本书，或在发现页用你添加的书源找书</Text>
          <View style={styles.currentActions}>
            <TouchableOpacity style={styles.readBtn} onPress={onGoShelf}>
              <Text style={styles.readBtnText}>去书架</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.listenBtn} onPress={onGoDiscover}>
              <Text style={styles.listenBtnText}>去发现</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {history.length > 0 && (
        <>
          <Text style={[styles.sectionLabel, { marginHorizontal: 22, marginTop: 28 }]}>阅读历史</Text>
          <FlatList
            data={history}
            keyExtractor={b => b.id}
            scrollEnabled={false}
            contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12 }}
            renderItem={({ item }) => (
              <TouchableOpacity style={styles.historyItem} onPress={() => onOpen(item)}>
                <View style={{ width: 36 }}><BookCover book={item} size="mini" showProgress={false} /></View>
                <View style={{ flex: 1, marginLeft: 14, marginRight: 10 }}>
                  <Text style={styles.historyTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.currentMeta}>
                    {STATUS_LABEL[bookStatus(item)]} · 已读 {Math.round(bookProgressRatio(item) * 100)}%
                    {lastReadTime(item) ? ' · ' + relativeTime(lastReadTime(item)) : ''}
                  </Text>
                  <ProgressBar ratio={bookProgressRatio(item)} />
                </View>
                <Text style={styles.chevron}>›</Text>
              </TouchableOpacity>
            )}
          />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1, paddingHorizontal: 22 },
  goalCard: { marginHorizontal: 20, marginTop: 20, backgroundColor: COLORS.accent, borderRadius: 18,
              padding: 20 },
  goalTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: '#fff' },
  goalSub: { fontSize: 13, lineHeight: 18, color: 'rgba(255,255,255,0.75)', marginTop: 6 },
  goalTrack: { height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.25)',
               marginTop: 16, overflow: 'hidden' },
  goalFill: { height: 5, backgroundColor: '#E8C87E' },
  currentCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 18,
                 borderWidth: 0.5, borderColor: COLORS.line, padding: 20 },
  sectionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.accent },
  currentRow: { flexDirection: 'row', marginTop: 16 },
  currentCover: { width: 92 },
  currentTitle: { fontSize: 19, fontWeight: '700', color: COLORS.ink, lineHeight: 26 },
  currentMeta: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginTop: 7 },
  currentActions: { flexDirection: 'row', gap: 12, marginTop: 18 },
  readBtn: { backgroundColor: COLORS.accent, borderRadius: 22, paddingHorizontal: 26, paddingVertical: 12 },
  readBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  listenBtn: { borderWidth: 1, borderColor: COLORS.accent, borderRadius: 22,
               paddingHorizontal: 22, paddingVertical: 12 },
  listenBtnText: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  emptyCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 18,
               borderWidth: 0.5, borderColor: COLORS.line, padding: 24, alignItems: 'flex-start' },
  emptyTitle: { fontSize: 18, lineHeight: 25, fontWeight: '600', color: COLORS.ink },
  emptyHint: { fontSize: 14, color: COLORS.sub, marginTop: 8, lineHeight: 21 },
  historyItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFDF7',
                 borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
                 padding: 14, marginBottom: 12 },
  historyTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink, marginRight: 6 },
  todayLine: { fontSize: 13, lineHeight: 19, color: COLORS.sub,
               paddingHorizontal: 22, marginTop: 8 },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: COLORS.accentSoft,
                   marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: COLORS.accent },
  chevron: { fontSize: 20, lineHeight: 28, color: COLORS.faint },
});
