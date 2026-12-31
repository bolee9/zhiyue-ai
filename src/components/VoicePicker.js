import React, { useMemo, useRef } from 'react';
import { SCREEN_GEO } from './screenGeo';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, PanResponder } from 'react-native';
import { COLORS } from '../theme';
import {
  PLATFORMS, voicesForPlatform, resolveActiveConfig,
  setActiveConfig, setActiveVoice, migrateTtsSettings,
} from '../core/ttsConfig';
import { shouldDismissSheet } from '../core/sheetDismiss';

/**
 * 原地切换语音配置与音色（弹层，不跳页面）。
 * 点选即通过 onSettingsChange 落盘并立即生效（播放器会重合成当前段）。
 */
export default function VoicePicker({ visible, settings, onSettingsChange, onClose }) {
  const s = migrateTtsSettings(settings);
  const active = resolveActiveConfig(s);
  const voices = active ? voicesForPlatform(active.platform) : [];

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const sheetGrantAtRef = useRef(0);
  const sheetPan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6,
    onPanResponderGrant: () => { sheetGrantAtRef.current = Date.now(); },
    onPanResponderRelease: (_, g) => {
      const tap = Math.abs(g.dy) < 10 && Date.now() - sheetGrantAtRef.current < 300;
      if ((shouldDismissSheet(g) || tap) && closeRef.current) closeRef.current();
    },
  }), []);
  const pickConfig = id => onSettingsChange(setActiveConfig(s, id));
  const pickVoice = id => onSettingsChange(setActiveVoice(s, id));

  if (!visible) return null;
  // 用绝对定位弹层而非 Modal：播放页本身是 Modal，iOS 内嵌 Modal 可能不弹出
  return (
    <View style={styles.overlay}>
      <TouchableOpacity style={styles.mask} activeOpacity={1} onPress={onClose} />
      <View style={styles.sheet}>
        <TouchableOpacity style={styles.sheetHandleWrap} activeOpacity={0.7}
          onPress={onClose} {...sheetPan.panHandlers}>
          <View style={styles.sheetHandle} />
        </TouchableOpacity>
        <View style={styles.header}>
          <Text style={styles.title}>语音配置与音色</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Text style={styles.done}>完成</Text>
          </TouchableOpacity>
        </View>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 12 }}>
          <Text style={styles.section}>当前使用</Text>
          <Option label="系统语音（免费）" sub="离线可用，后台受 iOS 限制"
            selected={!active} onPress={() => pickConfig('system')} />
          {(s.ttsConfigs || []).map(c => (
            <Option key={c.id} label={c.name}
              sub={PLATFORMS.find(p => p.key === c.platform)?.label + ' · ' + c.url}
              selected={active?.id === c.id} onPress={() => pickConfig(c.id)} />
          ))}
          {(s.ttsConfigs || []).length === 0 && (
            <Text style={styles.hint}>还没有语音配置，可在「我的 → 设置 → 语音配置」添加硅基流动 / Azure 代理 / OpenAI 兼容 / 自定义代理。</Text>
          )}
          {!!active && (
            <>
              <Text style={styles.section}>音色（点选立即切换）</Text>
              <View style={styles.chips}>
                {voices.map(v => (
                  <TouchableOpacity key={v.id} onPress={() => pickVoice(v.id)}
                    style={[styles.chip, active.voice === v.id && styles.chipOn]}>
                    <Text style={[styles.chipText, active.voice === v.id && styles.chipTextOn]}>
                      {v.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function Option({ label, sub, selected, onPress }) {
  return (
    <TouchableOpacity style={[styles.option, selected && styles.optionOn]} onPress={onPress}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.optionLabel, selected && styles.optionLabelOn]}>{label}</Text>
        {!!sub && <Text style={styles.optionSub} numberOfLines={1}>{sub}</Text>}
      </View>
      {selected && <Text style={styles.check}>✓ 使用中</Text>}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50 },
  mask: { flex: 1, backgroundColor: 'rgba(30,26,20,0.35)' },
  sheet: { maxHeight: '78%', backgroundColor: COLORS.paper, borderTopLeftRadius: 20,
           borderTopRightRadius: 20, paddingBottom: SCREEN_GEO.sheetBottomPad },
  sheetHandleWrap: { alignSelf: 'stretch', alignItems: 'center',
                     paddingTop: 10, paddingBottom: 2 },
  sheetHandle: { width: 40, height: 5, borderRadius: 3, backgroundColor: COLORS.line },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
            paddingHorizontal: 22, paddingTop: 10, paddingBottom: 14 },
  title: { fontSize: 18, lineHeight: 25, fontWeight: '700', color: COLORS.ink },
  done: { color: COLORS.accent, fontSize: 16, lineHeight: 22 },
  section: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginHorizontal: 22,
             marginTop: 14, marginBottom: 8 },
  option: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginBottom: 8,
            backgroundColor: '#FFFDF7', borderRadius: 12, borderWidth: 0.5,
            borderColor: COLORS.line, paddingHorizontal: 16, paddingVertical: 13 },
  optionOn: { borderColor: COLORS.accent, borderWidth: 1.5 },
  optionLabel: { fontSize: 16, lineHeight: 22, color: COLORS.ink },
  optionLabelOn: { color: COLORS.accent, fontWeight: '700' },
  optionSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  check: { color: COLORS.accent, fontSize: 14, lineHeight: 20, fontWeight: '700', marginLeft: 10 },
  hint: { fontSize: 13, lineHeight: 20, color: COLORS.sub, marginHorizontal: 22, marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginHorizontal: 20 },
  chip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 17,
          paddingHorizontal: 15, paddingVertical: 9, backgroundColor: '#FFFDF7' },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  chipTextOn: { color: '#fff', fontWeight: '700' },
});
