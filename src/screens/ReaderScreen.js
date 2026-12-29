import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Modal, ScrollView,
  Alert, TextInput, Dimensions, Animated, Easing, PanResponder, Image, TouchableWithoutFeedback,
} from 'react-native';
import {
  paginateChapter, firstParaOfPage, resolvePageSync, turnTarget,
  classifyPageGesture, READER_LAYOUT, pageCapacity, headingLevel, isDupTitle,
  anchorOfPage, pageOfAnchor,
} from '../core/pagination';
import { normalizeHex, contrastRatio } from '../core/colors';
import { isImagePara, imageParaName } from '../core/parsers';
import {
  HIGHLIGHT_COLORS, highlightColor, normalizeSelection, rangeStart, rangeEnd,
  selectionText, expandSelection, segmentText, buildSegmentIndex,
  pointToSegmentOffset, rangeRectsFromSegments,
  highlightRange, hitTestRects, menuPosition, toLocalPoint, handleDragPoint,
} from '../core/selection';
import { Clipboard } from 'react-native';
import EdgeSwipeBack from '../components/EdgeSwipeBack';
import AiFab from '../components/AiFab';
import { captureRef } from 'react-native-view-shot';
import { isEdgeSwipeBack } from '../core/edgeSwipe';
import { dragOffset, peekDir, flipPlan } from '../core/pageFlip';
import { updateBook, addNote, deleteNote, updateNote, loadVocab, saveVocab } from '../core/store';
import { lookupWord } from '../core/dict';
import { addVocab, quoteCardSvg } from '../core/advanced';
import { Share } from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  THEMES, formatChars, resolveTheme, FONT_OPTIONS, BG_PRESETS, TEXT_PRESETS, fontFamilyOf,
} from '../theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

