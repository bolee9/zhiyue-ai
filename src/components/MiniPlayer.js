import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import BookCover from './BookCover';
import PlayerIcon from './PlayerIcon';
import { COLORS } from '../theme';

/**
 * 全局迷你播放器：跨页面快速控制（与听书中心「正在播放」区展示分工）。
 * × 为真关闭：只隐藏迷你条，不停音频、不清进度、切页不自动重现
 * （显示状态与播放状态分离，逻辑在 App + core/listen.shouldShowMiniPlayer）。
 */
export default function MiniPlayer({ book, title, subtitle, chapterTitle, playing, onOpen, onToggle, onClose }) {
  return (
    <TouchableOpacity style={styles.bar} activeOpacity={0.9} onPress={onOpen}>
      {book
        ? <BookCover book={book} size="mini" showProgress={false} />
        : (
          <View style={styles.podCover}>
            <PlayerIcon name="voice" size={20} color={COLORS.accent} />
          </View>
        )}
      <View style={styles.meta}>
        <Text style={styles.title} numberOfLines={1}>{title || book?.title}</Text>
        <Text style={styles.chapter} numberOfLines={1}>
          {subtitle || ((playing ? '正在朗读 · ' : '已暂停 · ') + chapterTitle)}
        </Text>
      </View>
      <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}>
        <PlayerIcon name={playing ? 'pause' : 'play'} size={18} color="#fff" />
      </TouchableOpacity>
      <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.7}>
        <PlayerIcon name="close" size={16} color={COLORS.faint} />
      </TouchableOpacity>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: 14, marginBottom: 10, paddingVertical: 8, paddingLeft: 10, paddingRight: 4,
    backgroundColor: '#FFFDF7', borderRadius: 14,
    borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.12, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  podCover: {
    width: 42, height: 42, borderRadius: 9, backgroundColor: COLORS.accentSoft,
    alignItems: 'center', justifyContent: 'center',
  },
  meta: { flex: 1, marginLeft: 12 },
  title: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: COLORS.ink },
  chapter: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  playBtn: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  closeBtn: {
    width: 44, height: 44, marginLeft: 2,
    alignItems: 'center', justifyContent: 'center',
  },
});
