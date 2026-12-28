import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, ActivityIndicator,
} from 'react-native';
import { COLORS } from '../theme';
import { loadPodcastSubs, savePodcastSubs } from '../core/store';
import {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, addSubscription, removeSubscription, formatTime,
} from '../core/podcast';

/**
 * 简报中心（播客订阅模式，像苹果播客）：
 * 自己添加 RSS URL、订阅列表管理、节目 App 内播放不跳转外部、
 * 进度记忆、后台播放。预置情报中心 feed 为默认订阅，可删。
 */
export default function PodcastCenter({ podcastNow, podcastProgress, onPlayEpisode }) {
  const [subs, setSubs] = useState(null);
  const progress = podcastProgress || {};
  const [urlDraft, setUrlDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState('');
  const [busyId, setBusyId] = useState('');
  const [openId, setOpenId] = useState(null);
  const [episodes, setEpisodes] = useState({}); // subId -> episodes
  const now = podcastNow;

  useEffect(() => {
    (async () => {
      const saved = await loadPodcastSubs();
      setSubs(saved === null ? DEFAULT_PODCAST_SUBS : saved);
    })();
    // 播放状态在 App 全局，页面卸载不停止（切 Tab/切页面继续播）
  }, []);

  const persistSubs = async next => { setSubs(next); await savePodcastSubs(next); };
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

  const playEpisode = (sub, ep) => {
    if (onPlayEpisode) onPlayEpisode(sub, ep, episodes[sub.id] || [ep]);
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
