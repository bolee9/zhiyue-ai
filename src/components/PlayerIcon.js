import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { PLAYER_UI } from '../core/playerLayout';

/**
 * 统一矢量风格图标（几何绘制，同一套描边/尺寸/容器，禁止 Emoji/字形图标）。
 * 所有图标在 24x24 容器内居中，描边 2，颜色由 color 统一控制。
 * name: chevron-down | more | play | pause | prev-chapter | next-chapter |
 *       seek-back | seek-forward | download | list | timer | speed |
 *       share | heart | bookmark | text | voice | check | close
 */
export default function PlayerIcon({ name, color = '#fff', size = PLAYER_UI.iconSize }) {
  const s = size;
  const stroke = PLAYER_UI.iconStroke;
  const tri = (dir, h) => {
    if (dir === 'down' || dir === 'up') {
      return {
        width: 0, height: 0,
        borderLeftWidth: h / 2, borderRightWidth: h / 2,
        borderLeftColor: 'transparent', borderRightColor: 'transparent',
        ...(dir === 'down'
          ? { borderTopWidth: h * 0.82, borderTopColor: color }
          : { borderBottomWidth: h * 0.82, borderBottomColor: color }),
      };
    }
    return {
      width: 0, height: 0,
      borderTopWidth: h / 2, borderBottomWidth: h / 2,
      borderTopColor: 'transparent', borderBottomColor: 'transparent',
      ...(dir === 'right'
        ? { borderLeftWidth: h * 0.82, borderLeftColor: color }
        : { borderRightWidth: h * 0.82, borderRightColor: color }),
    };
  };
  const bar = (w, h, bg) => ({ width: w, height: h, backgroundColor: bg || color, borderRadius: 1 });
  const ring = d => ({
    width: d, height: d, borderRadius: d / 2,
    borderWidth: stroke, borderColor: color,
  });

  let inner = null;
  switch (name) {
    case 'play':
      inner = <View style={[tri('right', s * 0.72), { marginLeft: s * 0.14 }]} />;
      break;
    case 'pause':
      inner = (
        <View style={styles.row}>
          <View style={[bar(s * 0.2, s * 0.72), { marginRight: s * 0.16 }]} />
          <View style={bar(s * 0.2, s * 0.72)} />
        </View>
      );
      break;
    case 'prev-chapter':
      inner = (
        <View style={styles.row}>
          <View style={[bar(stroke + 1, s * 0.66), { marginRight: 2 }]} />
          <View style={tri('left', s * 0.66)} />
        </View>
      );
      break;
    case 'next-chapter':
      inner = (
        <View style={styles.row}>
          <View style={tri('right', s * 0.66)} />
          <View style={[bar(stroke + 1, s * 0.66), { marginLeft: 2 }]} />
        </View>
      );
      break;
    case 'seek-back':
    case 'seek-forward': {
      const fwd = name === 'seek-forward';
      inner = (
        <View style={[ring(s * 0.92), styles.center]}>
          <Text style={{ color, fontSize: s * 0.36, lineHeight: s * 0.44, fontWeight: '700' }}>15</Text>
          <View style={[styles.seekArrow, fwd ? styles.seekArrowR : styles.seekArrowL,
            { borderTopColor: color }]} />
        </View>
      );
      break;
    }
    case 'chevron-down':
      inner = (
        <View style={{
          width: s * 0.52, height: s * 0.52,
          borderRightWidth: stroke, borderBottomWidth: stroke, borderColor: color,
          transform: [{ rotate: '45deg' }], marginTop: -s * 0.18,
        }} />
      );
      break;
    case 'more':
      inner = (
        <View style={styles.row}>
          {[0, 1, 2].map(i => (
            <View key={i} style={{
              width: 4, height: 4, borderRadius: 2, backgroundColor: color,
              marginHorizontal: 2.5,
            }} />
          ))}
        </View>
      );
      break;
    case 'download':
      inner = (
        <View style={styles.center}>
          <View style={bar(stroke, s * 0.5)} />
          <View style={[tri('down', s * 0.34), { marginTop: -2 }]} />
          <View style={[bar(s * 0.72, stroke), { marginTop: 3 }]} />
        </View>
      );
      break;
    case 'list':
      inner = (
        <View>
          {[0, 1, 2].map(i => (
            <View key={i} style={styles.listRow}>
              <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: color }} />
              <View style={[bar(s * 0.62, stroke), { marginLeft: 5 }]} />
            </View>
          ))}
        </View>
      );
      break;
    case 'timer':
      inner = (
        <View style={[ring(s * 0.88), styles.center]}>
          <View style={{ position: 'absolute', width: stroke, height: s * 0.3,
            backgroundColor: color, top: s * 0.14, borderRadius: 1 }} />
          <View style={{ position: 'absolute', width: s * 0.24, height: stroke,
            backgroundColor: color, left: s * 0.44, top: s * 0.42, borderRadius: 1 }} />
        </View>
      );
      break;
    case 'speed':
      inner = (
        <View style={[styles.speedBox, { borderColor: color }]}>
          <View style={tri('right', s * 0.34)} />
          <View style={[tri('right', s * 0.34), { marginLeft: -s * 0.1 }]} />
        </View>
      );
      break;
    case 'share':
      inner = (
        <View style={styles.center}>
          <View style={[tri('up', s * 0.3)]} />
          <View style={bar(stroke, s * 0.42)} />
          <View style={[styles.shareTray, { borderColor: color }]} />
        </View>
      );
      break;
    case 'heart':
      inner = (
        <View style={styles.center}>
          <View style={styles.row}>
            <View style={[ring(s * 0.42), { marginRight: -s * 0.1 }]} />
            <View style={ring(s * 0.42)} />
          </View>
          <View style={{
            width: s * 0.52, height: s * 0.52, marginTop: -s * 0.34,
            borderRightWidth: stroke, borderBottomWidth: stroke, borderColor: color,
            transform: [{ rotate: '45deg' }],
          }} />
        </View>
      );
      break;
    case 'bookmark':
      inner = (
        <View style={[styles.bookmark, { borderColor: color }]}>
          <View style={[styles.bookmarkNotch, { borderBottomColor: color }]} />
        </View>
      );
      break;
    case 'text':
      inner = (
        <View>
          {[0.78, 0.78, 0.5].map((w, i) => (
            <View key={i} style={[bar(s * w, stroke), { marginVertical: 2.5 }]} />
          ))}
        </View>
      );
      break;
    case 'voice':
      inner = (
        <View style={styles.row}>
          {[0.34, 0.66, 0.92, 0.55].map((h, i) => (
            <View key={i} style={[bar(3, s * h), { marginHorizontal: 1.8, borderRadius: 1.5 }]} />
          ))}
        </View>
      );
      break;
    case 'check':
      inner = (
        <View style={{
          width: s * 0.62, height: s * 0.34,
          borderLeftWidth: stroke + 0.5, borderBottomWidth: stroke + 0.5,
          borderColor: color, transform: [{ rotate: '-45deg' }], marginTop: -s * 0.14,
        }} />
      );
      break;
    case 'close':
      inner = (
        <View style={styles.center}>
          <View style={[bar(s * 0.78, stroke), { transform: [{ rotate: '45deg' }] }]} />
          <View style={[bar(s * 0.78, stroke), { marginTop: -stroke, transform: [{ rotate: '-45deg' }] }]} />
        </View>
      );
      break;
    default:
      inner = <View style={ring(s * 0.7)} />;
  }
  return (
    <View style={[styles.box, { width: s, height: s }]} pointerEvents="none">
      {inner}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  seekArrow: {
    position: 'absolute', top: -3, width: 0, height: 0,
    borderLeftWidth: 5, borderRightWidth: 5,
    borderLeftColor: 'transparent', borderRightColor: 'transparent',
    borderTopWidth: 7,
  },
  seekArrowL: { left: 1, transform: [{ rotate: '140deg' }] },
  seekArrowR: { right: 1, transform: [{ rotate: '-140deg' }] },
  listRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 2.5 },
  speedBox: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    borderWidth: PLAYER_UI.iconStroke, borderRadius: 7,
    width: 30, height: 24,
  },
  shareTray: {
    width: 18, height: 10, marginTop: 2,
    borderLeftWidth: PLAYER_UI.iconStroke, borderRightWidth: PLAYER_UI.iconStroke,
    borderBottomWidth: PLAYER_UI.iconStroke, borderBottomLeftRadius: 4, borderBottomRightRadius: 4,
  },
  bookmark: {
    width: 16, height: 21, borderWidth: PLAYER_UI.iconStroke, borderRadius: 2,
    alignItems: 'center', justifyContent: 'flex-end',
  },
  bookmarkNotch: {
    width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6,
    borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomWidth: 6,
  },
});
