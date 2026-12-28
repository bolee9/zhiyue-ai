import React from 'react';
import { View, Text, StyleSheet, Linking } from 'react-native';
import { parseMarkdown } from '../core/markdown';
import { COLORS } from '../theme';

/** AI 回复 Markdown 渲染（米白/深绿配色，自研轻量实现） */
export default function MarkdownText({ text, color }) {
  const blocks = parseMarkdown(text);
  const base = color || COLORS.ink;
  const inline = (parts, extra) => parts.map((p, i) => {
    if (p.type === 'bold') return <Text key={i} style={[styles.bold, extra]}>{p.text}</Text>;
    if (p.type === 'italic') return <Text key={i} style={[styles.italic, extra]}>{p.text}</Text>;
    if (p.type === 'code') return <Text key={i} style={styles.code}>{p.text}</Text>;
    if (p.type === 'link') return (
      <Text key={i} style={styles.link} onPress={() => Linking.openURL(p.url).catch(() => {})}>{p.text}</Text>);
    return <Text key={i} style={extra}>{p.text}</Text>;
  });
  return (
    <View>
      {blocks.map((b, i) => {
        if (b.type === 'heading') return (
          <Text key={i} style={[styles.heading, b.level <= 2 ? styles.hBig : styles.hSmall, { color: base }]}>
            {inline(b.inline)}</Text>);
        if (b.type === 'hr') return <View key={i} style={styles.hr} />;
        if (b.type === 'codeblock') return (
          <View key={i} style={styles.codeBlock}><Text style={styles.codeBlockText}>{b.text}</Text></View>);
        if (b.type === 'listItem') return (
          <View key={i} style={styles.listRow}>
            <Text style={[styles.marker, { color: COLORS.accent }]}>{b.marker}</Text>
            <Text style={[styles.body, { color: base, flex: 1 }]}>{inline(b.inline)}</Text>
          </View>);
        if (b.type === 'quote') return (
          <View key={i} style={styles.quote}>
            <Text style={[styles.body, { color: COLORS.sub }]}>{inline(b.inline)}</Text>
          </View>);
        return <Text key={i} style={[styles.body, styles.para, { color: base }]}>{inline(b.inline)}</Text>;
      })}
    </View>
  );
}
const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 23 },
  para: { marginBottom: 8 },
  heading: { fontWeight: '700', color: COLORS.accent, marginTop: 10, marginBottom: 6 },
  hBig: { fontSize: 17, lineHeight: 24 },
  hSmall: { fontSize: 15, lineHeight: 22 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  code: { fontFamily: 'Courier', fontSize: 13, color: COLORS.accent, backgroundColor: COLORS.accentSoft },
  link: { color: COLORS.accent, textDecorationLine: 'underline' },
  hr: { height: 0.5, backgroundColor: COLORS.line, marginVertical: 10 },
  codeBlock: { backgroundColor: '#EFE9DA', borderRadius: 10, padding: 12, marginVertical: 8 },
  codeBlockText: { fontFamily: 'Courier', fontSize: 13, lineHeight: 19, color: COLORS.ink },
  listRow: { flexDirection: 'row', marginBottom: 5, paddingLeft: 2 },
  marker: { width: 24, fontSize: 15, lineHeight: 23, fontWeight: '700' },
  quote: { borderLeftWidth: 3, borderLeftColor: COLORS.accent, paddingLeft: 12, marginVertical: 8 },
});
