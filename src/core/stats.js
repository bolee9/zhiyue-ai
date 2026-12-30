'use strict';
/**
 * 知阅 AI — 阅读数据纯逻辑（可 node 测试）
 * 数据形状：{ days: { 'YYYY-MM-DD': 秒数 } }
 */

function dayKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

function addSeconds(stats, seconds, when, mode) {
  const days = { ...((stats && stats.days) || {}) };
  const readDays = { ...((stats && stats.readDays) || {}) };
  const listenDays = { ...((stats && stats.listenDays) || {}) };
  const k = dayKey(when || Date.now());
  const sec = Math.max(0, Math.round(seconds));
  days[k] = (days[k] || 0) + sec;
  if (mode === 'listen') listenDays[k] = (listenDays[k] || 0) + sec;
  else if (mode === 'read') readDays[k] = (readDays[k] || 0) + sec;
  return { days, readDays, listenDays };
}

/** 近 7 天（含今天）：[{key,label,seconds,readSeconds,listenSeconds}] */
function last7Days(stats, now) {
  const n = now ? new Date(now) : new Date();
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() - i);
    const k = dayKey(d);
    out.push({ key: k, label: i === 0 ? '今天' : '周' + '日一二三四五六'[d.getDay()],
      seconds: ((stats && stats.days) || {})[k] || 0,
      readSeconds: ((stats && stats.readDays) || {})[k] || 0,
      listenSeconds: ((stats && stats.listenDays) || {})[k] || 0 });
  }
  return out;
}

function splitTotals(stats) {
  const sum = obj => Object.values(obj || {}).reduce((a, b) => a + b, 0);
  return { read: sum(stats && stats.readDays), listen: sum(stats && stats.listenDays) };
}

function secondsOn(stats, date) {
  return ((stats && stats.days) || {})[dayKey(date)] || 0;
}

function sumRange(stats, fromDate, toDate) {
  const days = (stats && stats.days) || {};
  let total = 0;
  const cur = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  const end = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  while (cur <= end) {
    total += days[dayKey(cur)] || 0;
    cur.setDate(cur.getDate() + 1);
  }
  return total;
}

/** 汇总：今日 / 本周(周一起) / 本月 / 今年 / 总计 / 阅读天数 / 连续天数 */
function summarize(stats, now) {
  const n = now ? new Date(now) : new Date();
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const dow = (today.getDay() + 6) % 7; // 周一=0
  const weekStart = new Date(today); weekStart.setDate(today.getDate() - dow);
  const monthStart = new Date(n.getFullYear(), n.getMonth(), 1);
  const yearStart = new Date(n.getFullYear(), 0, 1);
  const days = (stats && stats.days) || {};
  const activeDays = Object.keys(days).filter(k => days[k] > 0).length;
  const total = Object.values(days).reduce((a, b) => a + b, 0);
  // 连续天数：从今天（今天没读则从昨天）往前数
  let streak = 0;
  const cur = new Date(today);
  if (!days[dayKey(cur)]) cur.setDate(cur.getDate() - 1);
  while (days[dayKey(cur)] > 0) { streak++; cur.setDate(cur.getDate() - 1); }
  const todayTotal = secondsOn(stats, today);
  const todayListen = Math.min(todayTotal, ((stats && stats.listenDays) || {})[dayKey(today)] || 0);
  // 口径统一：今日 = 阅读 + 听书；旧数据未拆分部分计入阅读，拆分恒对齐
  const todayRead = todayTotal - todayListen;
  return {
    today: todayTotal, todayRead, todayListen,
    week: sumRange(stats, weekStart, today),
    month: sumRange(stats, monthStart, today),
    year: sumRange(stats, yearStart, today),
    total, activeDays, streak,
  };
}

/** 当月日历格子：[{date, day, seconds, inMonth, isToday}]，周一起始，补齐整周 */
function monthCalendar(stats, year, month, now) {
  const days = (stats && stats.days) || {};
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - lead);
  const todayKey = dayKey(now || Date.now());
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const k = dayKey(d);
    cells.push({
      key: k, day: d.getDate(), seconds: days[k] || 0,
      inMonth: d.getMonth() === month, isToday: k === todayKey,
    });
    // 补满整周后若已进入下月且格子数是 7 的倍数则停
    if (i >= 27 && (i + 1) % 7 === 0 && d.getMonth() !== month) break;
  }
  return cells;
}

function formatDuration(seconds) {
  const s = Math.round(seconds || 0);
  if (s < 60) return s + ' 秒';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60);
  return h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}


/** v0.6.8 阅读/听书拆分汇总（与 summarize 同口径）：{today,week,total} 各 {read,listen,total} */
function splitSummary(stats, now) {
  const n = now ? new Date(now) : new Date();
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const dow = (today.getDay() + 6) % 7;
  const weekStart = new Date(today); weekStart.setDate(today.getDate() - dow);
  const sum = summarize(stats, n);
  const totals = splitTotals(stats);
  const totalListen = Math.min(sum.total, totals.listen);
  const listen = (stats && stats.listenDays) || {};
  const days = (stats && stats.days) || {};
  let weekListen = 0;
  for (let i = 0; i <= dow; i++) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    const k = dayKey(d);
    weekListen += Math.min(days[k] || 0, listen[k] || 0);
  }
  return {
    today: { read: sum.todayRead, listen: sum.todayListen, total: sum.today },
    week: { read: sum.week - weekListen, listen: weekListen, total: sum.week },
    total: { read: sum.total - totalListen, listen: totalListen, total: sum.total },
    streak: sum.streak, activeDays: sum.activeDays,
  };
}

module.exports = { splitSummary, dayKey, addSeconds, secondsOn, sumRange, summarize, monthCalendar, formatDuration, last7Days, splitTotals };
