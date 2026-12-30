import React, { useEffect, useRef, useState } from 'react';
import { SCREEN_GEO } from '../components/screenGeo';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  Switch, ActivityIndicator, Share, ScrollView,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import {
  buildSourceList, addCustomSource, removeCustomSource, setSourceEnabled,
  recordSourceStatus, sourceTestUrl, updateCustomSource, duplicateCustomSource,
  moveSource, sourceHealth, exportSourceConfig, importSourceConfig, maskSourceUrl,
  classifySourceError, parseSourceManifest,
  restSearchUrl,
} from '../core/sources';
import { COLORS } from '../theme';
import { BUILTIN_SOURCE_UPDATES, SOURCE_UPDATE_URL, mergeSourceUpdates } from '../core/advanced';

// 手动添加只留 OPDS（默认）/ REST API；网页导入统一走发现页「网页导入」
const KIND_OPTIONS = [
  { key: 'opds', label: 'OPDS 目录' },
  { key: 'rest', label: 'REST API（进阶）' },
];

export default function SourcesScreen({ settings, onSettingsChange, onBack }) {
  const [form, setForm] = useState({ name: '', kind: 'opds', url: '', headerName: '', headerValue: '',
    listPath: '', titleField: '', authorField: '', coverField: '', downloadField: '' });
  const [editingId, setEditingId] = useState(null);
  const [formBase, setFormBase] = useState(null); // 表单打开时的快照，用于未保存判定
  const formDirty = formBase !== null &&
    JSON.stringify(form) !== JSON.stringify(formBase);
  // 未保存仅实际填写/修改后显示：只切类型不算
  const formTouched = !editingId &&
    Object.entries(form).some(([k, v]) => k !== 'kind' && v && String(v).trim());
  const [autoOpen, setAutoOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [testing, setTesting] = useState(null);
  const [autoTesting, setAutoTesting] = useState(false);
  const [autoBusy, setAutoBusy] = useState('');
  const [autoMsg, setAutoMsg] = useState('');
  const [manifestUrl, setManifestUrl] = useState(settings.sourceManifestUrl || '');
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sources = buildSourceList(settings);

  const apply = next => { settingsRef.current = next; onSettingsChange(next); };

  const testOne = async (src, base) => {
    const cur = base || settingsRef.current;
    let target = sourceTestUrl(src.key, cur);
    const raw = src.raw;
    const headers = raw?.headerName && raw?.headerValue
      ? { [raw.headerName]: raw.headerValue } : undefined;
    if (raw?.kind === 'rest') target = restSearchUrl(raw.url, 'test');
    if (!target) return cur;
    const t0 = Date.now();
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
      const res = await fetch(target, { headers, signal: ctrl ? ctrl.signal : undefined });
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t0;
      if (!res.ok) {
        return recordSourceStatus(cur, src.key, false, ms,
          classifySourceError(res.status, '').label + '（HTTP ' + res.status + '）');
      }
      if ((raw?.kind || 'opds') === 'opds') {
        const text = await res.text().catch(() => '');
        if (!/<feed|<entry|<opds/i.test(text.slice(0, 2000))) {
          return recordSourceStatus(cur, src.key, false, ms, '解析异常：不是有效的 OPDS 目录');
        }
      }
      return recordSourceStatus(cur, src.key, true, ms, 'HTTP ' + res.status);
    } catch (e) {
      const msg = /abort/i.test(e.message) ? '超时（8 秒无响应）' : e.message;
      return recordSourceStatus(cur, src.key, false, Date.now() - t0, msg);
    }
  };

  // 进入书源中心自动逐个检测可用性
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setAutoTesting(true);
      let cur = settingsRef.current;
      for (const src of buildSourceList(cur)) {
        if (cancelled) break;
        if (!src.enabled) continue;
        cur = await testOne(src, cur);
        if (!cancelled) apply(cur);
      }
      if (!cancelled) setAutoTesting(false);
    })();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line

  const testSource = async src => {
    setTesting(src.key);
    const next = await testOne(src);
    apply(next);
    const st = next.sourceStatus?.[src.key];
    setTesting(null);
    if (st) Alert.alert(src.name, (st.ok ? '连接正常' : '连接失败') + ' · ' + st.msg + ' · ' + st.ms + 'ms');
  };

  const submitForm = () => {
    const u = form.url.trim();
    if (!form.name.trim()) { Alert.alert('请填名称', '给这个书源起个名字'); return; }
    if (!/^https?:\/\//i.test(u)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的地址' +
        (form.kind === 'rest' ? '，搜索模板用 {query} 占位' : ''));
      return;
    }
    const payload = {
      name: form.name.trim(), kind: form.kind, url: u,
      headerName: form.headerName.trim(), headerValue: form.headerValue,
      mapping: { listPath: form.listPath.trim(), titleField: form.titleField.trim(),
        authorField: form.authorField.trim(), coverField: form.coverField.trim(),
        downloadField: form.downloadField.trim() },
    };
    if (editingId) {
      apply(updateCustomSource(settingsRef.current, editingId, payload));
      Alert.alert('已保存', '书源修改已生效，无需重新编译');
    } else {
      apply(addCustomSource(settingsRef.current, payload.name, u, payload));
      Alert.alert('已添加', '书源已加入统一搜索范围，可点「测试连接」验证');
    }
    setEditingId(null);
    setFormBase(null);
    setForm({ name: '', kind: 'opds', url: '', headerName: '', headerValue: '',
      listPath: '', titleField: '', authorField: '', coverField: '', downloadField: '' });
  };

  const startEdit = src => {
    const c = src.raw || {};
    setEditingId(src.key);
    const snapshot = { name: c.name || '', kind: c.kind || 'opds', url: c.url || '',
      headerName: c.headerName || '', headerValue: c.headerValue || '',
      listPath: c.mapping?.listPath || '', titleField: c.mapping?.titleField || '',
      authorField: c.mapping?.authorField || '', coverField: c.mapping?.coverField || '',
      downloadField: c.mapping?.downloadField || '' };
    setForm(snapshot);
    setFormBase(snapshot);
    setAdvOpen(!!(snapshot.headerName || snapshot.headerValue));
  };

  const handleBack = () => {
    if (formDirty || formTouched) {
      Alert.alert('有未保存的修改', '书源表单尚未保存，离开将放弃输入，确定离开吗？', [
        { text: '继续编辑', style: 'cancel' },
        { text: '放弃离开', style: 'destructive', onPress: onBack },
      ]);
    } else onBack && onBack();
  };

  // v0.5.3 拆工具箱：书源自动搜集/检测失效归位到书源管理
  const doSourceUpdate = async () => {
    setAutoBusy('update');
    try {
      let updates = BUILTIN_SOURCE_UPDATES;
      const manifest = (settingsRef.current.sourceManifestUrl || '').trim() || SOURCE_UPDATE_URL;
      try {
        const res = await fetch(manifest);
        if (res.ok) {
          const parsed = parseSourceManifest(await res.text());
          if (parsed.length) updates = parsed;
        }
      } catch (e) { /* 离线用内置合法源清单 */ }
      const r = mergeSourceUpdates(settingsRef.current.customSources, updates);
      apply({ ...settingsRef.current, customSources: r.sources });
      const msg = '新增 ' + r.added + ' · 更新 ' + r.updated + ' · 跳过 ' + r.skipped;
      setAutoMsg(msg);
      Alert.alert('书源搜集完成', msg);
    } catch (e) { Alert.alert('书源更新失败', e.message); }
    finally { setAutoBusy(''); }
  };
  const doSourceCheckAll = async () => {
    setAutoBusy('check');
    let cur = settingsRef.current;
    const lines = [];
    for (const src of buildSourceList(cur)) {
      cur = await testOne(src, cur);
      const st = cur.sourceStatus?.[src.key];
      lines.push(src.name + '：' + (st?.ok ? '正常' : '异常/可能已失效') + (st?.msg ? ' · ' + st.msg : ''));
    }
    apply(cur);
    setAutoMsg(lines.length ? lines.join('\n') : '还没有书源，先添加或一键导入');
    setAutoBusy('');
  };

  const removeFailed = () => {
    const failed = buildSourceList(settingsRef.current)
      .filter(x => x.status && !x.status.ok);
    if (!failed.length) { Alert.alert('没有失效源'); return; }
    Alert.alert('移除失效源', '将移除 ' + failed.length + ' 个失效书源：' +
      failed.map(x => x.name).join('、') + '，确定吗？', [
      { text: '移除', style: 'destructive', onPress: () => {
        let cur = settingsRef.current;
        for (const f of failed) cur = removeCustomSource(cur, f.key);
        apply(cur);
        setAutoMsg('已移除 ' + failed.length + ' 个失效源');
      } },
      { text: '取消', style: 'cancel' },
    ]);
  };
  const sortBySpeed = () => {
    const list = buildSourceList(settingsRef.current);
    const ms = x => x.status ? (x.status.ok ? x.status.ms || 5000 : 99999) : 5000;
    apply({ ...settingsRef.current,
      sourceOrder: [...list].sort((a, b) => ms(a) - ms(b)).map(x => x.key) });
    setAutoMsg('已按测速排序（快源优先）');
  };

  const exportConfig = async () => {
    try {
      const uri = FileSystem.cacheDirectory + 'zhiyue-sources.json';
      await FileSystem.writeAsStringAsync(uri, exportSourceConfig(settingsRef.current));
      await Share.share({ title: '知阅 AI 书源配置', url: uri, message: '知阅 AI 书源配置' });
    } catch (e) { Alert.alert('导出失败', e.message); }
  };

  const importConfig = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['*/*'], copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.length) return;
      const text = await FileSystem.readAsStringAsync(res.assets[0].uri);
      const { settings: next, error } = importSourceConfig(settingsRef.current, text);
      if (error) { Alert.alert('导入失败', error); return; }
      apply(next);
      Alert.alert('导入成功', '书源配置已合并（重复地址自动跳过）');
    } catch (e) { Alert.alert('导入失败', e.message); }
  };

  const renderItem = ({ item, index }) => {
    const health = sourceHealth(item.status);
    return (
      <View style={styles.card}>
        <View style={styles.cardHead}>
          <Text style={styles.name}>{index + 1}. {item.name}</Text>
          <Switch value={item.enabled}
            onValueChange={v => apply(setSourceEnabled(settingsRef.current, item.key, v))}
            trackColor={{ true: COLORS.accent }} />
        </View>
        <Text style={styles.meta}>
          {item.capability} · 可下载：{item.formats}
          {item.status?.ms != null ? ' · ' + item.status.ms + 'ms' : ''}
          {!item.enabled && item.status?.failStreak >= 3 ? ' · 连败自动关闭' : ''}
        </Text>
        <Text style={styles.desc} numberOfLines={2}>{maskSourceUrl(item.desc)}</Text>
        <Text style={[styles.status,
          health === 'ok' && styles.statusOk, health === 'failed' && styles.statusBad]}>
          {health === 'untested' ? '状态：未测试'
            : '状态：' + (health === 'ok' ? '正常' : '失效') + ' · ' + item.status.msg +
              ' · ' + item.status.ms + 'ms · 上次检测 ' +
              new Date(item.status.at).toLocaleString('zh-CN', { hour12: false })}
        </Text>
        <View style={styles.actions}>
          <TouchableOpacity style={styles.actionBtn} disabled={testing === item.key}
            onPress={() => testSource(item)}>
            {testing === item.key
              ? <ActivityIndicator size="small" color={COLORS.accent} />
              : <Text style={styles.actionText}>测试连接</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionBtn} onPress={() => startEdit(item)}>
            <Text style={styles.actionText}>编辑</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionBtn} hitSlop={8}
            onPress={() => Alert.alert(item.name, undefined, [
              { text: '上移', onPress: () => apply(moveSource(settingsRef.current, item.key, -1)) },
              { text: '下移', onPress: () => apply(moveSource(settingsRef.current, item.key, 1)) },
              { text: '复制', onPress: () => apply(duplicateCustomSource(settingsRef.current, item.key)) },
              { text: '删除', style: 'destructive', onPress: () =>
                Alert.alert('删除书源', '确定删除「' + item.name + '」？', [
                  { text: '删除', style: 'destructive',
                    onPress: () => apply(removeCustomSource(settingsRef.current, item.key)) },
                  { text: '取消', style: 'cancel' },
                ]) },
              { text: '取消', style: 'cancel' },
            ])}>
            <Text style={styles.actionText}>⋯</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const field = (label, key, placeholder, extra) => (
    <TextInput style={styles.input} placeholder={placeholder || label}
      placeholderTextColor={COLORS.faint} value={form[key]}
      onChangeText={v => setForm(f => ({ ...f, [key]: v }))} {...extra} />
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={handleBack} hitSlop={10}>
          <Text style={styles.back}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={styles.title}>书源中心</Text>
        <View style={{ width: 52 }} />
      </View>
      <Text style={styles.hint}>
        {autoTesting ? '正在逐个检测书源可用性…' :
          '这里全部是你自己添加的书源（无内置书源）。启用的书源参与发现页统一搜索，结果按下方优先级排序；失效源标红。'}
      </Text>
      <FlatList
        data={sources}
        keyExtractor={s => s.key}
        contentContainerStyle={styles.list}
        renderItem={renderItem}
        ListHeaderComponent={<View style={{ marginBottom: 4 }}>
      {!!settings.featSourceAuto && (
        <View style={styles.autoCard}>
          <TouchableOpacity onPress={() => setAutoOpen(o => !o)} hitSlop={6}>
            <Text style={styles.autoTitle}>书源自动搜集（合法源） {autoOpen ? '▾' : '›'}</Text>
          </TouchableOpacity>
          {autoOpen && (<>
          <Text style={styles.autoHint}>仅导入公版/开放授权书源（中文优先），不收录盗版源。</Text>
          <View style={styles.topActions}>
            <TouchableOpacity style={styles.actionBtn} disabled={!!autoBusy} onPress={doSourceUpdate}>
              {autoBusy === 'update' ? <ActivityIndicator size="small" color={COLORS.accent} />
                : <Text style={styles.actionText}>一键导入合法书源</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={styles.actionBtn} disabled={!!autoBusy} onPress={doSourceCheckAll}>
              {autoBusy === 'check' ? <ActivityIndicator size="small" color={COLORS.accent} />
                : <Text style={styles.actionText}>检测全部书源失效</Text>}
            </TouchableOpacity>
          </View>
          <View style={styles.topActions}>
            <TouchableOpacity style={styles.actionBtn} onPress={sortBySpeed}>
              <Text style={styles.actionText}>按速度排序</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.actionBtn} onPress={removeFailed}>
              <Text style={[styles.actionText, { color: COLORS.danger }]}>一键移除失效源</Text>
            </TouchableOpacity>
          </View>
          <Text style={[styles.autoHint, { marginTop: 12 }]}>自定义远程清单 URL（sources.json / OPML，留空用默认清单）</Text>
          <TextInput style={styles.input} value={manifestUrl} onChangeText={setManifestUrl}
            placeholder={SOURCE_UPDATE_URL} placeholderTextColor={COLORS.faint}
            autoCapitalize="none" autoCorrect={false} />
          <TouchableOpacity style={styles.actionBtn} onPress={() => {
            apply({ ...settingsRef.current, sourceManifestUrl: manifestUrl.trim() });
            setAutoMsg(manifestUrl.trim() ? '清单地址已保存，下次搜集生效' : '已恢复默认清单');
          }}>
            <Text style={styles.actionText}>保存清单地址</Text>
          </TouchableOpacity>
          {!!autoMsg && <Text style={styles.autoMsg}>{autoMsg}</Text>}
          </>)}
        </View>
      )}
      <View style={styles.topActions}>
        <TouchableOpacity style={styles.actionBtn} onPress={exportConfig}>
          <Text style={styles.actionText}>导出配置</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionBtn} onPress={importConfig}>
          <Text style={styles.actionText}>导入配置</Text>
        </TouchableOpacity>
      </View>
        </View>}
        ListEmptyComponent={
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>还没有书源</Text>
            <Text style={styles.emptyText}>
              在下方添加你的第一个书源：OPDS 目录或 REST API 搜索接口，
              添加后即可在发现页统一搜索。单篇文章导入走发现页「网页导入」。
            </Text>
          </View>
        }
        ListFooterComponent={
          <View style={styles.addCard}>
            <Text style={styles.addTitle}>
              {editingId ? '编辑书源' : '手动添加书源'}
              {(formDirty || formTouched) ? ' · 未保存' : ''}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              style={{ height: 48, flexGrow: 0, flexShrink: 0, marginBottom: 12 }}
              contentContainerStyle={{ paddingVertical: 3, alignItems: 'center' }}>
              {KIND_OPTIONS.map(o => (
                <TouchableOpacity key={o.key}
                  onPress={() => setForm(f => ({ ...f, kind: o.key }))}
                  style={[styles.kindChip, form.kind === o.key && styles.kindChipOn]}>
                  <Text style={[styles.kindText, form.kind === o.key && styles.kindTextOn]}>{o.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <Text style={styles.mappingHint}>
              {form.kind === 'opds'
                ? 'OPDS 目录：填目录地址（如你自己的 Calibre / NAS 图书目录），支持浏览子目录、源内搜索（源需提供搜索模板）与 epub/txt 下载。'
                : form.kind === 'rest'
                ? 'REST API（进阶）：给懂 JSON 接口的人用。填搜索网址模板，把搜索词位置写成 {query}；接口返回的 JSON 按下方字段映射读出书名/作者/封面/下载链接。不懂 JSON 就用 OPDS 目录。'
                : '这是旧的网页导入源；新的网页导入请到发现页「网页导入」。'}
            </Text>
            {field('名称', 'name',
              form.kind === 'web' ? '名称（如：我的网页导入）'
              : form.kind === 'rest' ? '名称（如：我的搜索接口）'
              : '名称（如：我的 Calibre）')}
            {field('地址', 'url',
              form.kind === 'rest' ? 'https://api.example.com/search?q={query}'
              : form.kind === 'web' ? 'https://example.com/article/123'
              : 'https://example.com/opds', { autoCapitalize: 'none' })}
            <TouchableOpacity onPress={() => setAdvOpen(o => !o)} hitSlop={6}
              style={{ paddingVertical: 8 }}>
              <Text style={styles.actionText}>高级选项（授权 Header） {advOpen ? '▾' : '›'}</Text>
            </TouchableOpacity>
            {advOpen && (<>
              {field('授权 Header 名（可选）', 'headerName', '授权 Header 名（可选，如 Authorization）',
                { autoCapitalize: 'none' })}
              {field('授权 Header 值（可选，存本地）', 'headerValue', '授权 Header 值（可选，仅存手机本地）',
                { autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off', textContentType: 'none', secureTextEntry: true })}
            </>)}
            {form.kind === 'rest' && (
              <>
                <Text style={styles.mappingHint}>
                  结果 JSON 字段映射（可留空，自动尝试常见字段名）
                </Text>
                {field('列表路径', 'listPath', '列表路径，如 data.results', { autoCapitalize: 'none' })}
                {field('书名字段', 'titleField', '书名字段名', { autoCapitalize: 'none' })}
                {field('作者字段', 'authorField', '作者字段名', { autoCapitalize: 'none' })}
                {field('封面字段', 'coverField', '封面字段名', { autoCapitalize: 'none' })}
                {field('下载链接字段', 'downloadField', '下载链接字段名', { autoCapitalize: 'none' })}
              </>
            )}
            <TouchableOpacity
              style={[styles.addBtn, !(formDirty || formTouched) && { opacity: 0.55 }]}
              onPress={submitForm}>
              <Text style={styles.addBtnText}>
                {editingId ? '保存修改' : '保存并添加书源'}
                {(formDirty || formTouched) ? '（未保存）' : ''}
              </Text>
            </TouchableOpacity>
            {editingId && (
              <TouchableOpacity style={styles.cancelBtn}
                onPress={() => { setEditingId(null); setFormBase(null); }}>
                <Text style={styles.actionText}>取消编辑</Text>
              </TouchableOpacity>
            )}
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: SCREEN_GEO.rootTopPad },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.faint, paddingHorizontal: 22, marginTop: 10 },
  topActions: { flexDirection: 'row', gap: 10, marginTop: 14, flexWrap: 'wrap' },
  autoCard: { marginTop: 4, backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, padding: 16 },
  autoTitle: { fontSize: 16, fontWeight: '700', color: COLORS.ink },
  autoHint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 4 },
  autoMsg: { fontSize: 13, lineHeight: 19, color: COLORS.ink, marginTop: 12 },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 120 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
          borderColor: COLORS.line, padding: 16, marginBottom: 12 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink, flex: 1 },
  meta: { fontSize: 12, lineHeight: 18, color: COLORS.accent, marginTop: 6 },
  desc: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 4 },
  status: { fontSize: 12, lineHeight: 18, color: COLORS.faint, marginTop: 8 },
  statusOk: { color: COLORS.accent },
  statusBad: { color: COLORS.danger, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12, flexWrap: 'wrap' },
  actionBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 16,
               paddingHorizontal: 14, paddingVertical: 9, justifyContent: 'center',
               backgroundColor: '#FFFDF7' },
  actionText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  addCard: { backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
             borderColor: COLORS.line, padding: 16, marginTop: 4 },
  emptyCard: { backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
               borderColor: COLORS.line, padding: 20, marginBottom: 12, alignItems: 'center' },
  emptyTitle: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink, marginBottom: 8 },
  emptyText: { fontSize: 13, lineHeight: 20, color: COLORS.sub, textAlign: 'center' },
  addTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, marginBottom: 12 },
  kindChip: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 16,
              paddingHorizontal: 16, paddingVertical: 9, marginRight: 8, justifyContent: 'center' },
  kindChipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  kindText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  kindTextOn: { color: '#fff', fontWeight: '700' },
  mappingHint: { fontSize: 12, lineHeight: 18, color: COLORS.faint, marginBottom: 10 },
  input: { backgroundColor: '#EFE9DA', borderRadius: 10, paddingHorizontal: 14,
           paddingVertical: 12, fontSize: 15, lineHeight: 21, color: COLORS.ink, marginBottom: 10 },
  addBtn: { backgroundColor: COLORS.accent, borderRadius: 20, alignItems: 'center', paddingVertical: 13 },
  addBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  cancelBtn: { alignItems: 'center', paddingVertical: 12 },
});
