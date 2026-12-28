import React, { useEffect, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Alert, Share,
} from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import { testVoiceConfig, ttsCacheStats, clearTtsCache } from '../core/tts';
import {
  PLATFORMS, voicesForPlatform, migrateTtsSettings, resolveActiveConfig,
  setActiveConfig, upsertConfig, removeConfig, setActiveVoice, setActiveStyle, defaultVoiceFor,
  SILICONFLOW_BASE_URL, SILICONFLOW_MODELS,
} from '../core/ttsConfig';
import { exportBackup, importBackup, cacheSize, clearCache } from '../core/store';
import { STYLE_OPTIONS } from '../core/ssml';
import { COLORS, THEMES, FONT_OPTIONS } from '../theme';
import Constants from 'expo-constants';
import { scheduleDailyReminder, cancelDailyReminder } from '../core/reminder';
import { featureOn } from '../core/remoteConfig';

function Card({ title, children }) {
  return (
    <View style={styles.cardWrap}>
      <Text style={styles.section}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Row({ label, children, last }) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.rowRight}>{children}</View>
    </View>
  );
}

function Chips({ options, value, onChange }) {
  return (
    <View style={styles.chips}>
      {options.map(o => (
        <TouchableOpacity key={String(o.value)} onPress={() => onChange(o.value)}
          style={[styles.chip, value === o.value && styles.chipOn]}>
          <Text style={[styles.chipText, value === o.value && styles.chipTextOn]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

function Toggle({ value, onChange }) {
  return (
    <TouchableOpacity onPress={() => onChange(!value)}
      style={[styles.toggle, value && styles.toggleOn]}>
      <View style={[styles.toggleDot, value && styles.toggleDotOn]} />
    </TouchableOpacity>
  );
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export default function SettingsScreen({ settings, onChange, onBack, onDataRestored, onOpenSources, remoteConfig }) {
  const migrated = migrateTtsSettings(settings);
  const activeConfig = resolveActiveConfig(migrated);
  const [cacheBytes, setCacheBytes] = useState(null);
  const [ttsCache, setTtsCache] = useState(null);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState('reading'); // 二级菜单：reading/voice/ai/sources/reminder/experimental/data
  const [feedback, setFeedback] = useState('');
  const feedbackTimer = React.useRef(null);
  const flash = msg => {
    setFeedback(msg);
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(''), 2600);
  };
  // 开关/选择类：即时落盘生效 + 明确反馈
  const set = patch => { onChange({ ...migrated, ...patch }); flash('已保存并生效'); };
  const applySettings = (next, msg) => { onChange(next); flash(msg || '已保存并生效'); };

  // AI 服务配置：文本输入先存草稿，点保存才落盘
  const [aiDraft, setAiDraft] = useState({
    aiBaseUrl: settings.aiBaseUrl || '', aiApiKey: settings.aiApiKey || '',
    aiModel: settings.aiModel || '',
  });
  const aiDirty = aiDraft.aiBaseUrl !== (settings.aiBaseUrl || '') ||
    aiDraft.aiApiKey !== (settings.aiApiKey || '') ||
    aiDraft.aiModel !== (settings.aiModel || '');
  const saveAi = () => {
    const clean = { aiBaseUrl: aiDraft.aiBaseUrl.trim(),
      aiApiKey: aiDraft.aiApiKey.trim(), aiModel: aiDraft.aiModel.trim() };
    setAiDraft(clean);
    onChange({ ...migrated, ...clean });
    flash('AI 服务配置已保存');
  };

  // 语音配置表单草稿（添加/编辑），点保存才落盘
  const blankVoiceForm = platform => ({ id: '',
    name: platform === 'siliconflow' ? '硅基流动' : '',
    platform: platform || 'azure',
    url: platform === 'siliconflow' ? SILICONFLOW_BASE_URL : '',
    token: '',
    model: platform === 'openai' ? 'tts-1'
      : platform === 'siliconflow' ? SILICONFLOW_MODELS[0].id : '',
    voice: defaultVoiceFor(platform || 'azure') });
  const [voiceForm, setVoiceForm] = useState(null); // null=未打开表单
  const [voiceFormBase, setVoiceFormBase] = useState(null);
  const [testingId, setTestingId] = useState(null);
  const voiceDirty = !!voiceForm && JSON.stringify(voiceForm) !== JSON.stringify(voiceFormBase);
  const openVoiceForm = cfg => {
    const form = cfg ? { ...cfg } : blankVoiceForm('azure');
    setVoiceForm(form); setVoiceFormBase(form);
  };
  const saveVoiceForm = () => {
    if (!voiceForm.name.trim()) { Alert.alert('请填名称', '给这个语音配置起个名字'); return; }
    if (!/^https?:\/\//i.test(voiceForm.url.trim())) {
      Alert.alert('地址不正确', '请输入以 http:// 或 https:// 开头的代理/API 地址'); return;
    }
    const isNew = !voiceForm.id;
    const { settings: next } = upsertConfig(migrated, voiceForm, isNew);
    applySettings(next, isNew ? '语音配置已保存并设为当前使用' : '语音配置已保存并生效');
    setVoiceForm(null); setVoiceFormBase(null);
  };
  const testConfig = async cfg => {
    setTestingId(cfg.id || 'draft');
    try {
      await testVoiceConfig(cfg, migrated.ttsSpeed);
      flash('测试成功，正在播放试听');
    } catch (e) {
      Alert.alert('语音测试失败', e.message);
    } finally { setTestingId(null); }
  };

  const handleBack = () => {
    if (aiDirty || voiceDirty) {
      Alert.alert('有未保存的修改', '离开将放弃未保存的输入，确定离开吗？', [
        { text: '继续编辑', style: 'cancel' },
        { text: '放弃离开', style: 'destructive', onPress: onBack },
      ]);
    } else onBack && onBack();
  };

  useEffect(() => { cacheSize().then(setCacheBytes); ttsCacheStats().then(setTtsCache); }, []);

  const doExport = async () => {
    setBusy(true);
    try {
      const json = await exportBackup();
      const uri = FileSystem.cacheDirectory + 'zhiyue-backup-' +
        new Date().toISOString().slice(0, 10) + '.json';
      await FileSystem.writeAsStringAsync(uri, json);
      await Share.share({ title: '知阅 AI 备份', url: uri, message: '知阅 AI 数据备份文件' });
    } catch (e) {
      Alert.alert('导出失败', e.message);
    } finally { setBusy(false); }
  };

  const doImport = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: ['*/*'], copyToCacheDirectory: true });
    if (res.canceled) return;
    Alert.alert('恢复备份？', '将用备份覆盖当前书架、进度、笔记与设置，此操作不可撤销。', [
      { text: '覆盖恢复', style: 'destructive', onPress: async () => {
          setBusy(true);
          try {
            const text = await FileSystem.readAsStringAsync(res.assets[0].uri);
            const count = await importBackup(text);
            Alert.alert('恢复成功', '已恢复 ' + count + ' 本书及相关数据');
            onDataRestored && onDataRestored();
          } catch (e) {
            Alert.alert('恢复失败', e.message);
          } finally { setBusy(false); }
        } },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const doClearCache = async () => {
    await clearCache();
    setCacheBytes(await cacheSize());
    Alert.alert('已清理', '下载与语音缓存已清除，书籍与进度不受影响');
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingBottom: 120 }}>
      <View style={styles.header}>
        {onBack ? (
          <TouchableOpacity onPress={handleBack} hitSlop={10}>
            <Text style={styles.back}>‹ 我的</Text>
          </TouchableOpacity>
        ) : <View style={{ width: 52 }} />}
        <Text style={styles.title}>设置</Text>
        <View style={{ width: 52 }} />
      </View>
      {!!feedback && (
        <View style={styles.feedback}><Text style={styles.feedbackText}>✓ {feedback}</Text></View>
      )}


      <View style={styles.sectionMenu}>
        {[['reading','阅读偏好'],['voice','朗读与音色'],['ai','AI 服务'],['sources','书源管理'],['reminder','提醒与通知'],['experimental','实验性功能'],['data','数据与备份']].map(([k,label]) => (
          <TouchableOpacity key={k} onPress={() => setSection(k)}
            style={[styles.sectionChip, section === k && styles.sectionChipOn]}>
            <Text style={[styles.sectionChipText, section === k && styles.sectionChipTextOn]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {section === 'reading' && (<>
      <Card title="阅读偏好">
        <Row label="字号">
          <Chips value={settings.fontSize} onChange={v => set({ fontSize: v })}
            options={[16, 18, 19, 21, 24].map(n => ({ value: n, label: String(n) }))} />
        </Row>
        <Row label="字体">
          <Chips value={settings.fontFamily} onChange={v => set({ fontFamily: v })}
            options={FONT_OPTIONS.map(o => ({ value: o.key, label: o.label }))} />
        </Row>
        <Row label="行距">
          <Chips value={settings.lineHeight} onChange={v => set({ lineHeight: v })}
            options={[{ value: 1.6, label: '紧凑' }, { value: 1.75, label: '标准' }, { value: 1.9, label: '宽松' }]} />
        </Row>
        <Row label="主题" last>
          <View style={styles.chips}>
            {Object.values(THEMES).map(t => (
              <TouchableOpacity key={t.key} onPress={() => set({ theme: t.key })}
                style={[styles.swatch, { backgroundColor: t.bg },
                  settings.theme === t.key && styles.swatchOn]}>
                <Text style={{ color: t.text, fontSize: 13, lineHeight: 18 }}>{t.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Row>
      </Card>
      <Card title="选区与阅读功能">
        <Row label="划词词典"><Toggle value={!!settings.featDict} onChange={v => set({ featDict: v })} /></Row>
        <Row label="生词本"><Toggle value={!!settings.featVocab} onChange={v => set({ featVocab: v })} /></Row>
        <Row label="对照翻译"><Toggle value={!!settings.featTranslation} onChange={v => set({ featTranslation: v })} /></Row>
        <Row label="金句卡片"><Toggle value={!!settings.featQuoteCard} onChange={v => set({ featQuoteCard: v })} /></Row>
        <Row label="横屏双页"><Toggle value={!!settings.featDualPage} onChange={v => set({ featDualPage: v })} /></Row>
        <Row label="护眼提醒">
          <Chips value={!settings.featEyeCare ? 0 : (settings.eyeCareMin || 30)}
            onChange={v => set({ featEyeCare: v !== 0, eyeCareMin: v || settings.eyeCareMin || 30 })}
            options={[{ value: 0, label: '关闭' }, { value: 20, label: '20分' },
              { value: 30, label: '30分' }, { value: 45, label: '45分' }]} />
        </Row>
        <Row label="AI 思维导图" last><Toggle value={!!settings.featMindmap} onChange={v => set({ featMindmap: v })} /></Row>
      </Card>
      <Text style={styles.hint}>划词词典、对照翻译、金句卡片在阅读页选中文字后直接可用；横屏双页与护眼提醒也可在阅读页 Aa 面板调整。</Text>

      </>)}
      {section === 'voice' && (<>
      <Card title="朗读与音色（多平台语音）">
        <Row label="语速">
          <Chips value={migrated.ttsSpeed} onChange={v => set({ ttsSpeed: v })}
            options={[0.8, 1.0, 1.25, 1.5, 2.0, 2.5].map(n => ({ value: n, label: n + 'x' }))} />
        </Row>
        <Row label="定时关闭">
          <Chips value={migrated.sleepTimer} onChange={v => set({ sleepTimer: v })}
            options={[{ value: 'off', label: '关闭' }, { value: '15', label: '15分' },
              { value: '30', label: '30分' }, { value: '60', label: '60分' },
              { value: 'chapter', label: '本章完' }]} />
        </Row>
        <Row label="跳过章节标题">
          <Chips value={migrated.ttsSkipTitle !== false ? 'skip' : 'read'}
            onChange={v => set({ ttsSkipTitle: v === 'skip' })}
            options={[{ value: 'skip', label: '跳过' }, { value: 'read', label: '朗读标题' }]} />
        </Row>
        <Row label="同步阅读进度">
          <Chips value={migrated.syncReadListenProgress ? 'on' : 'off'}
            onChange={v => set({ syncReadListenProgress: v === 'on' })}
            options={[{ value: 'off', label: '独立保存' }, { value: 'on', label: '互相跟随' }]} />
        </Row>
        <Row label="迷你播放器常驻显示">
          <Chips value={migrated.miniPlayerAlwaysShow ? 'on' : 'off'}
            onChange={v => set({ miniPlayerAlwaysShow: v === 'on' })}
            options={[{ value: 'off', label: '点×真关闭' }, { value: 'on', label: '常驻显示' }]} />
        </Row>
        <Row label="段落间停顿">
          <Chips value={migrated.ttsParaPauseMs || 0} onChange={v => set({ ttsParaPauseMs: v })}
            options={[{ value: 0, label: '无' }, { value: 300, label: '0.3秒' },
              { value: 600, label: '0.6秒' }, { value: 1000, label: '1秒' }]} />
        </Row>
        <Row label="对话自动切换音色">
          <Toggle value={!!migrated.ttsDialogueVoice}
            onChange={v => set({ ttsDialogueVoice: v })} />
        </Row>
        <Row label="语速自适应">
          <Toggle value={!!migrated.ttsAdaptiveSpeed}
            onChange={v => set({ ttsAdaptiveSpeed: v })} />
        </Row>
        <Row label="整本导出有声书"><Toggle value={!!settings.featAudiobook} onChange={v => set({ featAudiobook: v })} /></Row>
        <Row label="睡前模式"><Toggle value={!!settings.featSleep} onChange={v => set({ featSleep: v })} /></Row>
        <Row label="章节摘要片头"><Toggle value={!!settings.featSummaryHead} onChange={v => set({ featSummaryHead: v })} /></Row>
        <Row label="角色配音"><Toggle value={!!settings.featRoleVoicing} onChange={v => set({ featRoleVoicing: v })} /></Row>
        <Row label="语音陪读" last><Toggle value={!!settings.featVoiceCompanion} onChange={v => set({ featVoiceCompanion: v })} /></Row>
        <View style={styles.configList}>
          <TouchableOpacity style={[styles.configItem, !activeConfig && styles.configItemOn]}
            onPress={() => applySettings(setActiveConfig(migrated, 'system'), '已切换为系统语音')}>
            <View style={{ flex: 1 }}>
              <Text style={styles.configName}>系统语音（免费）</Text>
              <Text style={styles.configSub}>离线可用，后台受 iOS 限制</Text>
            </View>
            {!activeConfig && <Text style={styles.inUse}>✓ 使用中</Text>}
          </TouchableOpacity>
          {(migrated.ttsConfigs || []).map(cfg => (
            <View key={cfg.id} style={[styles.configItem, activeConfig?.id === cfg.id && styles.configItemOn]}>
              <TouchableOpacity style={{ flex: 1 }}
                onPress={() => applySettings(setActiveConfig(migrated, cfg.id), '已切换为「' + cfg.name + '」')}>
                <Text style={styles.configName}>{cfg.name}</Text>
                <Text style={styles.configSub} numberOfLines={1}>
                  {PLATFORMS.find(pl => pl.key === cfg.platform)?.label} · {cfg.url}
                </Text>
                <Text style={styles.configSub}>
                  音色：{voicesForPlatform(cfg.platform).find(v => v.id === cfg.voice)?.name || cfg.voice}
                </Text>
              </TouchableOpacity>
              {activeConfig?.id === cfg.id && <Text style={styles.inUse}>✓ 使用中</Text>}
              <View style={styles.configActions}>
                <TouchableOpacity disabled={testingId === cfg.id} onPress={() => testConfig(cfg)}>
                  <Text style={styles.actionBtn}>{testingId === cfg.id ? '测试中…' : '测试'}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => openVoiceForm(cfg)}>
                  <Text style={styles.actionBtn}>编辑</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => Alert.alert('删除语音配置', '确定删除「' + cfg.name + '」？', [
                  { text: '删除', style: 'destructive',
                    onPress: () => applySettings(removeConfig(migrated, cfg.id), '语音配置已删除') },
                  { text: '取消', style: 'cancel' },
                ])}>
                  <Text style={[styles.actionBtn, { color: COLORS.danger }]}>删除</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
          {!!activeConfig && (
            <>
              <Text style={[styles.inputLabel, { marginTop: 6 }]}>当前音色（点选立即切换）</Text>
              <View style={[styles.chips, { justifyContent: 'flex-start' }]}>
                {voicesForPlatform(activeConfig.platform).map(v => (
                  <TouchableOpacity key={v.id}
                    onPress={() => applySettings(setActiveVoice(migrated, v.id), '音色已切换为「' + v.name + '」')}
                    style={[styles.chip, activeConfig.voice === v.id && styles.chipOn]}>
                    <Text style={[styles.chipText, activeConfig.voice === v.id && styles.chipTextOn]}>{v.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {(activeConfig.platform === 'azure' || activeConfig.platform === 'custom') && (<>
              <Text style={[styles.inputLabel, { marginTop: 12 }]}>朗读风格（Azure 神经语音）</Text>
              <View style={[styles.chips, { justifyContent: 'flex-start' }]}>
                {STYLE_OPTIONS.map(o => (
                  <TouchableOpacity key={o.key || 'default'}
                    onPress={() => applySettings(setActiveStyle(migrated, o.key), '朗读风格已切换为「' + o.label + '」')}
                    style={[styles.chip, (activeConfig.style || '') === o.key && styles.chipOn]}>
                    <Text style={[styles.chipText, (activeConfig.style || '') === o.key && styles.chipTextOn]}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              </>)}
            </>
          )}
          {!voiceForm && ((remoteConfig && remoteConfig.modelPresets && remoteConfig.modelPresets.tts) || []).length > 0 && (
            <>
              <Text style={[styles.inputLabel, { marginTop: 10 }]}>后台下发语音预设（点选新建，Key 自己填）</Text>
              <View style={[styles.chips, { justifyContent: 'flex-start' }]}>
                {remoteConfig.modelPresets.tts.map(p => (
                  <TouchableOpacity key={p.name + p.baseUrl} style={styles.chip}
                    onPress={() => {
                      openVoiceForm(null);
                      setVoiceForm(f => ({ ...(f || blankVoiceForm('openai')),
                        platform: 'openai', name: p.name, url: p.baseUrl,
                        model: p.models[0] || 'tts-1' }));
                    }}>
                    <Text style={styles.chipText}>{p.name || p.baseUrl}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}
          {!voiceForm && (
            <TouchableOpacity style={styles.addConfigBtn} onPress={() => openVoiceForm(null)}>
              <Text style={styles.addConfigText}>＋ 添加语音配置</Text>
            </TouchableOpacity>
          )}
          {!!voiceForm && (
            <View style={styles.voiceForm}>
              <Text style={styles.formTitle}>
                {voiceForm.id ? '编辑语音配置' : '添加语音配置'}{voiceDirty ? ' · 未保存' : ''}
              </Text>
              <View style={[styles.chips, { justifyContent: 'flex-start', marginBottom: 12 }]}>
                {PLATFORMS.map(pl => (
                  <TouchableOpacity key={pl.key}
                    onPress={() => setVoiceForm(f => ({ ...f, platform: pl.key,
                      voice: defaultVoiceFor(pl.key),
                      name: f.name || (pl.key === 'siliconflow' ? '硅基流动' : f.name),
                      url: pl.key === 'siliconflow' && !f.url ? SILICONFLOW_BASE_URL : f.url,
                      model: pl.key === 'openai' ? 'tts-1'
                        : pl.key === 'siliconflow' ? SILICONFLOW_MODELS[0].id : f.model }))}
                    style={[styles.chip, voiceForm.platform === pl.key && styles.chipOn]}>
                    <Text style={[styles.chipText, voiceForm.platform === pl.key && styles.chipTextOn]}>{pl.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={styles.formHint}>{PLATFORMS.find(pl => pl.key === voiceForm.platform)?.desc}</Text>
              <Text style={styles.inputLabel}>名称</Text>
              <TextInput style={styles.input} placeholder="如：我的 Azure 代理"
                placeholderTextColor={COLORS.faint} value={voiceForm.name}
                onChangeText={v => setVoiceForm(f => ({ ...f, name: v }))} />
              <Text style={[styles.inputLabel, { marginTop: 14 }]}>
                {voiceForm.platform === 'siliconflow' ? 'API 地址（已预填，一般不用改）'
                  : voiceForm.platform === 'openai' ? 'API 地址（如 https://api.openai.com/v1）' : '代理地址'}
              </Text>
              <TextInput style={styles.input} autoCapitalize="none"
                placeholder={voiceForm.platform === 'siliconflow' ? SILICONFLOW_BASE_URL
                  : voiceForm.platform === 'openai' ? 'https://api.openai.com/v1' : 'https://your-tts-proxy.example.com'}
                placeholderTextColor={COLORS.faint} value={voiceForm.url}
                onChangeText={v => setVoiceForm(f => ({ ...f, url: v }))} />
              <Text style={[styles.inputLabel, { marginTop: 14 }]}>
                {voiceForm.platform === 'siliconflow' ? '硅基流动 API Key（必填，仅保存在本机）'
                  : voiceForm.platform === 'openai' ? 'API Key（仅保存在本机）' : '代理令牌（可选，X-Proxy-Token）'}
              </Text>
              <TextInput style={styles.input} autoCapitalize="none" secureTextEntry
                placeholder={voiceForm.platform === 'azure' || voiceForm.platform === 'custom' ? '可选' : 'sk-…'}
                placeholderTextColor={COLORS.faint} value={voiceForm.token}
                onChangeText={v => setVoiceForm(f => ({ ...f, token: v }))} />
              {voiceForm.platform === 'openai' && (
                <>
                  <Text style={[styles.inputLabel, { marginTop: 14 }]}>模型名</Text>
                  <TextInput style={styles.input} autoCapitalize="none" placeholder="tts-1"
                    placeholderTextColor={COLORS.faint} value={voiceForm.model}
                    onChangeText={v => setVoiceForm(f => ({ ...f, model: v }))} />
                </>
              )}
              {voiceForm.platform === 'siliconflow' && (
                <>
                  <Text style={[styles.inputLabel, { marginTop: 14 }]}>语音模型</Text>
                  <View style={[styles.chips, { justifyContent: 'flex-start' }]}>
                    {SILICONFLOW_MODELS.map(m => (
                      <TouchableOpacity key={m.id}
                        onPress={() => setVoiceForm(f => ({ ...f, model: m.id }))}
                        style={[styles.chip, voiceForm.model === m.id && styles.chipOn]}>
                        <Text style={[styles.chipText, voiceForm.model === m.id && styles.chipTextOn]}>{m.name}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <Text style={styles.formHint}>
                    费用：硅基流动语音按合成字符计费，从你的账户余额扣除，价格以硅基流动官网为准；Key 只保存在本机，不进云同步。
                  </Text>
                </>
              )}
              <Text style={[styles.inputLabel, { marginTop: 14 }]}>默认音色</Text>
              <View style={[styles.chips, { justifyContent: 'flex-start' }]}>
                {voicesForPlatform(voiceForm.platform).map(v => (
                  <TouchableOpacity key={v.id}
                    onPress={() => setVoiceForm(f => ({ ...f, voice: v.id }))}
                    style={[styles.chip, voiceForm.voice === v.id && styles.chipOn]}>
                    <Text style={[styles.chipText, voiceForm.voice === v.id && styles.chipTextOn]}>{v.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.formActions}>
                <TouchableOpacity style={[styles.saveBtn, voiceDirty && styles.saveBtnDirty]}
                  onPress={saveVoiceForm}>
                  <Text style={styles.saveBtnText}>{voiceDirty ? '保存（未保存）' : '保存'}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.testBtn} disabled={testingId === 'draft'}
                  onPress={() => {
                    if (!/^https?:\/\//i.test(voiceForm.url.trim())) {
                      Alert.alert('地址不正确', '请先填写以 http:// 或 https:// 开头的地址'); return;
                    }
                    testConfig(voiceForm);
                  }}>
                  <Text style={styles.testBtnText}>{testingId === 'draft' ? '测试中…' : '测试'}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.testBtn}
                  onPress={() => { setVoiceForm(null); setVoiceFormBase(null); }}>
                  <Text style={styles.testBtnText}>取消</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </Card>
      <Text style={styles.hint}>
        {activeConfig
          ? '说明：使用云端朗读时，当前朗读的文本会发送给你配置的语音服务商合成音频；书籍文件本身只保存在本地。讯飞/阿里/腾讯等需签名鉴权的平台请经「自定义代理」接入，密钥放代理服务端。'
          : '系统语音免费离线可用；iOS 后台播放受系统限制，锁屏听书请添加并切换云端语音配置。'}
      </Text>

      </>)}
      {section === 'ai' && (<>
      <Card title="AI 服务（助手）">
        <View style={styles.inputWrap}>
          {((remoteConfig && remoteConfig.modelPresets && remoteConfig.modelPresets.ai) || []).length > 0 && (
            <>
              <Text style={styles.inputLabel}>后台下发预设（点选填入，Key 自己填）</Text>
              <View style={[styles.chips, { justifyContent: 'flex-start', marginBottom: 6 }]}>
                {remoteConfig.modelPresets.ai.map(p => (
                  <TouchableOpacity key={p.name + p.baseUrl}
                    onPress={() => setAiDraft(d => ({ ...d, aiBaseUrl: p.baseUrl,
                      aiModel: p.models[0] || d.aiModel }))}
                    style={[styles.chip, aiDraft.aiBaseUrl === p.baseUrl && styles.chipOn]}>
                    <Text style={[styles.chipText, aiDraft.aiBaseUrl === p.baseUrl && styles.chipTextOn]}>
                      {p.name || p.baseUrl}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {(() => {
                const p = remoteConfig.modelPresets.ai.find(x => x.baseUrl === aiDraft.aiBaseUrl);
                if (!p || !p.models.length) return null;
                return (
                  <View style={[styles.chips, { justifyContent: 'flex-start', marginBottom: 10 }]}>
                    {p.models.map(m => (
                      <TouchableOpacity key={m}
                        onPress={() => setAiDraft(d => ({ ...d, aiModel: m }))}
                        style={[styles.chip, aiDraft.aiModel === m && styles.chipOn]}>
                        <Text style={[styles.chipText, aiDraft.aiModel === m && styles.chipTextOn]}>{m}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                );
              })()}
            </>
          )}
          <Text style={styles.inputLabel}>API 地址（OpenAI 兼容，如 https://api.deepseek.com/v1）</Text>
          <TextInput style={styles.input} placeholder="https://api.example.com/v1"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={aiDraft.aiBaseUrl}
            onChangeText={v => setAiDraft(d => ({ ...d, aiBaseUrl: v }))} />
          <Text style={[styles.inputLabel, { marginTop: 16 }]}>API Key（仅保存在本机）</Text>
          <TextInput style={styles.input} placeholder="sk-…"
            placeholderTextColor={COLORS.faint} autoCapitalize="none" secureTextEntry
            value={aiDraft.aiApiKey}
            onChangeText={v => setAiDraft(d => ({ ...d, aiApiKey: v }))} />
          <Text style={[styles.inputLabel, { marginTop: 16 }]}>模型名（如 deepseek-chat / gpt-4o-mini）</Text>
          <TextInput style={styles.input} placeholder="模型名"
            placeholderTextColor={COLORS.faint} autoCapitalize="none"
            value={aiDraft.aiModel}
            onChangeText={v => setAiDraft(d => ({ ...d, aiModel: v }))} />
          <View style={styles.formActions}>
            <TouchableOpacity style={[styles.saveBtn, aiDirty && styles.saveBtnDirty]} onPress={saveAi}>
              <Text style={styles.saveBtnText}>{aiDirty ? '保存（未保存）' : '保存'}</Text>
            </TouchableOpacity>
            {aiDirty && <Text style={styles.unsavedMark}>有未保存修改</Text>}
          </View>
        </View>
      </Card>
      <Text style={styles.hint}>
        AI 助手会把当前章节原文节选与你的问题发送给你配置的 AI 服务商。未配置时不会生成任何回答。
      </Text>

      </>)}
      {section === 'sources' && (<>
      <Card title="书源管理">
        <TouchableOpacity onPress={onOpenSources} style={{ paddingVertical: 6 }}>
          <Text style={{ fontSize: 16, lineHeight: 22, color: COLORS.accent, fontWeight: '600' }}>
            打开书源中心（检测 / 添加 / 排序 / 导入导出）›
          </Text>
        </TouchableOpacity>
      </Card>
      <Text style={styles.hint}>
        本 App 不内置书源：发现页只使用你在书源中心自己添加的来源
        （OPDS / REST API / 网页导入），增删改无需重新编译。
      </Text>

      </>)}
      {section === 'reminder' && (<>
      <Card title="提醒与通知">
        <Row label="每日阅读提醒">
          <Toggle value={!!settings.featDailyReminder} onChange={async on => {
            try {
              if (on) {
                await scheduleDailyReminder(settings.reminderHour ?? 21, settings.reminderMinute ?? 0);
                set({ featDailyReminder: true });
              } else {
                await cancelDailyReminder();
                set({ featDailyReminder: false });
              }
            } catch (e) { Alert.alert('提醒设置失败', e.message); }
          }} />
        </Row>
        <Row label="提醒时间" last>
          <Chips value={settings.reminderHour ?? 21}
            onChange={async h => {
              set({ reminderHour: h, reminderMinute: 0 });
              if (settings.featDailyReminder) {
                try { await scheduleDailyReminder(h, 0); } catch (e) {}
              }
            }}
            options={[7, 12, 20, 21, 22].map(h => ({ value: h, label: h + ':00' }))} />
        </Row>
      </Card>
      <Text style={styles.hint}>本地通知，每天在所选时间提醒阅读；护眼提醒在「阅读偏好」里设置。</Text>
      </>)}
      {section === 'experimental' && (<>
      <Card title="实验性功能（纯开关）">
        <Row label="阅读小测"><Toggle value={!!settings.featQuiz} onChange={v => set({ featQuiz: v })} /></Row>
        <Row label="书源自动搜集"><Toggle value={!!settings.featSourceAuto} onChange={v => set({ featSourceAuto: v })} /></Row>
        {featureOn(remoteConfig, 'brainChat') && <Row label="脑洞版 · 人物聊天"><Toggle value={!!settings.featBrainChat} onChange={v => set({ featBrainChat: v })} /></Row>}
        {featureOn(remoteConfig, 'brainScene') && <Row label="脑洞版 · 场景氛围"><Toggle value={!!settings.featBrainScene} onChange={v => set({ featBrainScene: v })} /></Row>}
        {featureOn(remoteConfig, 'brainGraph') && <Row label="脑洞版 · 关系图谱"><Toggle value={!!settings.featBrainGraph} onChange={v => set({ featBrainGraph: v })} /></Row>}
        {featureOn(remoteConfig, 'brainRewrite') && <Row label="脑洞版 · 结局改写"><Toggle value={!!settings.featBrainRewrite} onChange={v => set({ featBrainRewrite: v })} /></Row>}
        {featureOn(remoteConfig, 'brainDebate') && <Row label="脑洞版 · 辩论模式"><Toggle value={!!settings.featBrainDebate} onChange={v => set({ featBrainDebate: v })} /></Row>}
        {featureOn(remoteConfig, 'brainReport') && <Row label="脑洞版 · 年度报告" last><Toggle value={!!settings.featBrainReport} onChange={v => set({ featBrainReport: v })} /></Row>}
      </Card>
      <Text style={styles.hint}>这里只留开关：阅读小测在阅读页 AI 助手里用，脑洞版从 AI 助手快捷区进入，书源自动搜集在书源管理里用。后台关掉的模块不在此显示。</Text>
      </>)}
      {section === 'data' && (<>
      <Card title="数据与备份">
        <Row label="备份导出（含书籍正文）">
          <TouchableOpacity onPress={doExport} disabled={busy}>
            <Text style={styles.actionBtn}>{busy ? '处理中…' : '导出'}</Text>
          </TouchableOpacity>
        </Row>
        <Row label="从备份恢复">
          <TouchableOpacity onPress={doImport} disabled={busy}>
            <Text style={styles.actionBtn}>选择文件</Text>
          </TouchableOpacity>
        </Row>
        <Row label={'语音离线缓存 ' + (ttsCache === null ? '计算中…'
            : formatBytes(ttsCache.bytes) + '（' + ttsCache.files + ' 段）')}>
          <TouchableOpacity onPress={async () => {
            await clearTtsCache();
            setTtsCache(await ttsCacheStats());
            setCacheBytes(await cacheSize());
            Alert.alert('已清理', '语音离线缓存已清除');
          }}>
            <Text style={styles.actionBtn}>清理语音缓存</Text>
          </TouchableOpacity>
        </Row>
        <Row label={'缓存占用 ' + (cacheBytes === null ? '计算中…' : formatBytes(cacheBytes))} last>
          <TouchableOpacity onPress={doClearCache}>
            <Text style={styles.actionBtn}>清理缓存</Text>
          </TouchableOpacity>
        </Row>
      </Card>

      <Card title="隐私">
        <View style={styles.inputWrap}>
          <Text style={styles.privacyText}>
            书籍、进度、笔记、阅读记录默认只保存在本机，不注册账号、不上传。
            仅当你主动使用云端朗读或 AI 助手时，当前文本会发送给你自己配置的服务商；
            找书搜索会把关键词发送给你自己添加的书源。
            API Key 只存本地，不硬编码在 App 中。
          </Text>
        </View>
      </Card>

      <Card title="关于">
        <Row label="知阅 AI" last>
          <Text style={styles.version}>v{Constants.expoConfig?.version || ''}</Text>
        </Row>
      </Card>
      <Text style={styles.hint}>个人本地 AI 阅读器：书架、发现、沉浸阅读、AI 朗读与助手。</Text>
      </>)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper, paddingTop: 50 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
            paddingHorizontal: 22 },
  back: { fontSize: 16, lineHeight: 22, color: COLORS.accent, width: 52 },
  title: { fontSize: 22, lineHeight: 31, fontWeight: '700', color: COLORS.ink },
  cardWrap: { marginTop: 26, paddingHorizontal: 20 },
  section: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: '#FFFDF7', borderRadius: 16, borderWidth: 0.5,
          borderColor: COLORS.line, overflow: 'hidden' },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
         paddingHorizontal: 18, paddingVertical: 15 },
  rowBorder: { borderBottomWidth: 0.5, borderBottomColor: COLORS.line },
  label: { fontSize: 16, lineHeight: 22, color: COLORS.ink, flexShrink: 1, marginRight: 12 },
  rowRight: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  chip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 16,
          paddingHorizontal: 13, paddingVertical: 8 },
  chipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  chipText: { color: COLORS.sub, fontSize: 14, lineHeight: 20 },
  chipTextOn: { color: '#fff', fontWeight: '600' },
  swatch: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 10, width: 60, height: 40,
            alignItems: 'center', justifyContent: 'center' },
  swatchOn: { borderColor: COLORS.accent, borderWidth: 2 },
  toggle: { width: 50, height: 30, borderRadius: 15, backgroundColor: '#D8D0BC', padding: 3 },
  toggleOn: { backgroundColor: COLORS.accent },
  toggleDot: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff' },
  toggleDotOn: { alignSelf: 'flex-end' },
  inputWrap: { paddingHorizontal: 18, paddingVertical: 14 },
  inputLabel: { fontSize: 13, lineHeight: 18, color: COLORS.sub, marginBottom: 10 },
  input: { backgroundColor: COLORS.paper, borderRadius: 10, padding: 12, fontSize: 15, lineHeight: 21,
           color: COLORS.ink },
  hint: { color: COLORS.sub, fontSize: 13, lineHeight: 20, paddingHorizontal: 24, marginTop: 14 },
  privacyText: { fontSize: 14, lineHeight: 22, color: COLORS.ink },
  actionBtn: { fontSize: 15, lineHeight: 21, color: COLORS.accent, fontWeight: '600' },
  version: { fontSize: 15, lineHeight: 21, color: COLORS.sub },
  sectionMenu: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, marginTop: 18 },
  sectionChip: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 18, paddingHorizontal: 15, paddingVertical: 9, backgroundColor: '#FFFDF7' },
  sectionChipOn: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  sectionChipText: { fontSize: 14, lineHeight: 20, color: COLORS.sub },
  sectionChipTextOn: { color: '#fff', fontWeight: '700' },
  feedback: { marginHorizontal: 20, marginTop: 14, backgroundColor: COLORS.accentSoft,
              borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  feedbackText: { color: COLORS.accent, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  configList: { paddingHorizontal: 14, paddingVertical: 12 },
  configItem: { flexDirection: 'row', alignItems: 'center', borderWidth: 0.5,
                borderColor: COLORS.line, borderRadius: 12, paddingHorizontal: 14,
                paddingVertical: 12, marginBottom: 10, backgroundColor: '#FFFDF7' },
  configItemOn: { borderColor: COLORS.accent, borderWidth: 1.5 },
  configName: { fontSize: 16, lineHeight: 22, color: COLORS.ink, fontWeight: '600' },
  configSub: { fontSize: 12, lineHeight: 17, color: COLORS.sub, marginTop: 3 },
  inUse: { color: COLORS.accent, fontSize: 13, lineHeight: 18, fontWeight: '700', marginLeft: 8 },
  configActions: { flexDirection: 'row', gap: 14, marginLeft: 12 },
  addConfigBtn: { borderWidth: 1, borderColor: COLORS.accent, borderRadius: 12,
                  alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  addConfigText: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '700' },
  voiceForm: { borderTopWidth: 0.5, borderTopColor: COLORS.line, marginTop: 12, paddingTop: 14 },
  formTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, marginBottom: 12 },
  formHint: { fontSize: 12, lineHeight: 18, color: COLORS.faint, marginBottom: 12 },
  formActions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 18 },
  saveBtn: { backgroundColor: COLORS.accent, borderRadius: 20, paddingHorizontal: 28,
             paddingVertical: 11, opacity: 0.55 },
  saveBtnDirty: { opacity: 1 },
  saveBtnText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  testBtn: { borderWidth: 1, borderColor: COLORS.line, borderRadius: 20,
             paddingHorizontal: 20, paddingVertical: 11 },
  testBtnText: { color: COLORS.accent, fontSize: 15, lineHeight: 21, fontWeight: '600' },
  unsavedMark: { color: COLORS.gold, fontSize: 13, lineHeight: 18, fontWeight: '700' },
});
