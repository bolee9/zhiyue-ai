import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { listBooks, loadStats, loadWishlist, loadVocab, loadPlayHistory } from '../core/store';
import { summarize, formatDuration } from '../core/stats';
import { bookStatus } from '../core/library';
import { loadSyncState } from '../core/sync';
import { isDriveConnected, loadDriveMeta } from '../core/drive';
import { normalizeHistory } from '../core/playHistory';
import { goalRingModel, mineStatusModel, formatStamp } from '../core/readerBar';
import { COLORS } from '../theme';

/**
 * 我的 Tab（改版，无折叠组）：
 * 顶部账号卡（头像/昵称或点击登录 + 同步/备份状态，点卡进账号与同步）；
 * 四数数据条（今日/连续/已读完/累计）+ 每日目标进度环，整卡是唯一的
 * 阅读数据入口；快捷宫格 4 个平铺带数量；听书与播客 / 书源与备份 /
 * 设置三组平铺列表。底部说明已移入设置-关于。
 */
export default function MineScreen({
  settings, onOpenStats, onOpenNotes, onOpenVocab, onOpenWishlist, onOpenAccount,
  onOpenSettings, onOpenAi, onOpenListenHistory, onOpenPodcastGen, onOpenSources,
  onOpenBackup, refreshKey,
}) {
  const [sum, setSum] = useState(null);
  const [books, setBooks] = useState([]);
  const [wishCount, setWishCount] = useState(0);
  const [vocabCount, setVocabCount] = useState(0);
  const [historyCount, setHistoryCount] = useState(0);
  const [status, setStatus] = useState(() => mineStatusModel({}));
  const [lastBackupAt, setLastBackupAt] = useState(0);

  const refresh = useCallback(async () => {
    setSum(summarize(await loadStats()));
    setBooks(await listBooks());
    setWishCount((await loadWishlist()).length);
    setVocabCount((await loadVocab()).length);
    setHistoryCount(normalizeHistory(
      await loadPlayHistory().catch(() => null)).entries.length);
    const [sync, driveConnected, driveMeta] = await Promise.all([
      loadSyncState().catch(() => ({})),
      isDriveConnected().catch(() => false),
      loadDriveMeta().catch(() => ({})),
    ]);
    setLastBackupAt((driveMeta && driveMeta.lastBackupAt) || 0);
    setStatus(mineStatusModel({
      email: sync && sync.email,
      lastSyncAt: sync && sync.lastSyncAt,
      driveConnected,
      lastBackupAt: driveMeta && driveMeta.lastBackupAt,
    }));
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const finishedCount = books.filter(b => bookStatus(b) === 'finished').length;
  const notesCount = books.reduce((n, b) => n + (b.notes || []).length, 0);
  const aiNoteCount = books.reduce((n, b) =>
    n + (b.notes || []).filter(nt => nt.kind === 'ai').length, 0);
  const sourceCount = (settings.customSources || []).length;
  const goalMin = settings.dailyGoalMin || 30;
  const ring = goalRingModel(sum ? sum.today : 0, goalMin);
  const version = Constants.expoConfig?.version || '';

  const Entry = ({ icon, label, value, onPress, last }) => (
    <TouchableOpacity style={[styles.entry, !last && styles.entryBorder]}
      onPress={onPress} activeOpacity={0.65}>
      <View style={styles.entryIcon}>
        <Ionicons name={icon} size={20} color={COLORS.accent} />
      </View>
      <Text style={styles.entryLabel}>{label}</Text>
      {!!value && <Text style={styles.entryValue} numberOfLines={1}>{value}</Text>}
      <Text style={styles.entryChevron}>›</Text>
    </TouchableOpacity>
  );

  const Group = ({ title, children }) => (
    <View style={styles.group}>
      <Text style={styles.groupTitle}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );

  // 每日目标进度环：View 圆点环（不加依赖），点亮比例=今日/目标
  const RING_DOTS = 28;
  const ringDots = Array.from({ length: RING_DOTS }, (_, i) => {
    const angle = (i / RING_DOTS) * Math.PI * 2 - Math.PI / 2;
    const r = 34;
    return (
      <View key={i} style={[styles.ringDot, {
        left: 42 + r * Math.cos(angle) - 3,
        top: 42 + r * Math.sin(angle) - 3,
        backgroundColor: i / RING_DOTS < ring.ratio
          ? '#E8C87E' : 'rgba(255,255,255,0.28)',
      }]} />
    );
  });

  const quick = [
    { icon: 'create-outline', label: '笔记划线', value: notesCount + ' 条', fn: onOpenNotes },
    { icon: 'book-outline', label: '生词本', value: vocabCount + ' 词', fn: onOpenVocab },
    { icon: 'bookmark-outline', label: '想读收藏', value: wishCount + ' 本', fn: onOpenWishlist },
    { icon: 'sparkles-outline', label: 'AI 助手',
      value: aiNoteCount ? 'AI 笔记 ' + aiNoteCount + ' 条' : '导图·小测·陪读', fn: onOpenAi },
  ];

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <Text style={styles.title}>我的</Text>

      {/* 顶部账号卡 */}
      <TouchableOpacity style={styles.accountCard} onPress={onOpenAccount} activeOpacity={0.85}>
        <View style={styles.avatar}>
          {status.avatarText
            ? <Text style={styles.avatarText}>{status.avatarText}</Text>
            : <Ionicons name="person-outline" size={26} color={COLORS.accent} />}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.accountTitle} numberOfLines={1}>{status.title}</Text>
          <Text style={styles.accountSub} numberOfLines={1}>
            {status.syncText} · {status.backupText}
          </Text>
        </View>
        <Text style={styles.entryChevron}>›</Text>
      </TouchableOpacity>

      {/* 四数数据条 + 每日目标环（唯一阅读数据入口） */}
      <TouchableOpacity style={styles.dataCard} onPress={onOpenStats} activeOpacity={0.9}>
        <View style={styles.dataTopRow}>
          <View style={styles.ringBox}>
            {ringDots}
            <View style={styles.ringCenter}>
              <Text style={styles.ringPercent}>{ring.percent}%</Text>
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.goalTitle}>每日目标 {goalMin} 分钟</Text>
            <Text style={styles.goalSub}>
              {ring.reached ? '今日已达标，继续保持'
                : '今日还差 ' + ring.remainingMin + ' 分钟达标'}
            </Text>
            <Text style={styles.goalLink}>查看阅读数据与日历 ›</Text>
          </View>
        </View>
        <View style={styles.dataRow}>
          {[
            [sum ? formatDuration(sum.today) : '—', '今日阅读'],
            [sum ? sum.streak + ' 天' : '—', '连续阅读'],
            [finishedCount + ' 本', '已读完'],
            [sum ? formatDuration(sum.total) : '—', '累计阅读'],
          ].map(([v, l]) => (
            <View key={l} style={styles.dataCell}>
              <Text style={styles.dataValue} numberOfLines={1}>{v}</Text>
              <Text style={styles.dataLabel}>{l}</Text>
            </View>
          ))}
        </View>
      </TouchableOpacity>

      {/* 快捷宫格 4 个平铺不折叠 */}
      <View style={styles.quickRow}>
        {quick.map(q => (
          <TouchableOpacity key={q.label} style={styles.quickItem}
            onPress={q.fn} activeOpacity={0.7}>
            <View style={styles.quickIcon}>
              <Ionicons name={q.icon} size={22} color={COLORS.accent} />
            </View>
            <Text style={styles.quickLabel}>{q.label}</Text>
            <Text style={styles.quickValue} numberOfLines={1}>{q.value}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Group title="听书与播客">
        <Entry icon="time-outline" label="收听历史"
          value={historyCount ? historyCount + ' 条' : '暂无记录'}
          onPress={onOpenListenHistory} />
        <Entry icon="mic-outline" label="AI 生成播客" value="双人对话 · 后台生成"
          onPress={onOpenPodcastGen} last />
      </Group>

      <Group title="书源与备份">
        <Entry icon="globe-outline" label="书源中心"
          value={sourceCount ? '已添加 ' + sourceCount + ' 个' : '尚未添加'}
          onPress={onOpenSources} />
        <Entry icon="cloud-upload-outline" label="数据备份"
          value={lastBackupAt ? '上次备份 ' + formatStamp(lastBackupAt) : '尚未备份'}
          onPress={onOpenBackup} last />
      </Group>

      <Group title="设置">
        <Entry icon="settings-outline" label="设置"
          value={version ? '知阅 AI v' + version : ''}
          onPress={onOpenSettings} last />
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink,
           letterSpacing: 1, paddingHorizontal: 22 },
  accountCard: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7',
                 borderRadius: 18, borderWidth: 0.5, borderColor: COLORS.line,
                 padding: 18, flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 54, height: 54, borderRadius: 27, backgroundColor: COLORS.accentSoft,
            alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 24, lineHeight: 30, fontWeight: '700', color: COLORS.accent },
  accountTitle: { fontSize: 18, lineHeight: 25, fontWeight: '700', color: COLORS.ink },
  accountSub: { fontSize: 12.5, lineHeight: 18, color: COLORS.sub, marginTop: 3 },
  dataCard: { marginHorizontal: 20, marginTop: 16, backgroundColor: COLORS.accent,
              borderRadius: 18, padding: 20 },
  dataTopRow: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  ringBox: { width: 84, height: 84 },
  ringDot: { position: 'absolute', width: 6, height: 6, borderRadius: 3 },
  ringCenter: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                alignItems: 'center', justifyContent: 'center' },
  ringPercent: { fontSize: 19, lineHeight: 25, fontWeight: '800', color: '#fff' },
  goalTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#fff' },
  goalSub: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.78)', marginTop: 3 },
  goalLink: { fontSize: 13, lineHeight: 19, color: '#E8C87E', marginTop: 8, fontWeight: '600' },
  dataRow: { flexDirection: 'row', marginTop: 18, paddingTop: 16,
             borderTopWidth: 0.5, borderTopColor: 'rgba(255,255,255,0.22)' },
  dataCell: { flex: 1, alignItems: 'center' },
  dataValue: { fontSize: 16, lineHeight: 23, fontWeight: '700', color: '#fff' },
  dataLabel: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.75)', marginTop: 4 },
  quickRow: { flexDirection: 'row', marginHorizontal: 20, marginTop: 16,
              backgroundColor: '#FFFDF7', borderRadius: 18, borderWidth: 0.5,
              borderColor: COLORS.line, paddingVertical: 16 },
  quickItem: { flex: 1, alignItems: 'center', paddingHorizontal: 2 },
  quickIcon: { width: 46, height: 46, borderRadius: 23, backgroundColor: COLORS.accentSoft,
               alignItems: 'center', justifyContent: 'center' },
  quickLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink, marginTop: 7 },
  quickValue: { fontSize: 11.5, lineHeight: 16, color: COLORS.sub, marginTop: 2 },
  group: { marginHorizontal: 20, marginTop: 22 },
  groupTitle: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: COLORS.sub,
                marginBottom: 8, paddingHorizontal: 4 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5,
          borderColor: COLORS.line, paddingHorizontal: 16, overflow: 'hidden' },
  entry: { flexDirection: 'row', alignItems: 'center', paddingVertical: 15, gap: 12 },
  entryBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  entryIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: COLORS.accentSoft,
               alignItems: 'center', justifyContent: 'center' },
  entryLabel: { flex: 1, fontSize: 16, lineHeight: 22, color: COLORS.ink },
  entryValue: { fontSize: 13, lineHeight: 19, color: COLORS.sub, flexShrink: 1 },
  entryChevron: { fontSize: 18, lineHeight: 24, color: COLORS.faint },
});
