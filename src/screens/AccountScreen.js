import React, { useEffect, useState, useCallback } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert, Switch,
} from 'react-native';
import {
  loadSyncState, saveSyncState, registerOrLogin, logout, syncNow,
  fetchTrash, restoreTrash, purgeTrash, clearTrash, checkHealth,
} from '../core/sync';
import { COLORS } from '../theme';
import { trashTypeLabel } from '../core/syncCore';
import { fileSyncStatusText } from '../core/fileSync';

/** 我的 -> 账号与同步：注册/登录/退出/同步状态/手动同步/回收站/文件同步开关 */
export default function AccountScreen({ onBack, onSynced }) {
  const [state, setState] = useState(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [trash, setTrash] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const refresh = useCallback(async () => {
    const s = await loadSyncState();
    setState(s);
    setUrlDraft(s.serverUrl || '');
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  if (!state) return <View style={styles.root} />;
  const loggedIn = !!state.token;
  const urlDirty = urlDraft.trim().replace(/\/+$/, '') !== (state.serverUrl || '');

  const flash = msg => { setNotice(msg); setTimeout(() => setNotice(''), 3000); };

  const saveUrl = async () => {
    const url = urlDraft.trim().replace(/\/+$/, '');
    const next = { ...state, serverUrl: url };
    await saveSyncState(next);
    setState(next);
    flash('同步服务地址已保存');
    if (url) {
      try {
        await checkHealth(url);
        flash('✓ 已连接同步服务');
      } catch (e) {
        Alert.alert('连接失败', '地址已保存，但连不上服务：' + e.message +
          '\n请确认同步服务已部署（高级/自建服务）。');
      }
    }
  };

  const doAuth = async mode => {
    if (!state.serverUrl) { Alert.alert('请先填写并保存同步服务地址'); return; }
    if (!email.trim() || password.length < 8) {
      Alert.alert('请填写邮箱，密码至少 8 位'); return;
    }
    setBusy(mode);
    try {
      const s = await registerOrLogin(state.serverUrl, email, password, mode);
      setState(s); setPassword('');
      flash(mode === 'register' ? '注册成功，正在首次同步…' : '登录成功，正在同步…');
      await doSync(s);
    } catch (e) {
      Alert.alert(mode === 'register' ? '注册失败' : '登录失败', e.message);
    } finally { setBusy(''); }
  };

  const doSync = async () => {
    setBusy('sync');
    try {
      const r = await syncNow({ onSettingsApplied: onSynced });
      await refresh();
      if (onSynced) onSynced();
      const pulled = r.pulled || 0; const pushed = r.pushed || 0;
      flash(pulled + pushed === 0 ? '✓ 已是最新，无需同步'
        : '✓ 同步完成' + (pulled ? '，拉取 ' + pulled + ' 条' : '') +
          (pushed ? '，推送 ' + pushed + ' 条' : ''));
    } catch (e) {
      await refresh();
      Alert.alert('同步失败', e.message);
    } finally { setBusy(''); }
  };

  const doLogout = () => {
    Alert.alert('退出登录', '本地书籍与进度保留，仅停止云端同步。确定退出吗？', [
      { text: '取消', style: 'cancel' },
      { text: '退出', style: 'destructive', onPress: async () => {
        setState(await logout()); setTrash(null); flash('已退出登录');
      } },
    ]);
  };

  const loadTrash = async () => {
    setBusy('trash');
    try { setTrash(await fetchTrash()); }
    catch (e) { Alert.alert('读取回收站失败', e.message); }
    finally { setBusy(''); }
  };
  const doClearTrash = () => {
    Alert.alert('清空回收站', '回收站内所有记录（含书籍进度）将被彻底删除，无法恢复。确定清空吗？', [
      { text: '取消', style: 'cancel' },
      { text: '清空', style: 'destructive', onPress: async () => {
        try { await clearTrash(); await loadTrash(); flash('回收站已清空'); }
        catch (e) { Alert.alert('清空失败', e.message); }
      } },
    ]);
  };

  const trashAction = (item, action) => {
    const label = action === 'restore' ? '恢复' : '彻底删除';
    Alert.alert(label, (item.title || item.id) + '\n确定' + label + '吗？', [
      { text: '取消', style: 'cancel' },
      { text: label, style: action === 'purge' ? 'destructive' : 'default', onPress: async () => {
        try {
          if (action === 'restore') { await restoreTrash(item.id, item.table); await doSync(); }
          else await purgeTrash(item.id, item.table);
          await loadTrash();
        } catch (e) { Alert.alert(label + '失败', e.message); }
      } },
    ]);
  };

  const toggleEngine = async v => {
    const next = { ...state, syncEngine: v ? 'v1' : 'legacy' };
    await saveSyncState(next);
    setState(next);
    flash(v ? '已切换新版同步引擎（v1），下次同步生效' : '已回退旧版同步引擎');
  };

  const toggleFileSync = async v => {
    const next = { ...state, fileSync: v };
    await saveSyncState(next);
    setState(next);
    flash(v ? '书籍文件同步已开启，下次同步上传/下载正文' : '书籍文件同步已关闭');
  };

  const fmtTime = ts => ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '从未';

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack}><Text style={styles.back}>‹ 返回</Text></TouchableOpacity>
        <Text style={styles.title}>账号与同步</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 240 }}>
      {!!notice && <Text style={styles.notice}>{notice}</Text>}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{loggedIn ? '已登录' : '注册 / 登录'}</Text>
        {loggedIn ? (
          <>
            <Text style={styles.line}>账号：{state.email}</Text>
            <Text style={styles.line}>上次同步：{fmtTime(state.lastSyncAt)}</Text>
            {!!state.lastError && <Text style={styles.errorLine}>上次错误：{state.lastError}</Text>}
            {(state.pendingChanges || []).length > 0 && (
              <Text style={styles.errorLine}>有 {state.pendingChanges.length} 条待同步（网络恢复后自动重试）</Text>
            )}
            <TouchableOpacity style={styles.primaryBtn} onPress={doSync} disabled={busy === 'sync'}>
              <Text style={styles.primaryBtnText}>{busy === 'sync' ? '同步中…' : '立即同步'}</Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <TextInput style={styles.input} value={email} onChangeText={setEmail}
              placeholder="邮箱" placeholderTextColor={COLORS.faint}
              autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
            <TextInput style={styles.input} value={password} onChangeText={setPassword}
              placeholder="密码（至少 8 位）" placeholderTextColor={COLORS.faint} secureTextEntry />
            <View style={styles.row}>
              <TouchableOpacity style={[styles.primaryBtn, styles.halfBtn]} onPress={() => doAuth('login')} disabled={!!busy}>
                <Text style={styles.primaryBtnText}>{busy === 'login' ? '登录中…' : '登录'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.ghostBtn, styles.halfBtn]} onPress={() => doAuth('register')} disabled={!!busy}>
                <Text style={styles.ghostBtnText}>{busy === 'register' ? '注册中…' : '注册新账号'}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.hint}>密码在服务端以 PBKDF2 加盐哈希存储，不保存明文。</Text>
          </>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>同步范围</Text>
        <Text style={styles.line}>自动同步：阅读进度、书签、划线笔记</Text>
        <Text style={styles.line}>书架与阅读设置</Text>
        <Text style={styles.hint}>
          本地删除会同步删除其他设备，云端回收站保留 30 天可恢复。
          AI Key、语音令牌等密钥只存本机，不进同步。
        </Text>
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.line}>新版同步引擎（v1）</Text>
            <Text style={styles.hint}>默认关闭走旧版同步；开启后走结构化接口（进度/笔记/生词/播客/统计/AI 对话），后台也可远程开关与回退。</Text>
          </View>
          <Switch value={state.syncEngine === 'v1'} onValueChange={toggleEngine}
            trackColor={{ false: '#D8DCD9', true: '#1F3D33' }} thumbColor="#fff" />
        </View>
        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.line}>书籍文件同步</Text>
            <Text style={styles.hint}>开启后同步时把书籍正文上传到你的云端存储（相同文件自动去重，配额 8GB），新设备登录后自动下载缺失正文；关闭时只同步数据。</Text>
            {!!state.fileSync && !!fileSyncStatusText(state.fileSyncStatus) && (
              <Text style={styles.hint}>{fileSyncStatusText(state.fileSyncStatus)}</Text>
            )}
          </View>
          <Switch value={!!state.fileSync} onValueChange={toggleFileSync}
            trackColor={{ false: '#D8DCD9', true: '#1F3D33' }} thumbColor="#fff" />
        </View>
      </View>

      {loggedIn && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>云端回收站（30 天）</Text>
          {trash === null ? (
            <TouchableOpacity style={styles.ghostBtn} onPress={loadTrash} disabled={busy === 'trash'}>
              <Text style={styles.ghostBtnText}>{busy === 'trash' ? '读取中…' : '查看回收站'}</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.trashTools}>
              <TouchableOpacity hitSlop={6} onPress={() => setTrash(null)}>
                <Text style={styles.trashBtn}>收起回收站</Text>
              </TouchableOpacity>
              <TouchableOpacity hitSlop={6} onPress={loadTrash} disabled={busy === 'trash'}>
                <Text style={styles.trashBtn}>{busy === 'trash' ? '刷新中…' : '刷新'}</Text>
              </TouchableOpacity>
              {trash.length > 0 && (
                <TouchableOpacity hitSlop={6} onPress={doClearTrash}>
                  <Text style={[styles.trashBtn, { color: COLORS.danger }]}>清空</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
          {trash !== null && (trash.length === 0
            ? <Text style={styles.hint}>回收站是空的</Text>
            : trash.map(item => (
              <View key={(item.table || item.kind || '') + ':' + item.id} style={styles.trashRow}>
                <View style={{ flex: 1 }}>
                  <View style={styles.trashTitleRow}>
                    <Text style={styles.trashTag}>{trashTypeLabel(item)}</Text>
                    <Text style={[styles.line, { flex: 1 }]} numberOfLines={1}>
                      {item.title || '（无标题）'}
                    </Text>
                  </View>
                  <Text style={styles.hint}>删除于 {fmtTime(item.deleted_at)}</Text>
                </View>
                <TouchableOpacity onPress={() => trashAction(item, 'restore')}>
                  <Text style={styles.trashBtn}>恢复</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => trashAction(item, 'purge')}>
                  <Text style={[styles.trashBtn, { color: COLORS.danger }]}>彻底删除</Text>
                </TouchableOpacity>
              </View>
            )))}
        </View>
      )}

      <View style={styles.card}>
        <TouchableOpacity onPress={() => setShowAdvanced(v => !v)} hitSlop={6}>
          <Text style={styles.cardTitle}>高级 / 自建服务 {showAdvanced ? '▾' : '›'}</Text>
        </TouchableOpacity>
        {(showAdvanced || !state.serverUrl) && (
          <>
            <Text style={styles.hint}>
              同步服务地址{urlDirty ? ' · 未保存' : ''}：填你自己部署的同步服务（部署约 5 分钟）。
              未部署/未登录时 App 完全本地可用。
            </Text>
            <TextInput style={styles.input} value={urlDraft} onChangeText={setUrlDraft}
              placeholder="https://zhiyue-sync.<你的子域>.workers.dev"
              placeholderTextColor={COLORS.faint} autoCapitalize="none" autoCorrect={false} />
            <TouchableOpacity style={[styles.primaryBtn, urlDirty && styles.primaryBtnHot]} onPress={saveUrl}>
              <Text style={styles.primaryBtnText}>{urlDirty ? '保存（未保存）' : '保存'}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      {loggedIn && (
        <TouchableOpacity style={styles.logoutBtn} onPress={doLogout} hitSlop={8}>
          <Text style={styles.logoutText}>退出登录</Text>
        </TouchableOpacity>
      )}
    </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: SCREEN_GEO.headerTopPad, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: COLORS.ink },
  notice: { textAlign: 'center', color: COLORS.accent, fontSize: 13, lineHeight: 19, marginTop: 10 },
  card: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16,
          borderWidth: 0.5, borderColor: COLORS.line, padding: 18 },
  cardTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, marginBottom: 8 },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.sub, marginTop: 8 },
  line: { fontSize: 14, lineHeight: 21, color: COLORS.ink, marginTop: 4 },
  errorLine: { fontSize: 13, lineHeight: 19, color: COLORS.danger, marginTop: 6 },
  input: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10, paddingHorizontal: 12,
           paddingVertical: 11, fontSize: 14, lineHeight: 20, color: COLORS.ink, marginTop: 12,
           backgroundColor: '#fff' },
  row: { flexDirection: 'row', gap: 12 },
  halfBtn: { flex: 1 },
  primaryBtn: { backgroundColor: COLORS.accent, borderRadius: 10, paddingVertical: 12,
                alignItems: 'center', marginTop: 14 },
  primaryBtnHot: { backgroundColor: COLORS.gold },
  primaryBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '600' },
  ghostBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 10, paddingVertical: 12,
              alignItems: 'center', marginTop: 14 },
  ghostBtnText: { color: COLORS.accent, fontSize: 15, lineHeight: 21 },
  switchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14, gap: 12 },
  trashRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 10,
              borderTopWidth: 0.5, borderTopColor: COLORS.line, marginTop: 8 },
  trashBtn: { fontSize: 14, lineHeight: 20, color: COLORS.accent },
  trashTools: { flexDirection: 'row', gap: 22, marginTop: 6, marginBottom: 4 },
  trashTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  trashTag: { fontSize: 11, lineHeight: 16, color: '#143E31', backgroundColor: '#E3EDE6',
              borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  logoutBtn: { alignItems: 'center', paddingVertical: 22 },
  logoutText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
});
