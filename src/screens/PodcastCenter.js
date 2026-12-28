import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, ActivityIndicator,
} from 'react-native';
import { Audio } from 'expo-av';
import { COLORS } from '../theme';
import {
  loadPodcastSubs, savePodcastSubs, loadPodcastProgress, savePodcastProgress,
} from '../core/store';
import {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, addSubscription, removeSubscription,
  saveProgress, resumePosition, formatTime,
} from '../core/podcast';
import { initAudioMode } from '../core/tts';

/**
 * 简报中心（播客订阅模式，像苹果播客）：
 * 自己添加 RSS URL、订阅列表管理、节目 App 内播放不跳转外部、
 * 进度记忆、后台播放。预置情报中心 feed 为默认订阅，可删。
 */
export default function PodcastCenter() {
  const [subs, setSubs] = useState(null);
  const [progress, setProgress] = useState({});
  const [urlDraft, setUrlDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState('');
  const [busyId, setBusyId] = useState('');
  const [openId, setOpenId] = useState(null);
  const [episodes, setEpisodes] = useState({}); // subId -> episodes
  const [now, setNow] = useState(null); // {ep, subName, posSec, durSec, playing}
  const soundRef = useRef(null);
  const progressRef = useRef({});
  const lastSaveRef = useRef(0);

  useEffect(() => {
    (async () => {
      const saved = await loadPodcastSubs();
      setSubs(saved === null ? DEFAULT_PODCAST_SUBS : saved);
      const p = await loadPodcastProgress();
      progressRef.current = p; setProgress(p);
    })();
    return () => { if (soundRef.current) soundRef.current.unloadAsync().catch(() => {}); };
  }, []);

  const persistSubs = async next => { setSubs(next); await savePodcastSubs(next); };
  const persistProgress = async next => {
    progressRef.current = next; setProgress(next);
    await savePodcastProgress(next).catch(() => {});
  };

  const doAdd = async () => {
    const r = addSubscription(subs || [], urlDraft, nameDraft);
    if (!r.added) { Alert.alert('添加失败', r.error); return; }
    await persistSubs(r.subs);
    setUrlDraft(''); setNameDraft(''); setDirty(false);
    setMsg('✓ 已保存订阅：' + r.sub.name + '，点「刷新」拉取节目');
  };

  const doRemove = sub => {
    Alert.alert('删除订阅？', '「' + sub.name + '」将从订阅列表移除（不影响已听进度记录）', [
      { text: '删除', style: 'destructive', onPress: () => persistSubs(removeSubscription(subs, sub.id)) },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const fetchFeed = async sub => {
    setBusyId(sub.id);
    try {
      const res = await fetch(sub.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = await res.text();
      const { title, episodes: eps } = parsePodcastFeed(xml);
      if (!eps.length) throw new Error('该 RSS 没有带音频附件的节目');
      setEpisodes(prev => ({ ...prev, [sub.id]: eps.slice(0, 30) }));
      setOpenId(sub.id);
      if (title && sub.name !== title) {
        await persistSubs((subs || []).map(s => s.id === sub.id ? { ...s, name: title } : s));
      }
      setMsg('✓ 已刷新 ' + eps.length + ' 期节目');
    } catch (e) {
      Alert.alert('刷新失败', sub.name + '：' + e.message);
    } finally { setBusyId(''); }
  };

  const stopSound = async () => {
    if (soundRef.current) {
      try { await soundRef.current.stopAsync(); await soundRef.current.unloadAsync(); } catch (e) {}
      soundRef.current = null;
    }
  };

  const playEpisode = async (sub, ep) => {
    try {
      if (now && now.ep.id === ep.id && soundRef.current) {
        if (now.playing) { await soundRef.current.pauseAsync(); }
        else { await soundRef.current.playAsync(); }
        return;
      }
      await stopSound();
      await initAudioMode(); // staysActiveInBackground：后台/锁屏播放
      const resume = resumePosition(progressRef.current, ep.id);
      const { sound } = await Audio.Sound.createAsync(
        { uri: ep.url },
        { shouldPlay: true, positionMillis: resume * 1000 },
      );
      soundRef.current = sound;
      setNow({ ep, subName: sub.name, posSec: resume, durSec: ep.durationSec || 0, playing: true });
      sound.setOnPlaybackStatusUpdate(st => {
        if (!st.isLoaded) return;
        const posSec = (st.positionMillis || 0) / 1000;
        const durSec = (st.durationMillis || 0) / 1000;
        setNow(prev => prev && prev.ep.id === ep.id
          ? { ...prev, posSec, durSec: durSec || prev.durSec, playing: st.isPlaying } : prev);
        if (Date.now() - lastSaveRef.current > 5000 || st.didJustFinish) {
          lastSaveRef.current = Date.now();
          persistProgress(saveProgress(progressRef.current, ep.id, posSec, durSec));
        }
        if (st.didJustFinish) setNow(prev => prev ? { ...prev, playing: false } : prev);
      });
    } catch (e) { Alert.alert('播放失败', e.message); }
  };

  const seekBy = async sec => {
    if (!soundRef.current || !now) return;
    const target = Math.max(0, (now.posSec + sec) * 1000);
    await soundRef.current.setPositionAsync(target).catch(() => {});
  };

  if (subs === null) return <ActivityIndicator color={COLORS.accent} style={{ margin: 16 }} />;

  return (
    <View style={styles.pad}>
      <Text style={styles.hint}>像苹果播客一样自己添加 RSS 订阅地址，节目在 App 内播放、支持后台与进度记忆。</Text>
      <TextInput style={styles.input} placeholder="播客 RSS 地址，如 https://…/feed.xml"
        placeholderTextColor={COLORS.faint} value={urlDraft} autoCapitalize="none"
        onChangeText={t => { setUrlDraft(t); setDirty(true); }} />
      <TextInput style={styles.input} placeholder="名称（可选，刷新后自动用播客标题）"
        placeholderTextColor={COLORS.faint} value={nameDraft}
        onChangeText={t => { setNameDraft(t); setDirty(true); }} />
      <TouchableOpacity style={[styles.saveBtn, dirty && styles.saveBtnDirty]} onPress={doAdd}>
        <Text style={styles.saveText}>{dirty ? '保存订阅（未保存）' : '保存订阅'}</Text>
      </TouchableOpacity>
      {!!msg && <Text style={styles.msg}>{msg}</Text>}

      {subs.length === 0 && <Text style={styles.hint}>暂无订阅，在上方粘贴 RSS 地址保存添加。</Text>}
      {subs.map(sub => (
        <View key={sub.id} style={styles.subBox}>
          <View style={styles.subRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.subName} numberOfLines={1}>{sub.name}</Text>
              <Text style={styles.subUrl} numberOfLines={1}>{sub.url}</Text>
            </View>
            <TouchableOpacity hitSlop={8} onPress={() => fetchFeed(sub)} disabled={busyId === sub.id}>
              <Text style={styles.linkBtn}>{busyId === sub.id ? '刷新中…' : '刷新'}</Text>
            </TouchableOpacity>
            <TouchableOpacity hitSlop={8} onPress={() => doRemove(sub)}>
              <Text style={styles.delBtn}>删除</Text>
            </TouchableOpacity>
          </View>
          {openId === sub.id && (episodes[sub.id] || []).map(ep => {
            const p = progress[ep.id];
            const isNow = now && now.ep.id === ep.id;
            return (
              <TouchableOpacity key={ep.id} style={styles.epRow} onPress={() => playEpisode(sub, ep)}>
                <Text style={styles.epIcon}>{isNow && now.playing ? '❚❚' : '▶'}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.epTitle} numberOfLines={2}>{ep.title}</Text>
                  <Text style={styles.epMeta}>
                    {ep.date ? ep.date.slice(0, 25) + ' · ' : ''}
                    {ep.durationSec ? formatTime(ep.durationSec) : ''}
                    {p && p.done ? ' · 已听完' : p && p.posSec > 5 ? ' · 听到 ' + formatTime(p.posSec) : ''}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ))}

      {!!now && (
        <View style={styles.nowBar}>
          <Text style={styles.nowTitle} numberOfLines={1}>{now.ep.title}</Text>
          <Text style={styles.epMeta}>{now.subName} · {formatTime(now.posSec)} / {formatTime(now.durSec)}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, {
              width: (now.durSec ? Math.min(100, (now.posSec / now.durSec) * 100) : 0) + '%',
            }]} />
          </View>
          <View style={styles.ctrlRow}>
            <TouchableOpacity hitSlop={10} onPress={() => seekBy(-15)}><Text style={styles.ctrl}>↺15</Text></TouchableOpacity>
            <TouchableOpacity style={styles.playBtn} onPress={() => playEpisode({ name: now.subName }, now.ep)}>
              <Text style={styles.playIcon}>{now.playing ? '❚❚' : '▶'}</Text>
            </TouchableOpacity>
            <TouchableOpacity hitSlop={10} onPress={() => seekBy(15)}><Text style={styles.ctrl}>15↻</Text></TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 16, gap: 12 },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  input: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, padding: 12,
           fontSize: 14, color: COLORS.ink, backgroundColor: '#FFFDF7' },
  saveBtn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  saveBtnDirty: { shadowColor: '#C49A4C', shadowOpacity: 0.55, shadowRadius: 8,
                  shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  saveText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  msg: { fontSize: 13, color: COLORS.accent, lineHeight: 19 },
  subBox: { borderTopWidth: 0.5, borderTopColor: COLORS.line, paddingTop: 12, gap: 6 },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  subName: { fontSize: 15, fontWeight: '600', color: COLORS.ink },
  subUrl: { fontSize: 11, color: COLORS.faint, marginTop: 2 },
  linkBtn: { fontSize: 14, color: COLORS.accent, fontWeight: '600' },
  delBtn: { fontSize: 14, color: COLORS.danger || '#B3402E' },
  epRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9 },
  epIcon: { fontSize: 17, color: COLORS.accent, width: 26, textAlign: 'center' },
  epTitle: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  epMeta: { fontSize: 11, color: COLORS.faint, marginTop: 2 },
  nowBar: { backgroundColor: '#1F3D33', borderRadius: 16, padding: 16, gap: 8 },
  nowTitle: { fontSize: 15, fontWeight: '700', color: '#fff' },
  track: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.25)', overflow: 'hidden' },
  fill: { height: 4, backgroundColor: '#fff' },
  ctrlRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 44 },
  ctrl: { fontSize: 16, color: '#fff', fontWeight: '600' },
  playBtn: { width: 58, height: 58, borderRadius: 29, backgroundColor: 'rgba(255,255,255,0.18)',
             alignItems: 'center', justifyContent: 'center' },
  playIcon: { color: '#fff', fontSize: 20, fontWeight: '700' },
});
