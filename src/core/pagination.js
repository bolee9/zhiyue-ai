'use strict';
/**
 * 知阅 AI — 分页阅读引擎（纯逻辑，可 node 测试）
 *
 * 按估算行数把一章段落切成页：CJK 字符按全角宽、ASCII 按半角宽估算每行字数，
 * 长段落可跨页拆分（记录 para 索引与字符区间，支持页码↔段落双向映射）。
 * 估算留安全余量（linesPerPage 由调用方按屏高/行高算并预留），宁可页底留白不溢出。
 */

/** 字符宽度权重：CJK/全角=1，其余=0.5 */
function charWeight(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 0x1100 && (
    code <= 0x11ff || code >= 0x2e80)) ? 1 : 0.5;
}

function textWidth(text) {
  let w = 0;
  for (const ch of String(text || '')) w += charWeight(ch);
  return w;
}

/** 段落占行数（至少 1 行） */
const IMG_PREFIX = '\u0001IMG:';
function paraLines(text, charsPerLine, imageLines) {
  if (typeof text === 'string' && text.startsWith(IMG_PREFIX)) return imageLines || 8;
  return Math.max(1, Math.ceil(textWidth(text) / Math.max(1, charsPerLine)));
}

const NO_HEAD_PUNCT = '，。！？；：、）】」』〉》…·％%.,!?;:)]'; // 不可出现在页首/行首
const NO_TAIL_PUNCT = '（【「『〈《'; // 不可留在页尾/行尾
const isWordChar = c => /[A-Za-z0-9]/.test(c || '');

/**
 * 分页切点修正：英文单词不硬断、标点避头尾、减少孤字掉页首。
 * 在原始 cut 基础上回退（不超容量），回退量受限避免页尾大片留白。
 */
function adjustCut(rest, cut, charsPerLine) {
  if (cut <= 0 || cut >= rest.length) return cut;
  let c = cut;
  // 英文断词：切点落在单词中间 -> 回退到词首（词不太长时）
  if (isWordChar(rest[c - 1]) && isWordChar(rest[c])) {
    let start = c;
    while (start > 0 && isWordChar(rest[start - 1])) start--;
    if (start > 0 && c - start <= Math.max(4, charsPerLine * 0.6)) c = start;
  }
  // 标点避头：下一页首字是收尾标点 -> 连带前一字一起下移
  while (c > 1 && NO_HEAD_PUNCT.includes(rest[c])) c--;
  // 标点避尾：本页末字是开引号/括号 -> 下移
  while (c > 1 && NO_TAIL_PUNCT.includes(rest[c - 1])) c--;
  // 孤字掉页首：剩余宽度 <=2（约 1-2 个汉字）-> 回退让剩余至少约 4 宽
  const remainW = textWidth(rest.slice(c));
  if (remainW > 0 && remainW <= 2) {
    let back = c;
    while (back > 1 && textWidth(rest.slice(back)) < 4) back--;
    if (textWidth(rest.slice(0, back)) >= charsPerLine) c = back;
  }
  return Math.max(1, c);
}

