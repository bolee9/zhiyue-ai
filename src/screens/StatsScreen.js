import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert } from 'react-native';
import { listBooks, loadStats } from '../core/store';
import { summarize, monthCalendar, formatDuration, last7Days, splitTotals } from '../core/stats';
import { bookStatus } from '../core/library';
import { COLORS } from '../theme';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

/** 阅读数据：日/周/月/年时长、阅读天数、连续天数、已读完、笔记数、日历、目标 */
export default function StatsScreen({ settings, onSettingsChange, onBack, refreshKey }) {
  const [stats, setStats] = useState({ days: {} });
  const [books, setBooks] = useState([]);
  const now = new Date();
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth());
  const [goalDraft, setGoalDraft] = useState(String(settings.dailyGoalMin || 30));
  const [goalFeedback, setGoalFeedback] = useState('');
  const [showCustomGoal, setShowCustomGoal] = useState(false);
  const toastGoal = m => {
    setGoalFeedback('✓ 每日目标已保存：' + m + ' 分钟');
    setTimeout(() => setGoalFeedback(''), 2000);
  };
  const goalDirty = goalDraft.trim() !== String(settings.dailyGoalMin || 30);
  const saveGoal = () => {
    const m = parseInt(goalDraft, 10);
    if (!m || m < 1 || m > 1440) { Alert.alert('目标不正确', '请输入 1~1440 之间的分钟数'); return; }
    onSettingsChange({ ...settings, dailyGoalMin: m });
    setGoalDraft(String(m));
    toastGoal(m); setShowCustomGoal(false);
  };

  const refresh = useCallback(async () => {
    setStats(await loadStats());
    setBooks(await listBooks());
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const sum = summarize(stats);
  const finishedCount = books.filter(b => bookStatus(b) === 'finished').length;
  const notesCount = books.reduce((n, b) => n + (b.notes || []).length, 0);
  const bookmarksCount = books.reduce((n, b) => n + (b.bookmarks || []).length, 0);
  const cells = monthCalendar(stats, calYear, calMonth);
  const goalSec = (settings.dailyGoalMin || 30) * 60;
  const split = splitTotals(stats);
  const week7 = last7Days(stats);
  const week7Max = Math.max(60, ...week7.map(d => d.seconds));

  const moveMonth = delta => {
    const d = new Date(calYear, calMonth + delta, 1);
    setCalYear(d.getFullYear()); setCalMonth(d.getMonth());
  };

  const Stat = ({ label, value }) => (
    <View style={styles.statCell}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}>
          <Text style={styles.back}>‹ 我的</Text>
        </TouchableOpacity>
        <Text style={styles.title}>阅读数据</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 240 }}>

      <View style={styles.card}>
        <View style={styles.statRow}>
          <Stat label="今日" value={formatDuration(sum.today)} />
          <Stat label="本周" value={formatDuration(sum.week)} />
          {sum.month === sum.year && sum.year === sum.total
            ? <Stat label="本月/今年/累计" value={formatDuration(sum.total)} />
            : <Stat label="本月" value={formatDuration(sum.month)} />}
        </View>
        {!(sum.month === sum.year && sum.year === sum.total) && (
          <View style={[styles.statRow, { marginTop: 22 }]}>
            <Stat label="今年" value={formatDuration(sum.year)} />
            <Stat label="累计" value={formatDuration(sum.total)} />
            <Stat label="阅读天数" value={sum.activeDays + ' 天'} />
          </View>
        )}
        <View style={[styles.statRow, { marginTop: 22 }]}>
          <Stat label="累计阅读" value={formatDuration(split.read)} />
          <Stat label="累计听书" value={formatDuration(split.listen)} />
          <Stat label="连续阅读" value={sum.streak + ' 天'} />
        </View>
        <View style={[styles.statRow, { marginTop: 22 }]}>
          <Stat label="已读完" value={finishedCount + ' 本'} />
          <Stat label="笔记/划线" value={notesCount + ' 条'} />
          <Stat label="书签" value={bookmarksCount + ' 个'} />
        </View>
        <Text style={styles.cardHint}>今日 {formatDuration(sum.today)} = 阅读 {formatDuration(sum.todayRead || 0)} + 听书 {formatDuration(sum.todayListen || 0)}（前台每 10 秒记账，朗读中记听书、否则记阅读）</Text>
        <Text style={styles.cardHint}>书架共 {books.length} 本</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>近 7 天</Text>
        <View style={styles.chartRow}>
          {week7.map(d => (
            <View key={d.key} style={styles.chartCol}>
              <Text style={styles.chartVal}>{d.seconds ? Math.round(d.seconds / 60) + '分' : ''}</Text>
              <View style={styles.chartTrack}>
                <View style={[styles.chartBar,
                  { height: Math.max(3, Math.round(72 * d.seconds / week7Max)) }]} />
              </View>
              <Text style={styles.chartLabel}>{d.label}</Text>
            </View>
          ))}
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>每日阅读目标</Text>
        <View style={styles.goalRow}>
          {[15, 30, 45, 60, 90].map(m => (
            <TouchableOpacity key={m}
              onPress={() => { onSettingsChange({ ...settings, dailyGoalMin: m });
                setGoalDraft(String(m)); toastGoal(m); }}
              style={[styles.goalChip, settings.dailyGoalMin === m && styles.goalChipOn]}>
              <Text style={[styles.goalText, settings.dailyGoalMin === m && styles.goalTextOn]}>{m} 分钟</Text>
            </TouchableOpacity>
          ))}
        </View>
        {!showCustomGoal ? (
          <TouchableOpacity onPress={() => setShowCustomGoal(true)} hitSlop={6}>
            <Text style={[styles.cardHint, { color: COLORS.accent, fontWeight: '600' }]}>自定义目标 ›</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.goalInputRow}>
            <TextInput style={styles.goalInput} value={goalDraft} onChangeText={setGoalDraft}
              keyboardType="number-pad" placeholder="自定义分钟" placeholderTextColor={COLORS.faint} />
            {goalDirty && (
              <TouchableOpacity style={styles.goalSaveBtn} onPress={saveGoal}>
                <Text style={styles.goalSaveText}>保存</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        {!!goalFeedback && !goalDirty && (
          <Text style={[styles.cardHint, { color: COLORS.accent, fontWeight: '600' }]}>{goalFeedback}</Text>
        )}
        <Text style={styles.cardHint}>
          今日 {formatDuration(sum.today)} / 目标 {settings.dailyGoalMin || 30} 分钟
          {sum.today >= goalSec ? '，已达成 🎉' : '，还差 ' + formatDuration(goalSec - sum.today)}
        </Text>
      </View>

      <View style={styles.card}>
        <View style={styles.calHeader}>
          <TouchableOpacity onPress={() => moveMonth(-1)} hitSlop={10}>
            <Text style={styles.calNav}>‹</Text>
          </TouchableOpacity>
          <Text style={styles.cardTitle}>{calYear} 年 {calMonth + 1} 月</Text>
          <TouchableOpacity onPress={() => moveMonth(1)} hitSlop={10}>
            <Text style={styles.calNav}>›</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.calRow}>
          {WEEKDAYS.map(d => <Text key={d} style={styles.calWeekday}>{d}</Text>)}
        </View>
        <View style={styles.calGrid}>
          {cells.map(c => (
            <View key={c.key} style={styles.calCell}>
              <View style={[
                styles.calDay,
                c.seconds > 0 && styles.calDayRead,
                c.seconds >= goalSec && styles.calDayGoal,
                c.isToday && styles.calDayToday,
              ]}>
                <Text style={[
                  styles.calDayText,
                  !c.inMonth && styles.calDayDim,
                  c.seconds > 0 && styles.calDayTextRead,
                ]}>{c.day}</Text>
              </View>
              {c.seconds > 0 && c.inMonth && (
                <Text style={styles.calMin}>{Math.round(c.seconds / 60)}分</Text>
              )}
            </View>
          ))}
        </View>
        <Text style={styles.cardHint}>深绿=达成目标，浅绿=读过</Text>
      </View>
    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  card: { marginHorizontal: 20, marginTop: 20, backgroundColor: '#FFFDF7', borderRadius: 18,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 22 },
  cardTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink },
  cardHint: { fontSize: 12, color: COLORS.faint, marginTop: 16, lineHeight: 18 },
  statRow: { flexDirection: 'row' },
  statCell: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 18, lineHeight: 27, fontWeight: '700', color: COLORS.accent },
  statLabel: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 5 },
  goalRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
  goalChip: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 18, backgroundColor: '#EFE9DA' },
  goalChipOn: { backgroundColor: COLORS.accent },
  goalText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  goalTextOn: { color: '#fff', fontWeight: '700' },
  goalInputRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16 },
  goalInput: { width: 120, backgroundColor: COLORS.paper, borderRadius: 10,
               paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, lineHeight: 21, color: COLORS.ink },
  goalSaveBtn: { backgroundColor: COLORS.accent, borderRadius: 20,
                 paddingHorizontal: 22, paddingVertical: 11 },
  goalSaveText: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '700' },
  unsavedMark: { color: COLORS.gold, fontSize: 13, lineHeight: 18, fontWeight: '700' },
  calHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  calNav: { fontSize: 26, lineHeight: 36, color: COLORS.accent, paddingHorizontal: 8, paddingVertical: 4 },
  calRow: { flexDirection: 'row', marginTop: 16 },
  calWeekday: { flex: 1, textAlign: 'center', fontSize: 12, lineHeight: 17, color: COLORS.faint },
  calGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 },
  calCell: { width: '14.28%', alignItems: 'center', paddingVertical: 4, minHeight: 60 },
  calDay: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  calDayRead: { backgroundColor: COLORS.accentSoft },
  calDayGoal: { backgroundColor: COLORS.accent },
  calDayToday: { borderWidth: 1.5, borderColor: COLORS.gold },
  calDayText: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  calDayDim: { color: COLORS.faint },
  calDayTextRead: { fontWeight: '700', color: COLORS.accent },
  calMin: { fontSize: 11, lineHeight: 15, color: COLORS.sub, marginTop: 2 },
  chartRow: { flexDirection: 'row', marginTop: 18 },
  chartCol: { flex: 1, alignItems: 'center' },
  chartVal: { fontSize: 11, lineHeight: 15, color: COLORS.sub, height: 16 },
  chartTrack: { height: 72, justifyContent: 'flex-end', marginTop: 4 },
  chartBar: { width: 18, borderRadius: 5, backgroundColor: COLORS.accent },
  chartLabel: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 6 },
});
