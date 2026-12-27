import React, { useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, TextInput,
  Switch, ActivityIndicator,
} from 'react-native';
import {
  buildSourceList, addCustomSource, removeCustomSource, setSourceEnabled,
  recordSourceStatus, sourceTestUrl,
} from '../core/sources';
import { COLORS } from '../theme';

export default function SourcesScreen({ settings, onSettingsChange, onBack }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [testing, setTesting] = useState(null);
  const sources = buildSourceList(settings);

  const testSource = async src => {
    const target = sourceTestUrl(src.key, settings);
    if (!target) { Alert.alert('无法测试', '该书源没有可测试的地址'); return; }
    setTesting(src.key);
    const t0 = Date.now();
    try {
      const res = await fetch(target);
      const ms = Date.now() - t0;
      const ok = res.ok;
      const msg = ok ? 'HTTP ' + res.status : 'HTTP ' + res.status +
        (res.status === 429 ? '（配额用完）' : res.status === 401 ? '（需要登录）' : '');
      onSettingsChange(recordSourceStatus(settings, src.key, ok, ms, msg));
      Alert.alert(src.name, (ok ? '连接正常' : '连接失败') + ' · ' + msg + ' · ' + ms + 'ms');
    } catch (e) {
      const ms = Date.now() - t0;
      onSettingsChange(recordSourceStatus(settings, src.key, false, ms, e.message));
      Alert.alert(src.name, '连接失败 · ' + e.message + ' · ' + ms + 'ms');
    } finally { setTesting(null); }
  };

  const addCustom = () => {
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的 OPDS 目录地址');
      return;
    }
    onSettingsChange(addCustomSource(settings, name.trim(), u));
    setName(''); setUrl('');
    Alert.alert('已添加', '自定义书源已加入统一搜索范围，可点「测试连接」验证');
  };

  const renderItem = ({ item }) => (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.name}>{item.name}</Text>
        <Switch value={item.enabled}
          onValueChange={v => onSettingsChange(setSourceEnabled(settings, item.key, v))}
          trackColor={{ true: COLORS.accent }} />
      </View>
      <Text style={styles.meta}>{item.type} · 支持 {item.formats} · {item.capability}</Text>
      <Text style={styles.desc}>{item.desc}</Text>
      <Text style={[styles.status, item.status && (item.status.ok ? styles.statusOk : styles.statusBad)]}>
        {!item.status ? '状态：未测试'
          : '状态：' + (item.status.ok ? '正常' : '失败') + ' · ' + item.status.msg +
            ' · ' + item.status.ms + 'ms · ' +
            new Date(item.status.at).toLocaleString('zh-CN', { hour12: false })}
      </Text>
      <View style={styles.actions}>
        <TouchableOpacity style={styles.actionBtn} disabled={testing === item.key}
          onPress={() => testSource(item)}>
          {testing === item.key
            ? <ActivityIndicator size="small" color={COLORS.accent} />
            : <Text style={styles.actionText}>测试连接</Text>}
        </TouchableOpacity>
        {!item.builtin && (
          <TouchableOpacity style={styles.actionBtn}
            onPress={() => Alert.alert('删除书源', '确定删除「' + item.name + '」？', [
              { text: '删除', style: 'destructive',
                onPress: () => onSettingsChange(removeCustomSource(settings, item.key)) },
              { text: '取消', style: 'cancel' },
            ])}>
            <Text style={[styles.actionText, { color: COLORS.danger }]}>删除</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}>
          <Text style={styles.back}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={styles.title}>书源管理</Text>
        <View style={{ width: 52 }} />
      </View>
      <Text style={styles.hint}>
        启用的书源会参与发现页「统一搜索」。内置源只能停用不能删除；每个源的能力边界已如实标注。
      </Text>
      <FlatList
        data={sources}
        keyExtractor={s => s.key}
        contentContainerStyle={styles.list}
        renderItem={renderItem}
        ListFooterComponent={
          <View style={styles.addCard}>
            <Text style={styles.addTitle}>添加自定义 OPDS 书源</Text>
            <TextInput style={styles.input} placeholder="名称（如：我的 Calibre）"
              placeholderTextColor={COLORS.faint} value={name} onChangeText={setName} />
            <TextInput style={styles.input} placeholder="OPDS 地址 https://…"
              placeholderTextColor={COLORS.faint} value={url} onChangeText={setUrl}
              autoCapitalize="none" />
            <TouchableOpacity style={styles.addBtn} onPress={addCustom}>
              <Text style={styles.addBtnText}>添加书源</Text>
            </TouchableOpacity>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  hint: { fontSize: 12, lineHeight: 18, color: COLORS.faint, paddingHorizontal: 22, marginTop: 10 },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
          borderColor: COLORS.line, padding: 16, marginBottom: 12 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  name: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: COLORS.ink },
  meta: { fontSize: 12, lineHeight: 18, color: COLORS.accent, marginTop: 6 },
  desc: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 4 },
  status: { fontSize: 12, lineHeight: 18, color: COLORS.faint, marginTop: 8 },
  statusOk: { color: COLORS.accent },
  statusBad: { color: COLORS.danger },
  actions: { flexDirection: 'row', gap: 12, marginTop: 12 },
  actionBtn: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 16,
               paddingHorizontal: 16, paddingVertical: 9, justifyContent: 'center' },
  actionText: { fontSize: 14, lineHeight: 20, color: COLORS.accent, fontWeight: '600' },
  addCard: { backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
             borderColor: COLORS.line, padding: 16, marginTop: 4 },
  addTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, marginBottom: 12 },
  input: { backgroundColor: '#EFE9DA', borderRadius: 10, paddingHorizontal: 14,
           paddingVertical: 12, fontSize: 15, lineHeight: 21, color: COLORS.ink, marginBottom: 10 },
  addBtn: { backgroundColor: COLORS.accent, borderRadius: 20, alignItems: 'center', paddingVertical: 13 },
  addBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
});
