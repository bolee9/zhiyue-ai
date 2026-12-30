import { speakParagraph, pauseCloud, resumeCloud, setCloudRate, initAudioMode, prefetchParagraph } from './tts';
import { voiceFingerprint, isSystemVoice, resolveActiveConfig } from './ttsConfig';
import { saveListenProgress } from './store';
import { resolveListenStart } from './listen';
import { splitLongParagraph } from './textChunks';
import { planChunk } from './smartSpeech';
import listen068 from './listen068';
const { preprocessSpeechText, effectiveParaPauseMs } = listen068;

/** 预取深度：提前合成下 5 个片段（跨段跨章），段间/章间不再等合成 */
export const PREFETCH_DEPTH = 5;

export { splitLongParagraph };

/**
 * 朗读队列：以段落为单位连续朗读。听书进度独立保存（listenProgress），
 * 与阅读进度互不覆盖；仅 settings.syncReadListenProgress 开时才同步写阅读进度。
 * 长段自动按句切分（单次合成上限约 300 字），保证衔接与高亮粒度。
 * 听书细节：跳过章节标题开关（默认跳过=旧行为）、段落间停顿可调。
 */

export class Player {
  constructor({ book, content, settings, onPosition, onState, onFallback, startPosition }) {
    this.book = book;
    this.content = content;
    this.settings = settings;
    this.onPosition = onPosition || (() => {});
    this.onState = onState || (() => {});
    this.onFallback = onFallback || null; // 云端超时降级系统语音时回调（可选）
    this._prevChunkText = ''; // 上一片段文本（对话性别线索/对白延续判断）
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

  /** 停顿后推进（标题/段间）：暂停时保留待推进动作，恢复时执行，不卡队 */
  scheduleAdvance(fn, ms) {
    this.clearPauseTimer();
    this._pendingAdvance = fn;
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      this._pendingAdvance = null;
      if (this.playing) fn();
    }, ms);
  }

  position() { return { chapter: this.chapter, paragraph: this.paragraph }; }

  /**
   * 设置变更：语音配置/音色/语速变化时立即生效——
   * 播放中从当前段落用新配置重新合成；暂停中丢弃旧音频，恢复时重新合成，
   * 避免「切换声音不生效」（旧实现只更新 settings 引用，当前段与暂停音频仍是旧音色）。
   */
  async updateSettings(next) {
    const voiceChanged = voiceFingerprint(this.settings) !== voiceFingerprint(next) ||
      !!this.settings.ttsDialogueVoice !== !!next.ttsDialogueVoice ||
      !!this.settings.ttsAdaptiveSpeed !== !!next.ttsAdaptiveSpeed;
    const oldSpeed = this.settings.ttsSpeed || 1;
    const newSpeed = next.ttsSpeed || 1;
    this.settings = next;
    if (!voiceChanged) {
      // 只切倍速：保持位置继续播，不重头。云端当前音频按倍率平滑调速
      // （后续片段按新语速合成、rate 自动回到 1）；系统语音当前句读完，
      // 下一片段起用新语速。暂停中同样只调 rate，恢复时原位置续播。
      if (oldSpeed !== newSpeed && !isSystemVoice(next)) {
        // 以当前片段合成时的语速为基准累计倍率，连切多次不叠错
        await setCloudRate(newSpeed / (this._chunkBaseSpeed || oldSpeed));
      }
      return;
    }
    if (this.playing) {
      if (this.stopCurrent) await this.stopCurrent();
      this.speakCurrent();
    } else if (this.pausedOnce) {
      if (this.stopCurrent) await this.stopCurrent();
      this.pausedOnce = false; // 恢复播放时走 play() 重新合成，而非 resume 旧音频
    }
  }

  async play() {
    if (this.playing) return; // 连点防重入：已在播不重复 speakCurrent 叠声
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
    const pre = preprocessSpeechText(ch.paragraphs[this.paragraph], {
      skipLongPause: !!this.settings.ttsSkipLongPause,
      skipTitleRepeat: !!this.settings.ttsSkipTitle,
      chapterTitle: ch.title,
    });
    if (pre.skip) { this.paragraph++; this.speakCurrent(); return; }
    const chunks = splitLongParagraph(pre.text);
    this.chunkQueue = chunks.slice(1);
    this.speakChunk(chunks[0]);
  }

  /** 一片段的智能计划（对话音色/自适应语速/标题风格，开关默认关） */
  planFor(text, prevText, isTitle = false) {
    const config = resolveActiveConfig(this.settings);
    return planChunk(text, {
      baseSpeed: this.settings.ttsSpeed,
      currentVoice: config ? config.voice : null,
      dialogueVoice: !!this.settings.ttsDialogueVoice,
      adaptiveSpeed: !!this.settings.ttsAdaptiveSpeed,
      prevText,
      isTitle,
    });
  }

  /**
   * 预取下 PREFETCH_DEPTH 个片段：本段剩余片段 -> 后续段落 -> 下一章（含标题），
   * 跨段跨章不断链。计划（音色/语速）与正式播放一致，预取的正是要播的那一份；
   * 合成去重与限并发在 tts 层，预取不会与当前段重复合成或抢带宽。
   */
  prefetchAhead(currentText) {
    const upcoming = this.chunkQueue.map(t => ({ text: t, isTitle: false }));
    const collectChapter = (ch, fromPara) => {
      for (let p = fromPara; p < ch.paragraphs.length && upcoming.length < PREFETCH_DEPTH; p++) {
        const t = ch.paragraphs[p];
        if (typeof t === 'string' && t.startsWith('\u0001IMG:')) continue;
        const preT = preprocessSpeechText(t, {
          skipLongPause: !!this.settings.ttsSkipLongPause,
          skipTitleRepeat: !!this.settings.ttsSkipTitle,
          chapterTitle: ch.title,
        });
        if (preT.skip) continue;
        for (const c of splitLongParagraph(preT.text)) {
          if (c.trim()) upcoming.push({ text: c, isTitle: false });
          if (upcoming.length >= PREFETCH_DEPTH) break;
        }
      }
    };
    const ch = this.content.chapters[this.chapter];
    if (ch) collectChapter(ch, this.paragraph + 1);
    for (let ci = this.chapter + 1;
         ci < this.content.chapters.length && upcoming.length < PREFETCH_DEPTH; ci++) {
      const next = this.content.chapters[ci];
      if (!this.settings.ttsSkipTitle && next.title && next.title !== '正文') {
        upcoming.push({ text: next.title, isTitle: true });
      }
      collectChapter(next, 0);
    }
    let prev = currentText || this._prevChunkText;
    for (const item of upcoming.slice(0, PREFETCH_DEPTH)) {
      const plan = this.planFor(item.text, prev, item.isTitle);
      prev = item.text;
      prefetchParagraph(item.text, this.settings, plan);
    }
  }

  speakChunk(text, isTitle = false) {
    this._chunkBaseSpeed = this.settings.ttsSpeed || 1;
    const plan = this.planFor(text, this._prevChunkText, isTitle);
    this._prevChunkText = text;
    // 先启动当前段合成/播放，再预取后续：首声优先，不被预取抢带宽
    this.stopCurrent = speakParagraph(text, this.settings, {
      voiceId: plan.voiceId,
      speed: plan.speed,
      onFallback: e => { if (this.onFallback) this.onFallback(e); },
      onDone: () => {
        if (!this.playing) return;
        if (isTitle) {
          // 标题播报风格：播后停顿再进正文（语速自适应开时 600ms）
          const go = () => {
            if (this.chunkQueue.length) this.speakChunk(this.chunkQueue.shift());
            else this.speakCurrent();
          };
          if (plan.pauseAfterMs > 0) this.scheduleAdvance(go, plan.pauseAfterMs);
          else go();
          return;
        }
        if (this.chunkQueue.length) { this.speakChunk(this.chunkQueue.shift()); return; }
        // 段落间停顿（可调，默认 0）
        const pauseMs = effectiveParaPauseMs(this.settings);
        const advance = () => { this.paragraph++; this.speakCurrent(); };
        if (pauseMs > 0) this.scheduleAdvance(advance, pauseMs);
        else advance();
      },
      onError: e => { this.playing = false; this.onState('error', e); },
    });
    this.prefetchAhead(text);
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
    if (this.playing) return;
    this.playing = true;
    this.onState('playing');
    if (this._pendingAdvance) {
      const fn = this._pendingAdvance;
      this._pendingAdvance = null;
      fn();
    } else if (!isSystemVoice(this.settings) && this.pausedOnce) await resumeCloud();
    else this.speakCurrent();
  }

  async next() { await this.jump(this.chapter, this.paragraph + 1); }
  async prev() { await this.jump(this.chapter, Math.max(0, this.paragraph - 1)); }

  async jump(chapter, paragraph) {
    this.clearPauseTimer();
    this._pendingAdvance = null;
    if (paragraph === 0) this.titleSpokenChapter = -1;
    this._prevChunkText = '';
    this.pausedOnce = false;
    if (this.stopCurrent) await this.stopCurrent();
    this.chapter = chapter; this.paragraph = paragraph;
    this.emitPosition();
    this.persist();
    if (this.playing) this.speakCurrent();
  }

  async stop() {
    this.clearPauseTimer();
    this._pendingAdvance = null;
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
