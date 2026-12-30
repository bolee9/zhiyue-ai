'use strict';
/**
 * 全局唯一活跃音源的串行门（v0.6.6 播客连点重音修复）。
 * 根因：旧 playPodcastEpisode 靠 React state podcastNow + soundRef 判断
 * 「同一节目切换暂停」，但 Audio.Sound.createAsync 加载期间两者都还没
 * 写入，连点第二次判定为新节目再创建一个 shouldPlay 的 Sound，先后
 * 两个实例同时出声（重音），ref 只留最后一个，另一个成孤儿无法暂停。
 * 修复：所有播客操作（播放/暂停/停止/seek/倍速/上下期/锁屏命令）
 * 进同一条串行队列，决策在执行时按最新 ref 做；加载中点的暂停排在
 * 加载之后执行，不会被加载完成反超。听书开始前的 pausePodcast 也走
 * 同一队列，互斥不被连点绕过。
 */

/** 串行队列：任务按入队顺序逐个执行，一项抛错不堵死后续 */
function createSerialQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  return {
    run(fn) {
      pending++;
      const task = tail.then(() => fn());
      // tail 吞掉错误只作顺序链，调用方仍从 task 拿到真实结果/异常
      tail = task.then(() => { pending--; }, () => { pending--; });
      return task;
    },
    get pending() { return pending; },
  };
}

/**
 * 点一期节目的动作决策（执行时按最新状态调用，不用点击时快照）：
 * 同一节目播放中→暂停；同一节目已暂停→继续（不新建实例）；其余→加载。
 */
function decidePodcastTap(currentEpId, playing, targetEpId) {
  if (currentEpId != null && targetEpId != null && currentEpId === targetEpId) {
    return playing ? 'pause' : 'resume';
  }
  return 'load';
}

module.exports = { createSerialQueue, decidePodcastTap };
