'use strict';
/* v0.5.10 热修复回归：layoutRef 声明必须在渲染期赋值之前
   （v0.5.9 声明在 150 行、赋值在 104 行，转译后 undefined.current 赋值
    => 打开书必崩 Cannot set property 'current' of undefined） */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const src = fs.readFileSync(path.join(__dirname, '..', 'src/screens/ReaderScreen.js'), 'utf8');
const lines = src.split('\n');
const decl = lines.findIndex(l => /const layoutRef = useRef/.test(l));
const assign = lines.findIndex(l => /^\s{2}layoutRef\.current = layout;/.test(l));
ok(decl >= 0, 'layoutRef 有声明');
ok(assign >= 0, 'layoutRef 渲染期赋值存在');
ok(decl < assign, 'layoutRef 声明在赋值之前（行 ' + (decl + 1) + ' < ' + (assign + 1) + '）');
ok(lines.filter(l => /const layoutRef = useRef/.test(l)).length === 1, 'layoutRef 只声明一次');
// 通用审计：组件顶层（2 空格缩进）的 XRef.current 赋值，声明行必须更靠前
const declLine = {};
lines.forEach((l, i) => {
  const m = l.match(/const (\w+Ref) = useRef/);
  if (m && !(m[1] in declLine)) declLine[m[1]] = i;
});
lines.forEach((l, i) => {
  const m = l.match(/^ {2}(\w+Ref)\.current =[^=]/);
  if (m && declLine[m[1]] !== undefined) {
    ok(declLine[m[1]] < i, m[1] + ' 顶层赋值在声明之后（行 ' + (i + 1) + '）');
  }
});
console.log('v0510 ok (' + n + ' assertions)');
