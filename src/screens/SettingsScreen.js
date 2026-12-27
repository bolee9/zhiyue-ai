import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput } from 'react-native';
import { CLOUD_VOICES } from '../core/tts';

function Row({ label, children }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.rowRight}>{children}</View>
    </View>
  );
}

function Chips({ options, value, onChange }) {
  return (
    <View style={styles.chips}>
      {options.map(o => (
        <TouchableOpacity key={o.value} onPress={() => onChange(o.value)}
          style={[styles.chip, value === o.value && styles.chipOn]}>
          <Text style={[styles.chipText, value === o.value && styles.chipTextOn]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

export default function SettingsScreen({ settings, onChange, onBack }) {
  const set = patch => onChange({ ...settings, ...patch });
  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 60 }}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack}><Text style={styles.back}>‹ 书架</Text></TouchableOpacity>
        <Text style={styles.title}>设置</Text>
        <View style={{ width: 50 }} />
      </View>

      <Text style={styles.section}>阅读</Text>
      <Row label="字号">
        <Chips value={settings.fontSize} onChange={v => set({ fontSize: v })}
          options={[16, 18, 19, 21, 24].map(n => ({ value: n, label: String(n) }))} />
      </Row>
      <Row label="行距">
        <Chips value={settings.lineHeight} onChange={v => set({ lineHeight: v })}
          options={[{ value: 1.6, label: '紧凑' }, { value: 1.9, label: '标准' }, { value: 2.2, label: '宽松' }]} />
      </Row>
      <Row label="主题">
        <Chips value={settings.theme} onChange={v => set({ theme: v })}
          options={[{ value: 'paper', label: '米白' }, { value: 'eye', label: '护眼' }, { value: 'night', label: '夜间' }]} />
      </Row>

      <Text style={styles.section}>AI 朗读</Text>
      <Row label="语音引擎">
        <Chips value={settings.ttsEngine} onChange={v => set({ ttsEngine: v })}
          options={[{ value: 'system', label: '系统语音(免费)' }, { value: 'cloud', label: '云端神经语音' }]} />
      </Row>
      <Row label="语速">
        <Chips value={settings.ttsSpeed} onChange={v => set({ ttsSpeed: v })}
          options={[0.8, 1.0, 1.25, 1.5, 2.0, 2.5].map(n => ({ value: n, label: n + 'x' }))} />
      </Row>
      {settings.ttsEngine === 'cloud' && (
        <>
          <Row label="音色">
            <Chips value={settings.ttsVoice} onChange={v => set({ ttsVoice: v })}
              options={CLOUD_VOICES.map(v => ({ value: v.id, label: v.name.split(' ')[0] }))} />
          </Row>
          <Text style={styles.hint}>语音代理地址（API Key 保存在代理服务端，不进入 App）：</Text>
          <TextInput style={styles.input} placeholder="https://your-tts-proxy.example.com"
            autoCapitalize="none" value={settings.ttsProxyUrl}
            onChangeText={v => set({ ttsProxyUrl: v })} />
          <Text style={styles.hint}>
            说明：使用云端朗读时，当前朗读的文本会发送给你配置的语音服务商合成音频；
            书籍文件本身只保存在本地，不会上传。后台播放与锁屏控制请使用云端引擎。
          </Text>
        </>
      )}
      {settings.ttsEngine === 'system' && (
        <Text style={styles.hint}>系统语音免费离线可用；iOS 后台播放受系统限制，锁屏听书请切换云端神经语音。</Text>
      )}

      <Text style={styles.section}>关于</Text>
      <Text style={styles.hint}>知阅 AI v0.1.0 · 个人本地阅读器。书籍与进度只存本地，不注册账号。</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F7F3EA', paddingTop: 56 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20 },
  back: { fontSize: 16, color: '#1A3C34', width: 50 },
  title: { fontSize: 20, fontWeight: '700', color: '#1A3C34' },
  section: { fontSize: 14, color: '#8A8378', marginTop: 28, marginBottom: 6, paddingHorizontal: 20 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
         backgroundColor: '#fff', paddingHorizontal: 20, paddingVertical: 14 },
  label: { fontSize: 16, color: '#333' },
  rowRight: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end' },
  chip: { borderWidth: 1, borderColor: '#D8CFBB', borderRadius: 16, paddingHorizontal: 12,
          paddingVertical: 6, marginLeft: 8, marginVertical: 2 },
  chipOn: { backgroundColor: '#1A3C34', borderColor: '#1A3C34' },
  chipText: { color: '#555', fontSize: 14 },
  chipTextOn: { color: '#fff' },
  input: { marginHorizontal: 20, backgroundColor: '#fff', borderRadius: 10, padding: 12, fontSize: 15 },
  hint: { color: '#8A8378', fontSize: 13, lineHeight: 20, paddingHorizontal: 20, marginTop: 10 },
});
