import React, { useMemo, useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Alert } from 'react-native';
import BookCover from '../components/BookCover';
import { COLORS } from '../theme';
import VoicePicker from '../components/VoicePicker';
import { voicesForPlatform, resolveActiveConfig } from '../core/ttsConfig';
import { chapterCacheStatus, cacheChapterAudio } from '../core/tts';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0, 2.5];

export default function PlayerScreen({
  visible, book, content, position, playing, settings,
  onClose, onToggle, onPrev, onNext, onSettingsChange, onSpeedChange,
}) {
  const { chapter, paragraph } = position;
  const ch = content.chapters[chapter];
  const percent = useMemo(() => {
    const total = content.chapters.reduce((n, c) => n + c.paragraphs.length, 0);
    let done = paragraph;
    for (let i = 0; i < chapter; i++) done += content.chapters[i].paragraphs.length;
    return total ? Math.round((done / total) * 100) : 0;
  }, [content, chapter, paragraph]);

  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [cacheState, setCacheState] = useState(null); // {total,cached,system}
  const [caching, setCaching] = useState(false);
  const [cacheProgress, setCacheProgress] = useState(0);
  const cancelRef = useRef(false);

  useEffect(() => {
    let alive = true;
    if (visible && ch) {
      chapterCacheStatus(ch, settings).then(st => { if (alive) setCacheState(st); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [visible, chapter, settings.ttsSpeed, settings.ttsActiveConfigId]);

  const doCacheChapter = async () => {
    if (caching) { cancelRef.current = true; return; }
    cancelRef.current = false;
    setCaching(true); setCacheProgress(0);
    try {
      const r = await cacheChapterAudio(ch, settings,
        (done, total) => setCacheProgress(total ? done / total : 1), cancelRef);
      setCacheState(await chapterCacheStatus(ch, settings));
      Alert.alert(r.cancelled ? '已取消缓存' : '本章已缓存',
        r.cancelled ? `已缓存 ${r.done}/${r.total} 段` : '断网也可完整播放本章');
    } catch (e) {
      Alert.alert('缓存失败', e.message);
    } finally { setCaching(false); }
  };
  const activeConfig = resolveActiveConfig(settings);
  const voiceName = activeConfig
    ? activeConfig.name + ' · ' +
      (voicesForPlatform(activeConfig.platform).find(v => v.id === activeConfig.voice)?.name || activeConfig.voice)
    : '系统语音（免费）';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} hitSlop={12}>
            <Text style={styles.closeIcon}>⌄</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>听书</Text>
          <View style={{ width: 32 }} />
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.coverWrap}>
            <BookCover book={book} size="large" showProgress={false} />
          </View>
          <Text style={styles.title} numberOfLines={2}>{book.title}</Text>
          <Text style={styles.chapter} numberOfLines={1}>{ch?.title}</Text>

          <View style={styles.nowCard}>
            <Text style={styles.nowLabel}>{playing ? '正在朗读' : '当前段落'}</Text>
            <Text style={styles.nowText}>{ch?.paragraphs[paragraph] || ''}</Text>
          </View>

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: percent + '%' }]} />
          </View>
          <Text style={styles.progressText}>
            第 {chapter + 1}/{content.chapters.length} 章 · 第 {paragraph + 1}/{ch?.paragraphs.length || 0} 段 · 全书 {percent}%
          </Text>

          <View style={styles.controls}>
            <TouchableOpacity onPress={onPrev} hitSlop={10} style={styles.sideBtn}>
              <Text style={styles.sideIcon}>⏮</Text>
              <Text style={styles.sideLabel}>上一段</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}>
              <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onNext} hitSlop={10} style={styles.sideBtn}>
              <Text style={styles.sideIcon}>⏭</Text>
              <Text style={styles.sideLabel}>下一段</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.speedRow}>
            {SPEEDS.map(s => (
              <TouchableOpacity key={s}
                onPress={() => (onSpeedChange ? onSpeedChange(s) : onSettingsChange({ ...settings, ttsSpeed: s }))}
                style={[styles.speedChip, settings.ttsSpeed === s && styles.speedChipOn]}>
                <Text style={[styles.speedText, settings.ttsSpeed === s && styles.speedTextOn]}>{s}x</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.sleepWrap}>
            <Text style={styles.sleepLabel}>定时关闭</Text>
            <View style={styles.speedRow}>
              {[{ v: 'off', l: '关闭' }, { v: '15', l: '15分钟' }, { v: '30', l: '30分钟' },
                { v: '60', l: '60分钟' }, { v: 'chapter', l: '播完本章' }].map(o => (
                <TouchableOpacity key={o.v}
                  onPress={() => onSettingsChange({ ...settings, sleepTimer: o.v })}
                  style={[styles.speedChip, settings.sleepTimer === o.v && styles.speedChipOn]}>
                  <Text style={[styles.speedText, settings.sleepTimer === o.v && styles.speedTextOn]}>{o.l}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          <TouchableOpacity style={styles.voiceRow} onPress={() => setShowVoicePicker(true)}>
            <Text style={styles.voiceLabel}>音色</Text>
            <Text style={styles.voiceValue}>{voiceName} ›</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.voiceRow} onPress={doCacheChapter}>
            <Text style={styles.voiceLabel}>{caching ? '取消缓存' : '缓存本章（离线听）'}</Text>
            <Text style={styles.voiceValue}>
              {caching ? Math.round(cacheProgress * 100) + '%'
                : cacheState
                  ? (cacheState.system ? '系统语音已离线'
                    : cacheState.cached >= cacheState.total && cacheState.total > 0
                      ? '✓ 已缓存 ' + cacheState.total + ' 段'
                      : '已缓存 ' + cacheState.cached + '/' + cacheState.total + ' 段')
                  : ''}
            </Text>
          </TouchableOpacity>
          {caching && (
            <View style={[styles.progressTrack, { marginTop: 10 }]}>
              <View style={[styles.progressFill, { width: Math.round(cacheProgress * 100) + '%' }]} />
            </View>
          )}
          <Text style={styles.hint}>
            {activeConfig
              ? '云端神经语音支持后台播放与锁屏控制，点上方音色可原地切换'
              : '系统语音免费离线；锁屏听书请点上方音色切换云端配置'}
          </Text>
        </ScrollView>
        <VoicePicker visible={showVoicePicker} settings={settings}
          onSettingsChange={onSettingsChange} onClose={() => setShowVoicePicker(false)} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: 56, paddingHorizontal: 22, paddingBottom: 6 },
  closeIcon: { fontSize: 30, lineHeight: 42, color: COLORS.sub, width: 32 },
  headerTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  body: { alignItems: 'center', paddingHorizontal: 28, paddingBottom: 50 },
  coverWrap: { marginTop: 18, marginBottom: 26 },
  title: { fontSize: 21, fontWeight: '700', color: COLORS.ink, textAlign: 'center', lineHeight: 29 },
  chapter: { fontSize: 14, lineHeight: 20, color: COLORS.sub, marginTop: 8 },
  nowCard: { alignSelf: 'stretch', backgroundColor: '#FFFDF7', borderRadius: 16,
             borderWidth: 0.5, borderColor: COLORS.line, padding: 18, marginTop: 26 },
  nowLabel: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '700', marginBottom: 8 },
  nowText: { fontSize: 16, lineHeight: 27, color: COLORS.ink },
  progressTrack: { alignSelf: 'stretch', height: 4, borderRadius: 2,
                   backgroundColor: COLORS.line, marginTop: 28, overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: COLORS.accent },
  progressText: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
              gap: 44, marginTop: 30 },
  sideBtn: { alignItems: 'center' },
  sideIcon: { fontSize: 26, lineHeight: 36, color: COLORS.accent },
  sideLabel: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 5 },
  playBtn: { width: 78, height: 78, borderRadius: 39, backgroundColor: COLORS.accent,
             alignItems: 'center', justifyContent: 'center',
             shadowColor: '#1A3C34', shadowOpacity: 0.3, shadowRadius: 14,
             shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  playIcon: { color: '#fff', fontSize: 26, lineHeight: 36, fontWeight: '700' },
  speedRow: { flexDirection: 'row', gap: 9, marginTop: 32 },
  speedChip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 15,
               backgroundColor: '#EFE9DA' },
  speedChipOn: { backgroundColor: COLORS.accent },
  speedText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  speedTextOn: { color: '#fff', fontWeight: '700' },
  voiceRow: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between',
              backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
              borderColor: COLORS.line, padding: 16, marginTop: 26 },
  voiceLabel: { fontSize: 15, lineHeight: 21, color: COLORS.ink },
  voiceValue: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 16, textAlign: 'center' },
  sleepWrap: { alignSelf: 'stretch', alignItems: 'center', marginTop: 26 },
  sleepLabel: { fontSize: 14, lineHeight: 20, color: COLORS.sub, marginBottom: 4 },
});
