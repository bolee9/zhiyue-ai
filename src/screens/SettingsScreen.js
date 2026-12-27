import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert, Share,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import { CLOUD_VOICES } from '../core/tts';
import { SOURCE_DEFS } from '../core/sources';
import { exportBackup, importBackup, cacheSize, clearCache } from '../core/store';
import { COLORS, THEMES, FONT_OPTIONS } from '../theme';

function Card({ title, children }) {
  return (
    <View style={styles.cardWrap}>
      <Text style={styles.section}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Row({ label, children, last }) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.rowRight}>{children}</View>
    </View>
  );
}

function Chips({ options, value, onChange }) {
  return (
    <View style={styles.chips}>
      {options.map(o => (
        <TouchableOpacity key={String(o.value)} onPress={() => onChange(o.value)}
          style={[styles.chip, value === o.value && styles.chipOn]}>
          <Text style={[styles.chipText, value === o.value && styles.chipTextOn]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function Toggle({ value, onChange }) {
  return (
    <TouchableOpacity onPress={() => onChange(!value)}
      style={[styles.toggle, value && styles.toggleOn]}>
      <View style={[styles.toggleDot, value && styles.toggleDotOn]} />
    </TouchableOpacity>
  );
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export default function SettingsScreen({ settings, onChange, onBack, onDataRestored, onOpenSources }) {
  const set = patch => onChange({ ...settings, ...patch });
  const [cacheBytes, setCacheBytes] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { cacheSize().then(setCacheBytes); }, []);

  const doExport = async () => {
    setBusy(true);
    try {
      const json = await exportBackup();
      const uri = FileSystem.cacheDirectory + 'zhiyue-backup-' +
        new Date().toISOString().slice(0, 10) + '.json';
      await FileSystem.writeAsStringAsync(uri, json);
      await Share.share({ title: '知阅 AI 备份', url: uri, message: '知阅 AI 数据备份文件' });
    } catch (e) {
      Alert.alert('导出失败', e.message);
    } finally { setBusy(false); }
  };

  const doImport = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: ['*/*'], copyToCacheDirectory: true });
    if (res.canceled) return;
    Alert.alert('恢复备份？', '将用备份覆盖当前书架、进度、笔记与设置，此操作不可撤销。', [
      { text: '覆盖恢复', style: 'destructive', onPress: async () => {
          setBusy(true);
          try {
            const text = await FileSystem.readAsStringAsync(res.assets[0].uri);
            const count = await importBackup(text);
            Alert.alert('恢复成功', '已恢复 ' + count + ' 本书及相关数据');
            onDataRestored && onDataRestored();
          } catch (e) {
            Alert.alert('恢复失败', e.message);
          } finally { setBusy(false); }
        } },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const doClearCache = async () => {
    await clearCache();
    setCacheBytes(await cacheSize());
    Alert.alert('已清理', '下载与语音缓存已清除，书籍与进度不受影响');
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <View style={styles.header}>
        {onBack ? (
          <TouchableOpacity onPress={onBack} hitSlop={10}>
            <Text style={styles.back}>‹ 我的</Text>
          </TouchableOpacity>
        ) : <View style={{ width: 52 }} />}
        <Text style={styles.title}>设置</Text>
        <View style={{ width: 52 }} />
      </View>

      <Card title="阅读">
        <Row label="字号">
          <Chips value={settings.fontSize} onChange={v => set({ fontSize: v })}
            options={[16, 18, 19, 21, 24].map(n => ({ value: n, label: String(n) }))} />
        </Row>
        <Row label="字体">
          <Chips value={settings.fontFamily} onChange={v => set({ fontFamily: v })}
            options={FONT_OPTIONS.map(o => ({ value: o.key, label: o.label }))} />
        </Row>
        <Row label="行距">
          <Chips value={settings.lineHeight} onChange={v => set({ lineHeight: v })}
            options={[{ value: 1.6, label: '紧凑' }, { value: 1.9, label: '标准' }, { value: 2.2, label: '宽松' }]} />
        </Row>
        <Row label="主题" last>
          <View style={styles.chips}>
            {Object.values(THEMES).map(t => (
              <TouchableOpacity key={t.key} onPress={() => set({ theme: t.key })}
                style={[styles.swatch, { backgroundColor: t.bg },
                  settings.theme === t.key && styles.swatchOn]}>
                <Text style={{ color: t.text, fontSize: 13, lineHeight: 18 }}>{t.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Row>
      </Card>

      <Card title="AI 朗读">
        <Row label="语音引擎">
          <Chips value={settings.ttsEngine} onChange={v => set({ ttsEngine: v })}
            options={[{ value: 'system', label: '系统语音(免费)' }, { value: 'cloud', label: '云端神经语音' }]} />
        </Row>
        <Row label="语速">
          <Chips value={settings.ttsSpeed} onChange={v => set({ ttsSpeed: v })}
            options={[0.8, 1.0, 1.25, 1.5, 2.0, 2.5].map(n => ({ value: n, label: n + 'x' }))} />
        </Row>
        <Row label="定时关闭" last={settings.ttsEngine !== 'cloud'}>
          <Chips value={settings.sleepTimer} onChange={v => set({ sleepTimer: v })}
            options={[{ value: 'off', label: '关闭' }, { value: '15', label: '15分' },
              { value: '30', label: '30分' }, { value: '60', label: '60分' },
              { value: 'chapter', label: '本章完' }]} />
        </Row>
        {settings.ttsEngine === 'cloud' && (
          <>
            <Row label="音色">
              <Chips value={settings.ttsVoice} onChange={v => set({ ttsVoice: v })}
                options={CLOUD_VOICES.map(v => ({ value: v.id, label: v.name.split(' ')[0] }))} />
            </Row>
            <View style={styles.inputWrap}>
              <Text style={styles.inputLabel}>语音代理地址（API Key 保存在代理服务端，不进入 App）</Text>
              <TextInput style={styles.input} placeholder="https://your-tts-proxy.example.com"
                placeholderTextColor={COLORS.faint} autoCapitalize="none"
                value={settings.ttsProxyUrl} onChangeText={v => set({ ttsProxyUrl: v })} />
            </View>
          </>
        )}
      </Card>
      <Text style={styles.hint}>
        {settings.ttsEngine === 'cloud'
          ? '说明：使用云端朗读时，当前朗读的文本会发送给你配置的语音服务商合成音频；书籍文件本身只保存在本地，不会上传。后台播放与锁屏控制请使用云端引擎。'
          : '系统语音免费离线可用；iOS 后台播放受系统限制，锁屏听书请切换云端神经语音。'}
      </Text>

      <Card title="AI 服务（助手）">
        <View style={styles.inputWrap}>
          <Text style={styles.inputLabel}>API 地址（OpenAI 兼容，如 https://api.deepseek.com/v1）</Text>
          <TextInput style={styles.input} placeholder="https://api.example.com/v1"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={settings.aiBaseUrl} onChangeText={v => set({ aiBaseUrl: v })} />
          <Text style={[styles.inputLabel, { marginTop: 16 }]}>API Key（仅保存在本机）</Text>
          <TextInput style={styles.input} placeholder="sk-…"
            placeholderTextColor={COLORS.faint} autoCapitalize="none" secureTextEntry
            value={settings.aiApiKey} onChangeText={v => set({ aiApiKey: v })} />
          <Text style={[styles.inputLabel, { marginTop: 16 }]}>模型名（如 deepseek-chat / gpt-4o-mini）</Text>
          <TextInput style={styles.input} placeholder="模型名"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={settings.aiModel} onChangeText={v => set({ aiModel: v })} />
        </View>
      </Card>
      <Text style={styles.hint}>
        AI 助手会把当前章节原文节选与你的问题发送给你配置的 AI 服务商。未配置时不会生成任何回答。
      </Text>

      <Card title="书源中心">
        <TouchableOpacity onPress={onOpenSources} style={{ paddingVertical: 6 }}>
          <Text style={{ fontSize: 16, lineHeight: 22, color: COLORS.accent, fontWeight: '600' }}>
            打开书源中心（检测 / 添加 / 排序 / 导入导出）›
          </Text>
        </TouchableOpacity>
      </Card>
      <Card title="图书来源">
        {SOURCE_DEFS.map((s, i) => (
          <Row key={s.key} label={s.name} last={i === SOURCE_DEFS.length - 1 && s.key !== 'opds'}>
            <Toggle value={settings.sourcesEnabled?.[s.key] !== false}
              onChange={v => set({ sourcesEnabled: { ...settings.sourcesEnabled, [s.key]: v } })} />
          </Row>
        ))}
        <View style={styles.inputWrap}>
          <Text style={styles.inputLabel}>OPDS 书源目录地址（在「发现」页打开，也可在此修改）</Text>
          <TextInput style={styles.input} placeholder="https://example.com/opds"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={settings.opdsUrl || ''} onChangeText={v => set({ opdsUrl: v })} />
        </View>
      </Card>
      <Text style={styles.hint}>
        图书来源仅接入合法开放资源（公版书库、Open Library / Internet Archive 公版全文、你自己的 OPDS）。
        无开放下载的图书提供官方页面入口，不绕过授权限制。
      </Text>

      <Card title="数据">
        <Row label="备份导出（含书籍正文）">
          <TouchableOpacity onPress={doExport} disabled={busy}>
            <Text style={styles.actionBtn}>{busy ? '处理中…' : '导出'}</Text>
          </TouchableOpacity>
        </Row>
        <Row label="从备份恢复">
          <TouchableOpacity onPress={doImport} disabled={busy}>
            <Text style={styles.actionBtn}>选择文件</Text>
          </TouchableOpacity>
        </Row>
        <Row label={'缓存占用 ' + (cacheBytes === null ? '计算中…' : formatBytes(cacheBytes))} last>
          <TouchableOpacity onPress={doClearCache}>
            <Text style={styles.actionBtn}>清理缓存</Text>
          </TouchableOpacity>
        </Row>
      </Card>

      <Card title="隐私">
        <View style={styles.inputWrap}>
          <Text style={styles.privacyText}>
            书籍、进度、笔记、阅读记录默认只保存在本机，不注册账号、不上传。
            仅当你主动使用云端朗读或 AI 助手时，当前文本会发送给你自己配置的服务商；
            找书搜索会把关键词发送给对应书源（Gutenberg / Open Library / 你的 OPDS）。
            API Key 只存本地，不硬编码在 App 中。
          </Text>
        </View>
      </Card>

      <Card title="关于">
        <Row label="知阅 AI" last>
          <Text style={styles.version}>v0.3.2</Text>
        </Row>
      </Card>
      <Text style={styles.hint}>个人本地 AI 阅读器：书架、发现、沉浸阅读、AI 朗读与助手。</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingHorizontal: 22 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  cardWrap: { marginTop: 26, paddingHorizontal: 20 },
  section: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5,
          borderColor: COLORS.line, overflow: 'hidden' },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
         paddingHorizontal: 18, paddingVertical: 15 },
  rowBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  label: { fontSize: 16, lineHeight: 22, color: COLORS.ink, flexShrink: 1, marginRight: 12 },
  rowRight: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  chip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 16,
          paddingHorizontal: 13, paddingVertical: 8 },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { color: COLORS.sub, fontSize: 14, lineHeight: 20 },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  swatch: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, width: 60, height: 40,
            alignItems: 'center', justifyContent: 'center' },
  swatchOn: { borderColor: COLORS.accent, borderWidth: 2 },
  toggle: { width: 50, height: 30, borderRadius: 15, backgroundColor: '#D8D0BC', padding: 3 },
  toggleOn: { backgroundColor: COLORS.accent },
  toggleDot: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff' },
  toggleDotOn: { alignSelf: 'flex-end' },
  inputWrap: { paddingHorizontal: 18, paddingVertical: 14 },
  inputLabel: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginBottom: 10 },
  input: { backgroundColor: COLORS.paper, borderRadius: 10, padding: 12, fontSize: 15, lineHeight: 21,
           color: COLORS.ink },
  hint: { color: COLORS.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 24, marginTop: 14 },
  privacyText: { fontSize: 14, lineHeight: 22, color: COLORS.ink },
  actionBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '600' },
  version: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
});
