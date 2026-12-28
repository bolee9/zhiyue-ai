import React, { useMemo, useRef } from 'react';
import { View, PanResponder } from 'react-native';
import { EDGE_WIDTH, isEdgeSwipeBack, shouldCaptureEdge } from '../core/edgeSwipe';

/**
 * 左边缘右滑返回热区：28px 透明条贴左，capture 阶段抢占横向右滑，
 * 不被翻页手势/ScrollView 拦截；点按与纵向滚动不抢占。
 */
export default function EdgeSwipeBack({ onBack }) {
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_, g) => shouldCaptureEdge(g),
    onPanResponderRelease: (_, g) => {
      if (isEdgeSwipeBack(g) && backRef.current) backRef.current();
    },
    onPanResponderTerminate: () => {},
  }), []);
  return (
    <View {...responder.panHandlers}
      style={{
        position: 'absolute', left: 0, top: 0, bottom: 0,
        width: EDGE_WIDTH, zIndex: 50,
      }} />
  );
}
