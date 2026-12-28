import React from 'react';
import { View, Text, StyleSheet, Linking, ScrollView } from 'react-native';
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
  const nested = blocks.filter(b => b.type === 'listItem' && (b.level || 0) >= 1).length;
  const isOutline = nested >= 3; // 思维导图式层级大纲：横滑卡片防子节点挤压丢失
  const content = (
    <View style={isOutline ? styles.outlineInner : styles.root}>
      {blocks.map((b, i) => {
        if (b.type === 'heading') return (
          <Text key={i} style={[styles.heading, b.level <= 2 ? styles.hBig : styles.hSmall, { color: base }]}>
            {inline(b.inline)}</Text>);
        if (b.type === 'hr') return <View key={i} style={styles.hr} />;
        if (b.type === 'codeblock') return (
          <View key={i} style={styles.codeBlock}><Text style={styles.codeBlockText}>{b.text}</Text></View>);
        if (b.type === 'listItem') return (
          <View key={i} style={[styles.listRow,
            { marginLeft: (b.level || 0) * 16 },
            (b.level || 0) > 0 && styles.listNested]}>
            <Text style={[styles.marker, { color: COLORS.accent }]}>{b.marker}</Text>
            <Text style={[styles.body, styles.listText, { color: base }]}>{inline(b.inline)}</Text>
          </View>);
        if (b.type === 'quote') return (
          <View key={i} style={styles.quote}>
            <Text style={[styles.body, { color: COLORS.sub }]}>{inline(b.inline)}</Text>
          </View>);
        return <Text key={i} style={[styles.body, styles.para, { color: base }]}>{inline(b.inline)}</Text>;
      })}
    </View>
  );
  if (!isOutline) return content;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator style={styles.outlineCard}>
      {content}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  root: { width: '100%', minWidth: 0 },
  outlineCard: { width: '100%', backgroundColor: '#FBF7EC', borderRadius: 12,
    borderWidth: 0.5, borderColor: COLORS.line, padding: 12 },
  outlineInner: { minWidth: 520, paddingRight: 16 },
  listText: { flex: 1, minWidth: 0 },
  listNested: { borderLeftWidth: 1.5, borderLeftColor: COLORS.accentSoft, paddingLeft: 8 },
  body: { fontSize: 16, lineHeight: 26 },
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
  listRow: { flexDirection: 'row', marginBottom: 5, paddingLeft: 0 },
  marker: { width: 18, fontSize: 16, lineHeight: 26, fontWeight: '700' },
  quote: { borderLeftWidth: 3, borderLeftColor: COLORS.accent, paddingLeft: 12, marginVertical: 8 },
});
