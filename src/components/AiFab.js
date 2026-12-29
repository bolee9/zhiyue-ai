import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, PanResponder, StyleSheet, Text } from 'react-native';
import { FAB_SIZE, clampFab, snapFab, fabFromSaved, isTap } from '../core/aiFab';

/**
 * 可拖动 AI 悬浮球：拖动任意位置、松手贴边吸附、位置经 onSave 持久化。
 * 自有 PanResponder 并拒绝终止请求，拖动不触发翻页/选区；
 * 位移 <6px 的点按才打开 AI，拖动/长按不误触。
 */
export default function AiFab({ width, height, saved, translucent, onSave, onPress }) {
  const pos = useRef(new Animated.ValueXY({ x: width, y: height * 0.78 })).current;
  const cur = useRef({ x: width, y: height * 0.78 });
  const start = useRef({ x: 0, y: 0 });
  const cbRef = useRef({});
  cbRef.current = { width, height, onSave, onPress };

  // 尺寸变化/首次挂载：按记忆位置贴边还原
  useEffect(() => {
    const p = fabFromSaved(saved, width, height);
    cur.current = { x: p.x, y: p.y };
    pos.setValue(cur.current);
    // saved 只在挂载与尺寸变化时还原，拖动中不被外部覆盖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height]);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { start.current = { ...cur.current }; },
    onPanResponderMove: (_, g) => {
      const { width: w, height: h } = cbRef.current;
      const p = clampFab(start.current.x + g.dx, start.current.y + g.dy, w, h);
      cur.current = p;
      pos.setValue(p);
    },
    onPanResponderRelease: (_, g) => {
      const { width: w, height: h, onSave: save, onPress: press } = cbRef.current;
      if (isTap(g.dx, g.dy)) { press && press(); return; }
      const s = snapFab(cur.current.x, cur.current.y, w, h);
      cur.current = { x: s.x, y: s.y };
      Animated.spring(pos, {
        toValue: cur.current, useNativeDriver: false, friction: 7, tension: 80,
      }).start();
      save && save({ side: s.side, yRatio: s.yRatio });
    },
    onPanResponderTerminate: (_, g) => {
      const { width: w, height: h, onSave: save } = cbRef.current;
      if (isTap(g.dx, g.dy)) return;
      const s = snapFab(cur.current.x, cur.current.y, w, h);
      cur.current = { x: s.x, y: s.y };
      pos.setValue(cur.current);
      save && save({ side: s.side, yRatio: s.yRatio });
    },
  }), [pos]);

  return (
    <Animated.View {...pan.panHandlers} style={[styles.fab, {
      opacity: translucent ? 0.5 : 1,
      transform: pos.getTranslateTransform(),
    }]}>
      <Text style={styles.text}>AI</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute', left: 0, top: 0, width: FAB_SIZE, height: FAB_SIZE,
    borderRadius: FAB_SIZE / 2, backgroundColor: 'rgba(31,61,51,0.94)',
    alignItems: 'center', justifyContent: 'center', zIndex: 40, elevation: 6,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    borderWidth: 1, borderColor: 'rgba(232,200,126,0.55)',
  },
  text: { color: '#E8C87E', fontSize: 15, lineHeight: 20, fontWeight: '800' },
});