/** 标题层级识别：# / 第X章篇=1，## / 第X节 / 一、=2，### / 1.1 / （一）=3，其余 0 */
function headingLevel(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 60) return 0;
  const md = t.match(/^(#{1,3})\s+\S/);
  if (md) return md[1].length;
  if (/^第[0-9一二三四五六七八九十百千]+[章篇卷部]/.test(t)) return 1;
  if (/^第[0-9一二三四五六七八九十百千]+[节讲]/.test(t)) return 2;
  if (/^[一二三四五六七八九十]+、\S/.test(t)) return 2;
  if (/^\d+\.\d+\s*\S/.test(t)) return 3;
  if (/^[（(][一二三四五六七八九十0-9]+[）)]\s*\S/.test(t)) return 3;
  return 0;
}

/** 段落是否与章节标题重复（去空白/标点后相等或互为前缀短标题） */
function isDupTitle(text, title) {
  const norm = x => String(x || '').replace(/[\s#《》〈〉【】「」『』]/g, '');
  const a = norm(text); const b = norm(title);
  return !!a && !!b && a === b;
}

/**
 * 把章节段落分页。
 * @param paragraphs string[]
 * @param opts {charsPerLine, linesPerPage, paraGapLines} paraGapLines: 段间距折算行数(可小数)
 * @returns pages: [{items:[{para, text, start, end, first}]}]
 *   first=true 表示该片段是段落开头（渲染时加段间距/首行缩进语义）
 */
function paginateChapter(paragraphs, opts) {
  const charsPerLine = Math.max(4, opts.charsPerLine || 18);
  const linesPerPage = Math.max(4, opts.linesPerPage || 20);
  const gap = opts.paraGapLines == null ? 0.45 : opts.paraGapLines;
  const firstPageLines = opts.firstPageLines || linesPerPage;
  let capacity = firstPageLines; // 当前页容量（首页给章节标题留位）
  const pages = [];
  let page = { items: [] };
  let used = 0; // 已用行数（浮点）

  const flush = () => { if (page.items.length) pages.push(page); page = { items: [] }; used = 0; capacity = linesPerPage; };

  (paragraphs || []).forEach((text, para) => {
    let rest = String(text || '');
    let start = 0;
    let first = true;
    while (rest.length > 0 || first) {
      // 小标题孤行：标题落在页尾且其后正文放不下至少 2 行时，标题顺延下一页
      if (first && page.items.length && headingLevel(text) &&
          para < (paragraphs || []).length - 1) {
        const headNeed = paraLines(rest, charsPerLine, opts.imageLines) * 1.35 + gap;
        if (capacity - used < headNeed + 2) { flush(); continue; }
      }
      const gapLines = first && page.items.length ? gap : 0;
      const avail = capacity - used - gapLines;
      // v0.6.6 标题实际占高计入分页：渲染字号放大 HEADING_SCALE、行高
      // 再乘 1.25、段前 marginTop 18（readerTextStyle/ReaderScreen），
      // 旧版按正文行数估算，标题页实际高度超容量、末行压到底部页码。
      const hl = first ? headingLevel(text) : 0;
      if (hl) {
        const scale = [1, 1.35, 1.2, 1.1][hl];
        const headLines = paraLines(rest, Math.max(4, Math.floor(charsPerLine / scale)));
        const linePx = opts.linePx || 32;
        const headNeed = headLines * scale * 1.25 +
          (page.items.length ? 18 / linePx : 0);
        if (headNeed <= avail || !page.items.length) {
          page.items.push({ para, text: rest, start, end: start + rest.length, first, last: true });
          used += gapLines + headNeed;
          break;
        }
        flush(); continue;
      }
      const need = paraLines(rest, charsPerLine, opts.imageLines);
      if (need <= avail) {
        page.items.push({ para, text: rest, start, end: start + rest.length, first, last: true });
        used += gapLines + need;
        break;
      }
      if (avail < 1) { flush(); continue; }
      if (rest.startsWith(IMG_PREFIX) && page.items.length) { flush(); continue; }
      // 本页只能放 avail 行：按宽度切一段
      const maxWidth = Math.floor(avail) * charsPerLine;
      let w = 0, cut = 0;
      while (cut < rest.length && w + charWeight(rest[cut]) <= maxWidth) {
        w += charWeight(rest[cut]); cut++;
      }
      cut = adjustCut(rest, cut, charsPerLine);
      if (cut === 0) { flush(); continue; }
      page.items.push({ para, text: rest.slice(0, cut), start, end: start + cut, first, last: false });
      start += cut;
      rest = rest.slice(cut);
      first = false;
      flush();
    }
  });
  flush();
  if (!pages.length) pages.push({ items: [] });
  return pages;
}

/** 段落所在的页码（段落跨页时返回其开头所在页） */
function pageOfParagraph(pages, para) {
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].items.some(it => it.para === para && it.first)) return i;
  }
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].items.some(it => it.para === para)) return i;
  }
  return para <= 0 ? 0 : pages.length - 1;
}

/** 某页第一个段落索引 */
function firstParaOfPage(pages, pageIndex) {
  const p = pages[Math.min(Math.max(0, pageIndex), pages.length - 1)];
  return p && p.items.length ? p.items[0].para : 0;
}

/** 某页是否包含该段落的任一片段（开头或跨页续段都算） */
function pageContainsParagraph(pages, pageIndex, para) {
  const p = pages && pages[pageIndex];
  return !!(p && p.items.some(it => it.para === para));
}

