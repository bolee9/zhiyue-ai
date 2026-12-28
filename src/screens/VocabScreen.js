import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { COLORS } from '../theme';
import { loadVocab, saveVocab } from '../core/store';
import { dueVocab, reviewVocab } from '../core/advanced';

/** 生词本：我的→阅读与数据，与笔记划线并列。间隔复习逻辑原样保留。 */
export default function VocabScreen({ onBack }) {
  const [vocab, setVocab] = useState(null);
  const [showMeaning, setShowMeaning] = useState(false);
  useEffect(() => { loadVocab().then(setVocab); }, []);
  const due = vocab ? dueVocab(vocab) : [];
  const item = due[0];
  const review = async grade => {
    if (!item) return;
    const next = vocab.map(v => v.id === item.id ? reviewVocab(v, grade) : v);
    setVocab(next); setShowMeaning(false);
    await saveVocab(next);
  };
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} hitSlop={10}><Text style={styles.back}>‹ 我的</Text></TouchableOpacity>
        <Text style={styles.title}>生词本</Text>
        <View style={{ width: 52 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 120 }}>
      {vocab === null ? <ActivityIndicator color={COLORS.accent} style={{ marginTop: 60 }} /> : (
        <>
          <Text style={styles.intro}>共 {vocab.length} 词 · 待复习 {due.length} 词。阅读时选中文字，点「加入生词本」收藏。</Text>
          <View style={styles.card}>
            {item ? (
              <View style={styles.pad}>
                <Text style={styles.word}>{item.word}</Text>
                {!!item.context && <Text style={styles.hint}>{item.context}</Text>}
                {!!item.bookTitle && <Text style={styles.hint}>《{item.bookTitle}》</Text>}
                {showMeaning ? (
                  <>
                    <Text style={styles.meaning}>{item.meaning || '（无释义）'}</Text>
                    <View style={styles.btnRow}>
                      {[['不认识', 0], ['模糊', 1], ['认识', 2]].map(([label, grade]) => (
                        <TouchableOpacity key={label} style={styles.btn} onPress={() => review(grade)}>
                          <Text style={styles.btnText}>{label}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </>
                ) : (
                  <TouchableOpacity style={styles.btn} onPress={() => setShowMeaning(true)}>
                    <Text style={styles.btnText}>显示释义</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : <Text style={styles.padText}>暂无待复习生词。</Text>}
          </View>
          {vocab.length > 0 && (
            <View style={styles.card}>
              {vocab.map((v, i) => (
                <View key={v.id || i} style={[styles.row, i < vocab.length - 1 && styles.rowBorder]}>
                  <Text style={styles.rowWord}>{v.word}</Text>
                  <Text style={styles.rowMeaning} numberOfLines={2}>{v.meaning || '（无释义）'}</Text>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: 54, paddingBottom: 10, backgroundColor: COLORS.paper, borderBottomWidth: 0.5, borderBottomColor: COLORS.line, zIndex: 10 },
  back: { fontSize: 16, color: COLORS.accent, width: 52 },
  title: { fontSize: 20, fontWeight: '700', color: COLORS.ink },
  intro: { fontSize: 13, lineHeight: 19, color: COLORS.sub, paddingHorizontal: 22, marginTop: 8 },
  card: { marginHorizontal: 20, marginTop: 18, backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5, borderColor: COLORS.line, overflow: 'hidden' },
  pad: { padding: 18, gap: 12 },
  padText: { padding: 18, fontSize: 14, color: COLORS.sub },
  word: { fontSize: 28, fontWeight: '700', color: COLORS.ink },
  meaning: { fontSize: 17, lineHeight: 25, color: COLORS.accent },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint },
  btnRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  btn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 18, alignItems: 'center' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  rowBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  rowWord: { fontSize: 16, fontWeight: '600', color: COLORS.ink },
  rowMeaning: { fontSize: 13, lineHeight: 19, color: COLORS.sub, marginTop: 3 },
});
