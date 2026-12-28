import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert, TextInput, ActivityIndicator, Image,
  ScrollView, LayoutAnimation,
} from 'react-native';
import { COLORS } from '../theme';
import { loadPodcastSubs, savePodcastSubs } from '../core/store';
import {
  DEFAULT_PODCAST_SUBS, parsePodcastFeed, addSubscription, removeSubscription, formatTime,
} from '../core/podcast';
import { LISTEN_UI, podcastAvatarText } from '../core/listenCenter';
import PlayerIcon from '../components/PlayerIcon';

/**
 * 播客订阅独立分区（听书中心 v0.4.9，与听书书架不混排）：
 * 标题行 + 添加入口；订阅源横向列（圆形封面+名称，点选切换）；
 * 下方选中源的最新节目列表，App 内播放、进度记忆、后台播放。
 * 自己添加 RSS URL（保存按钮模式），预置情报中心 feed 可删。
 */
export default function PodcastCenter({ podcastNow, podcastProgress, onPlayEpisode }) {
  const [subs, setSubs] = useState(null);
  const progress = podcastProgress || {};
  const [urlDraft, setUrlDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [msg, setMsg] = useState('');
  const [busyId, setBusyId] = useState('');
  const [openId, setOpenId] = useState(null);
  const [episodes, setEpisodes] = useState({}); // subId -> episodes
  const now = podcastNow;
  const autoFetchedRef = useRef(false);

  useEffect(() => {
    (async () => {
      const saved = await loadPodcastSubs();
      setSubs(saved === null ? DEFAULT_PODCAST_SUBS : saved);
    })();
    // 播放状态在 App 全局，页面卸载不停止（切 Tab/切页面继续播）
  }, []);

  const persistSubs = async next => { setSubs(next); await savePodcastSubs(next); };

  const fetchFeed = async (sub, list, silent) => {
    setBusyId(sub.id);
    try {
      const res = await fetch(sub.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = await res.text();
      const { title, coverUrl, episodes: eps } = parsePodcastFeed(xml);
      if (!eps.length) throw new Error('该 RSS 没有带音频附件的节目');
      setEpisodes(prev => ({ ...prev, [sub.id]: eps.slice(0, 30) }));
      setOpenId(sub.id);
      if ((title && sub.name !== title) || (coverUrl && sub.coverUrl !== coverUrl)) {
        await persistSubs((list || subs || []).map(s => s.id === sub.id
          ? { ...s, name: title || s.name, coverUrl: coverUrl || s.coverUrl } : s));
      }
      setMsg('✓ 已刷新 ' + eps.length + ' 期节目');
    } catch (e) {
      if (!silent) Alert.alert('刷新失败', sub.name + '：' + e.message);
    } finally { setBusyId(''); }
  };

  // 首次进入自动拉取第一个订阅的最新节目（只一次，失败静默等手动刷新）
  useEffect(() => {
    if (subs && subs.length && !autoFetchedRef.current) {
      autoFetchedRef.current = true;
      fetchFeed(subs[0], subs, true).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subs]);

  const doAdd = async () => {
    const r = addSubscription(subs || [], urlDraft, nameDraft);
    if (!r.added) { Alert.alert('添加失败', r.error); return; }
    await persistSubs(r.subs);
    setUrlDraft(''); setNameDraft(''); setDirty(false); setShowAdd(false);
    setMsg('✓ 已保存订阅：' + r.sub.name + '，点订阅头像拉取节目');
  };

  const doRemove = sub => {
    Alert.alert('删除订阅？', '「' + sub.name + '」将从订阅列表移除（不影响已听进度记录）', [
      {
        text: '删除', style: 'destructive',
        onPress: () => {
          persistSubs(removeSubscription(subs, sub.id));
          if (openId === sub.id) setOpenId(null);
        },
      },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const toggleAdd = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setShowAdd(v => !v);
  };

  if (subs === null) return <ActivityIndicator color={COLORS.accent} style={{ margin: 16 }} />;

  const openSub = subs.find(s => s.id === openId) || null;
  const openEps = openId ? (episodes[openId] || []) : [];

  return (
    <View>
      <View style={styles.headerRow}>
        <Text style={styles.sectionTitle}>播客订阅</Text>
        <TouchableOpacity style={styles.addBtn} onPress={toggleAdd} activeOpacity={0.75}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.addText}>{showAdd ? '收起' : '添加'}</Text>
        </TouchableOpacity>
      </View>

      {showAdd && (
        <View style={styles.addBox}>
          <Text style={styles.hint}>像苹果播客一样自己添加 RSS 订阅地址，节目在 App 内播放、支持后台与进度记忆。</Text>
          <TextInput style={styles.input} placeholder="播客 RSS 地址，如 https://…/feed.xml"
            placeholderTextColor={COLORS.faint} value={urlDraft} autoCapitalize="none"
            onChangeText={t => { setUrlDraft(t); setDirty(true); }} />
          <TextInput style={styles.input} placeholder="名称（可选，刷新后自动用播客标题）"
            placeholderTextColor={COLORS.faint} value={nameDraft}
            onChangeText={t => { setNameDraft(t); setDirty(true); }} />
          <TouchableOpacity style={[styles.saveBtn, dirty && styles.saveBtnDirty]} onPress={doAdd}
            activeOpacity={0.85}>
            <Text style={styles.saveText}>{dirty ? '保存订阅（未保存）' : '保存订阅'}</Text>
          </TouchableOpacity>
        </View>
      )}
      {!!msg && <Text style={styles.msg}>{msg}</Text>}

      {subs.length === 0 ? (
        <TouchableOpacity style={styles.emptyCard} onPress={() => setShowAdd(true)} activeOpacity={0.8}>
          <Text style={styles.emptyText}>暂无订阅，点这里粘贴 RSS 地址添加 ›</Text>
        </TouchableOpacity>
      ) : (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.subStrip}>
            {subs.map(sub => {
              const active = sub.id === openId;
              return (
                <TouchableOpacity key={sub.id} style={styles.subItem} activeOpacity={0.8}
                  onPress={() => (active && openEps.length ? null : fetchFeed(sub))}>
                  {sub.coverUrl ? (
                    <Image source={{ uri: sub.coverUrl }}
                      style={[styles.avatar, styles.avatarImg, active && styles.avatarOn]} />
                  ) : (
                    <View style={[styles.avatar, active && styles.avatarOn]}>
                      <Text style={[styles.avatarText, active && styles.avatarTextOn]}>
                        {podcastAvatarText(sub.name)}
                      </Text>
                    </View>
                  )}
                  <Text style={[styles.subName, active && styles.subNameOn]} numberOfLines={1}>
                    {busyId === sub.id ? '刷新中…' : sub.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {openSub && (
            <View style={styles.epBox}>
              <View style={styles.epHead}>
                <Text style={styles.epHeadTitle} numberOfLines={1}>{openSub.name} · 最新节目</Text>
                <TouchableOpacity hitSlop={8} onPress={() => fetchFeed(openSub)}
                  disabled={busyId === openSub.id}>
                  <Text style={styles.linkBtn}>{busyId === openSub.id ? '刷新中…' : '刷新'}</Text>
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8} onPress={() => doRemove(openSub)}>
                  <Text style={styles.delBtn}>删除</Text>
                </TouchableOpacity>
              </View>
              {openEps.map(ep => {
                const p = progress[ep.id];
                const isNow = now && now.ep.id === ep.id;
                const playingNow = isNow && now.playing;
                return (
                  <TouchableOpacity key={ep.id} style={styles.epRow} activeOpacity={0.75}
                    onPress={() => onPlayEpisode && onPlayEpisode(openSub, ep, openEps)}>
                    <View style={[styles.epPlay, playingNow && styles.epPlayOn]}>
                      <PlayerIcon name={playingNow ? 'pause' : 'play'} size={16}
                        color={playingNow ? '#fff' : COLORS.accent} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.epTitle} numberOfLines={2}>{ep.title}</Text>
                      <Text style={styles.epMeta} numberOfLines={1}>
                        {openSub.name}
                        {ep.durationSec ? ' · ' + formatTime(ep.durationSec) : ''}
                        {p && p.done ? ' · 已听完' : p && p.posSec > 5 ? ' · 听到 ' + formatTime(p.posSec) : ''}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: LISTEN_UI.hitMin,
  },
  sectionTitle: { fontSize: LISTEN_UI.sectionTitleSize, lineHeight: 22, fontWeight: '800', color: COLORS.ink },
  addBtn: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 4 },
  addText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '700' },
  addBox: { gap: 10, marginTop: 4, marginBottom: 6 },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  input: {
    borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12, padding: 12,
    fontSize: 14, color: COLORS.ink, backgroundColor: '#FFFDF7', minHeight: LISTEN_UI.hitMin,
  },
  saveBtn: {
    backgroundColor: COLORS.accent, borderRadius: 12, minHeight: LISTEN_UI.hitMin,
    alignItems: 'center', justifyContent: 'center',
  },
  saveBtnDirty: {
    shadowColor: '#C49A4C', shadowOpacity: 0.55, shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 }, elevation: 3,
  },
  saveText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  msg: { fontSize: 13, color: COLORS.accent, lineHeight: 19, marginTop: 6 },
  emptyCard: {
    backgroundColor: COLORS.card, borderRadius: 14, borderWidth: 0.5,
    borderColor: COLORS.line, padding: 16, marginTop: LISTEN_UI.titleGap,
  },
  emptyText: { fontSize: 13, lineHeight: 19, color: COLORS.sub },
  subStrip: { paddingTop: LISTEN_UI.titleGap, paddingBottom: 4, paddingRight: 4 },
  subItem: { width: 72, alignItems: 'center', marginRight: 14 },
  avatar: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: COLORS.accentSoft,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: 'transparent',
  },
  avatarImg: { resizeMode: 'cover' },
  avatarOn: { backgroundColor: COLORS.accent, borderColor: COLORS.gold },
  avatarText: { fontSize: 20, lineHeight: 26, fontWeight: '800', color: COLORS.accent },
  avatarTextOn: { color: '#fff' },
  subName: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 6, textAlign: 'center' },
  subNameOn: { color: COLORS.ink, fontWeight: '700' },
  epBox: { marginTop: 10 },
  epHead: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 36 },
  epHeadTitle: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '700', color: COLORS.ink },
  linkBtn: { fontSize: 14, color: COLORS.accent, fontWeight: '600' },
  delBtn: { fontSize: 14, color: COLORS.danger },
  epRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    minHeight: 60, paddingVertical: 8,
    borderTopWidth: 0.5, borderTopColor: COLORS.line,
  },
  epPlay: {
    width: LISTEN_UI.shelfPlayBtn, height: LISTEN_UI.shelfPlayBtn, borderRadius: 20,
    borderWidth: 1.5, borderColor: COLORS.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  epPlayOn: { backgroundColor: COLORS.accent },
  epTitle: { fontSize: 14, lineHeight: 20, color: COLORS.ink },
  epMeta: { fontSize: 11, lineHeight: 16, color: COLORS.faint, marginTop: 2 },
});
