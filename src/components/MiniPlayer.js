import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image, ScrollView } from 'react-native';
import BookCover from './BookCover';
import PlayerIcon from './PlayerIcon';
import { COLORS } from '../theme';

/**
 * B 站式 mini 播放器（v0.6.7）：右下角小悬浮窗（封面 + ×），
 * × 关闭并停止播放；点小窗展开卡片（封面标题/进度条+时间/倍速/±15秒/
 * 暂停/播放列表）；听书/播客/AI 生成统一形态。
 * 展开卡内点封面标题进全屏播放页；播放列表可点选当前队列。
 */
export default function MiniPlayer({
  book, coverUri, title, subtitle, playing, progressRatio, posLabel, durLabel,
  speed, seekable, playlist, onOpen, onToggle, onClose, onSeekBy, onSeekRatio,
  onSpeed, onSelectItem, onPrevItem, onNextItem,
}) {
  const [expanded, setExpanded] = useState(false);
  const [showList, setShowList] = useState(false);
  const [trackW, setTrackW] = useState(0);
  const ratio = Math.min(1, Math.max(0, progressRatio || 0));

  const cover = (w, h, radius) => {
    if (book) {
      return <BookCover book={book} dims={{ width: w, height: h, radius }}
        showProgress={false} />;
    }
    if (coverUri) {
      return <Image source={{ uri: coverUri }}
        style={{ width: w, height: h, borderRadius: radius, resizeMode: 'cover',
          backgroundColor: COLORS.accentSoft }} />;
    }
    return (
      <View style={[styles.podCover, { width: w, height: h, borderRadius: radius }]}>
        <PlayerIcon name="voice" size={Math.round(w * 0.42)} color={COLORS.accent} />
      </View>
    );
  };

  if (!expanded) {
    return (
      <View style={styles.floatWrap} pointerEvents="box-none">
        <TouchableOpacity style={styles.floatWin} activeOpacity={0.9}
          onPress={() => setExpanded(true)}>
          {cover(56, 56, 12)}
          <View style={styles.floatBadge}>
            <PlayerIcon name={playing ? 'pause' : 'play'} size={11} color="#fff" />
          </View>
          <View style={styles.floatProgress}>
            <View style={[styles.floatProgressFill, { width: (ratio * 100) + '%' }]} />
          </View>
        </TouchableOpacity>
        <TouchableOpacity style={styles.floatClose} hitSlop={8} activeOpacity={0.85}
          onPress={onClose}>
          <PlayerIcon name="close" size={12} color="#fff" />
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.cardWrap} pointerEvents="box-none">
      <View style={styles.card}>
        <View style={styles.cardHead}>
          <TouchableOpacity style={styles.headMain} activeOpacity={0.85} onPress={onOpen}>
            {cover(46, 46, 10)}
            <View style={styles.meta}>
              <Text style={styles.title} numberOfLines={1}>{title || book?.title}</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {subtitle || (playing ? '播放中' : '暂停中')}
              </Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={8} activeOpacity={0.8}
            onPress={() => { setExpanded(false); setShowList(false); }}>
            <PlayerIcon name="chevron-down" size={20} color={COLORS.faint} />
          </TouchableOpacity>
          <TouchableOpacity hitSlop={8} activeOpacity={0.8} onPress={onClose}
            style={{ marginLeft: 14 }}>
            <PlayerIcon name="close" size={16} color={COLORS.faint} />
          </TouchableOpacity>
        </View>

        <TouchableOpacity activeOpacity={0.9} disabled={!seekable}
          onLayout={e => setTrackW(e.nativeEvent.layout.width)}
          onPress={e => {
            if (seekable && trackW > 0 && onSeekRatio) {
              onSeekRatio(Math.min(1, Math.max(0, e.nativeEvent.locationX / trackW)));
            }
          }}
          style={styles.progressHit}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: (ratio * 100) + '%' }]} />
          </View>
        </TouchableOpacity>
        <View style={styles.timeRow}>
          <Text style={styles.timeText}>{posLabel || ''}</Text>
          <Text style={styles.timeText}>{durLabel || ''}</Text>
        </View>

        <View style={styles.controls}>
          <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
            onPress={() => onSpeed && onSpeed()}>
            <Text style={styles.speedText}>{(speed || 1) + 'x'}</Text>
            <Text style={styles.ctrlLabel}>倍速</Text>
          </TouchableOpacity>
          {seekable ? (
            <>
              <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
                onPress={() => onSeekBy && onSeekBy(-15)}>
                <PlayerIcon name="seek-back" size={26} color={COLORS.ink} />
                <Text style={styles.ctrlLabel}>-15秒</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.playBtn} activeOpacity={0.85} onPress={onToggle}>
                <PlayerIcon name={playing ? 'pause' : 'play'} size={20} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
                onPress={() => onSeekBy && onSeekBy(15)}>
                <PlayerIcon name="seek-forward" size={26} color={COLORS.ink} />
                <Text style={styles.ctrlLabel}>+15秒</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
                onPress={() => onPrevItem && onPrevItem()}>
                <PlayerIcon name="prev-chapter" size={24} color={COLORS.ink} />
                <Text style={styles.ctrlLabel}>上一段</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.playBtn} activeOpacity={0.85} onPress={onToggle}>
                <PlayerIcon name={playing ? 'pause' : 'play'} size={20} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
                onPress={() => onNextItem && onNextItem()}>
                <PlayerIcon name="next-chapter" size={24} color={COLORS.ink} />
                <Text style={styles.ctrlLabel}>下一段</Text>
              </TouchableOpacity>
            </>
          )}
          <TouchableOpacity style={styles.ctrlBtn} activeOpacity={0.8}
            onPress={() => setShowList(v => !v)}>
            <PlayerIcon name="list" size={24}
              color={showList ? COLORS.accent : COLORS.ink} />
            <Text style={[styles.ctrlLabel, showList && { color: COLORS.accent }]}>
              播放列表
            </Text>
          </TouchableOpacity>
        </View>

        {showList && (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {(playlist || []).map(item => (
              <TouchableOpacity key={item.key} activeOpacity={0.75}
                style={styles.listRow}
                onPress={() => onSelectItem && onSelectItem(item)}>
                <Text style={[styles.listTitle, item.current && styles.listTitleOn]}
                  numberOfLines={1}>{item.title}</Text>
                {!!item.subtitle && (
                  <Text style={styles.listSub} numberOfLines={1}>{item.subtitle}</Text>
                )}
                {item.current && (
                  <PlayerIcon name={playing ? 'pause' : 'play'} size={15}
                    color={COLORS.accent} />
                )}
              </TouchableOpacity>
            ))}
            {(!playlist || !playlist.length) && (
              <Text style={styles.listEmpty}>当前队列为空</Text>
            )}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  floatWrap: {
    position: 'absolute', right: 14, bottom: 86, zIndex: 50,
    width: 64, height: 64,
  },
  floatWin: {
    width: 56, height: 56, borderRadius: 12, overflow: 'hidden',
    backgroundColor: '#FFFDF7', borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.22, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  floatBadge: {
    position: 'absolute', right: 4, bottom: 6, width: 18, height: 18,
    borderRadius: 9, backgroundColor: 'rgba(31,61,51,0.85)',
    alignItems: 'center', justifyContent: 'center',
  },
  floatProgress: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: 3,
    backgroundColor: 'rgba(31,61,51,0.15)',
  },
  floatProgressFill: { height: 3, backgroundColor: '#2E7D5B' },
  floatClose: {
    position: 'absolute', top: -8, right: -2, width: 22, height: 22,
    borderRadius: 11, backgroundColor: 'rgba(35,42,39,0.75)',
    alignItems: 'center', justifyContent: 'center',
  },
  podCover: {
    backgroundColor: COLORS.accentSoft, alignItems: 'center', justifyContent: 'center',
  },
  cardWrap: {
    position: 'absolute', left: 12, right: 12, bottom: 82, zIndex: 50,
  },
  card: {
    backgroundColor: '#FFFDF7', borderRadius: 18, padding: 14,
    borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.2, shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center' },
  headMain: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  meta: { flex: 1, marginLeft: 10, minWidth: 0 },
  title: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: COLORS.ink },
  subtitle: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 1 },
  progressHit: { paddingVertical: 10, marginTop: 4 },
  progressTrack: {
    height: 4, borderRadius: 2, backgroundColor: 'rgba(31,61,51,0.12)',
    overflow: 'hidden',
  },
  progressFill: { height: 4, backgroundColor: '#2E7D5B' },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between' },
  timeText: { fontSize: 11, lineHeight: 15, color: COLORS.faint },
  controls: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginTop: 8, paddingHorizontal: 2,
  },
  ctrlBtn: { alignItems: 'center', minWidth: 52, paddingVertical: 4 },
  ctrlLabel: { fontSize: 11, lineHeight: 15, color: COLORS.sub, marginTop: 2 },
  speedText: { fontSize: 16, lineHeight: 26, fontWeight: '700', color: COLORS.ink },
  playBtn: {
    width: 50, height: 50, borderRadius: 25, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  list: { maxHeight: 220, marginTop: 8 },
  listRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11,
    borderTopWidth: 0.5, borderTopColor: COLORS.line,
  },
  listTitle: { flex: 1, fontSize: 14, lineHeight: 20, color: COLORS.ink },
  listTitleOn: { color: COLORS.accent, fontWeight: '700' },
  listSub: { fontSize: 11, lineHeight: 15, color: COLORS.faint, maxWidth: 90 },
  listEmpty: { fontSize: 13, lineHeight: 19, color: COLORS.faint, paddingVertical: 12 },
});
