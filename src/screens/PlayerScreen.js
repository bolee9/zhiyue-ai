import React, { useMemo, useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Alert, Share, TextInput } from 'react-native';
import { Audio } from 'expo-av';
import BookCover from '../components/BookCover';
import { COLORS } from '../theme';
import VoicePicker from '../components/VoicePicker';
import { voicesForPlatform, resolveActiveConfig } from '../core/ttsConfig';
import {
  chapterCacheStatus, cacheChapterAudio, exportEpisodeMp3, setTtsVolume,
  speakParagraph, speakWithVoice, transcribeAudio, initAudioMode,
} from '../core/tts';
import { askAi, isAiConfigured, chapterContext } from '../core/ai';
import {
  audiobookPlan, sleepFade, summaryHeadPrompt, roleAnnotatePrompt,
  parseRoleSegments, assignRoleVoices,
} from '../core/advanced';

const SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0, 2.5];

export default function PlayerScreen({
  visible, book, content, position, playing, settings,
  onClose, onToggle, onPrev, onNext, onSettingsChange, onSpeedChange,
}) {
  const { chapter, paragraph } = position;
  const ch = content.chapters[chapter];
  const percent = useMemo(() => {
    const total = content.chapters.reduce((n, c) => n + c.paragraphs.length, 0);
    let done = paragraph;
    for (let i = 0; i < chapter; i++) done += content.chapters[i].paragraphs.length;
    return total ? Math.round((done / total) * 100) : 0;
  }, [content, chapter, paragraph]);

  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [cacheState, setCacheState] = useState(null); // {total,cached,system}
  const [caching, setCaching] = useState(false);
  const [cacheProgress, setCacheProgress] = useState(0);
  const cancelRef = useRef(false);
  const [advBusy, setAdvBusy] = useState('');
  const [advMsg, setAdvMsg] = useState('');
  const [sleepDim, setSleepDim] = useState(0);
  const sleepTimerRef = useRef(null);
  const roleStopRef = useRef(null);
  const recordingRef = useRef(null);
  const [recording, setRecording] = useState(false);
  const [companionText, setCompanionText] = useState('');
  const [companionAnswer, setCompanionAnswer] = useState('');
  const [showText, setShowText] = useState(true); // 正文段落可折叠隐藏
  const [showMore, setShowMore] = useState(false); // 次级功能收纳

  useEffect(() => () => {
    if (sleepTimerRef.current) clearInterval(sleepTimerRef.current);
    if (roleStopRef.current) roleStopRef.current();
  }, []);

  const needAi = () => {
    if (!isAiConfigured(settings)) {
      Alert.alert('未配置 AI 服务', '请到「我的 → 设置 → AI 服务」填写 API 地址、Key 和模型名');
      return true;
    }
    return false;
  };

  // 整本导出有声书（分集 MP3，逐集分享；个人使用）
  const doExportAudiobook = async wholeBook => {
    const plan = audiobookPlan(content);
    const episodes = wholeBook ? plan : plan.filter(e => e.chapter === chapter);
    const totalChars = episodes.reduce((n, e) => n + e.chars, 0);
    Alert.alert('导出有声书',
      `共 ${episodes.length} 集、约 ${totalChars} 字，将逐集合成 MP3 并弹出分享。合成会消耗语音服务额度，继续？`,
      [{ text: '取消', style: 'cancel' }, { text: '开始导出', onPress: async () => {
        cancelRef.current = false;
        setAdvBusy('export');
        try {
          for (let i = 0; i < episodes.length; i++) {
            if (cancelRef.current) break;
            const ep = episodes[i];
            setAdvMsg(`导出第 ${i + 1}/${episodes.length} 集：${ep.title}`);
            const uri = await exportEpisodeMp3(ep.paragraphs, settings,
              `${book.title}-${String(i + 1).padStart(3, '0')}-${ep.title}.mp3`.replace(/[\\/:*?"<>|]/g, '_'),
              (done, total) => setAdvMsg(`第 ${i + 1}/${episodes.length} 集 ${ep.title}：${done}/${total} 段`),
              cancelRef);
            await Share.share({ title: ep.title, url: uri, message: book.title + ' ' + ep.title });
          }
          setAdvMsg(cancelRef.current ? '已取消导出' : '有声书导出完成');
        } catch (e) { Alert.alert('导出失败', e.message); }
        finally { setAdvBusy(''); }
      } }]);
  };

  // 睡前模式：20 分钟渐弱渐慢调暗，到时暂停
  const doSleepMode = () => {
    if (sleepTimerRef.current) {
      clearInterval(sleepTimerRef.current); sleepTimerRef.current = null;
      setSleepDim(0); setTtsVolume(1); setAdvMsg('睡前模式已关闭');
      return;
    }
    const started = Date.now();
    const totalMs = 20 * 60000;
    const baseSpeed = settings.ttsSpeed;
    setAdvMsg('睡前模式开启：20 分钟内音量渐弱、语速渐慢、屏幕调暗');
    sleepTimerRef.current = setInterval(() => {
      const fade = sleepFade((Date.now() - started) / totalMs);
      setSleepDim(fade.dim);
      setTtsVolume(fade.volume);
      if ((Date.now() - started) >= totalMs) {
        clearInterval(sleepTimerRef.current); sleepTimerRef.current = null;
        if (playing) onToggle();
        setAdvMsg('睡前模式结束，已暂停朗读');
      }
    }, 5000);
  };

  // 章节摘要片头：AI 生成前情提要并朗读
  const doSummaryHead = async () => {
    if (needAi()) return;
    if (chapter === 0) { Alert.alert('这是第一章', '没有上一章可提要'); return; }
    setAdvBusy('summary');
    try {
      const prev = content.chapters[chapter - 1];
      const text = await askAi(settings, [{ role: 'user', content: summaryHeadPrompt(
        book.title, prev.title, prev.paragraphs.join('\n').slice(0, 6000)) }]);
      setAdvMsg('前情提要：' + text);
      await initAudioMode();
      roleStopRef.current = speakParagraph(text, settings, {
        onDone: () => setAdvMsg('提要播完，点播放继续听本章'),
        onError: e => Alert.alert('朗读提要失败', e.message),
      });
    } catch (e) { Alert.alert('生成提要失败', e.message); }
    finally { setAdvBusy(''); }
  };

  // 角色配音：AI 标注本章角色，多音色顺序朗读
  const doRoleVoicing = async () => {
    if (roleStopRef.current && advBusy === 'role') {
      roleStopRef.current(); roleStopRef.current = null; setAdvBusy('');
      setAdvMsg('角色配音已停止');
      return;
    }
    if (needAi()) return;
    if (!activeConfig) { Alert.alert('需要云端语音', '角色配音需选择云端语音配置（多音色）'); return; }
    setAdvBusy('role');
    try {
      const text = ch.paragraphs.join('\n').slice(0, 5000);
      const raw = await askAi(settings, [{ role: 'user', content: roleAnnotatePrompt(text) }]);
      const segments = parseRoleSegments(raw);
      const voiceMap = assignRoleVoices(segments,
        voicesForPlatform(activeConfig.platform), activeConfig.voice);
      setAdvMsg('角色配音中：' + Object.keys(voiceMap).join('、') + '（再点一次停止）');
      await initAudioMode();
      let idx = 0;
      const playNext = () => {
        if (idx >= segments.length) { setAdvBusy(''); setAdvMsg('本章角色配音播完'); return; }
        const seg = segments[idx++];
        roleStopRef.current = speakWithVoice(seg.text, settings, voiceMap[seg.role], {
          onDone: playNext,
          onError: e => { setAdvBusy(''); Alert.alert('角色配音出错', e.message); },
        });
      };
      playNext();
    } catch (e) { setAdvBusy(''); Alert.alert('角色配音失败', e.message); }
  };

  // 语音陪读：录音 -> 转写 -> AI 结合本章回答 -> 朗读；文字入口兜底
  const askCompanion = async question => {
    if (needAi()) return;
    setAdvBusy('companion');
    try {
      const answer = await askAi(settings, [
        { role: 'system', content: '你是阅读陪读助手，结合章节原文简洁回答。原文：\n' +
          chapterContext(content, chapter, paragraph, 5000) },
        { role: 'user', content: question },
      ]);
      setCompanionAnswer(answer);
      await initAudioMode();
      roleStopRef.current = speakParagraph(answer, settings, {
        onDone: () => {}, onError: () => {},
      });
    } catch (e) { Alert.alert('陪读失败', e.message); }
    finally { setAdvBusy(''); }
  };
  const toggleRecording = async () => {
    try {
      if (recording) {
        setRecording(false);
        await recordingRef.current.stopAndUnloadAsync();
        const uri = recordingRef.current.getURI();
        recordingRef.current = null;
        setAdvMsg('识别中…');
        const text = await transcribeAudio(settings, uri);
        setCompanionText(text);
        await askCompanion(text);
      } else {
        const perm = await Audio.requestPermissionsAsync();
        if (!perm.granted) { Alert.alert('未获得麦克风权限', '请在系统设置中允许，或用下方文字提问'); return; }
        await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
        const { recording: rec } = await Audio.Recording.createAsync(
          Audio.RecordingOptionsPresets.HIGH_QUALITY);
        recordingRef.current = rec;
        setRecording(true);
        setAdvMsg('录音中，再点一次结束并提问');
      }
    } catch (e) { setRecording(false); Alert.alert('语音陪读失败', e.message); }
  };

  useEffect(() => {
    let alive = true;
    if (visible && ch) {
      chapterCacheStatus(ch, settings).then(st => { if (alive) setCacheState(st); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [visible, chapter, settings.ttsSpeed, settings.ttsActiveConfigId]);

  const doCacheChapter = async () => {
    if (caching) { cancelRef.current = true; return; }
    cancelRef.current = false;
    setCaching(true); setCacheProgress(0);
    try {
      const r = await cacheChapterAudio(ch, settings,
        (done, total) => setCacheProgress(total ? done / total : 1), cancelRef);
      setCacheState(await chapterCacheStatus(ch, settings));
      Alert.alert(r.cancelled ? '已取消缓存' : '本章已缓存',
        r.cancelled ? `已缓存 ${r.done}/${r.total} 段` : '断网也可完整播放本章');
    } catch (e) {
      Alert.alert('缓存失败', e.message);
    } finally { setCaching(false); }
  };
  const activeConfig = resolveActiveConfig(settings);
  const voiceName = activeConfig
    ? activeConfig.name + ' · ' +
      (voicesForPlatform(activeConfig.platform).find(v => v.id === activeConfig.voice)?.name || activeConfig.voice)
    : '系统语音（免费）';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} hitSlop={12}>
            <Text style={styles.closeIcon}>⌄</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>听书</Text>
          <View style={{ width: 32 }} />
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={styles.coverWrap}>
            <BookCover book={book} size="large" showProgress={false} />
          </View>
          <Text style={styles.title} numberOfLines={2}>{book.title}</Text>
          <Text style={styles.chapter} numberOfLines={1}>{ch?.title}</Text>

          <TouchableOpacity style={styles.textToggle} onPress={() => setShowText(v => !v)}>
            <Text style={styles.textToggleText}>{showText ? '收起正文 ⌃' : '展开正文 ⌄'}</Text>
          </TouchableOpacity>
          {showText && (
            <View style={styles.nowCard}>
              {!!ch?.paragraphs[paragraph - 1] && !String(ch.paragraphs[paragraph - 1]).startsWith('\u0001IMG:') && (
                <Text style={styles.contextText} numberOfLines={2}>{ch.paragraphs[paragraph - 1]}</Text>
              )}
              <Text style={styles.nowLabel}>{playing ? '正在朗读' : '当前段落'}</Text>
              <Text style={styles.nowText}>
                {String(ch?.paragraphs[paragraph] || '').startsWith('\u0001IMG:')
                  ? '（图片段，已跳过朗读）' : (ch?.paragraphs[paragraph] || '')}
              </Text>
              {!!ch?.paragraphs[paragraph + 1] && !String(ch.paragraphs[paragraph + 1]).startsWith('\u0001IMG:') && (
                <Text style={styles.contextText} numberOfLines={2}>{ch.paragraphs[paragraph + 1]}</Text>
              )}
            </View>
          )}

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: percent + '%' }]} />
          </View>
          <Text style={styles.progressText}>
            第 {chapter + 1}/{content.chapters.length} 章 · 第 {paragraph + 1}/{ch?.paragraphs.length || 0} 段 · 全书 {percent}%
          </Text>

          <View style={styles.controls}>
            <TouchableOpacity onPress={onPrev} hitSlop={10} style={styles.sideBtn}>
              <Text style={styles.sideIcon}>⏮</Text>
              <Text style={styles.sideLabel}>上一段</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.playBtn} onPress={onToggle} activeOpacity={0.85}>
              <Text style={styles.playIcon}>{playing ? '❚❚' : '▶'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onNext} hitSlop={10} style={styles.sideBtn}>
              <Text style={styles.sideIcon}>⏭</Text>
              <Text style={styles.sideLabel}>下一段</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.speedRow}>
            {SPEEDS.map(s => (
              <TouchableOpacity key={s}
                onPress={() => (onSpeedChange ? onSpeedChange(s) : onSettingsChange({ ...settings, ttsSpeed: s }))}
                style={[styles.speedChip, settings.ttsSpeed === s && styles.speedChipOn]}>
                <Text style={[styles.speedText, settings.ttsSpeed === s && styles.speedTextOn]}>{s}x</Text>
              </TouchableOpacity>
            ))}
          </View>

          <TouchableOpacity style={styles.textToggle} onPress={() => setShowMore(v => !v)}>
            <Text style={styles.textToggleText}>{showMore ? '收起更多功能 ⌃' : '更多功能（定时/缓存/导出等）⌄'}</Text>
          </TouchableOpacity>
          {showMore && (<>
          <View style={styles.sleepWrap}>
            <Text style={styles.sleepLabel}>定时关闭</Text>
            <View style={styles.speedRow}>
              {[{ v: 'off', l: '关闭' }, { v: '15', l: '15分钟' }, { v: '30', l: '30分钟' },
                { v: '60', l: '60分钟' }, { v: 'chapter', l: '播完本章' }].map(o => (
                <TouchableOpacity key={o.v}
                  onPress={() => onSettingsChange({ ...settings, sleepTimer: o.v })}
                  style={[styles.speedChip, settings.sleepTimer === o.v && styles.speedChipOn]}>
                  <Text style={[styles.speedText, settings.sleepTimer === o.v && styles.speedTextOn]}>{o.l}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          <TouchableOpacity style={styles.voiceRow} onPress={() => setShowVoicePicker(true)}>
            <Text style={styles.voiceLabel}>音色</Text>
            <Text style={styles.voiceValue}>{voiceName} ›</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.voiceRow} onPress={doCacheChapter}>
            <Text style={styles.voiceLabel}>{caching ? '取消缓存' : '缓存本章（离线听）'}</Text>
            <Text style={styles.voiceValue}>
              {caching ? Math.round(cacheProgress * 100) + '%'
                : cacheState
                  ? (cacheState.system ? '系统语音已离线'
                    : cacheState.cached >= cacheState.total && cacheState.total > 0
                      ? '✓ 已缓存 ' + cacheState.total + ' 段'
                      : '已缓存 ' + cacheState.cached + '/' + cacheState.total + ' 段')
                  : ''}
            </Text>
          </TouchableOpacity>
          {caching && (
            <View style={[styles.progressTrack, { marginTop: 10 }]}>
              <View style={[styles.progressFill, { width: Math.round(cacheProgress * 100) + '%' }]} />
            </View>
          )}
          {!!settings.featAudiobook && (
            <TouchableOpacity style={styles.voiceRow} onPress={() => doExportAudiobook(false)}>
              <Text style={styles.voiceLabel}>导出本章有声书 MP3</Text>
              <Text style={styles.voiceValue}>{advBusy === 'export' ? '导出中…' : '分集分享 ›'}</Text>
            </TouchableOpacity>
          )}
          {!!settings.featAudiobook && (
            <TouchableOpacity style={styles.voiceRow} onPress={() => doExportAudiobook(true)}>
              <Text style={styles.voiceLabel}>整本导出有声书</Text>
              <Text style={styles.voiceValue}>全部章节 ›</Text>
            </TouchableOpacity>
          )}
          {!!settings.featSleep && (
            <TouchableOpacity style={styles.voiceRow} onPress={doSleepMode}>
              <Text style={styles.voiceLabel}>睡前模式</Text>
              <Text style={styles.voiceValue}>{sleepDim > 0 ? '渐弱中，点按关闭' : '20分钟渐弱 ›'}</Text>
            </TouchableOpacity>
          )}
          {!!settings.featSummaryHead && (
            <TouchableOpacity style={styles.voiceRow} onPress={doSummaryHead}>
              <Text style={styles.voiceLabel}>章节摘要片头</Text>
              <Text style={styles.voiceValue}>{advBusy === 'summary' ? '生成中…' : 'AI 前情提要 ›'}</Text>
            </TouchableOpacity>
          )}
          {!!settings.featRoleVoicing && (
            <TouchableOpacity style={styles.voiceRow} onPress={doRoleVoicing}>
              <Text style={styles.voiceLabel}>角色配音朗读本章</Text>
              <Text style={styles.voiceValue}>{advBusy === 'role' ? '播放中，点按停止' : 'AI 标注多音色 ›'}</Text>
            </TouchableOpacity>
          )}
          {!!settings.featVoiceCompanion && (
            <View style={styles.companionBox}>
              <TouchableOpacity style={styles.voiceRow} onPress={toggleRecording}>
                <Text style={styles.voiceLabel}>{recording ? '结束录音并提问' : '语音提问（陪读）'}</Text>
                <Text style={styles.voiceValue}>{recording ? '● 录音中' : '开口问 ›'}</Text>
              </TouchableOpacity>
              <TextInput style={styles.companionInput} placeholder="或打字提问，如：刚才这段什么意思？"
                placeholderTextColor={COLORS.faint} value={companionText}
                onChangeText={setCompanionText} />
              <TouchableOpacity style={styles.companionBtn}
                onPress={() => companionText.trim() && askCompanion(companionText.trim())}>
                <Text style={styles.companionBtnText}>{advBusy === 'companion' ? '思考中…' : '文字提问'}</Text>
              </TouchableOpacity>
              {!!companionAnswer && <Text style={styles.companionAnswer}>{companionAnswer}</Text>}
            </View>
          )}
          </>)}
          {!!advMsg && <Text style={styles.hint}>{advMsg}</Text>}
          <Text style={styles.hint}>
            {activeConfig
              ? '云端神经语音支持后台播放与锁屏控制，点上方音色可原地切换'
              : '系统语音免费离线；锁屏听书请点上方音色切换云端配置'}
          </Text>
        </ScrollView>
        {sleepDim > 0 && (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0,
            bottom: 0, backgroundColor: 'rgba(0,0,0,' + sleepDim.toFixed(2) + ')' }} />
        )}
        <VoicePicker visible={showVoicePicker} settings={settings}
          onSettingsChange={onSettingsChange} onClose={() => setShowVoicePicker(false)} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingTop: 56, paddingHorizontal: 22, paddingBottom: 6 },
  closeIcon: { fontSize: 30, lineHeight: 42, color: COLORS.sub, width: 32 },
  headerTitle: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: COLORS.ink },
  body: { alignItems: 'center', paddingHorizontal: 28, paddingBottom: 50 },
  coverWrap: { marginTop: 10, marginBottom: 20 },
  title: { fontSize: 21, fontWeight: '700', color: COLORS.ink, textAlign: 'center', lineHeight: 29 },
  chapter: { fontSize: 14, lineHeight: 20, color: COLORS.sub, marginTop: 8 },
  textToggle: { marginTop: 18, paddingHorizontal: 16, paddingVertical: 7,
                borderRadius: 15, backgroundColor: '#EFE9DA' },
  textToggleText: { fontSize: 13, color: COLORS.sub, fontWeight: '600' },
  contextText: { fontSize: 13, lineHeight: 20, color: COLORS.faint, marginVertical: 6 },
  nowCard: { alignSelf: 'stretch', backgroundColor: '#FFFDF7', borderRadius: 16,
             borderWidth: 0.5, borderColor: COLORS.line, padding: 18, marginTop: 26 },
  nowLabel: { fontSize: 12, lineHeight: 17, color: COLORS.accent, fontWeight: '700', marginBottom: 8 },
  nowText: { fontSize: 16, lineHeight: 27, color: COLORS.ink },
  progressTrack: { alignSelf: 'stretch', height: 4, borderRadius: 2,
                   backgroundColor: COLORS.line, marginTop: 28, overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: COLORS.accent },
  progressText: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
              gap: 44, marginTop: 30 },
  sideBtn: { alignItems: 'center' },
  sideIcon: { fontSize: 26, lineHeight: 36, color: COLORS.accent },
  sideLabel: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 5 },
  playBtn: { width: 78, height: 78, borderRadius: 39, backgroundColor: COLORS.accent,
             alignItems: 'center', justifyContent: 'center',
             shadowColor: '#1A3C34', shadowOpacity: 0.3, shadowRadius: 14,
             shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  playIcon: { color: '#fff', fontSize: 26, lineHeight: 36, fontWeight: '700' },
  speedRow: { flexDirection: 'row', gap: 9, marginTop: 32 },
  speedChip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 15,
               backgroundColor: '#EFE9DA' },
  speedChipOn: { backgroundColor: COLORS.accent },
  speedText: { fontSize: 13, lineHeight: 18, color: COLORS.sub },
  speedTextOn: { color: '#fff', fontWeight: '700' },
  voiceRow: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between',
              backgroundColor: '#FFFDF7', borderRadius: 14, borderWidth: 0.5,
              borderColor: COLORS.line, padding: 16, marginTop: 26 },
  voiceLabel: { fontSize: 15, lineHeight: 21, color: COLORS.ink },
  voiceValue: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
  hint: { fontSize: 12, lineHeight: 17, color: COLORS.faint, marginTop: 16, textAlign: 'center' },
  companionBox: { alignSelf: 'stretch', gap: 10 },
  companionInput: { borderWidth: 0.5, borderColor: COLORS.line, borderRadius: 12,
                    padding: 12, fontSize: 15, color: COLORS.ink, backgroundColor: '#FFFDF7' },
  companionBtn: { backgroundColor: COLORS.accent, borderRadius: 12, paddingVertical: 11,
                  alignItems: 'center' },
  companionBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  companionAnswer: { fontSize: 14, lineHeight: 22, color: COLORS.ink },
  sleepWrap: { alignSelf: 'stretch', alignItems: 'center', marginTop: 26 },
  sleepLabel: { fontSize: 14, lineHeight: 20, color: COLORS.sub, marginBottom: 4 },
});
