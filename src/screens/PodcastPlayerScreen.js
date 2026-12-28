import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Share } from 'react-native';
import { formatTime } from '../core/podcast';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0];

/** 播客全屏播放页：与听书同一套喜马拉雅式样式，真进度 seek */
export default function PodcastPlayerScreen({
  visible, now, onClose, onToggle, onSeekBy, onSeekTo, onPrevEp, onNextEp, onSpeed,
}) {
  const [showText, setShowText] = useState(true);
  const [showSpeed, setShowSpeed] = useState(false);
  const [trackW, setTrackW] = useState(240);
  if (!now) return null;
  const { ep, subName, posSec, durSec, playing, speed } = now;
  const percent = durSec ? Math.min(100, (posSec / durSec) * 100) : 0;
  const IconBtn = ({ icon, label, onPress, active, boxed }) => (
    <TouchableOpacity style={styles.iconBtn} onPress={onPress} hitSlop={8}>
      {boxed
        ? <View style={[styles.iconBox, active && styles.iconBoxOn]}>
            <Text style={[styles.iconBoxText, active && styles.on]}>{icon}</Text>
          </View>
        : <Text style={[styles.iconGlyph, active && styles.on]}>{icon}</Text>}
      <Text style={[styles.iconLabel, active && styles.on]}>{label}</Text>
    </TouchableOpacity>
  );
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} hitSlop={12}><Text style={styles.headerIcon}>⌄</Text></TouchableOpacity>
          <TouchableOpacity hitSlop={8} onPress={() => setShowText(v => !v)}>
            <Text style={styles.headerText}>{showText ? '● 文稿' : '○ 文稿'}</Text>
          </TouchableOpacity>
          <View style={{ width: 32 }} />
        </View>
        <View style={styles.infoRow}>
          <View style={styles.cover}><Text style={styles.coverText}>播客</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={2}>{ep.title}</Text>
            <Text style={styles.sub} numberOfLines={1}>{subName}</Text>
          </View>
        </View>
        <TouchableOpacity style={styles.scriptWrap} activeOpacity={0.9}
          onPress={() => setShowText(v => !v)}>
          {showText ? (
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={styles.script}>{ep.desc || ep.title}</Text>
              {!!ep.date && <Text style={styles.scriptMeta}>{ep.date}</Text>}
            </ScrollView>
          ) : (
            <View style={styles.hidden}>
              <View style={styles.bigCover}><Text style={styles.bigCoverText}>播客</Text></View>
              <Text style={styles.hint}>点按显示文稿</Text>
            </View>
          )}
        </TouchableOpacity>
        <View style={styles.iconRow}>
          <IconBtn icon="↗" label="分享"
            onPress={() => Share.share({ title: ep.title, message: ep.title + '\n' + ep.url })} />
          <IconBtn boxed icon={(speed || 1).toFixed(2).replace(/0$/, '') + 'x'} label="倍速"
            active={showSpeed} onPress={() => setShowSpeed(v => !v)} />
          <IconBtn boxed icon="播" label="播客" active />
          <IconBtn icon="▤" label="文稿" active={showText} onPress={() => setShowText(v => !v)} />
          <IconBtn icon="···" label="更多" onPress={onClose} />
        </View>
        {showSpeed && (
          <View style={styles.chipRow}>
            {SPEEDS.map(sp => (
              <TouchableOpacity key={sp} onPress={() => onSpeed(sp)}
                style={[styles.chip, (speed || 1) === sp && styles.chipOn]}>
                <Text style={[styles.chipText, (speed || 1) === sp && styles.chipTextOn]}>{sp}x</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        <View style={styles.progressRow}>
          <TouchableOpacity hitSlop={10} onPress={() => onSeekBy(-15)}>
            <Text style={styles.seekIcon}>↺<Text style={styles.seekNum}>15</Text></Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <TouchableOpacity activeOpacity={0.8}
              onLayout={e => setTrackW(e.nativeEvent.layout.width || 240)}
              onPress={e => {
                if (durSec && onSeekTo) {
                  onSeekTo(Math.max(0, Math.min(1, e.nativeEvent.locationX / trackW)));
                }
              }}>
              <View style={styles.track}><View style={[styles.fill, { width: percent + '%' }]} /></View>
            </TouchableOpacity>
            <View style={styles.timeRow}>
              <Text style={styles.time}>{formatTime(posSec)}</Text>
              <Text style={styles.time}>高清</Text>
              <Text style={styles.time}>{formatTime(durSec)}</Text>
            </View>
          </View>
          <TouchableOpacity hitSlop={10} onPress={() => onSeekBy(15)}>
            <Text style={styles.seekIcon}><Text style={styles.seekNum}>15</Text>↻</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.controls}>
          <TouchableOpacity hitSlop={10} onPress={onClose}><Text style={styles.ctrlIcon}>☰</Text></TouchableOpacity>
          <TouchableOpacity hitSlop={10} onPress={onPrevEp}><Text style={styles.ctrlIcon}>|◀◀</Text></TouchableOpacity>
          <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}>
            <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
          </TouchableOpacity>
          <TouchableOpacity hitSlop={10} onPress={onNextEp}><Text style={styles.ctrlIcon}>▶▶|</Text></TouchableOpacity>
          <TouchableOpacity hitSlop={10} onPress={() => setShowSpeed(v => !v)}>
            <Text style={styles.ctrlIcon}>◷</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1F3D33', paddingHorizontal: 24, paddingBottom: 34 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: 54, paddingBottom: 10 },
  headerIcon: { fontSize: 30, lineHeight: 38, color: '#fff', width: 32 },
  headerText: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.85)' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 },
  cover: { width: 54, height: 54, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.16)',
           alignItems: 'center', justifyContent: 'center' },
  coverText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  title: { fontSize: 19, fontWeight: '700', color: '#fff', lineHeight: 26 },
  sub: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.65)', marginTop: 4 },
  scriptWrap: { flex: 1, marginTop: 26 },
  script: { fontSize: 19, lineHeight: 31, color: '#fff' },
  scriptMeta: { fontSize: 13, color: 'rgba(255,255,255,0.5)', marginTop: 16 },
  hidden: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18 },
  bigCover: { width: 190, height: 190, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.14)',
              alignItems: 'center', justifyContent: 'center' },
  bigCoverText: { color: '#fff', fontSize: 34, fontWeight: '800' },
  hint: { fontSize: 13, color: 'rgba(255,255,255,0.55)' },
  iconRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 16, paddingHorizontal: 2 },
  iconBtn: { alignItems: 'center', minWidth: 56, paddingVertical: 4 },
  iconGlyph: { fontSize: 22, lineHeight: 28, color: '#fff' },
  on: { color: '#E8C87E' },
  iconLabel: { fontSize: 11, lineHeight: 15, color: 'rgba(255,255,255,0.7)', marginTop: 3 },
  iconBox: { borderWidth: 1.4, borderColor: 'rgba(255,255,255,0.9)', borderRadius: 9,
             paddingHorizontal: 7, paddingVertical: 2, minWidth: 40, alignItems: 'center' },
  iconBoxOn: { borderColor: '#E8C87E' },
  iconBoxText: { fontSize: 14, lineHeight: 19, color: '#fff', fontWeight: '600' },
  chipRow: { flexDirection: 'row', gap: 9, justifyContent: 'center', marginTop: 14, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16,
          backgroundColor: 'rgba(255,255,255,0.14)' },
  chipOn: { backgroundColor: '#fff' },
  chipText: { fontSize: 13, lineHeight: 18, color: '#fff' },
  chipTextOn: { color: '#1F3D33', fontWeight: '700' },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 20 },
  seekIcon: { fontSize: 24, lineHeight: 30, color: '#fff' },
  seekNum: { fontSize: 12, lineHeight: 16, color: '#fff' },
  track: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.28)', overflow: 'hidden' },
  fill: { height: 4, backgroundColor: '#fff' },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  time: { fontSize: 12, lineHeight: 16, color: 'rgba(255,255,255,0.7)' },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              marginTop: 22, paddingHorizontal: 6 },
  ctrlIcon: { fontSize: 26, lineHeight: 34, color: '#fff' },
  playBtn: { width: 86, height: 86, borderRadius: 43, backgroundColor: 'rgba(255,255,255,0.20)',
             alignItems: 'center', justifyContent: 'center' },
  playIcon: { color: '#fff', fontSize: 28, lineHeight: 38, fontWeight: '700' },
});
