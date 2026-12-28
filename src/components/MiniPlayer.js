import React, { useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Animated, PanResponder } from 'react-native';
import BookCover from './BookCover';
import PlayerIcon from './PlayerIcon';
import { COLORS } from '../theme';

/**
 * 全局迷你播放器（仅一级 Tab 显示，二级页自动隐藏，逻辑在 App）：
 * 高 52、封面 36 圆角、底部 2px 绿进度条；×/右滑平滑收起，
 * 只隐藏不停音频不清进度（常驻开关开时不自动收起）。
 */
export default function MiniPlayer({ book, title, subtitle, chapterTitle, playing,
  progressRatio, onOpen, onToggle, onClose }) {
  const slide = useRef(new Animated.Value(0)).current;
  const closeSmooth = () => {
    Animated.timing(slide, { toValue: 420, duration: 200, useNativeDriver: true })
      .start(() => onClose && onClose());
  };
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dx > 18 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_, g) => { if (g.dx > 0) slide.setValue(g.dx); },
    onPanResponderRelease: (_, g) => {
      if (g.dx > 80 || g.vx > 0.5) closeSmooth();
      else Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () =>
      Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start(),
  })).current;
  const ratio = Math.min(1, Math.max(0, progressRatio || 0));
  return (
    <Animated.View style={[styles.bar, { transform: [{ translateX: slide }] }]}
      {...pan.panHandlers}>
      <TouchableOpacity style={styles.main} activeOpacity={0.9} onPress={onOpen}>
        {book
          ? <BookCover book={book} dims={{ width: 36, height: 36, radius: 9 }}
              showProgress={false} />
          : (
            <View style={styles.podCover}>
              <PlayerIcon name="voice" size={18} color={COLORS.accent} />
            </View>
          )}
        <View style={styles.meta}>
          <Text style={styles.title} numberOfLines={1}>{title || book?.title}</Text>
          <Text style={styles.chapter} numberOfLines={1}>
            {subtitle || ((chapterTitle ? chapterTitle + ' · ' : '') +
              (playing ? '播放中' : '暂停中'))}
          </Text>
        </View>
      </TouchableOpacity>
      <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}
        hitSlop={6}>
        <PlayerIcon name={playing ? 'pause' : 'play'} size={17} color="#fff" />
      </TouchableOpacity>
      <TouchableOpacity style={styles.closeBtn} onPress={closeSmooth} activeOpacity={0.7}
        hitSlop={6}>
        <PlayerIcon name="close" size={15} color={COLORS.faint} />
      </TouchableOpacity>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: (ratio * 100) + '%' }]} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    height: 52, flexDirection: 'row', alignItems: 'center',
    marginHorizontal: 14, marginBottom: 8, paddingLeft: 8, paddingRight: 6,
    backgroundColor: '#FFFDF7', borderRadius: 14, overflow: 'hidden',
    borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.12, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  podCover: {
    width: 36, height: 36, borderRadius: 9, backgroundColor: COLORS.accentSoft,
    alignItems: 'center', justifyContent: 'center',
  },
  meta: { flex: 1, marginLeft: 10, minWidth: 0 },
  title: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: COLORS.ink },
  chapter: { fontSize: 11, lineHeight: 15, color: COLORS.sub, marginTop: 1 },
  playBtn: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center', marginLeft: 14,
  },
  closeBtn: {
    width: 34, height: 38, marginLeft: 12,
    alignItems: 'center', justifyContent: 'center',
  },
  progressTrack: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: 2,
    backgroundColor: 'rgba(31,61,51,0.12)',
  },
  progressFill: { height: 2, backgroundColor: '#2E7D5B' },
});
