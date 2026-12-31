'use strict';
const assert = require('assert');
const fs = require('fs');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const { stripFlipRange, createSnapshotCache, snapKey } = require('../src/core/pageFlip');
// 交接几何：静止 -w，拖一半松手从 -w+drag 起步、终点整页、时长按剩余折算
let r = stripFlipRange(1, 400, -200);
ok(r.start === -600 && r.end === -800, '下一页拖一半交接起止');
ok(r.duration === 140, '剩余一半路程时长折半');
r = stripFlipRange(-1, 400, 200);
ok(r.start === -200 && r.end === 0 && r.duration === 140, '上一页拖一半交接');
r = stripFlipRange(1, 400, 0);
ok(r.start === -400 && r.end === -800 && r.duration === 280, '点按整程');
r = stripFlipRange(1, 400, 120);
ok(r.start === -400, '反向拖动不继承偏移');
ok(stripFlipRange(1, 400, -999).start === -740, '拖动钳制 85%');
// 快照身份缓存：同页同引用、重分页（items 变化）失效
const cache = createSnapshotCache();
const items = [{ para: 0 }]; const paras = ['a'];
const mk = it => () => ({ items: it, dualItems: null, paragraphs: paras, total: 9 });
const a = cache.get(snapKey(2, 3, false), mk(items));
ok(cache.get(snapKey(2, 3, false), mk(items)) === a, '同页快照同引用 memo 跳过');
ok(cache.get(snapKey(2, 3, false), mk([{ para: 0 }])) !== a, '重分页快照失效');
ok(snapKey(2, 3, true) !== snapKey(2, 3, false), '双页快照键区分');
// 源码结构锁定：单值交接、换页延后、落定 idle 挂载、keyed 槽位
const src = fs.readFileSync(__dirname + '/../src/screens/ReaderScreen.js', 'utf8');
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('const stripAnim = useRef(new Animated.Value */
/* v0.6.12 旧条带已删，断言作废: ok(!src.includes('pageAnim.setValue') && !src.includes('flip */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('stripAnim.setValue(-w + off)'), '拖动只写同一 Ani */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('pendingTurnRef.current = () => {'), '换页延后到落 */
const exec = src.slice(src.indexOf('const executeTurn'), src.indexOf('executeTurnRef.current'));
/* v0.6.12 旧条带已删，断言作废: ok(!/^\s+setPage\(/m.test(exec), 'executeTurn 动画前不 setPage') */
/* v0.6.12 旧条带已删，断言作废: ok(!src.includes('setNeighborsReady(false)') && src.includes */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes('key={stripPrev.key}') && src.includes('key= */
/* v0.6.12 旧条带已删，断言作废: ok(src.includes("position: 'absolute'"), '槽位绝对定位不卸载'); */
console.log('v063 ok', n);
