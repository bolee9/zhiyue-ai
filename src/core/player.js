import { speakParagraph, pauseCloud, resumeCloud, initAudioMode, prefetchParagraph } from './tts';
import { playbackFingerprint, isSystemVoice } from './ttsConfig';
import { saveListenProgress } from './store';
import { resolveListenStart } from './listen';
import { splitLongParagraph } from './textChunks';

export { splitLongParagraph };

/**
 * 朗读队列：以段落为单位连续朗读。听书进度独立保存（listenProgress），
 * 与阅读进度互不覆盖；仅 settings.syncReadListenProgress 开时才同步写阅读进度。
 * 长段自动按句切分（单次合成上限约 300 字），保证衔接与高亮粒度。
 * 听书细节：跳过章节标题开关（默认跳过=旧行为）、段落间停顿可调。
 */

export class Player {
  constructor({ book, content, settings, onPosition, onState, startPosition }) {
    this.book = book;
    this.content = content;
    this.settings = settings;
    this.onPosition = onPosition || (() => {});
    this.onState = onState || (() => {});
    const start = startPosition ||
      resolveListenStart(book, !!(settings && settings.syncReadListenProgress));
    this.chapter = start.chapter;
    this.paragraph = start.paragraph;
    this.playing = false;
    this.pausedOnce = false;
    this.stopCurrent = null;
    this.chunkQueue = [];
    this.sleepAtChapterEnd = false; // 定时关闭：播完本章暂停
    this.titleSpokenChapter = -1; // 已朗读过标题的章节（防重复）
    this.pauseTimer = null;
  }

  clearPauseTimer() {
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = null; }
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
    if (typeof ch.paragraphs[this.paragraph] === 'string' &&
        ch.paragraphs[this.paragraph].startsWith('\u0001IMG:')) {
      this.paragraph++;
      this.speakCurrent();
      return;
    }
    this.emitPosition();
    // 章节标题朗读：进入新章且从章首开始时，开关关闭（不跳过）才先读标题
    if (this.paragraph === 0 && this.titleSpokenChapter !== this.chapter) {
      this.titleSpokenChapter = this.chapter;
      if (!this.settings.ttsSkipTitle && ch.title && ch.title !== '正文') {
        this.chunkQueue = splitLongParagraph(ch.paragraphs[0] || '');
        this.speakChunk(ch.title, true);
        return;
      }
    }
    const chunks = splitLongParagraph(ch.paragraphs[this.paragraph]);
    this.chunkQueue = chunks.slice(1);
    this.speakChunk(chunks[0]);
  }

  /** 预取下两段音频（本段剩余片段 + 后续段落），消除段间合成等待停顿 */
  prefetchAhead() {
    const upcoming = [...this.chunkQueue];
    const ch = this.content.chapters[this.chapter];
    if (ch) {
      for (let p = this.paragraph + 1; p < ch.paragraphs.length && upcoming.length < 4; p++) {
        const t = ch.paragraphs[p];
        if (typeof t === 'string' && t.startsWith('\u0001IMG:')) continue;
        upcoming.push(...splitLongParagraph(t));
      }
      // 章末预取下一章开头
      if (upcoming.length < 2) {
        const next = this.content.chapters[this.chapter + 1];
        if (next) {
          for (const t of next.paragraphs) {
            if (typeof t === 'string' && t.startsWith('\u0001IMG:')) continue;
            upcoming.push(...splitLongParagraph(t));
            break;
          }
        }
      }
    }
    upcoming.slice(0, 3).forEach(t => prefetchParagraph(t, this.settings));
  }

  speakChunk(text, isTitle = false) {
    this.prefetchAhead();
    this.stopCurrent = speakParagraph(text, this.settings, {
      onDone: () => {
        if (!this.playing) return;
        if (this.chunkQueue.length) { this.speakChunk(this.chunkQueue.shift()); return; }
        if (isTitle) { this.speakCurrent(); return; }
        // 段落间停顿（可调，默认 0）
        const pauseMs = Number(this.settings.ttsParaPauseMs) || 0;
        const advance = () => { this.paragraph++; this.speakCurrent(); };
        if (pauseMs > 0) {
          this.clearPauseTimer();
          this.pauseTimer = setTimeout(() => {
            this.pauseTimer = null;
            if (this.playing) advance();
          }, pauseMs);
        } else advance();
      },
      onError: e => { this.playing = false; this.onState('error', e); },
    });
  }

  async pause() {
    this.clearPauseTimer();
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
    this.clearPauseTimer();
    if (paragraph === 0) this.titleSpokenChapter = -1;
    this.pausedOnce = false;
    if (this.stopCurrent) await this.stopCurrent();
    this.chapter = chapter; this.paragraph = paragraph;
    this.emitPosition();
    this.persist();
    if (this.playing) this.speakCurrent();
  }

  async stop() {
    this.clearPauseTimer();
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

  emitPosition() {
    this.onPosition(this.position());
    // 听书进度随段推进落盘（独立保存，不覆盖阅读进度）
    const key = this.chapter + ':' + this.paragraph;
    if (this._persistedKey !== key) { this._persistedKey = key; this.persist(); }
  }
  persist() {
    saveListenProgress(this.book.id, this.chapter, this.paragraph,
      !!(this.settings && this.settings.syncReadListenProgress)).catch(() => {});
  }
}
