import React from 'react';
import BookshelfScreen from './BookshelfScreen';

/**
 * 阅读页已于 v0.6.12 并入书架（底部四栏：书架/发现/听书/我的），
 * 本文件只保留兼容垫片：任何旧入口/旧跳转渲染到这里，都落到合并页，
 * 不再有独立阅读 Tab；原阅读页顶部今日目标卡整张剔除，不带入。
 * 在读横滑卡 / 每日回顾 / 阅读队列 / 阅读历史均已迁入 BookshelfScreen。
 */
export default function ContinueScreen({
  settings, onSettingsChange, onOpen, onListen, onGoDiscover, refreshKey,
  onRecap, vocabItems, highlights, readingHistory, onDeleteHistory,
  onGoVocab, onGoNotes,
}) {
  return (
    <BookshelfScreen
      settings={settings || {}}
      onSettingsChange={onSettingsChange || (() => {})}
      onOpen={onOpen}
      onListen={onListen}
      onGoDiscover={onGoDiscover}
      onGoVocab={onGoVocab}
      onGoNotes={onGoNotes}
      onRecap={onRecap}
      vocabItems={vocabItems}
      highlights={highlights}
      readingHistory={readingHistory}
      onDeleteHistory={onDeleteHistory}
      refreshKey={refreshKey}
    />
  );
}
