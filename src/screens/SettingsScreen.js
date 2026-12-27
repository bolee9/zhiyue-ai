import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput } from 'react-native';
import { CLOUD_VOICES } from '../core/tts';
import { COLORS, THEMES } from '../theme';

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

export default function SettingsScreen({ settings, onChange }) {
  const set = patch => onChange({ ...settings, ...patch });
  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 50 }}>
      <Text style={styles.title}>设置</Text>

      <Card title="阅读">
        <Row label="字号">
          <Chips value={settings.fontSize} onChange={v => set({ fontSize: v })}
            options={[16, 18, 19, 21, 24].map(n => ({ value: n, label: String(n) }))} />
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
                <Text style={{ color: t.text, fontSize: 13 }}>{t.name}</Text>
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
        <Row label="语速" last={settings.ttsEngine !== 'cloud'}>
          <Chips value={settings.ttsSpeed} onChange={v => set({ ttsSpeed: v })}
            options={[0.8, 1.0, 1.25, 1.5, 2.0, 2.5].map(n => ({ value: n, label: n + 'x' }))} />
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

      <Card title="找书">
        <View style={styles.inputWrap}>
          <Text style={styles.inputLabel}>OPDS 书源目录地址（在「找书」页打开，也可在此修改）</Text>
          <TextInput style={styles.input} placeholder="https://example.com/opds"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={settings.opdsUrl || ''} onChangeText={v => set({ opdsUrl: v })} />
        </View>
      </Card>

      <Card title="关于">
        <Row label="知阅 AI" last>
          <Text style={styles.version}>v0.2.0</Text>
        </Row>
      </Card>
      <Text style={styles.hint}>个人本地阅读器。书籍与进度只存本地，不注册账号。</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 58 },
  title: { fontSize: 30, fontWeight: '700', color: COLORS.ink, letterSpacing: 1,
           paddingHorizontal: 22 },
  cardWrap: { marginTop: 26, paddingHorizontal: 20 },
  section: { fontSize: 13, color: COLORS.sub, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5,
          borderColor: COLORS.line, overflow: 'hidden' },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
         paddingHorizontal: 18, paddingVertical: 15 },
  rowBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  label: { fontSize: 16, color: COLORS.ink },
  rowRight: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  chip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 16,
          paddingHorizontal: 13, paddingVertical: 6 },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { color: COLORS.sub, fontSize: 14 },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  swatch: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, width: 60, height: 38,
            alignItems: 'center', justifyContent: 'center' },
  swatchOn: { borderColor: COLORS.accent, borderWidth: 2 },
  inputWrap: { paddingHorizontal: 18, paddingVertical: 14 },
  inputLabel: { fontSize: 13, color: COLORS.sub, marginBottom: 10 },
  input: { backgroundColor: COLORS.paper, borderRadius: 10, padding: 12, fontSize: 15,
           color: COLORS.ink },
  hint: { color: COLORS.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 24, marginTop: 14 },
  version: { fontSize: 15, color: COLORS.sub },
});
