import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, LayoutAnimation, Platform, UIManager,
} from 'react-native';
import PlayerIcon from './PlayerIcon';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * 全局折叠式功能菜单（Accordion）统一组件：
 * - 分类默认收起，只显示大类标题；点击标题展开，再点完全收起
 * - 标题行：左图标 / 中名称 / 右功能数量 + 箭头，整行可点
 * - 展开/收起流畅动画，箭头方向与展开状态一致
 * - 多个分类可同时展开互不重叠（各自独立状态）
 * props: title, icon(PlayerIcon name), count, children, defaultOpen, dark,
 *        open/onToggle（可选受控模式，如听书中心「全部」联动展开书架）
 */
export default function Accordion({ title, icon, count, children, defaultOpen, dark, flat,
  open: openProp, onToggle, style }) {
  const [openState, setOpenState] = useState(!!defaultOpen);
  const open = openProp != null ? openProp : openState;
  const toggle = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    if (onToggle) onToggle(!open); else setOpenState(v => !v);
  };
  const fg = dark ? '#FFFFFF' : '#232A27';
  const sub = dark ? 'rgba(255,255,255,0.6)' : '#8A938E';
  return (
    <View style={[styles.wrap, dark && styles.wrapDark, flat && styles.wrapFlat, style]}>
      <TouchableOpacity style={styles.header} onPress={toggle} activeOpacity={0.75}>
        {!!icon && (
          <View style={styles.iconBox}>
            <PlayerIcon name={icon} size={20} color={dark ? '#E8C87E' : '#1F3D33'} />
          </View>
        )}
        <Text style={[styles.title, { color: fg }]} numberOfLines={1}>{title}</Text>
        {count != null && <Text style={[styles.count, { color: sub }]}>{count} 项</Text>}
        <View style={[styles.arrow, open && styles.arrowOpen, { borderColor: sub }]} />
      </TouchableOpacity>
      {open && <View style={styles.body}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: '#FFFDF7', borderRadius: 16, marginHorizontal: 20, marginTop: 14,
    borderWidth: 0.5, borderColor: '#E7E0D2', overflow: 'hidden',
  },
  wrapDark: { backgroundColor: 'rgba(255,255,255,0.08)', borderColor: 'rgba(255,255,255,0.14)' },
  wrapFlat: { marginHorizontal: 0, marginTop: 10 },
  header: {
    flexDirection: 'row', alignItems: 'center', minHeight: 56,
    paddingHorizontal: 18, paddingVertical: 12,
  },
  iconBox: { width: 28, alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700' },
  count: { fontSize: 12, lineHeight: 17, marginRight: 10 },
  arrow: {
    width: 10, height: 10, borderRightWidth: 2, borderBottomWidth: 2,
    transform: [{ rotate: '45deg' }], marginTop: -4,
  },
  arrowOpen: { transform: [{ rotate: '225deg' }], marginTop: 4 },
  body: { paddingHorizontal: 18, paddingBottom: 10 },
});
