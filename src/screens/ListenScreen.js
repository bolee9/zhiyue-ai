import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, Switch,
} from 'react-native';
import { listBooks } from '../core/store';
import {
  listenProgressText, listenProgressRatio, recentListenBooks, listenShelfBooks,
} from '../core/listen';
import { formatTime } from '../core/podcast';
import BookCover from '../components/BookCover';
import PodcastCenter from './PodcastCenter';
import { COLORS } from '../theme';

/**
 * 听书 Tab（语音播报独立成块，不和阅读冲突）：
 * 正在播放 / 最近收听 / 听书书架 / 播客订阅。
 * 听书进度与阅读进度独立保存；「同步进度」开关默认关，
 * 开启后听书与阅读才互相跟随。
 */
export default function ListenScreen({
  settings, onSettingsChange, refreshKey,
  listenSession, listenPosition, playing,
  podcastNow, podcastProgress, onPlayEpisode,
  onListenBook, onOpenPlayer, onTogglePlay, onOpenPodcastPlayer, onGoShelf,
}) {
  const [books, setBooks] = useState([]);
  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { refresh(); }, [refresh, refreshKey]);

  const syncOn = !!settings.syncReadListenProgress;
  const recent = recentListenBooks(books, 6);
  const shelf = listenShelfBooks(books);
  const nowBook = listenSession?.book || null;
  const nowChapter = listenSession?.content?.chapters?.[listenPosition?.chapter]?.title || '';

  const bookRow = (book, keyPrefix) => {
    const isNow = nowBook && nowBook.id === book.id;
    const ratio = listenProgressRatio(book);
    return (
      <TouchableOpacity key={keyPrefix + book.id} style={styles.row} activeOpacity={0.75}
        onPress={() => (isNow ? onOpenPlayer() : onListenBook(book))}>
        <BookCover book={book} size="small" showProgress={false} />
        <View style={styles.rowMeta}>
          <Text style={styles.rowTitle} numberOfLines={1}>{book.title}</Text>
          <Text style={styles.rowSub} numberOfLines={1}>
            {(book.author || '佚名') + ' · ' + listenProgressText(book)}
          </Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: Math.round(ratio * 100) + '%' }]} />
          </View>
        </View>
        <View style={[styles.playBtn, isNow && playing && styles.playBtnOn]}>
          <Text style={[styles.playIcon, isNow && playing && styles.playIconOn]}>
            {isNow && playing ? '❚❚' : '▶'}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <Text style={styles.title}>听书</Text>
      <Text style={styles.subtitle}>语音播报独立一块，听书进度与阅读进度分开保存</Text>

      <View style={styles.syncCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.syncTitle}>同步阅读进度</Text>
          <Text style={styles.syncSub}>
            {syncOn ? '已开启：听书与阅读互相跟随到同一位置'
              : '已关闭：听书、阅读各记各的，互不覆盖'}
          </Text>
        </View>
        <Switch value={syncOn}
          onValueChange={v => onSettingsChange({ ...settings, syncReadListenProgress: v })}
          trackColor={{ true: COLORS.accent, false: COLORS.line }} />
      </View>

      <Text style={styles.section}>正在播放</Text>
      {podcastNow ? (
        <TouchableOpacity style={styles.nowCard} activeOpacity={0.85} onPress={onOpenPodcastPlayer}>
          <View style={styles.podCover}><Text style={styles.podCoverText}>播客</Text></View>
          <View style={styles.rowMeta}>
            <Text style={styles.rowTitle} numberOfLines={1}>{podcastNow.ep.title}</Text>
            <Text style={styles.rowSub} numberOfLines={1}>
              {(podcastNow.playing ? '正在播放 · ' : '已暂停 · ') + podcastNow.subName +
                ' · ' + formatTime(podcastNow.posSec) + '/' + formatTime(podcastNow.durSec)}
            </Text>
          </View>
          <Text style={styles.nowGo}>›</Text>
        </TouchableOpacity>
      ) : nowBook ? (
        <TouchableOpacity style={styles.nowCard} activeOpacity={0.85} onPress={onOpenPlayer}>
          <BookCover book={nowBook} size="small" showProgress={false} />
          <View style={styles.rowMeta}>
            <Text style={styles.rowTitle} numberOfLines={1}>{nowBook.title}</Text>
            <Text style={styles.rowSub} numberOfLines={1}>
              {(playing ? '正在朗读 · ' : '已暂停 · ') + nowChapter}
            </Text>
          </View>
          <TouchableOpacity style={styles.playBtn} hitSlop={8}
            onPress={e => { e.stopPropagation(); onTogglePlay(); }}>
            <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      ) : (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>暂无正在播放，从下方听书书架选一本开始听</Text>
        </View>
      )}

      {recent.length > 0 && (
        <>
          <Text style={styles.section}>最近收听</Text>
          {recent.map(b => bookRow(b, 'recent-'))}
        </>
      )}

      <Text style={styles.section}>听书书架</Text>
      {shelf.length === 0 ? (
        <TouchableOpacity style={styles.emptyCard} onPress={onGoShelf}>
          <Text style={styles.emptyText}>书架还没有书，点这里去书架导入或下载 ›</Text>
        </TouchableOpacity>
      ) : shelf.map(b => bookRow(b, 'shelf-'))}

      <Text style={styles.section}>播客订阅</Text>
      <PodcastCenter podcastNow={podcastNow} podcastProgress={podcastProgress}
        onPlayEpisode={onPlayEpisode} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingHorizontal: 18 },
  title: { fontSize: 28, lineHeight: 38, fontWeight: '800', color: COLORS.ink, marginTop: 56 },
  subtitle: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 4, marginBottom: 14 },
  syncCard: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.card,
    borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line, padding: 14,
  },
  syncTitle: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: COLORS.ink },
  syncSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3, paddingRight: 10 },
  section: { fontSize: 17, lineHeight: 24, fontWeight: '800', color: COLORS.ink, marginTop: 22, marginBottom: 10 },
  nowCard: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.accentSoft,
    borderRadius: 14, padding: 12,
  },
  emptyCard: {
    backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16,
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: COLORS.sub },
  podCover: {
    width: 54, height: 76, borderRadius: 5, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  podCoverText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.card,
    borderRadius: 14, borderWidth: 0.5, borderColor: COLORS.line,
    padding: 10, marginBottom: 10,
  },
  rowMeta: { flex: 1, marginLeft: 12 },
  rowTitle: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: COLORS.ink },
  rowSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  track: { height: 4, borderRadius: 2, backgroundColor: COLORS.line, marginTop: 8, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: COLORS.accent },
  playBtn: {
    width: 40, height: 40, borderRadius: 20, marginLeft: 10,
    borderWidth: 1.5, borderColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  playBtnOn: { backgroundColor: COLORS.accent },
  playIcon: { color: COLORS.accent, fontSize: 13, lineHeight: 19, fontWeight: '700' },
  playIconOn: { color: '#fff' },
  nowGo: { fontSize: 22, color: COLORS.sub, marginLeft: 8 },
});
