import React from 'react';
import { Modal, View, StyleSheet } from 'react-native';
import AiScreen from '../screens/AiScreen';

/**
 * AI 对话面板（全 App 共用同一 AI 服务单例与同一历史存储）：
 * 从阅读页悬浮入口 / 选区 AI 解释 / 书籍详情 AI 辅助打开，
 * 自动关联当前书/章/上下文，关闭后回到原页面不打断阅读。
 */
export default function AiPanel({ visible, settings, book, content, position,
  pendingExplain, pendingAction, actions, onOpenSettings, onClose,
  onOpenBrain, onVoiceCompanion, onPodcastGen, onRoundtable, remoteConfig, onJumpToSource }) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <AiScreen settings={settings} book={book} content={content} position={position}
          pendingExplain={pendingExplain} pendingAction={pendingAction} actions={actions}
          onOpenSettings={onOpenSettings} onClose={onClose}
          onOpenBrain={onOpenBrain} onVoiceCompanion={onVoiceCompanion} onPodcastGen={onPodcastGen} onRoundtable={onRoundtable}
          remoteConfig={remoteConfig} onJumpToSource={onJumpToSource} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
