'use strict';
/**
 * 阅读页图片稳定身份与预取清单（v0.6.6 图片页闪烁修复）。
 * 根因：邻页预渲染（PlainPage 内裸 Image，key=snap-img-i）落定后换成
 * 交互页（TouchableOpacity>Image，key=page-i-img），组件类型/层级/key
 * 全变，图片被卸载重挂重新解码；安卓 Image 默认 300ms 淡入，表现为
 * 翻到图片页闪一下。修复：纯文本页与交互页共用同一 PageBody 树，
 * 图片 key 只由段落+文件名决定（跨槽位/跨状态恒定），fadeDuration=0，
 * 邻页图片提前 Image.prefetch 预解码。
 */
const IMG_PREFIX = '\u0001IMG:';

function readerImageKey(para, name) {
  return 'rimg-' + para + '-' + name;
}

/** 快照（当前/邻页，含双页右页）里的图片 uri 清单，去重保序，供 prefetch */
function snapshotImageUris(snaps, imageDir) {
  const seen = new Set();
  const out = [];
  for (const snap of snaps || []) {
    if (!snap) continue;
    for (const list of [snap.items, snap.dualItems]) {
      for (const it of list || []) {
        if (it && typeof it.text === 'string' && it.text.startsWith(IMG_PREFIX)) {
          const uri = imageDir + it.text.slice(IMG_PREFIX.length);
          if (!seen.has(uri)) { seen.add(uri); out.push(uri); }
        }
      }
    }
  }
  return out;
}

module.exports = { readerImageKey, snapshotImageUris };
