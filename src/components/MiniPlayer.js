import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import BookCover from './BookCover';
import { COLORS } from '../theme';

export default function MiniPlayer({ book, title, subtitle, chapterTitle, playing, onOpen, onToggle, onClose }) {
  return (
    <TouchableOpacity style={styles.bar} activeOpacity={0.9} onPress={onOpen}>
      {book
        ? <BookCover book={book} size="mini" showProgress={false} />
        : <View style={styles.podCover}><Text style={styles.podCoverText}>播客</Text></View>}
      <View style={styles.meta}>
        <Text style={styles.title} numberOfLines={1}>{title || book?.title}</Text>
        <Text style={styles.chapter} numberOfLines={1}>
          {subtitle || ((playing ? '正在朗读 · ' : '已暂停 · ') + chapterTitle)}
        </Text>
      </View>
      <TouchableOpacity style={styles.playBtn} onPress={onToggle} hitSlop={8}>
        <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.closeBtn} onPress={onClose} hitSlop={8}>
        <Text style={styles.closeIcon}>✕</Text>
      </TouchableOpacity>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center',
    marginHorizontal: 14, marginBottom: 10, padding: 10,
    backgroundColor: '#FFFDF7', borderRadius: 14,
    borderWidth: 0.5, borderColor: COLORS.line,
    shadowColor: '#3A3226', shadowOpacity: 0.12, shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  podCover: { width: 42, height: 42, borderRadius: 9, backgroundColor: COLORS.accent,
              alignItems: 'center', justifyContent: 'center' },
  podCoverText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  meta: { flex: 1, marginLeft: 12 },
  title: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: COLORS.ink },
  chapter: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  playBtn: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  playIcon: { color: '#fff', fontSize: 14, lineHeight: 20, fontWeight: '700' },
  closeBtn: { marginLeft: 10, paddingHorizontal: 6, paddingVertical: 8 },
  closeIcon: { color: COLORS.faint, fontSize: 15, lineHeight: 21 },
});