/**
 * 位置→页码同步（翻页状态机核心）。
 * 根因修复：手动翻到「以跨页段落续段开头」的页时，turnPage 会把位置段落设为
 * 该续段；旧同步逻辑用 pageOfParagraph 按段落开头找页，把页码拉回上一页，
 * 表现为「翻两次才生效」（第二次位置段落未变、同步不再触发才停住）。
 * 新规则：当前页已包含位置段落（含续段）就不动页码；只有段落不在当前页
 * （朗读推进/目录/搜索/书签等外部跳转）才跳到段落开头所在页。
 * force=true（切章/初次进入）时无条件同步。
 */
function resolvePageSync(pages, paragraph, currentPage, opts) {
  if (!pages || !pages.length) return 0;
  const force = !!(opts && opts.force);
  if (!force && currentPage >= 0 && currentPage < pages.length &&
      pageContainsParagraph(pages, currentPage, paragraph)) {
    return currentPage;
  }
  return Math.min(pages.length - 1, Math.max(0, pageOfParagraph(pages, paragraph)));
}

/** 页首锚点：段落+字符偏移（改字号/行距/边距/切模式后按锚点恢复，不跳章首） */
function anchorOfPage(pages, pageIndex) {
  const p = pages && pages[pageIndex];
  if (!p || !p.items.length) return { para: 0, offset: 0 };
  const it = p.items[0];
  return { para: it.para, offset: it.start || 0 };
}

/** 锚点所在页：包含 para 且区间覆盖 offset 的页；找不到退化为段落开头页 */
function pageOfAnchor(pages, para, offset) {
  if (!pages || !pages.length) return 0;
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].items.some(it => it.para === para &&
        (offset || 0) >= (it.start || 0) && (offset || 0) < (it.end || 0))) return i;
  }
  return pageOfParagraph(pages, para);
}

/** 翻页目标：页内翻页 / 跨章 */
function turnTarget(page, dir, pageCount) {
  const target = page + dir;
  if (target >= 0 && target < pageCount) return { kind: 'page', page: target };
  return { kind: dir > 0 ? 'nextChapter' : 'prevChapter' };
}

/**
 * 分页模式手势分类：'next' | 'prev' | 'bars' | null。
 * 横向滑动（位移>46 或快速甩动）翻页；短按左/右 30% 翻页、中央呼出工具栏；
 * 长按（段落菜单）不翻页。点按与滑动走同一分类，保证一次手势只翻一页。
 */
function classifyPageGesture(g) {
  const { dx = 0, dy = 0, vx = 0, x0 = 0, width = 0, wasLong = false } = g || {};
  const quick = Math.abs(vx) > 0.35;
  if (dx < -46 || (quick && vx < 0 && dx < -14)) return 'next';
  if (dx > 46 || (quick && vx > 0 && dx > 14)) return 'prev';
  if (!wasLong && Math.abs(dx) < 12 && Math.abs(dy) < 12 && width > 0) {
    if (x0 < width * 0.3) return 'prev';
    if (x0 > width * 0.7) return 'next';
    return 'bars';
  }
  return null;
}

/**
 * 微信读书式阅读版式参数（pt）：左右边距 22；顶部小字页眉（章节标题/书名，
 * 状态栏下 8pt 起、高 16），正文在页眉下 8pt 开始，不挤占过多正文；
 * 底部只保留极简页脚（进度/时间/页码，bottom 18 小字）。
 * 分页容量按此精确折算，不再额外预留大块空白。
 */
const READER_LAYOUT = {
  marginH: 22,        // 左右边距（微信读书约 20-24）
  headerTop: 52,      // 顶部页眉位置（状态栏 44 + 8）
  headerHeight: 16,   // 页眉小字行高
  topPad: 76,         // 正文顶部（页眉 52 + 16 + 间距 8）
  bottomReserve: 44,  // 正文底部预留（页脚 bottom18 + 行高16 + 间距10）
  footerBottom: 18,
  footerHeight: 16,   // 页脚小字行高
  footerGap: 10,      // 正文末行与页脚间隙
  titleBlockPx: 46,   // 首页章节标题实际占高（行高30 + 下边距16）
  defaultLineHeight: 1.75, // 行距倍数（微信读书约 1.6-1.8）
  defaultParaSpacing: 14,
};

