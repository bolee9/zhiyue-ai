// v0.6.6 Android 启动闪退回归：clearNowPlaying 不得用 startForegroundService
const fs = require('fs');
const kt = fs.readFileSync('modules/now-playing/android/src/main/java/expo/modules/nowplaying/NowPlayingModule.kt', 'utf8');
const clearBlock = kt.slice(kt.indexOf('Function("clearNowPlaying")'));
if (clearBlock.includes('ctx.startForegroundService')) throw new Error('clearNowPlaying 仍用 startForegroundService');
if (!clearBlock.includes('ctx.startService(intent)')) throw new Error('clearNowPlaying 应普通 startService');
const app = JSON.parse(fs.readFileSync('app.json', 'utf8'));
if (app.expo.version !== '0.6.10') throw new Error('version 应 0.6.10');
console.log('v065 ok');
