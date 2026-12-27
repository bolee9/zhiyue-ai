import { speakParagraph, pauseCloud, resumeCloud, initAudioMode } from './tts';
import { playbackFingerprint, isSystemVoice } from './ttsConfig';
import { saveProgress } from './store';

/**
 * 朗读队列：以段落为单位连续朗读，阅读与朗读共用 {chapter, paragraph} 进度。
 * 长段自动按句切分（单次合成上限约 300 字），保证衔接与高亮粒度。
 */
export function splitLongParagraph(text, maxLen = 280) {
  if (text.length <= maxLen) return [text];
  const sentences = text.match(/[^。！？；…]+[。！？；…]?/g) || [text];
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > maxLen && cur) { chunks.push(cur); cur = s; }
    else cur += s;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export class Player {
  constructor({ book, content, settings, onPosition, onState }) {
    this.book = book;
    this.content = content;
    this.settings = settings;
    this.onPosition = onPosition || (() => {});
    this.onState = onState || (() => {});
    this.chapter = book.progress?.chapter || 0;
    this.paragraph = book.progress?.paragraph || 0;
    this.playing = false;
    this.pausedOnce = false;
    this.stopCurrent = null;
    this.chunkQueue = [];
    this.sleepAtChapterEnd = false; // 定时关闭：播完本章暂停
  }

  position() { return { chapter: this.chapter, paragraph: this.paragraph }; }

  /**
   * 设置变更：语音配置/音色/语速变化时立即生效——
   * 播放中从当前段落用新配置重新合成；暂停中丢弃旧音频，恢复时重新合成，
   * 避免「切换声音不生效」（旧实现只更新 settings 引用，当前段与暂停音频仍是旧音色）。
   */
  async updateSettings(next) {
    const changed = playbackFingerprint(this.settings) !== playbackFingerprint(next);
    this.settings = next;
    if (!changed) return;
    if (this.playing) {
      if (this.stopCurrent) await this.stopCurrent();
      this.speakCurrent();
    } else if (this.pausedOnce) {
      if (this.stopCurrent) await this.stopCurrent();
      this.pausedOnce = false; // 恢复播放时走 play() 重新合成，而非 resume 旧音频
    }
  }

  async play() {
    await initAudioMode();
    this.playing = true;
    this.onState('playing');
    this.speakCurrent();
  }

  speakCurrent() {
    if (!this.playing) return;
    const ch = this.content.chapters[this.chapter];
    if (!ch) { this.finish(); return; }
    if (this.paragraph >= ch.paragraphs.length) {
      if (this.sleepAtChapterEnd) {
        this.sleepAtChapterEnd = false;
        this.pause();
        this.onState('sleep');
        return;
      }
      if (this.chapter + 1 < this.content.chapters.length) {
        this.chapter++; this.paragraph = 0;
        this.emitPosition();
        this.speakCurrent();
      } else this.finish();
      return;
    }
    this.emitPosition();
    const chunks = splitLongParagraph(ch.paragraphs[this.paragraph]);
    this.chunkQueue = chunks.slice(1);
    this.speakChunk(chunks[0]);
  }

  speakChunk(text) {
    this.stopCurrent = speakParagraph(text, this.settings, {
      onDone: () => {
        if (!this.playing) return;
        if (this.chunkQueue.length) this.speakChunk(this.chunkQueue.shift());
        else { this.paragraph++; this.speakCurrent(); }
      },
      onError: e => { this.playing = false; this.onState('error', e); },
    });
  }

  async pause() {
    this.playing = false;
    this.pausedOnce = true;
    this.onState('paused');
    if (!isSystemVoice(this.settings)) await pauseCloud();
    else if (this.stopCurrent) await this.stopCurrent();
    this.persist();
  }

  async resume() {
    this.playing = true;
    this.onState('playing');
    if (!isSystemVoice(this.settings) && this.pausedOnce) await resumeCloud();
    else this.speakCurrent();
  }

  async next() { await this.jump(this.chapter, this.paragraph + 1); }
  async prev() { await this.jump(this.chapter, Math.max(0, this.paragraph - 1)); }

  async jump(chapter, paragraph) {
    this.pausedOnce = false;
    if (this.stopCurrent) await this.stopCurrent();
    this.chapter = chapter; this.paragraph = paragraph;
    this.emitPosition();
    this.persist();
    if (this.playing) this.speakCurrent();
  }

  async stop() {
    this.playing = false;
    if (this.stopCurrent) await this.stopCurrent();
    this.persist();
    this.onState('stopped');
  }

  finish() {
    this.playing = false;
    this.onState('finished');
    this.persist();
  }

  emitPosition() { this.onPosition(this.position()); }
  persist() { saveProgress(this.book.id, this.chapter, this.paragraph).catch(() => {}); }
}