/**
 * 阅读页平台几何单一来源（v0.6.6 安卓留白 + v0.6.7 顶栏压正文/页脚切底）。
 * v0.6.6 只收小了 topPad/footerBottom，却漏了页眉位置：pageHeader 样式
 * 仍写死 iOS headerTop=52，安卓正文 topPad=28 起排，页眉（52..68）
 * 正压住正文第一行；footerBottom=10 又贴进手势导航区，页脚被底边
 * 切一半。修复：headerTop/headerHeight/headerGap 与 topPad 一起进
 * 几何，topPad 恒由 headerTop+headerHeight+headerGap 导出（页眉永不
 * 压正文）；安卓 footerBottom 至少留手势区 16。insets 为容器内实测
 * 覆盖区（如状态栏/手势条压进容器时注入），几何整体平移不重叠。
 * 正文 padding、分页容量、页眉、页脚、工具栏共用同一份几何。
 */
function readerGeometry(platform, insets) {
  const topInset = Math.max(0, (insets && insets.top) || 0);
  const bottomInset = Math.max(0, (insets && insets.bottom) || 0);
  const headerHeight = READER_LAYOUT.headerHeight;
  const headerGap = 8;
  const footerHeight = READER_LAYOUT.footerHeight;
  const footerGap = READER_LAYOUT.footerGap;
  const base = platform === 'android'
    ? { headerTop: 8 + topInset,
        footerBottom: Math.max(16, bottomInset + 10),
        barTopPad: 12 + topInset,
        barBottomPad: Math.max(18, bottomInset + 14) }
    : { headerTop: READER_LAYOUT.headerTop + topInset,
        footerBottom: Math.max(READER_LAYOUT.footerBottom, bottomInset + 10),
        barTopPad: 54 + topInset,
        barBottomPad: Math.max(26, bottomInset + 14) };
  return {
    ...base, headerHeight, headerGap, footerHeight, footerGap,
    topPad: base.headerTop + headerHeight + headerGap,
    bottomReserve: base.footerBottom + footerHeight + footerGap,
  };
}

/**
 * 按实测容器高/字号算分页容量。容量取整行：分数行容量会让末行
 * 只剩半行高、贴着页脚渲染（估算误差即重叠），整行后页底至多
 * 留不到一行的自然空白。titleBlockPx 可由调用方按标题实际行数传。
 */
function pageCapacity(layoutH, fontSize, lineHeight, geometry, titleBlockPx) {
  const g = geometry || readerGeometry('ios');
  const linePx = fontSize * lineHeight;
  const linesPerPage = Math.max(6,
    Math.floor((layoutH - g.topPad - g.bottomReserve) / linePx));
  return {
    linesPerPage,
    firstPageLines: Math.max(5,
      linesPerPage - (titleBlockPx || READER_LAYOUT.titleBlockPx) / linePx),
  };
}

/**
 * v0.3.5 版式迁移（幂等）：旧默认（行距1.9/边距24/段距16）一次性调整为
 * 微信读书式（1.75/22/14）；用户改过的非旧默认值不动。readerLayoutV2 标记防重复。
 */
function migrateReaderLayout(settings) {
  const s = { ...(settings || {}) };
  if (s.readerLayoutV2) return s;
  if (s.lineHeight === 1.9) s.lineHeight = READER_LAYOUT.defaultLineHeight;
  if (s.marginH === 24) s.marginH = READER_LAYOUT.marginH;
  if (s.paraSpacing === 16) s.paraSpacing = READER_LAYOUT.defaultParaSpacing;
  s.readerLayoutV2 = true;
  return s;
}

/** 横滑松手吸附目标：整页或回正，绝不停在中间偏移（返回 translateX 终点） */
function snapPageOffset(dx, vx) {
  const quick = Math.abs(vx || 0) > 0.35;
  if (dx < -46 || (quick && vx < 0 && dx < -14)) return 'next';
  if (dx > 46 || (quick && vx > 0 && dx > 14)) return 'prev';
  return 'stay';
}

module.exports = {
  snapPageOffset,
  charWeight, textWidth, paraLines, paginateChapter, pageOfParagraph, firstParaOfPage,
  pageContainsParagraph, resolvePageSync, turnTarget, classifyPageGesture,
  READER_LAYOUT, readerGeometry, pageCapacity, migrateReaderLayout,
  adjustCut, headingLevel, isDupTitle, anchorOfPage, pageOfAnchor,
};
