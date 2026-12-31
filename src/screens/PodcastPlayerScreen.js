import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Share, Alert, Image,
  useWindowDimensions, ActivityIndicator,
} from 'react-native';
import { formatTime } from '../core/podcast';
import PlayerChrome from '../components/PlayerChrome';
import PlayerIcon from '../components/PlayerIcon';
import { coverSize, formatPlayerTime } from '../core/playerLayout';
import {
  currentSegmentIndex, segmentIndexAtTime, segmentSeekRatio, buildTimeline,
  rerecordPlan, actualCostText, normalizeHosts,
} from '../core/podcastGen';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0];
const TIMERS = [
  { v: 0, l: '关闭' }, { v: 15, l: '15 分钟后停止' },
  { v: 30, l: '30 分钟后停止' }, { v: 60, l: '60 分钟后停止' },
];

/** 播客全屏播放页：与听书共用统一播放器外壳（PlayerChrome），真进度拖动 seek */
export default function PodcastPlayerScreen({
  visible, now, onClose, onToggle, onSeekBy, onSeekTo, onPrevEp, onNextEp, onSpeed,
  onSelectEpisode, onRerecordSegment,
}) {
  const [showText, setShowText] = useState(true);
  const [panel, setPanel] = useState(null); // speed|timer|list|sleep|more
  const [timerMin, setTimerMin] = useState(0);
  const [rerecording, setRerecording] = useState(-1);
  const timerRef = useRef(null);
  const { width: screenW } = useWindowDimensions();

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  if (!now) return null;
  const { ep, subName, posSec, durSec, playing, speed, episodes } = now;
  const ratio = durSec ? Math.min(1, posSec / durSec) : 0;
  const coverDims = coverSize(screenW, 'podcast');

  const setSleepTimer = min => {
    setTimerMin(min);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (min > 0) {
      timerRef.current = setTimeout(() => { if (playing) onToggle(); setTimerMin(0); },
        min * 60000);
    }
  };
  const sheetTitle = { speed: '倍速', timer: '定时关闭', list: '播放列表',
    sleep: '睡眠定时', more: '更多' }[panel] || '';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <PlayerChrome
        sourceLabel={'播客 · ' + (subName || '')}
        title={ep.title}
        subtitle={subName}
        coverNode={ep.coverUri ? (
          <Image source={{ uri: ep.coverUri }}
            style={{ width: coverDims.width, height: coverDims.height,
              borderRadius: coverDims.radius, resizeMode: 'cover' }} />
        ) : ep.coverSpec ? (
          <View style={[styles.cover, {
            width: coverDims.width, height: coverDims.height,
            borderRadius: coverDims.radius, backgroundColor: ep.coverSpec.bg,
            padding: 18, alignItems: 'flex-start', justifyContent: 'space-between',
          }]}>
            <Text style={{ color: ep.coverSpec.fg, fontSize: 13, fontWeight: '800' }}>
              AI 生成 · {ep.coverSpec.hostsLabel}
            </Text>
            <Text style={{ color: '#fff', fontSize: 24, lineHeight: 33, fontWeight: '800' }}
              numberOfLines={3}>{ep.coverSpec.bookTitle || ep.title}</Text>
            <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: 14 }} numberOfLines={2}>
              {ep.coverSpec.scopeLabel || ''}
            </Text>
          </View>
        ) : (
          <View style={[styles.cover, {
            width: coverDims.width, height: coverDims.height,
            borderRadius: coverDims.radius,
          }]}>
            <PlayerIcon name="voice" size={54} color="rgba(255,255,255,0.9)" />
            <Text style={styles.coverText}>播客</Text>
          </View>
        )}
        scriptNode={(
          <View style={{ flex: 1 }}>
            {showText ? (
              <ScrollView showsVerticalScrollIndicator={false}>
                {Array.isArray(ep.script) && ep.script.length ? (() => {
                  const timeline = ep.timeline && ep.timeline.length === ep.script.length
                    ? ep.timeline : buildTimeline(ep.script, durSec || ep.durationSec || 0);
                  const cur = ep.timeline && ep.timeline.length
                    ? segmentIndexAtTime(timeline, posSec, durSec)
                    : currentSegmentIndex(ep.script, posSec, durSec);
                  const hosts = normalizeHosts(ep.hosts);
                  return ep.script.map((seg, i) => (
                    <View key={i} style={[styles.segRow, i === cur && styles.segRowOn]}>
                      <TouchableOpacity style={{ flex: 1 }} activeOpacity={0.8}
                        onPress={() => onSeekTo && onSeekTo(segmentSeekRatio(timeline, i))}>
                        <Text style={[styles.script, i === cur && styles.scriptOn]}>
                          {(seg.speaker === 'B' ? hosts.b.name : hosts.a.name) + '：' + seg.text}
                        </Text>
                        {!!(seg.source || ep.chapterTitle) && (
                          <Text style={styles.segSource}>
                            原文出处：{seg.source || ep.chapterTitle}
                          </Text>
                        )}
                      </TouchableOpacity>
                      {!!onRerecordSegment && (
                        <TouchableOpacity hitSlop={6} activeOpacity={0.8}
                          disabled={rerecording >= 0}
                          onPress={() => {
                            const plan = rerecordPlan(ep, i, ep.synthMode);
                            if (!plan.ok) { Alert.alert('无法单句重录', plan.reason); return; }
                            Alert.alert('重录这一句', plan.hint, [
                              { text: '取消', style: 'cancel' },
                              { text: '确认重录', onPress: async () => {
                                setRerecording(i);
                                try {
                                  await onRerecordSegment(ep, i);
                                  Alert.alert('重录完成', '这一句已替换，其余句子不变。');
                                } catch (e) { Alert.alert('重录失败', e.message); }
                                finally { setRerecording(-1); }
                              } },
                            ]);
                          }}>
                          {rerecording === i
                            ? <ActivityIndicator size="small" color="#E8C87E" />
                            : <Text style={styles.rerecordText}>重录</Text>}
                        </TouchableOpacity>
                      )}
                    </View>
                  ));
                })() : (
                  <Text style={styles.script}>{ep.desc || ep.title}</Text>
                )}
                {!!ep.date && <Text style={styles.scriptMeta}>{ep.date}</Text>}
                {!!actualCostText(ep.costActual) && (
                  <Text style={styles.scriptMeta}>{actualCostText(ep.costActual)}</Text>
                )}
              </ScrollView>
            ) : (
              <TouchableOpacity style={styles.hidden} activeOpacity={0.9}
                onPress={() => setShowText(true)}>
                <Text style={styles.hint}>文稿已隐藏，点按显示</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        progressRatio={ratio}
        posLabel={formatPlayerTime(posSec)}
        totalLabel={formatPlayerTime(durSec)}
        centerLabel={timerMin > 0 ? timerMin + ' 分钟后停止' : ''}
        onSeekRatio={r => onSeekTo && onSeekTo(r)}
        playing={playing}
        onToggle={onToggle}
        onPrevChapter={onPrevEp}
        onNextChapter={onNextEp}
        onSeekBack={() => onSeekBy(-15)}
        onSeekForward={() => onSeekBy(15)}
        onClose={onClose}
        onMore={() => setPanel('more')}
        functions={[
          { icon: 'speed', label: '倍速 ' + (speed || 1) + 'x',
            active: panel === 'speed', onPress: () => setPanel('speed') },
          { icon: 'timer', label: '定时', active: timerMin > 0,
            onPress: () => setPanel('timer') },
          { icon: 'list', label: '播放列表', onPress: () => setPanel('list') },
          { icon: 'timer', label: '睡眠', active: timerMin > 0,
            onPress: () => setPanel('sleep') },
          { icon: 'more', label: '更多', onPress: () => setPanel('more') },
        ]}
      />

      <Modal visible={!!panel} animationType="slide" transparent
        onRequestClose={() => setPanel(null)}>
        <TouchableOpacity style={styles.sheetMask} activeOpacity={1}
          onPress={() => setPanel(null)}>
          <View style={styles.sheet} onStartShouldSetResponder={() => true}>
            <View style={styles.sheetHandle} />
            <Text style={styles.panelTitle}>{sheetTitle}</Text>
            <ScrollView showsVerticalScrollIndicator={false}>
              {panel === 'speed' && (
                <View style={styles.chipRow}>
                  {SPEEDS.map(sp => (
                    <TouchableOpacity key={sp} onPress={() => onSpeed(sp)}
                      style={[styles.chip, (speed || 1) === sp && styles.chipOn]}>
                      <Text style={[styles.chipText, (speed || 1) === sp && styles.chipTextOn]}>
                        {sp}x
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              {(panel === 'timer' || panel === 'sleep') && TIMERS.map(o => (
                <TouchableOpacity key={o.v} style={styles.sheetRow}
                  onPress={() => setSleepTimer(o.v)}>
                  <Text style={styles.sheetLabel}>{o.l}</Text>
                  {timerMin === o.v && <PlayerIcon name="check" color="#1F3D33" size={20} />}
                </TouchableOpacity>
              ))}
              {panel === 'list' && (episodes || []).map((e, i) => (
                <TouchableOpacity key={e.url + i} style={styles.sheetRow}
                  onPress={() => { setPanel(null); if (onSelectEpisode) onSelectEpisode(e); }}>
                  <Text style={[styles.sheetLabel, e.url === ep.url && styles.sheetLabelOn]}
                    numberOfLines={1}>{e.title}</Text>
                  {e.url === ep.url && <PlayerIcon name="play" color="#1F3D33" size={18} />}
                </TouchableOpacity>
              ))}
              {panel === 'more' && (
                <View>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { setPanel(null);
                      Share.share(ep.url && ep.url.startsWith('file:')
                        ? { title: ep.title, url: ep.url, message: ep.title }
                        : { title: ep.title, message: ep.title + '\n' + ep.url }); }}>
                    <Text style={styles.sheetLabel}>{ep.url && ep.url.startsWith('file:') ? '导出/分享音频文件' : '分享本期'}</Text>
                    <Text style={styles.sheetValue}>›</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.sheetRow}
                    onPress={() => { setShowText(v => !v); setPanel(null); }}>
                    <Text style={styles.sheetLabel}>{showText ? '隐藏文稿' : '显示文稿'}</Text>
                    <Text style={styles.sheetValue}>›</Text>
                  </TouchableOpacity>
                  <Text style={styles.sheetHint}>
                    进度 {formatTime(posSec)} / {formatTime(durSec)}，支持后台与锁屏播放
                  </Text>
                </View>
              )}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </Modal>
  );
}

const styles = StyleSheet.create({
  cover: {
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center', justifyContent: 'center', gap: 10,
  },
  coverText: { color: '#fff', fontSize: 20, lineHeight: 28, fontWeight: '700' },
  script: { fontSize: 18, lineHeight: 30, color: '#fff' },
  scriptOn: { color: '#E8C87E', fontWeight: '700' },
  segRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    paddingVertical: 7, paddingHorizontal: 8, borderRadius: 10 },
  segRowOn: { backgroundColor: 'rgba(232,200,126,0.14)' },
  segSource: { fontSize: 11, lineHeight: 16, color: 'rgba(255,255,255,0.45)', marginTop: 2 },
  rerecordText: { fontSize: 12, lineHeight: 18, color: '#E8C87E', fontWeight: '700',
    borderWidth: 0.5, borderColor: 'rgba(232,200,126,0.6)', borderRadius: 10,
    paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden' },
  scriptMeta: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.5)', marginTop: 16 },
  hidden: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 13, lineHeight: 19, color: 'rgba(255,255,255,0.55)' },
  sheetMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '78%', backgroundColor: '#FFFFFF', borderTopLeftRadius: 24,
    borderTopRightRadius: 24, paddingHorizontal: 22, paddingBottom: SCREEN_GEO.sheetBottomPad,
  },
  sheetHandle: {
    alignSelf: 'center', width: 44, height: 5, borderRadius: 3,
    backgroundColor: '#D8DCD9', marginTop: 10, marginBottom: 14,
  },
  panelTitle: {
    fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#232A27',
    textAlign: 'center', marginBottom: 8,
  },
  chipRow: {
    flexDirection: 'row', gap: 10, justifyContent: 'center',
    flexWrap: 'wrap', paddingVertical: 14,
  },
  chip: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 18, backgroundColor: '#F2F4F3' },
  chipOn: { backgroundColor: '#1F3D33' },
  chipText: { fontSize: 15, lineHeight: 21, color: '#232A27' },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  sheetRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingVertical: 16, borderBottomWidth: 0.5, borderBottomColor: '#EEF0EE',
  },
  sheetLabel: { fontSize: 16, lineHeight: 22, color: '#232A27', flex: 1 },
  sheetLabelOn: { color: '#1F3D33', fontWeight: '700' },
  sheetValue: { fontSize: 14, lineHeight: 20, color: '#8A938E', marginLeft: 12 },
  sheetHint: { fontSize: 12, lineHeight: 17, color: '#8A938E', textAlign: 'center', marginTop: 14 },
});
