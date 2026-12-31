import React, { useMemo, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, PanResponder,
  useWindowDimensions, Platform,
} from 'react-native';
import PlayerIcon from './PlayerIcon';
import { DEVICE_INSETS } from './screenGeo';
import {
  PLAYER_UI, safeInsets, coreControlCenters, progressRatioFromTouch,
} from '../core/playerLayout';

const C = PLAYER_UI.colors;

/**
 * 统一播放器外壳（听书/播客共用同一套规范）：
 * 顶部 返回/来源/更多（左右平衡）-> 封面居中+书名作者章节（截断）
 * -> 文稿区 -> 可拖进度条 -> 核心控制五键对称 -> 底部功能行。
 * 所有尺寸/间距/热区取 PLAYER_UI 常量，图标统一 PlayerIcon。
 */
export default function PlayerChrome({
  sourceLabel, title, subtitle, coverNode, scriptNode, hint,
  progressRatio, posLabel, totalLabel, centerLabel, onSeekRatio, onCenterLabelPress,
  playing, onToggle, onPrevChapter, onNextChapter, onSeekBack, onSeekForward,
  functions, onClose, onMore, onAsk,
}) {
  const { width, height } = useWindowDimensions();
  const insets = safeInsets(width, height, Platform.OS, DEVICE_INSETS);
  const contentW = width - PLAYER_UI.pagePaddingH * 2;
  const centers = useMemo(() => coreControlCenters(contentW), [contentW]);
  const [trackW, setTrackW] = useState(contentW);
  const [dragRatio, setDragRatio] = useState(null);
  const dragRef = useRef(null);
  const shownRatio = dragRatio != null ? dragRatio : Math.max(0, Math.min(1, progressRatio || 0));

  const progressPan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: e => {
      const r = progressRatioFromTouch(e.nativeEvent.locationX, trackW);
      dragRef.current = r; setDragRatio(r);
    },
    onPanResponderMove: e => {
      const r = progressRatioFromTouch(e.nativeEvent.locationX, trackW);
      dragRef.current = r; setDragRatio(r);
    },
    onPanResponderRelease: () => {
      // 松手才跳转：拖动中只预览，时间不跳动
      if (dragRef.current != null && onSeekRatio) onSeekRatio(dragRef.current);
      dragRef.current = null; setDragRatio(null);
    },
    onPanResponderTerminate: () => { dragRef.current = null; setDragRatio(null); },
  }), [trackW, onSeekRatio]);

  const coreBtn = (centerX, icon, onPress, label) => (
    <TouchableOpacity key={label} onPress={onPress} activeOpacity={0.75}
      style={[styles.coreBtn, {
        left: centerX - PLAYER_UI.coreTouchSize / 2,
        width: PLAYER_UI.coreTouchSize, height: PLAYER_UI.coreTouchSize,
      }]}>
      <PlayerIcon name={icon} size={28} />
    </TouchableOpacity>
  );

  return (
    <View style={[styles.root, {
      paddingHorizontal: PLAYER_UI.pagePaddingH,
      paddingTop: insets.top, paddingBottom: insets.bottom,
    }]}>
      {/* 顶部：返回 / 播放来源 / 更多，左右等宽平衡 */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.headerBtn} onPress={onClose} activeOpacity={0.75}>
          <PlayerIcon name="chevron-down" />
        </TouchableOpacity>
        <Text style={styles.source} numberOfLines={1}>{sourceLabel}</Text>
        <TouchableOpacity style={styles.headerBtn} activeOpacity={0.75}
          onPress={onAsk || onMore}>
          <PlayerIcon name={onAsk ? 'voice' : 'more'} />
        </TouchableOpacity>
      </View>

      {/* 中间：封面居中原比例 + 书名/作者/章节，长名截断 */}
      <View style={styles.coverWrap}>{coverNode}</View>
      <Text style={styles.title} numberOfLines={1}>{title}</Text>
      {!!subtitle && <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text>}

      <View style={styles.scriptWrap}>{scriptNode}</View>
      {!!hint && <Text style={styles.hint} numberOfLines={2}>{hint}</Text>}

      {/* 进度区：当前时间 / 可拖进度条 / 总时长 */}
      <View style={styles.progressWrap}>
        <View style={styles.progressTouch}
          onLayout={e => setTrackW(e.nativeEvent.layout.width || contentW)}
          {...progressPan.panHandlers}>
          <View style={styles.track}>
            <View style={[styles.fill, { width: (shownRatio * 100) + '%' }]} />
          </View>
          <View style={[styles.thumb, {
            left: Math.max(0, Math.min(trackW - PLAYER_UI.progressThumbSize,
              shownRatio * trackW - PLAYER_UI.progressThumbSize / 2)),
          }]} />
        </View>
        <View style={styles.timeRow}>
          <Text style={styles.time}>{posLabel}</Text>
          {!!centerLabel && <Text style={styles.timeCenter} numberOfLines={1} onPress={onCenterLabelPress}>{centerLabel}</Text>}
          <Text style={styles.time}>{totalLabel}</Text>
        </View>
      </View>

      {/* 核心控制：上一章 / 后退15秒 / 播放（视觉中心）/ 前进15秒 / 下一章 */}
      <View style={[styles.controls, { width: contentW }]}>
        {coreBtn(centers.prevChapter, 'prev-chapter', onPrevChapter, '上一章')}
        {coreBtn(centers.seekBack, 'seek-back', onSeekBack, '后退15秒')}
        <TouchableOpacity onPress={onToggle} activeOpacity={0.85}
          style={[styles.playBtn, {
            left: centers.play - PLAYER_UI.playButtonSize / 2,
            width: PLAYER_UI.playButtonSize, height: PLAYER_UI.playButtonSize,
            borderRadius: PLAYER_UI.playButtonSize / 2,
          }]}>
          <PlayerIcon name={playing ? 'pause' : 'play'} size={36} />
        </TouchableOpacity>
        {coreBtn(centers.seekForward, 'seek-forward', onSeekForward, '前进15秒')}
        {coreBtn(centers.nextChapter, 'next-chapter', onNextChapter, '下一章')}
      </View>

      {/* 底部功能：倍速/定时/播放列表/睡眠等，统一面板打开 */}
      <View style={styles.functionRow}>
        {(functions || []).map(fn => (
          <TouchableOpacity key={fn.label} style={styles.functionBtn}
            onPress={fn.onPress} activeOpacity={0.75}>
            <PlayerIcon name={fn.icon} size={22}
              color={fn.active ? C.accent : C.fg} />
            <Text style={[styles.functionLabel, fn.active && styles.functionLabelOn]}
              numberOfLines={1}>{fn.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  header: {
    height: PLAYER_UI.headerHeight, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between',
  },
  headerBtn: {
    width: PLAYER_UI.touchSize, height: PLAYER_UI.touchSize,
    alignItems: 'center', justifyContent: 'center',
  },
  source: { flex: 1, textAlign: 'center', fontSize: 14, lineHeight: 20, color: C.sub },
  coverWrap: { alignItems: 'center', marginTop: 10 },
  title: {
    fontSize: 20, lineHeight: 28, fontWeight: '700', color: C.fg,
    textAlign: 'center', marginTop: 18, paddingHorizontal: 8,
  },
  subtitle: {
    fontSize: 13, lineHeight: 19, color: C.sub,
    textAlign: 'center', marginTop: 5, paddingHorizontal: 8,
  },
  scriptWrap: { flex: 1, marginTop: PLAYER_UI.sectionGap },
  hint: { fontSize: 12, lineHeight: 17, color: C.sub, textAlign: 'center', marginTop: 8 },
  progressWrap: { marginTop: PLAYER_UI.sectionGap },
  progressTouch: {
    height: 28, justifyContent: 'center',
  },
  track: {
    height: PLAYER_UI.progressTrackHeight, borderRadius: 2,
    backgroundColor: C.track, overflow: 'hidden',
  },
  fill: { height: PLAYER_UI.progressTrackHeight, backgroundColor: C.fg },
  thumb: {
    position: 'absolute', top: 7,
    width: PLAYER_UI.progressThumbSize, height: PLAYER_UI.progressThumbSize,
    borderRadius: PLAYER_UI.progressThumbSize / 2, backgroundColor: C.fg,
  },
  timeRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2,
  },
  time: { fontSize: 12, lineHeight: 16, color: C.sub, minWidth: 44 },
  timeCenter: { flex: 1, textAlign: 'center', fontSize: 12, lineHeight: 16, color: C.faint },
  controls: {
    height: PLAYER_UI.playButtonSize + 12, marginTop: 14, alignSelf: 'center',
  },
  coreBtn: {
    position: 'absolute', top: (PLAYER_UI.playButtonSize + 12 - PLAYER_UI.coreTouchSize) / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  playBtn: {
    position: 'absolute', top: 6, backgroundColor: C.playBg,
    alignItems: 'center', justifyContent: 'center',
  },
  functionRow: {
    height: PLAYER_UI.functionRowHeight, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-around', marginTop: 8,
  },
  functionBtn: {
    minWidth: 60, height: PLAYER_UI.touchSize,
    alignItems: 'center', justifyContent: 'center',
  },
  functionLabel: { fontSize: 11, lineHeight: 15, color: C.sub, marginTop: 4 },
  functionLabelOn: { color: C.accent },
});
