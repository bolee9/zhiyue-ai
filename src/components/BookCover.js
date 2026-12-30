import React from 'react';
import { View, Text, StyleSheet, Image } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { coverPalette, bookProgressRatio } from '../theme';

/**
 * 生成式书封面：深浅分层色块模拟渐变 + 书脊线 + 大字书名 + 作者 + 底部进度条。
 * size: 'grid' 书架网格 | 'large' 播放页大封面 | 'mini' 迷你播放条
 */
export default function BookCover({ book, size = 'grid', showProgress = true, dims: customDims }) {
  const [dark, light] = coverPalette(book);
  const ratio = bookProgressRatio(book);
  const dims = customDims ? { w: customDims.width, h: customDims.height,
      title: Math.min(24, Math.max(10, Math.round(customDims.width * 0.15))),
      author: customDims.width >= 120 ? 13 : 0, radius: customDims.radius }
    : size === 'large' ? { w: 168, h: 238, title: 24, author: 13 }
    : size === 'small' ? { w: 54, h: 76, title: 11, author: 0 }
    : size === 'mini' ? { w: 36, h: 50, title: 9, author: 0 }
    : { w: '100%', h: undefined, title: 16, author: 11 };

  return (
    <View style={[styles.cover, {
      width: dims.w, height: dims.h, aspectRatio: size === 'grid' ? 0.72 : undefined,
      backgroundColor: dark, borderRadius: dims.radius != null ? dims.radius : 5,
    }]}>
      {/* 渐变模拟：右上浅色块 + 斜切光带 */}
      <View style={[styles.glow, { backgroundColor: light }]} />
      <View style={styles.band} />
      <View style={styles.spine} />
      {/* 生成式封面常驻底层：真实封面加载中/失败时显示书名而非空白，
          真实封面盖在上层（fadeDuration 0 无淡入闪烁，key 按文件稳定） */}
      <View style={[styles.inner, size === 'mini' && styles.innerMini]}>
        <Text style={[styles.title, { fontSize: dims.title, lineHeight: Math.round(dims.title * 1.4) }]}
          numberOfLines={size === 'mini' ? 3 : 5}>
          {book.title}
        </Text>
        {dims.author > 0 && !!book.author && (
          <Text style={[styles.author, { fontSize: dims.author, lineHeight: Math.round(dims.author * 1.4) }]} numberOfLines={1}>
            {book.author}
          </Text>
        )}
      </View>
      {!!book.coverFile && (
        <Image key={book.coverFile} fadeDuration={0}
          source={{ uri: FileSystem.documentDirectory + 'covers/' + book.coverFile,
            cache: 'force-cache' }}
          style={styles.realCover} resizeMode="cover" />
      )}
      {showProgress && size !== 'mini' && (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: Math.round(ratio * 100) + '%' }]} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    borderRadius: 5, overflow: 'hidden',
    shadowColor: '#3A3226', shadowOpacity: 0.18, shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 }, elevation: 3,
  },
  realCover: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  glow: { position: 'absolute', top: -40, right: -40, width: 130, height: 130, borderRadius: 65, opacity: 0.55 },
  band: { position: 'absolute', top: 0, bottom: 0, left: '62%', width: 26,
          backgroundColor: 'rgba(255,255,255,0.05)', transform: [{ skewX: '-14deg' }] },
  spine: { position: 'absolute', top: 0, bottom: 0, left: 5, width: 1,
           backgroundColor: 'rgba(255,255,255,0.22)' },
  inner: { flex: 1, padding: 12, paddingLeft: 15, justifyContent: 'space-between' },
  innerMini: { padding: 6, paddingLeft: 8 },
  title: { color: '#F5EFE0', fontWeight: '700' },
  author: { color: 'rgba(245,239,224,0.75)' },
  progressTrack: { height: 3, backgroundColor: 'rgba(255,255,255,0.22)' },
  progressFill: { height: 3, backgroundColor: '#E8C87E' },
});