/** 页脚时钟 HH:MM（微信读书式页脚：章节名 + 时间/页码） */
function formatClock(d = new Date()) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export default function ReaderScreen({
  book, content, settings, position, listenPosition, playing,
  onBack, onListen, onListenAt, onTogglePlay, onPositionChange,
  onSettingsChange, onBookChange, onAiExplain, onOpenAi,
}) {
  // 阅读位置独立于听书：position=阅读进度；listenPosition 仅用于朗读高亮，
  // 翻页/目录/搜索只动阅读位置，不驱动播放器（同步开关开时由 App 层跟随）。
  const syncOn = !!settings.syncReadListenProgress;
  const listenPara = playing && listenPosition && listenPosition.chapter === position.chapter
    ? listenPosition.paragraph : -1;
  const { chapter, paragraph } = position;
  const [showBars, setShowBars] = useState(false); // 进入阅读直接文字模式，点按中央才呼出工具栏
  const [panel, setPanel] = useState(null); // toc | settings | search | bookmarks | notes
  const [query, setQuery] = useState('');
  const listRef = useRef(null);
  const offsetRef = useRef(0);
  const programmaticRef = useRef(0); // 程序化滚动屏蔽窗口（时间戳）
  const prevPosRef = useRef({ chapter, paragraph });
  const touchRef = useRef(null);
  const theme = resolveTheme(settings);
  const ch = content.chapters[chapter];
  const readMode = settings.readMode || 'page';
  const [layout, setLayout] = useState({ w: SCREEN_W, h: SCREEN_H });
  const [page, setPageState] = useState(0);
  const pageRef = useRef(0); // 与 page 同步的 ref：连续手势不等渲染也能拿到最新页码
  const setPage = next => {
    pageRef.current = typeof next === 'function' ? next(pageRef.current) : next;
    setPageState(pageRef.current);
  };
  const syncChapterRef = useRef(null); // 上次同步的章节，切章时强制同步页码
  const pageAnchorRef = useRef({ chapter: -1, para: 0, offset: 0 }); // 分页锚定
  const pageCacheRef = useRef(new Map()); // 上下章分页预加载缓存
  const pageOptsRef = useRef(null); // 当前分页参数（相邻章窥视用）
  // 颜色自定义草稿：选色/输入即时预览，点保存才生效（与全局保存模式一致）
  const [colorDraft, setColorDraft] = useState({ bg: '', text: '', bgHex: '', textHex: '' });
  const [colorMsg, setColorMsg] = useState('');
  const [aaMore, setAaMore] = useState(false); // Aa 更多排版二级
  const tocRef = useRef(null);
  const [clock, setClock] = useState(() => formatClock());
  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (panel === 'settings') {
      setColorDraft({
        bg: settings.bgCustom || '', text: settings.textCustom || '',
        bgHex: settings.bgCustom || '', textHex: settings.textCustom || '',
      });
      setColorMsg('');
    }
    // 只在打开设置面板时载入草稿，避免保存后被外部 settings 变化覆盖编辑中内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);
  const pageAnim = useRef(new Animated.Value(0)).current;
  const barAnim = useRef(new Animated.Value(0)).current; // 工具栏滑入滑出
  // v0.5.6 翻页过渡：旧页快照层滑出 + 新页视差滑入（flipAnim 0→1）
  const flipAnim = useRef(new Animated.Value(0)).current;
  const [flip, setFlip] = useState(null); // {dir, snap, plan, key}
  const flipKeyRef = useRef(0);
  const dragOffsetRef = useRef(0); // 横滑跟手当前偏移（松手吸附继承）
  const [dragDir, setDragDir] = useState(0); // 拖动窥视相邻页方向
  // v0.4.8 选区重构：正文按字形簇逐片段渲染，每片段 onLayout 记录真实矩形，
  // 落点/手柄/高亮全部查真实帧（旧版行矩形+字宽估算推列，混排必然漂移）。
  const segFramesRef = useRef(new Map()); // key -> {para,start,end,rect(相对行容器)}
  const rowFramesRef = useRef(new Map()); // rowKey -> {x,y}
  const [layoutVersion, setLayoutVersion] = useState(0);
  const layoutRafRef = useRef(null);
  const scheduleLayoutUpdate = () => {
    if (layoutRafRef.current) return;
    layoutRafRef.current = requestAnimationFrame(() => {
      layoutRafRef.current = null;
      setLayoutVersion(v => v + 1);
    });
  };
  const registerRowFrame = (rowKey, f) => {
    const prev = rowFramesRef.current.get(rowKey);
    if (prev && Math.abs(prev.x - f.x) < 0.5 && Math.abs(prev.y - f.y) < 0.5) return;
    rowFramesRef.current.set(rowKey, { x: f.x, y: f.y });
    scheduleLayoutUpdate();
  };
  const registerSegFrame = (key, seg, f) => {
    const prev = segFramesRef.current.get(key);
    if (prev && Math.abs(prev.rect.x - f.x) < 0.5 && Math.abs(prev.rect.y - f.y) < 0.5 &&
        Math.abs(prev.rect.w - f.width) < 0.5 && Math.abs(prev.rect.h - f.height) < 0.5) return;
    segFramesRef.current.set(key, {
      para: seg.para, start: seg.start, end: seg.end,
      rect: { x: f.x, y: f.y, w: f.width, h: f.height },
    });
    scheduleLayoutUpdate();
  };
  const pageOriginRef = useRef({ x: 0, y: 0 }); // 阅读容器在屏幕上的原点（坐标校准）
  const pageBoxRef = useRef(null);
  // 文字选区（微信读书式）：长按出现选区+双手柄，松手出菜单；点已划线出改色菜单
  const [selection, setSelectionState] = useState(null);
  const selectionRef = useRef(null);
  const setSelection = range => { selectionRef.current = range; setSelectionState(range); };
  const [selMenu, setSelMenu] = useState(null); // selection | highlight
  const [activeNoteId, setActiveNoteId] = useState(null);
  const [showColors, setShowColors] = useState(false);
  const [showSelMore, setShowSelMore] = useState(false);
  const [quoteCard, setQuoteCard] = useState(null); // 金句卡片预览 {text}
  const quoteRef = useRef(null);
  const [dragPoint, setDragPoint] = useState(null); // 放大镜反馈位置
  const [zoomImage, setZoomImage] = useState(null); // 点击放大的图片名
  const imageUri = name => FileSystem.documentDirectory + 'images/' + book.id + '/' + name;
  const selectingRef = useRef(false); // 长按拖选进行中
  const anchorRef = useRef(null);    // 长按落点（拖选锚点）
  const clearSelection = () => { setSelection(null); setSelMenu(null); setActiveNoteId(null); setShowColors(false); setShowSelMore(false); setDragPoint(null); };
  const viewableRef = useRef([]); // 滚动模式可见段落
  const longPressTimerRef = useRef(null);
  useEffect(() => {
    Animated.timing(barAnim, { toValue: showBars ? 1 : 0, duration: 220, useNativeDriver: true }).start();
  }, [showBars, barAnim]);

  const dualPage = !!settings.featDualPage && layout.w > layout.h && readMode === 'page';
  const pages = useMemo(() => {
    const marginH = settings.marginH ?? READER_LAYOUT.marginH;
    const effW = dualPage ? layout.w / 2 : layout.w;
    // 宋体字形略宽、黑体略窄，按字体档位微调每行字数估算
    const charFactor = settings.fontFamily === 'serif' ? 1.0 : 0.99;
    const charsPerLine = Math.max(8,
      Math.floor((effW - marginH * 2) / (settings.fontSize * charFactor)));
    const linePx = settings.fontSize * settings.lineHeight;
    // 微信读书式版式：容量按实际可用高度精确折算（小数行），首页标题按实际
    // 占高 46pt 折算，页底留白控制在约 1.5 行内（见 READER_LAYOUT/pageCapacity）
    const { linesPerPage, firstPageLines } =
      pageCapacity(layout.h, settings.fontSize, settings.lineHeight);
    const opts = {
      charsPerLine, linesPerPage, firstPageLines,
      imageLines: Math.ceil(248 / linePx),
      paraGapLines: (settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing) / linePx,
    };
    const sig = [charsPerLine, linesPerPage.toFixed(2), opts.paraGapLines.toFixed(2)].join('|');
    pageOptsRef.current = { opts, sig }; // 相邻章窥视/快照复用同一分页参数
    const cache = pageCacheRef.current;
    const getPages = idx => {
      const k = idx + '|' + sig;
      if (!cache.has(k)) {
        if (cache.size > 12) cache.clear();
        cache.set(k, paginateChapter(content.chapters[idx].paragraphs, opts));
      }
      return cache.get(k);
    };
    // 预加载上下章分页，跨章翻页无缝不卡顿
    if (chapter > 0) getPages(chapter - 1);
    if (chapter < content.chapters.length - 1) getPages(chapter + 1);
    return getPages(chapter);
  }, [ch, content, chapter, layout, dualPage, settings.fontSize, settings.lineHeight, settings.marginH, settings.paraSpacing, settings.fontFamily]);

  // 位置→页码同步：当前页已含位置段落（含跨页续段）则不动页码，
  // 否则手动翻到续段开头的页会被拉回上一页（「翻两次才生效」根因）；
  // 朗读推进/目录/搜索/书签等外部跳转时段落不在当前页，正常跳页；切章强制同步。
  useEffect(() => {
    if (readMode !== 'page') return;
    const force = syncChapterRef.current !== chapter;
    syncChapterRef.current = chapter;
    setPage(prev => resolvePageSync(pages, paragraph, prev, { force }));
    // setPage 为 ref 同步的稳定包装，不入依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, paragraph, chapter, readMode]);

  // 改字号/行距/边距/切模式重分页后按段落字符偏移锚定恢复，不跳章首
  const prevPagesRef = useRef(null);
  useEffect(() => {
    if (readMode !== 'page') return;
    const prev = prevPagesRef.current;
    prevPagesRef.current = pages;
    if (!prev || prev === pages) return;
    const a = pageAnchorRef.current;
    if (a.chapter === chapter) setPage(pageOfAnchor(pages, a.para, a.offset));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, chapter, readMode]);

  const pageItems = pages[page]?.items || [];
  const chapterHighlights = useMemo(
    () => (book.notes || []).filter(n => n.kind === 'highlight' && n.chapter === chapter),
    [book.notes, chapter]);
  // 当前页片段真实帧索引（分页模式，坐标=阅读容器坐标）
  const pageIndex = useMemo(() => {
    const segs = [];
    pageItems.forEach((it, i) => {
      if (isImagePara(it.text)) return;
      const rowKey = 'p' + page + ':' + i;
      const row = rowFramesRef.current.get(rowKey);
      if (!row) return;
      for (const seg of segmentText(it.text)) {
        const f = segFramesRef.current.get(rowKey + ':' + seg.start);
        if (!f) continue;
        segs.push({
          para: it.para, start: it.start + seg.start, end: it.start + seg.end,
          rect: { x: row.x + f.rect.x, y: row.y + f.rect.y, w: f.rect.w, h: f.rect.h },
        });
      }
    });
    return buildSegmentIndex(segs);
    // layoutVersion 变化即帧更新后重建索引
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageItems, page, layoutVersion]);
  // 滚动模式片段真实帧索引（坐标=内容坐标，显示时减 scrollY）
  const [scrollY, setScrollY] = useState(0);
  const scrollOffsetRef = useRef(0);
  const listOriginRef = useRef({ x: 0, y: 0 });
  const listBoxRef = useRef(null);
  const [selecting, setSelecting] = useState(false);
  const scrollIndex = useMemo(() => {
    const segs = [];
    ch.paragraphs.forEach((text, para) => {
      if (isImagePara(text)) return;
      const rowKey = 's' + para;
      const row = rowFramesRef.current.get(rowKey);
      if (!row) return;
      for (const seg of segmentText(text)) {
        const f = segFramesRef.current.get(rowKey + ':' + seg.start);
        if (!f) continue;
        segs.push({
          para, start: seg.start, end: seg.end,
          rect: { x: row.x + f.rect.x, y: row.y + f.rect.y, w: f.rect.w, h: f.rect.h },
        });
      }
    });
    return buildSegmentIndex(segs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch, layoutVersion]);
  const activeIndex = readMode === 'page' ? pageIndex : scrollIndex;
  const toDisplayRects = rects => (readMode === 'page'
    ? rects
    : rects.map(r => ({ ...r, y: r.y - scrollY })));
  const highlightRects = useMemo(() => chapterHighlights.map(note => ({
    note,
    rects: toDisplayRects(rangeRectsFromSegments(activeIndex, highlightRange(note, ch.paragraphs))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })), [chapterHighlights, activeIndex, ch, scrollY, readMode]);
  const selectionRects = useMemo(
    () => (selection ? toDisplayRects(rangeRectsFromSegments(activeIndex, selection)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, activeIndex, scrollY, readMode]);
  // 手势回调里用的最新值 refs
  const selCtxRef = useRef({});
  selCtxRef.current = { index: activeIndex, paragraphs: ch.paragraphs, highlightRects, readMode };
  useEffect(() => { clearSelection(); }, [chapter]); // 切章清选区
  useEffect(() => {
    // 翻页/改字号/改行距/改边距：帧失效重测；选区偏移本身保留（刷新不丢选区）
    segFramesRef.current = new Map();
    rowFramesRef.current = new Map();
    scheduleLayoutUpdate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, chapter, layout.w, layout.h, settings.fontSize, settings.lineHeight,
      settings.marginH, settings.fontFamily, settings.fontWeight, readMode]);

  const chapterChars = useMemo(
    () => content.chapters.map(c => c.paragraphs.reduce((n, p) => n + p.length, 0)),
    [content]);
  const totalParas = useMemo(
    () => content.chapters.reduce((n, c) => n + c.paragraphs.length, 0), [content]);
  const doneParas = useMemo(() => {
    let n = paragraph;
    for (let i = 0; i < chapter; i++) n += content.chapters[i].paragraphs.length;
    return n;
  }, [content, chapter, paragraph]);
  const percent = totalParas ? Math.round((doneParas / totalParas) * 100) : 0;


  // 滚动定位：切章确定性重置（无动画），朗读跟随只在同章段落变化时平滑滚动。
  // 旧逻辑切章后对新章做 animated scrollToIndex，从旧 offset 长距离向上滚，体验很差。
  useEffect(() => {
    const prev = prevPosRef.current;
    const chapterChanged = prev.chapter !== chapter;
    prevPosRef.current = { chapter, paragraph };
    if (readMode !== 'scroll') return;
    if (chapterChanged) {
      programmaticRef.current = Date.now() + 400;
      offsetRef.current = 0;
      requestAnimationFrame(() => {
        if (paragraph <= 0) {
          listRef.current?.scrollToOffset({ offset: 0, animated: false });
        } else {
          listRef.current?.scrollToIndex({ index: paragraph, animated: false, viewPosition: 0.1 });
        }
      });
    } else if (syncOn && playing && prev.paragraph !== paragraph) {
      programmaticRef.current = Date.now() + 400;
      listRef.current?.scrollToIndex({ index: paragraph, animated: true, viewPosition: 0.3 });
    }
  }, [paragraph, chapter, playing, readMode, syncOn]);

  useEffect(() => { pageAnim.setValue(0); }, [chapter, readMode]); // 切章/切模式偏移清零
  const jump = (c, p) => {
    pageAnchorRef.current = { chapter: c, para: p, offset: 0 };
    onPositionChange && onPositionChange({ chapter: c, paragraph: p });
  };
  const prevChapter = () => chapter > 0 && jump(chapter - 1, 0);
  const nextChapter = () => chapter < content.chapters.length - 1 && jump(chapter + 1, 0);

  const pageAnimRef = useRef(null);
  const resetPageAnim = (duration = 200) => {
    // 单一动画所有者：先停旧动画再回正，回调无论完成/被打断都精确归零，
    // 杜绝双 timing 竞争导致页面偏左卡在中间偏移（v0.5.5 彻底修复）
    if (pageAnimRef.current) pageAnimRef.current.stop();
    setDragDir(0);
    const anim = Animated.timing(pageAnim,
      { toValue: 0, duration, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    pageAnimRef.current = anim;
    anim.start(() => {
      pageAnim.setValue(0); dragOffsetRef.current = 0;
      if (pageAnimRef.current === anim) pageAnimRef.current = null;
    });
  };
  // 旧页快照（纯文本渲染，不注册选区帧）：翻页时作为滑出层
  const snapshotOf = (title, paragraphs, pg, items, dualItems, total) => ({
    title, paragraphs, page: pg, items, dualItems,
    footerLeft: '全书 ' + percent + '%',
    footerRight: clock + ' · ' + (pg + 1) + '/' + total + ' 页',
  });
  const currentSnapshot = () => snapshotOf(ch.title, ch.paragraphs, pageRef.current,
    pages[pageRef.current]?.items || [],
    dualPage ? (pages[pageRef.current + 1]?.items || []) : null, pages.length);
  // 相邻页快照（横滑窥视层）：同章取相邻页，跨章用同一分页参数算首/末页
  const adjacentSnapshot = dir => {
    const step = dualPage ? 2 : 1;
    const target = pageRef.current + dir * step;
    if (target >= 0 && target < pages.length) {
      return snapshotOf(ch.title, ch.paragraphs, target, pages[target]?.items || [],
        dualPage ? (pages[target + 1]?.items || []) : null, pages.length);
    }
    const ci = chapter + dir;
    if (ci < 0 || ci >= content.chapters.length || !pageOptsRef.current) return null;
    const { opts, sig } = pageOptsRef.current;
    const cache = pageCacheRef.current;
    const k = ci + '|' + sig;
    if (!cache.has(k)) cache.set(k, paginateChapter(content.chapters[ci].paragraphs, opts));
    const other = cache.get(k);
    const pg = dir > 0 ? 0 : Math.max(0, other.length - (dualPage ? 2 : 1));
    return snapshotOf(content.chapters[ci].title, content.chapters[ci].paragraphs,
      pg, other[pg]?.items || [],
      dualPage ? (other[pg + 1]?.items || []) : null, other.length);
  };
  const startFlip = (dir, snap) => {
    // v0.5.6：旧页滑出 + 新页视差滑入；快速连翻先收尾上一动画再起新翻，
    // 快照取当前活页（上一翻的目标页），不卡中间、不重影
    if (pageAnimRef.current) pageAnimRef.current.stop();
    const plan = flipPlan(dir, layout.w || SCREEN_W, dragOffsetRef.current);
    dragOffsetRef.current = 0; // 已折算进计划，连翻不重复继承
    const key = ++flipKeyRef.current;
    setDragDir(0);
    setFlip({ dir, snap, plan, key });
    flipAnim.setValue(0);
    Animated.timing(flipAnim, {
      toValue: 1, duration: plan.duration,
      easing: Easing.out(Easing.cubic), useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && flipKeyRef.current === key) {
        setFlip(null); pageAnim.setValue(0); dragOffsetRef.current = 0;
      }
    });
  };
  const turnPage = (dir, opts = {}) => {
    if (!opts.keepSelection) clearSelection();
    const snap = currentSnapshot(); // 换页前先拍旧页
    // 用 pageRef 取最新页码：一次手势翻一页，连续手势不依赖渲染时序
    const target = dualPage
      ? (() => {
          const next = pageRef.current + dir * 2;
          if (next >= pages.length) return { kind: 'nextChapter' };
          if (next < 0) return { kind: 'prevChapter' };
          return { kind: 'page', page: next };
        })()
      : turnTarget(pageRef.current, dir, pages.length);
    if (target.kind === 'page') {
      setPage(target.page);
      startFlip(dir, snap);
      const a = anchorOfPage(pages, target.page);
      pageAnchorRef.current = { chapter, para: a.para, offset: a.offset };
      jump(chapter, firstParaOfPage(pages, target.page));
    } else if (target.kind === 'nextChapter') {
      if (chapter < content.chapters.length - 1) { nextChapter(); startFlip(dir, snap); }
      else resetPageAnim();
    } else if (chapter > 0) {
      const prevParas = content.chapters[chapter - 1].paragraphs.length;
      jump(chapter - 1, Math.max(0, prevParas - 1));
      startFlip(dir, snap);
    } else resetPageAnim();
  };
  const turnRef = useRef(turnPage);
  turnRef.current = turnPage;

  // 手势统一判定（分页模式）：短按=点按（左/右翻页、中央呼出工具栏、点已划线出菜单）；
  // 横向滑动=翻页；长按450ms=进入文字选区（微信读书式，拖动调整、松手出菜单）。
  // 段落 Text 不挂 onPress/onLongPress，否则抢占 responder（旧版点按不灵根因之一）。
  // 旧划线根因：只有整段划线、无选区/手柄/偏移，excerpt 截断且整段底纹，还原必然不准。
  const menuRef = useRef(null);
  const startSelectionAt = (px, py) => {
    const { x, y } = toLocalPoint(px, py, pageOriginRef.current);
    setDragPoint({ x, y });
    const ctx = selCtxRef.current;
    const pos = pointToSegmentOffset(ctx.index, x, y);
    if (!pos) return;
    anchorRef.current = pos;
    selectingRef.current = true;
    setSelecting(true);
    setActiveNoteId(null);
    setSelMenu(null);
    setSelection(expandSelection(ctx.paragraphs, pos));
  };
  const edgeTurnRef = useRef(0);
  const maybeEdgeTurn = x => {
    // 拖选到页边缘自动翻页，选区锚点保留，实现跨页选择
    const now = Date.now();
    if (now - edgeTurnRef.current < 650) return;
    if (x > layout.w - 20 && pageRef.current < pages.length - 1) {
      edgeTurnRef.current = now; turnRef.current(1, { keepSelection: true });
    } else if (x < 20 && pageRef.current > 0) {
      edgeTurnRef.current = now; turnRef.current(-1, { keepSelection: true });
    }
  };
  const dragSelectionTo = (px, py) => {
    const { x, y } = toLocalPoint(px, py, pageOriginRef.current);
    setDragPoint({ x, y });
    maybeEdgeTurn(x);
    const ctx = selCtxRef.current;
    const pos = pointToSegmentOffset(ctx.index, x, y);
    if (pos && anchorRef.current) setSelection(normalizeSelection(anchorRef.current, pos));
  };
  const selGestureRef = useRef({});
  selGestureRef.current = { startSelectionAt, dragSelectionTo };

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (_, g) => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        selGestureRef.current.startSelectionAt(g.x0, g.y0);
      }, 450);
    },
    onPanResponderMove: (_, g) => {
      if (selectingRef.current) {
        selGestureRef.current.dragSelectionTo(g.moveX, g.moveY);
        return;
      }
      if (Math.abs(g.dx) > 12 || Math.abs(g.dy) > 12) {
        if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      }
      if (Math.abs(g.dx) > Math.abs(g.dy) && g.x0 > 28) {
        // 横滑 1:1 跟手（左边缘 28px 让给右滑返回，不拖页不窥视），
        // 底层露出相邻页窥视层，松手吸附翻页或回正
        const off = dragOffset(g.dx, SCREEN_W);
        dragOffsetRef.current = off;
        pageAnim.setValue(off);
        const pd = peekDir(g.dx);
        setDragDir(prev => (prev === pd ? prev : pd));
      }
    },
    onPanResponderRelease: (_, g) => {
      const wasLong = !longPressTimerRef.current;
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      if (selectingRef.current) {
        // 长按拖选松手：弹出选区菜单（划线多色/笔记/复制/AI解释）
        selectingRef.current = false;
        setSelecting(false);
        setDragPoint(null);
        setSelMenu('selection');
        resetPageAnim(200);
        return;
      }
      const action = classifyPageGesture({
        dx: g.dx, dy: g.dy, vx: g.vx, x0: g.x0, width: SCREEN_W, wasLong,
      });
      const isTap = Math.abs(g.dx) < 12 && Math.abs(g.dy) < 12 && !wasLong;
      if (isTap) {
        // 点已划线：优先出划线菜单（改色/删/复制/笔记），不翻页
        const lp = toLocalPoint(g.x0, g.y0, pageOriginRef.current);
        const hit = selCtxRef.current.highlightRects
          .find(h => hitTestRects(h.rects, lp.x, lp.y));
        if (hit) {
          setActiveNoteId(hit.note.id);
          setSelection(highlightRange(hit.note, selCtxRef.current.paragraphs));
          setSelMenu('highlight');
          return;
        }
        if (selectionRef.current) { clearSelection(); return; } // 点空白取消选区
      }
      if (isEdgeSwipeBack(g)) { onBack && onBack(); resetPageAnim(200); }
      else if (action === 'next') turnRef.current(1); // turnPage 内已回正，不再叠加动画
      else if (action === 'prev') turnRef.current(-1);
      else { if (action === 'bars') setShowBars(v => !v); resetPageAnim(200); }
    },
    onPanResponderTerminate: () => {
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      if (selectingRef.current) { selectingRef.current = false; setSelecting(false); setSelMenu('selection'); }
      resetPageAnim(200);
    },
  }), [pageAnim]);

  // 滚动模式手势：短按点按（中央工具栏/左右滚屏/点划线菜单/点空白清选区）；
  // 长按进入真选区（真实帧命中，跨行跨段），拖动调整、松手出菜单，选区中禁滚动防偏移。
  const scrollPoint = (pageX, pageY) => ({
    x: pageX - listOriginRef.current.x,
    y: pageY - listOriginRef.current.y + scrollOffsetRef.current, // 内容坐标
  });
  const onTouchStart = e => {
    const { pageX, pageY } = e.nativeEvent;
    touchRef.current = { x: pageX, y: pageY, t: Date.now(), moved: false };
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      const pt = scrollPoint(pageX, pageY);
      const ctx = selCtxRef.current;
      const pos = pointToSegmentOffset(ctx.index, pt.x, pt.y);
      if (!pos) return;
      anchorRef.current = pos;
      selectingRef.current = true;
      setSelecting(true);
      setActiveNoteId(null);
      setSelMenu(null);
      setDragPoint({ x: pt.x, y: pt.y - scrollOffsetRef.current });
      setSelection(expandSelection(ctx.paragraphs, pos));
    }, 450);
  };
  const onTouchMove = e => {
    const s0 = touchRef.current;
    if (!s0) return;
    const { pageX, pageY } = e.nativeEvent;
    if (selectingRef.current) {
      const pt = scrollPoint(pageX, pageY);
      setDragPoint({ x: pt.x, y: pt.y - scrollOffsetRef.current });
      const pos = pointToSegmentOffset(selCtxRef.current.index, pt.x, pt.y);
      if (pos && anchorRef.current) {
        setSelection(normalizeSelection(anchorRef.current, pos));
      }
      return;
    }
    if (Math.abs(pageX - s0.x) > 12 || Math.abs(pageY - s0.y) > 12) {
      s0.moved = true;
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    }
  };
  const onTouchEnd = e => {
    const s0 = touchRef.current;
    touchRef.current = null;
    const wasLong = !longPressTimerRef.current;
    if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    if (selectingRef.current) {
      selectingRef.current = false;
      setSelecting(false);
      setDragPoint(null);
      setSelMenu('selection');
      return;
    }
    if (!s0 || s0.moved || wasLong) return;
    if (Date.now() - s0.t > 300) return;
    const x = e.nativeEvent.pageX;
    const lp = { x: x - listOriginRef.current.x, y: e.nativeEvent.pageY - listOriginRef.current.y };
    const hit = selCtxRef.current.highlightRects.find(h => hitTestRects(h.rects, lp.x, lp.y));
    if (hit) {
      setActiveNoteId(hit.note.id);
      setSelection(highlightRange(hit.note, selCtxRef.current.paragraphs));
      setSelMenu('highlight');
      return;
    }
    if (selectionRef.current) { clearSelection(); return; }
    if (x < SCREEN_W * 0.3) {
      listRef.current?.scrollToOffset({ offset: Math.max(0, offsetRef.current - SCREEN_H * 0.8), animated: true });
    } else if (x > SCREEN_W * 0.7) {
      listRef.current?.scrollToOffset({ offset: offsetRef.current + SCREEN_H * 0.8, animated: true });
    } else {
      setShowBars(v => !v);
    }
  };
  const onTouchCancel = () => {
    touchRef.current = null;
    if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    if (selectingRef.current) {
      selectingRef.current = false; setSelecting(false); setDragPoint(null); setSelMenu('selection');
    }
  };

  const addBookmark = async () => {
    const marks = [...(book.bookmarks || [])];
    if (marks.some(m => m.chapter === chapter && m.paragraph === paragraph)) {
      Alert.alert('书签已存在', '当前位置已经有书签了');
      return;
    }
    marks.push({ chapter, paragraph, at: Date.now(),
                 excerpt: (ch.paragraphs[paragraph] || '').slice(0, 60) });
    const updated = await updateBook(book.id, { bookmarks: marks });
    if (updated) onBookChange(updated);
    Alert.alert('书签已添加', `${ch.title} · 第 ${paragraph + 1} 段`);
  };

  const deleteBookmark = async idx => {
    const marks = (book.bookmarks || []).filter((_, i) => i !== idx);
    const updated = await updateBook(book.id, { bookmarks: marks });
    if (updated) onBookChange(updated);
  };

  const notes = book.notes || [];
  const highlightedParas = useMemo(() => {
    const set = new Set();
    notes.forEach(n => { if (n.kind === 'highlight' && n.chapter === chapter) set.add(n.paragraph); });
    return set;
  }, [notes, chapter]);

  // 复制到剪贴板（RN 内置 Clipboard，现有能力不加原生依赖）+ 成功提示
  const copyText = (label, value) => {
    if (!value) { Alert.alert('无可复制内容'); return; }
    Clipboard.setString(value);
    Alert.alert('已复制', label + '已复制到剪贴板');
  };
  // v0.4 划词词典/生词/金句
  const lookupSelection = () => {
    const t = selectionText(ch.paragraphs, selection).trim();
    if (t.length > 12 || /[。！？；]/.test(t)) {
      Alert.alert('选区太长', '词典适合查单个词，建议缩小选区选词，或用 AI 解释整句。', [
        { text: 'AI 解释', onPress: () => { clearSelection(); onAiExplain && onAiExplain(t); } },
        { text: '关闭', style: 'cancel' },
      ]);
      return;
    }
    const hit = lookupWord(t);
    if (hit) {
      Alert.alert(hit.word, hit.meaning + '\n（离线词典）', [
        { text: '加入生词本', onPress: () => addSelectionToVocab(hit) },
        { text: 'AI 解释', onPress: () => { clearSelection(); onAiExplain && onAiExplain(t); } },
        { text: '关闭', style: 'cancel' },
      ]);
    } else {
      Alert.alert('离线词典未收录', '「' + t.slice(0, 30) + '」不在离线词典中，可用 AI 解释。', [
        { text: 'AI 解释', onPress: () => { clearSelection(); onAiExplain && onAiExplain(t); } },
        { text: '关闭', style: 'cancel' },
      ]);
    }
  };
  const addSelectionToVocab = async hit => {
    const t = selectionText(ch.paragraphs, selection).trim();
    const entry = hit || lookupWord(t) || { word: t, meaning: '' };
    const list = addVocab(await loadVocab(), {
      word: entry.word, meaning: entry.meaning,
      context: t, bookTitle: book.title,
    });
    await saveVocab(list);
    Alert.alert('已加入生词本', entry.word);
    clearSelection();
  };
  const quoteSelection = () => {
    const t = selectionText(ch.paragraphs, selection).trim();
    clearSelection();
    setQuoteCard({ text: t }); // 先预览卡片，再导出 PNG（旧版分享 805 字节 SVG 多数应用打不开）
  };
  const exportQuotePng = async () => {
    try {
      const uri = await captureRef(quoteRef, {
        format: 'png', quality: 1, result: 'tmpfile', width: 1080,
      });
      await Share.share({ title: '金句卡片', url: uri, message: quoteCard.text });
    } catch (e) {
      // 渲染失败回退 SVG，不假装导出成功
      const uri = FileSystem.cacheDirectory + 'quote-card.svg';
      await FileSystem.writeAsStringAsync(uri, quoteCardSvg(quoteCard.text, book.title, book.author));
      await Share.share({ title: '金句卡片', url: uri, message: quoteCard.text });
    }
  };

  // 笔记/划线/书签条目复制：原文摘录 + 笔记内容（有则一并）
  const copyNoteItem = item => {
    const label = item.kind === 'highlight' ? '划线内容'
      : item.kind === 'bookmark' ? '书签原文' : '笔记';
    copyText(label, [item.excerpt, item.text].filter(Boolean).join('\n'));
  };

  // ---- 选区/划线菜单动作（偏移定位持久化：章节+段落+起止偏移） ----
  const activeNote = notes.find(n => n.id === activeNoteId) || null;
  const createHighlight = async (colorKey, noteText = '') => {
    const range = selectionRef.current;
    if (!range) return;
    const text = selectionText(ch.paragraphs, range);
    const u = await addNote(book.id, {
      kind: 'highlight', chapter,
      paragraph: range.startPara, startOffset: range.startOffset,
      endParagraph: range.endPara, endOffset: range.endOffset,
      color: colorKey, excerpt: text, text: noteText, // excerpt 存全文，复制划线逐字一致
    });
    if (u) onBookChange(u);
    clearSelection();
  };
  const promptSelectionNote = () => {
    const range = selectionRef.current;
    if (!range) return;
    Alert.prompt('写笔记', selectionText(ch.paragraphs, range).slice(0, 60), async noteText => {
      if (noteText) await createHighlight('gold', noteText);
    }, 'plain-text');
  };
  const recolorHighlight = async colorKey => {
    if (!activeNote) return;
    const u = await updateNote(book.id, activeNote.id, { color: colorKey });
    if (u) onBookChange(u);
  };
  const promptHighlightNote = () => {
    if (!activeNote) return;
    Alert.prompt('笔记', (activeNote.excerpt || '').slice(0, 60), async noteText => {
      const u = await updateNote(book.id, activeNote.id, { text: noteText || '' });
      if (u) onBookChange(u);
    }, 'plain-text', activeNote.text || '');
  };
  const deleteHighlight = async () => {
    if (!activeNote) return;
    const u = await deleteNote(book.id, activeNote.id);
    if (u) onBookChange(u);
    clearSelection();
  };
  const listenFromSelection = async () => {
    const range = selectionRef.current;
    if (!range) return;
    clearSelection();
    // 「听当前」是明确动作：把听书位置移到选区段并播放，不动阅读位置
    if (onListenAt) await onListenAt(chapter, range.startPara);
    else { await jump(chapter, range.startPara); if (!playing) onTogglePlay && onTogglePlay(); }
  };
  // 手柄拖动：which='start'|'end'，拖动精确调整起止字（跨行跨段）
  const dragHandle = (which, x, y) => {
    setDragPoint({ x, y });
    const range = selectionRef.current;
    if (!range) return;
    if (readMode === 'page') maybeEdgeTurn(x);
    const ctx = selCtxRef.current;
    // 滚动模式手柄坐标是显示坐标，查帧前换算回内容坐标
    const cy = readMode === 'page' ? y : y + scrollOffsetRef.current;
    const pos = pointToSegmentOffset(ctx.index, x, cy);
    if (!pos) return;
    const other = which === 'start' ? rangeEnd(range) : rangeStart(range);
    setSelection(normalizeSelection(pos, other));
  };
  const dragHandleRef = useRef(dragHandle);
  dragHandleRef.current = dragHandle;

  const paragraphMenu = (index, text) => {
    const existing = notes.find(n => n.kind === 'highlight' && n.chapter === chapter && n.paragraph === index);
    const noteEntry = [...notes].reverse()
      .find(n => n.kind !== 'highlight' && n.chapter === chapter && n.paragraph === index && n.text);
    Alert.alert('第 ' + (index + 1) + ' 段', text.slice(0, 80) + (text.length > 80 ? '…' : ''), [
      existing
        ? { text: '取消划线', onPress: async () => {
            const u = await deleteNote(book.id, existing.id); if (u) onBookChange(u); } }
        : { text: '划线标记', onPress: async () => {
            const u = await addNote(book.id, { kind: 'highlight', chapter, paragraph: index,
              startOffset: 0, endParagraph: index, endOffset: text.length, color: 'gold',
              excerpt: text, text: '' }); if (u) onBookChange(u); } },
      { text: '写笔记', onPress: () => {
          Alert.prompt('写笔记', text.slice(0, 60), async noteText => {
            if (!noteText) return;
            const u = await addNote(book.id, { kind: 'note', chapter, paragraph: index,
              excerpt: text.slice(0, 120), text: noteText });
            if (u) onBookChange(u);
          }, 'plain-text');
        } },
      { text: '复制原文', onPress: () => copyText('段落原文', text) },
      ...(existing
        ? [{ text: '复制划线内容', onPress: () => copyText('划线内容', existing.excerpt || text) }]
        : []),
      ...(noteEntry
        ? [{ text: '复制笔记', onPress: () => copyText('笔记', noteEntry.text) }]
        : []),
      { text: 'AI 解释', onPress: () => onAiExplain && onAiExplain(text) },
      { text: '取消', style: 'cancel' },
    ]);
  };

  menuRef.current = idx => paragraphMenu(idx, ch.paragraphs[idx] || '');

  const searchResults = useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return [];
    const out = [];
    content.chapters.forEach((c, ci) => {
      c.paragraphs.forEach((p, pi) => {
        const at = p.indexOf(q);
        if (at >= 0 && out.length < 200) {
          out.push({ chapter: ci, paragraph: pi, chapterTitle: c.title,
                     snippet: '…' + p.slice(Math.max(0, at - 18), at + q.length + 30) + '…' });
        }
      });
    });
    return out;
  }, [query, content]);

  // 当前段落不做块状高亮（用户明确不要「选中状态」）；仅朗读中以文字颜色轻量提示，
  // 自动翻页/滚动跟随保留。用户主动划线仍保留金色底纹，与当前段落提示区分。
  const headingScale = [1, 1.35, 1.2, 1.1];
  const paraTextStyleFor = (paragraphs, index) => [styles.para, {
    color: theme.text,
    fontSize: settings.fontSize * headingScale[headingLevel(paragraphs[index])],
    lineHeight: settings.fontSize * settings.lineHeight,
    fontFamily: fontFamilyOf(settings),
    fontWeight: headingLevel(paragraphs[index]) ? '700' : (settings.fontWeight || '400'),
    textAlign: 'justify',
    marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing,
  }];
  const paraTextStyle = index => [...paraTextStyleFor(ch.paragraphs, index), {
    color: index === listenPara ? theme.accent : theme.text,
    backgroundColor: readMode === 'scroll' && highlightedParas.has(index) ? 'rgba(196,154,76,0.35)' : 'transparent',
  }];

  // 颜色自定义：草稿即时预览，保存才落盘生效；非法十六进制不保存并提示
  const baseTheme = THEMES[settings.theme] || THEMES.paper;
  const previewBg = normalizeHex(colorDraft.bg) || baseTheme.bg;
  const previewText = normalizeHex(colorDraft.text) || baseTheme.text;
  const colorDirty = (normalizeHex(colorDraft.bg) || '') !== (settings.bgCustom || '') ||
    (normalizeHex(colorDraft.text) || '') !== (settings.textCustom || '');
  const previewContrast = contrastRatio(previewBg, previewText);
  const pickColor = (kind, key) => {
    // 色块点击实时生效并自动保存，不再有未保存/保存按钮
    setColorMsg('');
    setColorDraft(d => ({ ...d, [kind]: key, [kind + 'Hex']: key }));
    onSettingsChange({ ...settings, [kind === 'bg' ? 'bgCustom' : 'textCustom']: key });
  };
  const confirmHex = kind => {
    const v = normalizeHex(colorDraft[kind + 'Hex']);
    if (v === null) { setColorMsg('颜色格式不对：请输入 #RRGGBB（如 #F7F3EA），或留空跟随主题'); return; }
    pickColor(kind, v);
    setColorMsg('✓ 已生效');
  };
  const typeColorHex = (kind, value) => {
    setColorMsg('');
    const norm = normalizeHex(value);
    setColorDraft(d => ({
      ...d, [kind + 'Hex']: value,
      [kind]: norm === null ? d[kind] : norm, // 输入合法才更新预览，非法保留上次预览
    }));
  };

  // 字形片段行：逐簇渲染并记录真实帧（选区命中/高亮的唯一几何来源）
  const segStyle = index => {
    const hl = headingLevel(ch.paragraphs[index]);
    return {
      color: index === listenPara ? theme.accent : theme.text,
      fontSize: settings.fontSize * [1, 1.35, 1.2, 1.1][hl],
      lineHeight: settings.fontSize * settings.lineHeight * (hl ? 1.25 : 1),
      fontFamily: fontFamilyOf(settings),
      fontWeight: hl ? '700' : (settings.fontWeight || '400'),
      textAlign: 'justify',
    };
  };
  const renderSegments = (rowKey, para, text, baseOffset) => (
    <View key={rowKey} style={styles.segRow}>
      {segmentText(text).map(seg => (
        <SegmentText key={rowKey + ':' + seg.start}
          text={seg.text} style={segStyle(para)}
          onSegLayout={f => registerSegFrame(rowKey + ':' + seg.start,
            { para, start: baseOffset + seg.start, end: baseOffset + seg.end }, f)} />
      ))}
    </View>
  );

  // 快照页纯文本渲染（窥视层/滑出层共用，不注册选区帧、不挂手势）
  const renderPlainPage = snap => (
    <View pointerEvents="none" style={{ flex: 1, width: layout.w || SCREEN_W,
      backgroundColor: theme.bg,
      paddingLeft: Math.max(18, settings.marginH ?? READER_LAYOUT.marginH),
      paddingRight: snap.dualItems ? layout.w / 2 + 12
        : Math.max(18, settings.marginH ?? READER_LAYOUT.marginH),
      paddingTop: READER_LAYOUT.topPad, paddingBottom: READER_LAYOUT.bottomReserve }}>
      {snap.page === 0 && (
        <Text style={[styles.chapterTitle, { color: theme.text, marginBottom: 16 }]}
          numberOfLines={2}>{snap.title}</Text>
      )}
      {snap.items.map((it, i) => (it.para === 0 && it.first && isDupTitle(it.text, snap.title)) ? null
        : isImagePara(it.text) ? (
        <Image key={'snap-img-' + i} source={{ uri: imageUri(imageParaName(it.text)) }}
          style={{ width: '100%', height: 240, borderRadius: 12, backgroundColor: theme.bg,
            marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing }}
          resizeMode="contain" />
      ) : (
        <Text key={'snap-' + i} style={[...paraTextStyleFor(snap.paragraphs, it.para), {
          marginTop: it.first && headingLevel(it.text) ? 18 : 0,
          marginBottom: it.last ? (settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing) : 0,
        }]}>{it.text}</Text>
      ))}
      {!!snap.dualItems && (
        <View style={{ position: 'absolute', top: READER_LAYOUT.topPad,
          bottom: READER_LAYOUT.bottomReserve, left: layout.w / 2 + 12,
          right: settings.marginH ?? READER_LAYOUT.marginH,
          borderLeftWidth: 0.5, borderLeftColor: theme.line, paddingLeft: 16 }}>
          {snap.dualItems.map((it, i) => (
            <Text key={'snap-dual-' + i} style={[...paraTextStyleFor(snap.paragraphs, it.para), {
              marginBottom: it.last ? (settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing) : 0,
            }]}>{it.text}</Text>
          ))}
        </View>
      )}
      <View style={[styles.pageFooter,
        { left: settings.marginH ?? READER_LAYOUT.marginH,
          right: settings.marginH ?? READER_LAYOUT.marginH }]}>
        <Text style={[styles.pageFooterText, { color: theme.sub }]}>{snap.footerLeft}</Text>
        <Text style={[styles.pageFooterText, { color: theme.sub }]}>{snap.footerRight}</Text>
      </View>
    </View>
  );
  const peekSnap = readMode === 'page' && !flip && dragDir !== 0
    ? adjacentSnapshot(dragDir) : null;

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}
      onLayout={e => setLayout({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {readMode === 'page' ? (
        <View style={{ flex: 1 }} ref={pageBoxRef} {...panResponder.panHandlers}
          onLayout={() => {
            if (pageBoxRef.current && pageBoxRef.current.measureInWindow) {
              pageBoxRef.current.measureInWindow((x, y) => { pageOriginRef.current = { x, y }; });
            }
          }}>
          {!!peekSnap && (
            <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}>
              {renderPlainPage(peekSnap)}
            </View>
          )}
          <Animated.View style={{ flex: 1, width: layout.w || SCREEN_W,
            backgroundColor: theme.bg,
            transform: [{ translateX: flip
              ? flipAnim.interpolate({ inputRange: [0, 1], outputRange: [flip.plan.startIn, 0] })
              : pageAnim }],
            paddingLeft: Math.max(18, settings.marginH ?? READER_LAYOUT.marginH),
            paddingRight: dualPage ? layout.w / 2 + 12 : Math.max(18, settings.marginH ?? READER_LAYOUT.marginH),
            paddingTop: READER_LAYOUT.topPad, paddingBottom: READER_LAYOUT.bottomReserve }}>
            {page === 0 && (
              <Text style={[styles.chapterTitle, { color: theme.text, marginBottom: 16 }]}
                numberOfLines={2}>{ch.title}</Text>
            )}
            {pageItems.map((it, i) => (it.para === 0 && it.first && isDupTitle(it.text, ch.title)) ? null
              : isImagePara(it.text) ? (
              <TouchableOpacity key={page + '-' + i + '-img'}
                onPress={() => setZoomImage(imageParaName(it.text))}
                style={{ marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing }}>
                <Image source={{ uri: imageUri(imageParaName(it.text)) }}
                  style={{ width: '100%', height: 240, borderRadius: 12, backgroundColor: theme.bg }}
                  resizeMode="contain" />
              </TouchableOpacity>
            ) : (
              <View key={page + '-' + i + '-' + it.para + '-' + it.start}
                onLayout={e => registerRowFrame('p' + page + ':' + i, e.nativeEvent.layout)}
                style={{ marginTop: it.first && headingLevel(it.text) ? 18 : 0,
                  marginBottom: it.last
                  ? (settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing) : 0 }}>
                {renderSegments('p' + page + ':' + i, it.para, it.text, it.start)}
              </View>
            ))}
            {dualPage && (
              <View pointerEvents="none" style={{ position: 'absolute', top: READER_LAYOUT.topPad,
                bottom: READER_LAYOUT.bottomReserve, left: layout.w / 2 + 12,
                right: settings.marginH ?? READER_LAYOUT.marginH,
                borderLeftWidth: 0.5, borderLeftColor: theme.line, paddingLeft: 16 }}>
                {(pages[page + 1]?.items || []).map((it, i) => (
                  <Text key={'dual-' + i} style={[...paraTextStyle(it.para),
                    { marginBottom: it.last ? (settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing) : 0 }]}>
                    {it.text}
                  </Text>
                ))}
              </View>
            )}
          </Animated.View>
          <Animated.View pointerEvents="none" style={[styles.pageFooter,
            { left: settings.marginH ?? READER_LAYOUT.marginH,
              right: settings.marginH ?? READER_LAYOUT.marginH,
              opacity: barAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              全书 {percent}%
            </Text>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {clock} · {page + 1}/{pages.length} 页
            </Text>
          </Animated.View>
          {!!flip && (
            <Animated.View pointerEvents="none" style={{
              position: 'absolute', top: 0, bottom: 0, left: 0, right: 0,
              backgroundColor: theme.bg,
              shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 12,
              shadowOffset: { width: flip.dir > 0 ? 4 : -4, height: 0 }, elevation: 6,
              transform: [{ translateX: flipAnim.interpolate({
                inputRange: [0, 1], outputRange: [flip.plan.startOut, flip.plan.endOut] }) }],
            }}>
              {renderPlainPage(flip.snap)}
            </Animated.View>
          )}
        </View>
      ) : (
      <View style={{ flex: 1 }} ref={listBoxRef}
        onLayout={() => {
          if (listBoxRef.current && listBoxRef.current.measureInWindow) {
            listBoxRef.current.measureInWindow((x, y) => { listOriginRef.current = { x, y }; });
          }
        }}
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
        <FlatList
          scrollEnabled={!selecting}
          key={'chapter-' + chapter}
          ref={listRef}
          data={ch.paragraphs}
          keyExtractor={(_, i) => chapter + '-' + i}
          contentContainerStyle={[styles.body, { paddingHorizontal: settings.marginH ?? READER_LAYOUT.marginH }]}
          onScroll={e => {
            const y = e.nativeEvent.contentOffset.y;
            scrollOffsetRef.current = y;
            if (Date.now() > programmaticRef.current) offsetRef.current = y;
            if (selectionRef.current) setScrollY(y); // 选区/划线覆盖层跟随滚动不偏移
          }}
          scrollEventThrottle={16}
          onViewableItemsChanged={({ viewableItems }) => {
            viewableRef.current = viewableItems.map(v => v.index).filter(i => i != null);
          }}
          viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
          onScrollToIndexFailed={info => {
            // 未测量的段落先按估算高度跳近，再重试精确定位（无动画）
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index), animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({
              index: info.index, animated: false, viewPosition: 0.1 }), 60);
          }}
          ListHeaderComponent={
            <View style={styles.chapterHead}>
              <Text style={[styles.chapterTitle, { color: theme.text }]}>{ch.title}</Text>
              <Text style={[styles.chapterMeta, { color: theme.sub }]}>
                {book.title} · 全书进度 {percent}%
              </Text>
            </View>
          }
          ListFooterComponent={
            <View style={{ marginTop: 36 }}>
              {chapter < content.chapters.length - 1 ? (
                <TouchableOpacity onPress={nextChapter}
                  style={[styles.nextChapterCard, { borderColor: theme.line, backgroundColor: theme.bar }]}>
                  <Text style={{ color: theme.sub, fontSize: 12 }}>下一章</Text>
                  <Text numberOfLines={1} style={{ color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 4 }}>
                    {content.chapters[chapter + 1].title} ›
                  </Text>
                </TouchableOpacity>
              ) : (
                <Text style={{ color: theme.sub, fontSize: 14, textAlign: 'center' }}>已读完本书</Text>
              )}
              {chapter > 0 && (
                <TouchableOpacity onPress={prevChapter} style={{ alignItems: 'center', paddingVertical: 14 }}>
                  <Text style={{ color: theme.accent, fontSize: 14 }}>‹ 上一章</Text>
                </TouchableOpacity>
              )}
            </View>
          }
          renderItem={({ item, index }) => (index === 0 && isDupTitle(item, ch.title)) ? null
            : isImagePara(item) ? (
            <TouchableOpacity onPress={() => setZoomImage(imageParaName(item))}
              style={{ marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing }}>
              <Image source={{ uri: imageUri(imageParaName(item)) }}
                style={{ width: '100%', height: 260, borderRadius: 12, backgroundColor: theme.bg }} resizeMode="contain" />
            </TouchableOpacity>
          ) : (
            <View onLayout={e => registerRowFrame('s' + index, e.nativeEvent.layout)}
              style={{ marginTop: headingLevel(item) ? 18 : 0,
              marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing,
              backgroundColor: highlightedParas.has(index) ? 'rgba(196,154,76,0.18)' : 'transparent' }}>
              {renderSegments('s' + index, index, item, 0)}
            </View>
          )}
        />
      </View>
      )}

          {/* 选区菜单（微信读书式：深色圆角横条浮于选区上方，带小三角） */}
          {selMenu && selection && selectionRects.length > 0 && (() => {
            const menuW = Math.min(layout.w - 16, 372);
            const sceneActions = [
              settings.featDict && 'dict', settings.featVocab && 'vocab',
              settings.featTranslation && 'translate', settings.featQuoteCard && 'quote',
            ].filter(Boolean);
            const menuH = 74 + (showColors || selMenu === 'highlight' ? 44 : 0) +
              (showSelMore && sceneActions.length ? 40 : 0);
            const pos = menuPosition(selectionRects, layout.w, layout.h, menuW, menuH);
            const selText = selectionText(ch.paragraphs, selection);
            const Item = ({ icon, label, onPress }) => (
              <TouchableOpacity style={styles.selBarItem} onPress={onPress} hitSlop={4}>
                <Text style={styles.selBarIcon}>{icon}</Text>
                <Text style={styles.selBarLabel}>{label}</Text>
              </TouchableOpacity>
            );
            return (
              <View style={[styles.selBar, { left: pos.left, top: pos.top, width: menuW }]}>
                <View style={styles.selBarRow}>
                  <Item icon="⎘" label="复制" onPress={() => { copyText('选中文字', selText); clearSelection(); }} />
                  <Item icon="﹏" label="划线" onPress={() => setShowColors(v => !v)} />
                  <Item icon="✎" label="笔记" onPress={selMenu === 'highlight' ? promptHighlightNote : promptSelectionNote} />
                  <Item icon="✦" label="AI解释" onPress={() => { clearSelection(); onAiExplain && onAiExplain(selText); }} />
                  <Item icon="›" label="更多" onPress={() => setShowSelMore(v => !v)} />
                </View>
                {(showColors || selMenu === 'highlight') && (
                  <View style={styles.selBarColors}>
                    {HIGHLIGHT_COLORS.map(c => (
                      <TouchableOpacity key={c.key} hitSlop={6}
                        onPress={() => selMenu === 'highlight' ? recolorHighlight(c.key) : createHighlight(c.key)}
                        style={[styles.hlDot, { backgroundColor: c.dot },
                          selMenu === 'highlight' && activeNote?.color === c.key && styles.hlDotOn]} />
                    ))}
                    {selMenu === 'highlight' && (
                      <TouchableOpacity onPress={deleteHighlight} hitSlop={6}>
                        <Text style={styles.selBarDelete}>删划线</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
                {showSelMore && (
                  <View style={styles.selBarColors}>
                    <TouchableOpacity onPress={listenFromSelection} hitSlop={6}>
                      <Text style={styles.selBarExtra}>听当前</Text>
                    </TouchableOpacity>
                    {!!settings.featDict && (
                      <TouchableOpacity onPress={lookupSelection} hitSlop={6}>
                        <Text style={styles.selBarExtra}>划词词典</Text>
                      </TouchableOpacity>
                    )}
                    {!!settings.featVocab && (
                      <TouchableOpacity onPress={() => addSelectionToVocab(null)} hitSlop={6}>
                        <Text style={styles.selBarExtra}>加入生词本</Text>
                      </TouchableOpacity>
                    )}
                    {!!settings.featTranslation && (
                      <TouchableOpacity hitSlop={6} onPress={() => {
                        clearSelection();
                        onAiExplain && onAiExplain(selText, 'translate');
                      }}>
                        <Text style={styles.selBarExtra}>对照翻译</Text>
                      </TouchableOpacity>
                    )}
                    {!!settings.featQuoteCard && (
                      <TouchableOpacity onPress={quoteSelection} hitSlop={6}>
                        <Text style={styles.selBarExtra}>金句卡片</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity hitSlop={6} onPress={() => {
                      clearSelection();
                      onAiExplain && onAiExplain(selText, 'counter');
                    }}>
                      <Text style={styles.selBarExtra}>反方律师</Text>
                    </TouchableOpacity>
                  </View>
                )}
                <View style={[styles.selBarArrow,
                  pos.placement === 'above' ? styles.selBarArrowDown : styles.selBarArrowUp,
                  { left: pos.arrowX - 7 }]} />
              </View>
            );
          })()}

      <EdgeSwipeBack onBack={onBack} />
      {/* AI 悬浮球：常驻可拖动贴边、位置记忆；工具栏收起时半透明不挡正文 */}
      {!selMenu && !selection && !panel && (
        <AiFab width={layout.w || SCREEN_W} height={layout.h || SCREEN_H}
          saved={settings.aiFabPos}
          translucent={!showBars && !settings.aiFabAlways}
          onSave={p => onSettingsChange({ ...settings, aiFabPos: p })}
          onPress={() => onOpenAi && onOpenAi()} />
      )}

      {/* 划线/选区覆盖层（根坐标，分页与滚动共用；翻页过渡中隐藏防残影） */}
      {!flip && highlightRects.flatMap(h => h.rects.map((r, ri) => (
        <View key={h.note.id + '-' + ri} pointerEvents="none"
          style={[styles.hlRect, { left: r.x, top: r.y, width: r.w, height: r.h,
            backgroundColor: highlightColor(h.note.color).bg,
            borderBottomColor: highlightColor(h.note.color).dot }]} />
      )))}
      {!flip && selectionRects.map((r, ri) => (
        <View key={'sel-' + ri} pointerEvents="none"
          style={[styles.selRect, { left: r.x, top: r.y, width: r.w, height: r.h }]} />
      ))}
      {selection && selectionRects.length > 0 && selMenu !== 'highlight' && (
        <>
          <SelectionHandle x={selectionRects[0].x}
            y={selectionRects[0].y + selectionRects[0].h / 2} stem="down"
            onDrag={(x, y) => dragHandleRef.current('start', x, y)}
            onRelease={() => { setDragPoint(null); setSelMenu('selection'); }} />
          <SelectionHandle
            x={selectionRects[selectionRects.length - 1].x + selectionRects[selectionRects.length - 1].w}
            y={selectionRects[selectionRects.length - 1].y +
               selectionRects[selectionRects.length - 1].h / 2} stem="up"
            onDrag={(x, y) => dragHandleRef.current('end', x, y)}
            onRelease={() => { setDragPoint(null); setSelMenu('selection'); }} />
        </>
      )}

      <Modal visible={!!quoteCard} transparent animationType="fade"
        onRequestClose={() => setQuoteCard(null)}>
        <View style={styles.quoteBackdrop}>
          <View ref={quoteRef} collapsable={false} style={styles.quoteCardBox}>
            <Text style={styles.quoteMark}>“</Text>
            <Text style={styles.quoteText}>{quoteCard?.text}</Text>
            <Text style={styles.quoteFrom}>《{book.title}》{book.author ? ' · ' + book.author : ''}</Text>
            <Text style={styles.quoteBrand}>知阅 AI</Text>
          </View>
          <View style={styles.quoteActions}>
            <TouchableOpacity style={styles.quoteBtn} onPress={exportQuotePng}>
              <Text style={styles.quoteBtnText}>导出 PNG 分享</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.quoteBtnGhost} onPress={() => setQuoteCard(null)}>
              <Text style={styles.quoteBtnGhostText}>关闭</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={!!zoomImage} transparent animationType="fade"
        onRequestClose={() => setZoomImage(null)}>
        <TouchableWithoutFeedback onPress={() => setZoomImage(null)}>
          <View style={styles.zoomBackdrop}>
            {!!zoomImage && (
              <Image source={{ uri: imageUri(zoomImage) }}
                style={{ width: layout.w, height: layout.h * 0.85 }} resizeMode="contain" />
            )}
            <Text style={styles.zoomHint}>点按任意处关闭</Text>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* 顶部页眉（微信读书式）：章节标题左、书名右，小字不挤占正文；工具栏弹出时被其覆盖 */}
      <Animated.View pointerEvents="none" style={[styles.pageHeader,
        { left: settings.marginH ?? READER_LAYOUT.marginH,
          right: settings.marginH ?? READER_LAYOUT.marginH,
          opacity: barAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}>
        <Text style={[styles.pageHeaderText, { color: theme.sub }]} numberOfLines={1}>
          {ch.title}
        </Text>
        <Text style={[styles.pageHeaderText, { color: theme.sub, flexShrink: 1 }]} numberOfLines={1}>
          {book.title}
        </Text>
      </Animated.View>

      <>
          <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
            style={[styles.topBar, { backgroundColor: theme.bar, borderBottomColor: theme.line,
              opacity: barAnim,
              transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [-110, 0] }) }] }]}>
            <TouchableOpacity onPress={onBack} hitSlop={10}>
              <Text style={[styles.topBtn, { color: theme.accent }]}>‹ 书架</Text>
            </TouchableOpacity>
            <Text style={[styles.topTitle, { color: theme.text }]} numberOfLines={1}>{book.title}</Text>
            <View style={styles.topActions}>
              <TouchableOpacity onPress={() => setPanel('search')} hitSlop={8}>
                <Text style={[styles.topBtn, { color: theme.accent }]}>搜索</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={addBookmark} hitSlop={8}>
                <Text style={[styles.topBtn, { color: theme.accent }]}>书签</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>

          <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
            style={[styles.bottomBar, { backgroundColor: theme.bar, borderTopColor: theme.line,
              opacity: barAnim,
              transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [170, 0] }) }] }]}>
            <View style={styles.progressRow}>
              <TouchableOpacity onPress={prevChapter} disabled={chapter === 0}>
                <Text style={{ color: chapter === 0 ? theme.sub : theme.accent, fontSize: 13 }}>上一章</Text>
              </TouchableOpacity>
              <ChapterSlider
                ratio={ch.paragraphs.length ? paragraph / ch.paragraphs.length : 0}
                theme={theme}
                onSeek={r => jump(chapter, Math.min(ch.paragraphs.length - 1,
                  Math.floor(r * ch.paragraphs.length)))}
              />
              <TouchableOpacity onPress={nextChapter} disabled={chapter >= content.chapters.length - 1}>
                <Text style={{ color: chapter >= content.chapters.length - 1 ? theme.sub : theme.accent, fontSize: 13 }}>下一章</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.percent, { color: theme.sub }]}>
              {ch.title} · {readMode === 'page' ? `第 ${page + 1}/${pages.length} 页` : `第 ${paragraph + 1}/${ch.paragraphs.length} 段`} · 全书 {percent}%
            </Text>
            <View style={styles.actionRow}>
              <BarAction icon="☰" label="目录" theme={theme} onPress={() => setPanel('toc')} />
              <BarAction icon="✎" label="笔记" theme={theme} onPress={() => setPanel('notes')} />
              <BarAction icon="Aa" label="设置" theme={theme} onPress={() => setPanel('settings')} />
              <BarAction icon="▶" label={playing ? '听书中' : '听书'} theme={theme} onPress={onListen} />
            </View>
          </Animated.View>
      </>

      {/* 目录 */}
      <Sheet visible={panel === 'toc'} theme={theme} title={`目录 · 共 ${content.chapters.length} 章`}
        onClose={() => setPanel(null)}>
        <TouchableOpacity hitSlop={8} style={{ alignSelf: 'flex-end', paddingHorizontal: 22, paddingBottom: 8 }}
          onPress={() => tocRef.current?.scrollToIndex({ index: chapter, viewPosition: 0.3, animated: true })}>
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>◎ 定位当前章</Text>
        </TouchableOpacity>
        <FlatList
          ref={tocRef}
          data={content.chapters}
          keyExtractor={(_, i) => String(i)}
          initialScrollIndex={Math.max(0, chapter - 2)}
          getItemLayout={(_, i) => ({ length: 54, offset: 54 * i, index: i })}
          onScrollToIndexFailed={() => {}}
          renderItem={({ item, index }) => (
            <TouchableOpacity style={styles.tocItem}
              onPress={() => { setPanel(null); jump(index, 0); }}>
              <Text numberOfLines={1} style={{
                flex: 1, fontSize: 15,
                color: index === chapter ? theme.accent : index < chapter ? theme.sub : theme.text,
                fontWeight: index === chapter ? '700' : '400',
              }}>
                {index === chapter ? '● ' : ''}{item.title}
              </Text>
              <Text style={{ color: theme.sub, fontSize: 12 }}>{formatChars(chapterChars[index])}</Text>
            </TouchableOpacity>
          )}
        />
      </Sheet>

      {/* 书内搜索 */}
      <Sheet visible={panel === 'search'} theme={theme} title="书内搜索" onClose={() => setPanel(null)}>
        <View style={[styles.searchWrap, { backgroundColor: theme.bg }]}>
          <TextInput style={[styles.searchInput, { color: theme.text }]}
            placeholder="输入关键词（至少 2 个字）" placeholderTextColor={theme.sub}
            value={query} onChangeText={setQuery} autoFocus returnKeyType="search" />
        </View>
        <Text style={[styles.searchCount, { color: theme.sub }]}>
          {query.trim().length >= 2 ? `共 ${searchResults.length} 处命中` : ''}
        </Text>
        <FlatList
          data={searchResults}
          keyExtractor={(r, i) => r.chapter + '-' + r.paragraph + '-' + i}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.resultItem}
              onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
              <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>{item.chapterTitle}</Text>
              <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                numberOfLines={2}>{item.snippet}</Text>
            </TouchableOpacity>
          )}
        />
      </Sheet>

      {/* 书签列表 */}
      <Sheet visible={panel === 'bookmarks'} theme={theme} title="我的书签" onClose={() => setPanel(null)}>
        {(book.bookmarks || []).length === 0 ? (
          <Text style={[styles.emptyHint, { color: theme.sub }]}>
            还没有书签。在阅读页点顶部「书签」即可添加。
          </Text>
        ) : (
          <FlatList
            data={book.bookmarks}
            keyExtractor={(m, i) => String(m.at || i)}
            renderItem={({ item, index }) => (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    {content.chapters[item.chapter]?.title || `第 ${item.chapter + 1} 章`} · 第 {item.paragraph + 1} 段
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={() => copyNoteItem(item)} hitSlop={8}>
                  <Text style={{ color: theme.accent, fontSize: 14, marginLeft: 12 }}>复制</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => deleteBookmark(index)} hitSlop={8}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            )}
          />
        )}
      </Sheet>

      {/* 笔记与划线（含书签） */}
      <Sheet visible={panel === 'notes'} theme={theme} title="笔记与书签" onClose={() => setPanel(null)}>
        {notes.length === 0 && !(book.bookmarks || []).length ? (
          <Text style={[styles.emptyHint, { color: theme.sub }]}>
            还没有笔记。长按任意段落即可划线、写笔记或让 AI 解释；顶部「书签」可收藏当前位置。
          </Text>
        ) : (
          <FlatList
            data={[
              ...(book.bookmarks || []).map((m, i) => ({ ...m, id: 'mark-' + (m.at || i), kind: 'bookmark', markIndex: i })),
              ...[...notes].reverse(),
            ]}
            keyExtractor={n => n.id}
            renderItem={({ item }) => item.kind === 'bookmark' ? (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    书签 · {content.chapters[item.chapter]?.title || '第 ' + (item.chapter + 1) + ' 章'} · 第 {item.paragraph + 1} 段
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={() => copyNoteItem(item)} hitSlop={8}>
                  <Text style={{ color: theme.accent, fontSize: 14, marginLeft: 12 }}>复制</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => deleteBookmark(item.markIndex)} hitSlop={8}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.resultItem}>
                <TouchableOpacity style={{ flex: 1 }}
                  onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    {item.kind === 'highlight' ? '划线' : item.kind === 'ai' ? 'AI 笔记' : '笔记'}
                    {' · '}{content.chapters[item.chapter]?.title || '第 ' + (item.chapter + 1) + ' 章'}
                  </Text>
                  {!!item.excerpt && (
                    <Text style={{ color: theme.sub, fontSize: 13, lineHeight: 20, marginTop: 4 }}
                      numberOfLines={2}>{item.excerpt}…</Text>
                  )}
                  {!!item.text && (
                    <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}>
                      {item.text}
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity onPress={() => copyNoteItem(item)} hitSlop={8}>
                  <Text style={{ color: theme.accent, fontSize: 14, marginLeft: 12 }}>复制</Text>
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8}
                  onPress={async () => { const u = await deleteNote(book.id, item.id); if (u) onBookChange(u); }}>
                  <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                </TouchableOpacity>
              </View>
            )}
          />
        )}
      </Sheet>

      {/* 阅读设置面板 */}
      <Sheet visible={panel === 'settings'} theme={theme} title={aaMore ? '更多排版' : '阅读设置'} onClose={() => setPanel(null)} compact={!aaMore}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>翻页方式</Text>
          <View style={styles.chips}>
            {[{ v: 'page', l: '滑动翻页' }, { v: 'scroll', l: '上下滚动' }].map(o => (
              <TouchableOpacity key={o.v}
                onPress={() => onSettingsChange({ ...settings, readMode: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  readMode === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: readMode === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14, lineHeight: 20 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字号</Text>
          <View style={styles.stepper}>
            <TouchableOpacity style={[styles.stepBtn, { borderColor: theme.line }]}
              onPress={() => onSettingsChange({ ...settings, fontSize: Math.max(14, settings.fontSize - 1) })}>
              <Text style={{ color: theme.text, fontSize: 15 }}>A−</Text>
            </TouchableOpacity>
            <Text style={[styles.stepValue, { color: theme.text }]}>{settings.fontSize}</Text>
            <TouchableOpacity style={[styles.stepBtn, { borderColor: theme.line }]}
              onPress={() => onSettingsChange({ ...settings, fontSize: Math.min(28, settings.fontSize + 1) })}>
              <Text style={{ color: theme.text, fontSize: 18 }}>A＋</Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>行距</Text>
          <View style={styles.chips}>
            {[{ v: 1.6, l: '紧凑' }, { v: 1.75, l: '标准' }, { v: 1.9, l: '宽松' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, lineHeight: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.lineHeight === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.lineHeight === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>主题</Text>
          <View style={styles.chips}>
            {Object.values(THEMES).map(t => (
              <TouchableOpacity key={t.key}
                onPress={() => onSettingsChange({ ...settings, theme: t.key, bgCustom: '', textCustom: '' })}
                style={[styles.swatch, { backgroundColor: t.bg, borderColor: theme.line },
                  settings.theme === t.key && { borderColor: theme.accent, borderWidth: 2 }]}>
                <Text style={{ color: t.text, fontSize: 13 }}>{t.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <TouchableOpacity style={styles.settingRow} onPress={() => setAaMore(v => !v)}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>更多排版</Text>
          <Text style={{ color: theme.accent, fontSize: 15 }}>{aaMore ? '收起 ▾' : '字体/字重/段距/边距/颜色 ›'}</Text>
        </TouchableOpacity>
        {aaMore && (<>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字体</Text>
          <View style={styles.chips}>
            {FONT_OPTIONS.map(o => (
              <TouchableOpacity key={o.key}
                onPress={() => onSettingsChange({ ...settings, fontFamily: o.key })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.fontFamily === o.key && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.fontFamily === o.key ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>字重</Text>
          <View style={styles.chips}>
            {[{ v: '400', l: '常规' }, { v: '500', l: '中等' }, { v: '700', l: '加粗' }].map(o => (
              <TouchableOpacity key={o.v}
                onPress={() => onSettingsChange({ ...settings, fontWeight: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.fontWeight === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.fontWeight === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>段落间距</Text>
          <View style={styles.chips}>
            {[{ v: 8, l: '紧凑' }, { v: 14, l: '标准' }, { v: 24, l: '宽松' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, paraSpacing: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.paraSpacing === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.paraSpacing === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>页面边距</Text>
          <View style={styles.chips}>
            {[{ v: 18, l: '窄18' }, { v: 20, l: '20' }, { v: 22, l: '标准22' }, { v: 24, l: '24' }, { v: 30, l: '宽30' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, marginH: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  settings.marginH === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: settings.marginH === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>AI 按钮常驻</Text>
          <View style={styles.chips}>
            {[{ v: false, l: '随工具栏' }, { v: true, l: '半透明贴边' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, aiFabAlways: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  !!settings.aiFabAlways === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: !!settings.aiFabAlways === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>横屏双页</Text>
          <View style={styles.chips}>
            {[{ v: true, l: '开启' }, { v: false, l: '关闭' }].map(o => (
              <TouchableOpacity key={o.l}
                onPress={() => onSettingsChange({ ...settings, featDualPage: o.v })}
                style={[styles.chip, { borderColor: theme.line },
                  !!settings.featDualPage === o.v && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                <Text style={{ color: !!settings.featDualPage === o.v ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
        <View style={styles.settingRow}>
          <Text style={[styles.settingLabel, { color: theme.text }]}>护眼提醒</Text>
          <View style={styles.chips}>
            {[{ v: false, l: '关闭' }, { v: 20, l: '20分钟' }, { v: 30, l: '30分钟' }, { v: 45, l: '45分钟' }].map(o => {
              const on = o.v === false ? !settings.featEyeCare
                : !!settings.featEyeCare && (settings.eyeCareMin || 30) === o.v;
              return (
                <TouchableOpacity key={o.l}
                  onPress={() => onSettingsChange({ ...settings,
                    featEyeCare: o.v !== false, eyeCareMin: o.v || settings.eyeCareMin || 30 })}
                  style={[styles.chip, { borderColor: theme.line },
                    on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                  <Text style={{ color: on ? (theme.onAccent || '#fff') : theme.text, fontSize: 14 }}>{o.l}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
        <View style={styles.colorSection}>
          <View style={styles.colorHeader}>
            <Text style={[styles.settingLabel, { color: theme.text }]}>背景色</Text>
          </View>
          <View style={styles.colorSwatches}>
            {BG_PRESETS.map(o => (
              <TouchableOpacity key={o.key || 'theme'}
                onPress={() => pickColor('bg', o.key)}
                style={[styles.colorSwatch, { borderColor: theme.line,
                    backgroundColor: o.bg || baseTheme.bg },
                  (normalizeHex(colorDraft.bg) || '') === o.key &&
                    { borderColor: theme.accent, borderWidth: 2 }]}>
                <Text style={{ color: o.bg && contrastRatio(o.bg, '#26221C') < 3 ? '#F7F3EA' : '#26221C',
                  fontSize: 11, lineHeight: 16 }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.hexRow}>
            <Text style={[styles.hexLabel, { color: theme.sub }]}>自定义</Text>
            <TextInput style={[styles.hexInput, { color: theme.text, borderColor: theme.line,
                backgroundColor: theme.bg }]}
              value={colorDraft.bgHex} onChangeText={v => typeColorHex('bg', v)}
              placeholder="#F7F3EA（留空跟随主题）" placeholderTextColor={theme.sub}
              autoCapitalize="characters" autoCorrect={false} maxLength={7} />
            <TouchableOpacity onPress={() => confirmHex('bg')} hitSlop={8}>
              <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>确认</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.colorHeader, { marginTop: 18 }]}>
            <Text style={[styles.settingLabel, { color: theme.text }]}>文字颜色</Text>
          </View>
          <View style={styles.colorSwatches}>
            {TEXT_PRESETS.map(o => (
              <TouchableOpacity key={o.key || 'theme'}
                onPress={() => pickColor('text', o.key)}
                style={[styles.colorSwatch, { borderColor: theme.line,
                    backgroundColor: previewBg },
                  (normalizeHex(colorDraft.text) || '') === o.key &&
                    { borderColor: theme.accent, borderWidth: 2 }]}>
                <Text style={{ color: o.color || baseTheme.text, fontSize: 13, lineHeight: 18,
                  fontWeight: '700' }}>字</Text>
                <Text style={{ color: o.color || baseTheme.text, fontSize: 10, lineHeight: 14 }}>
                  {o.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.hexRow}>
            <Text style={[styles.hexLabel, { color: theme.sub }]}>自定义</Text>
            <TextInput style={[styles.hexInput, { color: theme.text, borderColor: theme.line,
                backgroundColor: theme.bg }]}
              value={colorDraft.textHex} onChangeText={v => typeColorHex('text', v)}
              placeholder="#26221C（留空跟随主题）" placeholderTextColor={theme.sub}
              autoCapitalize="characters" autoCorrect={false} maxLength={7} />
            <TouchableOpacity onPress={() => confirmHex('text')} hitSlop={8}>
              <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>确认</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.colorPreview, { backgroundColor: previewBg, borderColor: theme.line }]}>
            <Text style={{ color: previewText, fontSize: 16, lineHeight: 27 }}>
              预览：读书使人充实，讨论使人机敏。
            </Text>
            <Text style={{ color: previewText, fontSize: 12, lineHeight: 18, opacity: 0.65, marginTop: 4 }}>
              背景 {previewBg} · 文字 {previewText}
            </Text>
          </View>
          {previewContrast != null && previewContrast < 3 && (
            <Text style={styles.colorWarn}>提醒：背景与文字对比度较低，可能看不清，请确认预览效果。</Text>
          )}
          {!!colorMsg && (
            <Text style={[styles.colorMsg,
              { color: colorMsg.startsWith('✓') ? theme.accent : '#B3402E' }]}>{colorMsg}</Text>
          )}
        </View>
        </>)}
        </ScrollView>
      </Sheet>
    </View>
  );
}

/** 选区手柄：圆点+竖线，可拖动精确调整起止字；拒绝父级手势抢占 */
/** 单个字形簇片段：真实布局帧是选区命中的唯一几何来源 */
const SegmentText = React.memo(function SegmentText({ text, style, onSegLayout }) {
  const cbRef = useRef(onSegLayout);
  cbRef.current = onSegLayout;
  return (
    <Text style={style} onLayout={e => cbRef.current(e.nativeEvent.layout)}>
      {text}
    </Text>
  );
});

function SelectionHandle({ x, y, stem, onDrag, onRelease }) {
  const cbRef = useRef({});
  cbRef.current = { onDrag, onRelease, x, y };
  const baseRef = useRef(null); // 按下时锚定的文字点，拖动用增量（防圆点偏移跳行）
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { baseRef.current = { x: cbRef.current.x, y: cbRef.current.y }; },
    onPanResponderMove: (_, g) => {
      const base = baseRef.current || { x: cbRef.current.x, y: cbRef.current.y };
      const p = handleDragPoint(base, g.dx, g.dy);
      cbRef.current.onDrag(p.x, p.y);
    },
    onPanResponderRelease: () => cbRef.current.onRelease(),
    onPanResponderTerminate: () => cbRef.current.onRelease(),
  }), []);
  return (
    <View {...responder.panHandlers} hitSlop={16}
      style={[styles.selHandle, { left: x - 12, top: stem === 'down' ? y - 28 : y }]}>
      {stem === 'down' ? (
        <>
          <View style={styles.selHandleDot} />
          <View style={styles.selHandleStem} />
        </>
      ) : (
        <>
          <View style={styles.selHandleStem} />
          <View style={styles.selHandleDot} />
        </>
      )}
    </View>
  );
}

function SelMenuBtn({ label, theme, onPress, danger }) {
  return (
    <TouchableOpacity onPress={onPress} hitSlop={6} style={styles.selMenuBtn}>
      <Text style={{ color: danger ? '#B3402E' : theme.accent, fontSize: 15, lineHeight: 21,
        fontWeight: '600' }}>{label}</Text>
    </TouchableOpacity>
  );
}

function BarAction({ icon, label, theme, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} hitSlop={8} style={styles.barAction}>
      <Text style={{ color: theme.text, fontSize: 19, lineHeight: 26, fontWeight: '600' }}>{icon}</Text>
      <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17, marginTop: 2 }}>{label}</Text>
    </TouchableOpacity>
  );
}

/** 自绘章节进度滑杆：点按任意位置跳转到对应段落 */
function ChapterSlider({ ratio, theme, onSeek }) {
  const [width, setWidth] = useState(0);
  return (
    <TouchableOpacity
      activeOpacity={1}
      style={styles.slider}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      onPress={e => { if (width > 0) onSeek(Math.min(1, Math.max(0, e.nativeEvent.locationX / width))); }}>
      <View style={[styles.sliderTrack, { backgroundColor: theme.line }]}>
        <View style={[styles.sliderFill, { backgroundColor: theme.accent, width: Math.round(ratio * 100) + '%' }]} />
      </View>
      <View style={[styles.sliderThumb, { backgroundColor: theme.accent, left: Math.max(0, ratio * width - 7) }]} />
    </TouchableOpacity>
  );
}

function Sheet({ visible, theme, title, onClose, compact, children }) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <TouchableOpacity style={styles.sheetMask} activeOpacity={1} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: theme.bar }, compact && styles.sheetCompact]}>
        <View style={[styles.dragHandle, { backgroundColor: theme.line }]} />
        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: theme.text }]}>{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Text style={{ color: theme.accent, fontSize: 16 }}>完成</Text>
          </TouchableOpacity>
        </View>
        {children}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { paddingHorizontal: 22, paddingTop: READER_LAYOUT.topPad, paddingBottom: 150 },
  chapterHead: { marginBottom: 18, marginTop: 0 },
  chapterTitle: { fontSize: 22, fontWeight: '700', lineHeight: 30 },
  chapterMeta: { fontSize: 12, lineHeight: 17, marginTop: 8 },
  para: { marginBottom: 16, textAlign: 'left', borderRadius: 4 },
  segRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', width: '100%', paddingRight: 2 },
  aiFab: { position: 'absolute', right: 16, bottom: 96, width: 46, height: 46,
           borderRadius: 23, backgroundColor: 'rgba(31,61,51,0.92)',
           alignItems: 'center', justifyContent: 'center',
           shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 6,
           shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  aiFabText: { color: '#E8C87E', fontSize: 15, lineHeight: 20, fontWeight: '800' },
  quoteBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', padding: 28 },
  quoteCardBox: { width: '100%', maxWidth: 360, backgroundColor: '#F7F3EA', borderRadius: 18,
    borderWidth: 1, borderColor: '#C9BFA5', paddingHorizontal: 32, paddingVertical: 36, alignItems: 'center' },
  quoteMark: { fontSize: 56, lineHeight: 56, color: '#C49A4C', fontFamily: 'serif' },
  quoteText: { fontSize: 21, lineHeight: 34, color: '#2B2620', textAlign: 'center', fontFamily: 'serif', marginTop: 8 },
  quoteFrom: { fontSize: 14, lineHeight: 20, color: '#6B7F76', marginTop: 28 },
  quoteBrand: { fontSize: 12, lineHeight: 17, color: '#A39B8A', marginTop: 6 },
  quoteActions: { flexDirection: 'row', gap: 12, marginTop: 20 },
  quoteBtn: { backgroundColor: '#1F3D33', borderRadius: 22, paddingHorizontal: 24, paddingVertical: 12 },
  quoteBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  quoteBtnGhost: { borderWidth: 1, borderColor: '#fff', borderRadius: 22, paddingHorizontal: 24, paddingVertical: 12 },
  quoteBtnGhostText: { color: '#fff', fontSize: 15 },
  nextChapterCard: { borderWidth: 0.5, borderRadius: 16, padding: 18 },
  chapterFoot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 30 },
  footBtn: { borderWidth: 1, borderRadius: 22, paddingHorizontal: 34, paddingVertical: 12 },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 54, paddingBottom: 12,
            paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center',
            borderBottomWidth: 0.5 },
  topBtn: { fontSize: 15, lineHeight: 21 },
  topTitle: { flex: 1, flexShrink: 1, textAlign: 'center', fontSize: 16, lineHeight: 22, fontWeight: '600', marginHorizontal: 16 },
  topActions: { flexDirection: 'row', gap: 20, flexShrink: 0, marginLeft: 8, marginRight: 4 },
  bottomBar: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20,
               paddingTop: 14, paddingBottom: 30, borderTopWidth: 0.5 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  slider: { flex: 1, height: 24, justifyContent: 'center' },
  sliderTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  sliderFill: { height: 3 },
  sliderThumb: { position: 'absolute', width: 14, height: 14, borderRadius: 7 },
  percent: { textAlign: 'center', fontSize: 12, lineHeight: 17, marginTop: 6 },
  actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', marginTop: 10 },
  barAction: { alignItems: 'center', minWidth: 64, paddingVertical: 4 },
  listenBtn: { borderRadius: 22, paddingHorizontal: 30, paddingVertical: 11 },
  listenText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  dragHandle: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 8 },
  sheetMask: { flex: 1, backgroundColor: 'rgba(30,26,20,0.35)' },
  sheet: { height: '78%', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 26 },
  sheetCompact: { height: '44%', maxHeight: '44%', paddingBottom: 18 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                 paddingHorizontal: 22, paddingVertical: 18 },
  sheetTitle: { fontSize: 18, lineHeight: 25, fontWeight: '700' },
  tocItem: { height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, gap: 12 },
  searchWrap: { marginHorizontal: 20, borderRadius: 12, paddingHorizontal: 14 },
  searchInput: { paddingVertical: 12, fontSize: 16 },
  searchCount: { fontSize: 12, paddingHorizontal: 22, marginTop: 10, marginBottom: 4 },
  resultItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingVertical: 13 },
  emptyHint: { fontSize: 14, lineHeight: 22, paddingHorizontal: 22, paddingTop: 20 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                paddingHorizontal: 22, paddingVertical: 10 },
  settingLabel: { fontSize: 16, lineHeight: 22 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: { borderWidth: 1, borderRadius: 19, width: 56, height: 40,
             alignItems: 'center', justifyContent: 'center' },
  stepValue: { fontSize: 17, lineHeight: 24, fontWeight: '600', minWidth: 28, textAlign: 'center' },
  chips: { flexDirection: 'row', gap: 10 },
  chip: { borderWidth: 1, borderRadius: 17, paddingHorizontal: 16, paddingVertical: 9, justifyContent: 'center' },
  pageHeader: { position: 'absolute', top: READER_LAYOUT.headerTop, left: 22, right: 22,
                height: READER_LAYOUT.headerHeight, flexDirection: 'row',
                justifyContent: 'space-between', gap: 16 },
  pageHeaderText: { fontSize: 11, lineHeight: 16, flexShrink: 1 },
  pageFooter: { position: 'absolute', bottom: READER_LAYOUT.footerBottom, left: 22, right: 22, flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  pageFooterText: { fontSize: 11, lineHeight: 16, flexShrink: 1 },
  swatch: { borderWidth: 1, borderRadius: 10, width: 62, height: 44,
            alignItems: 'center', justifyContent: 'center' },
  colorSection: { paddingHorizontal: 22, paddingVertical: 10 },
  colorHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  unsavedMark: { color: '#C49A4C', fontSize: 13, lineHeight: 18, fontWeight: '700' },
  colorSwatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  colorSwatch: { borderWidth: 1, borderRadius: 10, width: 62, height: 44,
                 alignItems: 'center', justifyContent: 'center' },
  hexRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  hexLabel: { fontSize: 14, lineHeight: 20 },
  hexInput: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12,
              paddingVertical: 9, fontSize: 15, lineHeight: 21 },
  colorPreview: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 16,
                  paddingVertical: 14, marginTop: 16 },
  colorWarn: { color: '#B3402E', fontSize: 13, lineHeight: 19, marginTop: 10 },
  colorMsg: { fontSize: 13, lineHeight: 19, marginTop: 10, fontWeight: '600' },
  colorSaveBtn: { borderRadius: 12, paddingVertical: 13, alignItems: 'center', marginTop: 14 },
  colorSaveBtnDirty: { shadowColor: '#C49A4C', shadowOpacity: 0.55, shadowRadius: 8,
                        shadowOffset: { width: 0, height: 2 }, elevation: 3 },
  colorSaveText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '700' },
  zoomBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)',
                  alignItems: 'center', justifyContent: 'center' },
  zoomHint: { color: '#ccc', fontSize: 13, marginTop: 12 },
  hlRect: { position: 'absolute', borderBottomWidth: 2, borderRadius: 2 },
  selRect: { position: 'absolute', backgroundColor: 'rgba(7,193,96,0.30)', borderRadius: 2 },
  selHandle: { position: 'absolute', width: 24, height: 28, alignItems: 'center', zIndex: 5 },
  selHandleDot: { width: 15, height: 15, borderRadius: 7.5, backgroundColor: '#07C160',
                  borderWidth: 2, borderColor: '#fff',
                  shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3,
                  shadowOffset: { width: 0, height: 1 }, elevation: 3 },
  selHandleStem: { width: 2.5, height: 13, backgroundColor: '#07C160' },
  magnifier: { position: 'absolute', width: 160, backgroundColor: '#26221C', borderRadius: 12,
               paddingHorizontal: 12, paddingVertical: 9, zIndex: 9,
               shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 8,
               shadowOffset: { width: 0, height: 3 }, elevation: 8 },
  magnifierText: { color: '#fff', fontSize: 15, lineHeight: 21 },
  selBar: { position: 'absolute', backgroundColor: '#2E2A26', borderRadius: 14,
            paddingHorizontal: 6, paddingVertical: 8, zIndex: 10,
            shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  selBarRow: { flexDirection: 'row', justifyContent: 'space-between' },
  selBarItem: { alignItems: 'center', paddingHorizontal: 7, paddingVertical: 3, minWidth: 52 },
  selBarIcon: { color: '#fff', fontSize: 19, lineHeight: 24 },
  selBarLabel: { color: '#EDE8DD', fontSize: 12, lineHeight: 16, marginTop: 2 },
  selBarColors: { flexDirection: 'row', alignItems: 'center', gap: 14,
                  paddingHorizontal: 12, paddingTop: 10, flexWrap: 'wrap' },
  selBarDelete: { color: '#FF8A7A', fontSize: 14, fontWeight: '600' },
  selBarExtra: { color: '#BFE3D2', fontSize: 14, fontWeight: '600' },
  selBarArrow: { position: 'absolute', width: 14, height: 14, backgroundColor: '#2E2A26',
                 transform: [{ rotate: '45deg' }] },
  selBarArrowDown: { bottom: -6 },
  selBarArrowUp: { top: -6 },
  selMenu: { position: 'absolute', left: 22, right: 22, bottom: 86, borderWidth: 0.5,
             borderRadius: 16, paddingHorizontal: 18, paddingVertical: 14,
             shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 12,
             shadowOffset: { width: 0, height: 4 }, elevation: 6, zIndex: 10 },
  selMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 14, flexWrap: 'wrap' },
  selMenuHint: { fontSize: 13, lineHeight: 18 },
  selMenuNote: { fontSize: 14, lineHeight: 21, marginTop: 10 },
  selMenuBtn: { paddingVertical: 8, paddingHorizontal: 4, marginTop: 6 },
  hlDot: { width: 26, height: 26, borderRadius: 13 },
  hlDotOn: { borderWidth: 2.5, borderColor: '#26221C' },
});
