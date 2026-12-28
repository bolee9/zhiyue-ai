import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';
import { listBooks, loadStats, loadWishlist, loadVocab } from '../core/store';
import { summarize, formatDuration } from '../core/stats';
import { bookStatus } from '../core/library';
import { COLORS } from '../theme';
import Accordion from '../components/Accordion';
import Constants from 'expo-constants';

/** 我的 Tab：阅读数据总览入口 / 笔记 / 想读 / 设置 / 版本 */
export default function MineScreen({ settings, onOpenStats, onOpenNotes, onOpenVocab, onOpenWishlist, onOpenAccount, onOpenSettings, onOpenAi, refreshKey }) {
  const [sum, setSum] = useState(null);
  const [books, setBooks] = useState([]);
  const [wishCount, setWishCount] = useState(0);
  const [vocabCount, setVocabCount] = useState(0);

  const refresh = useCallback(async () => {
    setSum(summarize(await loadStats()));
    setBooks(await listBooks());
    setWishCount((await loadWishlist()).length);
    setVocabCount((await loadVocab()).length);
  }, []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const finishedCount = books.filter(b => bookStatus(b) === 'finished').length;
  const notesCount = books.reduce((n, b) => n + (b.notes || []).length, 0);

  const Entry = ({ label, value, onPress, last }) => (
    <TouchableOpacity style={[styles.entry, !last && styles.entryBorder]} onPress={onPress}>
      <Text style={styles.entryLabel}>{label}</Text>
      <Text style={styles.entryValue}>{value} ›</Text>
    </TouchableOpacity>
  );

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <Text style={styles.title}>我的</Text>
      <Text style={styles.subTitle}>个人阅读 · 登录账号后多设备同步进度与笔记</Text>

      <TouchableOpacity style={styles.dataCard} onPress={onOpenStats} activeOpacity={0.9}>
        <View style={styles.dataRow}>
          <View style={styles.dataCell}>
            <Text style={styles.dataValue}>{sum ? formatDuration(sum.today) : '—'}</Text>
            <Text style={styles.dataLabel}>今日阅读</Text>
          </View>
          <View style={styles.dataCell}>
            <Text style={styles.dataValue}>{sum ? sum.streak + ' 天' : '—'}</Text>
            <Text style={styles.dataLabel}>连续阅读</Text>
          </View>
          <View style={styles.dataCell}>
            <Text style={styles.dataValue}>{finishedCount} 本</Text>
            <Text style={styles.dataLabel}>已读完</Text>
          </View>
        </View>
        <Text style={styles.dataHint}>
          每日目标 {settings.dailyGoalMin || 30} 分钟 · 点此查看周/月/年统计与阅读日历 ›
        </Text>
      </TouchableOpacity>

      <Accordion title="阅读与数据" icon="text" count={4}>
        <Entry label="阅读数据" value={sum ? '累计 ' + formatDuration(sum.total) : ''} onPress={onOpenStats} />
        <Entry label="我的笔记与划线" value={notesCount + ' 条'} onPress={onOpenNotes} />
        <Entry label="生词本" value={vocabCount + ' 词'} onPress={onOpenVocab} />
        <Entry label="想读收藏" value={wishCount + ' 本'} onPress={onOpenWishlist} last />
      </Accordion>
      <Accordion title="智能功能" icon="voice" count={1}>
        <Entry label="AI 助手" value="导图·小测·陪读·脑洞版" onPress={onOpenAi} last />
      </Accordion>
      <Accordion title="账号与设置" icon="timer" count={3}>
        <Entry label="账号与同步" value="多设备" onPress={onOpenAccount} />
        <Entry label="设置" value="" onPress={onOpenSettings} />
        <Entry label="知阅 AI" value={'v' + (Constants.expoConfig?.version || '')} onPress={onOpenSettings} last />
      </Accordion>

      <Text style={styles.hint}>
        未登录时书籍、进度与笔记只保存在本地；登录后同步到你自己的 Cloudflare 服务。
        云端朗读与 AI 助手仅在你配置后，把当前文本发送给你自己的服务商。
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 50 },
  title: { fontSize: 30, lineHeight: 42, fontWeight: '700', color: COLORS.ink, letterSpacing: 1, paddingHorizontal: 22 },
  subTitle: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 4, paddingHorizontal: 22 },
  dataCard: { marginHorizontal: 20, marginTop: 22, backgroundColor: COLORS.accent, borderRadius: 18,
              padding: 22 },
  dataRow: { flexDirection: 'row' },
  dataCell: { flex: 1, alignItems: 'center' },
  dataValue: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: '#fff' },
  dataLabel: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.75)', marginTop: 5 },
  dataHint: { fontSize: 12, lineHeight: 17, color: 'rgba(255,255,255,0.75)', marginTop: 18, textAlign: 'center' },
  card: { marginHorizontal: 20, marginTop: 20, backgroundColor: '#FFFDF7', borderRadius: 16,
          borderWidth: 0.5, borderColor: COLORS.line, overflow: 'hidden' },
  entry: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
           paddingHorizontal: 2, paddingVertical: 15 },
  entryBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  entryLabel: { fontSize: 16, lineHeight: 22, color: COLORS.ink },
  entryValue: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  hint: { fontSize: 13, lineHeight: 20, color: COLORS.sub, paddingHorizontal: 24, marginTop: 18 },
});
