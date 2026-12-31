import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Modal, ScrollView,
  Alert, TextInput, Dimensions, Animated, Easing, PanResponder, Image, TouchableWithoutFeedback, Pressable, Platform, BackHandler,
} from 'react-native';
import {
  paginateChapter, firstParaOfPage, resolvePageSync, turnTarget,
  classifyPageGesture, READER_LAYOUT, readerGeometry, pageCapacity, headingLevel, isDupTitle,
  anchorOfPage, pageOfAnchor, textWidth,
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
import { Ionicons } from '@expo/vector-icons';
import BookCover from '../components/BookCover';
import {
  READER_TABS, panelHeight, sliderValue, sliderRatio, formatRemaining,
  tocLevel, PAPER_TEXTURES, paperTexture, effectiveSettings, applyReaderSettings,
  chapterAtRatio, isShortPanel,
} from '../core/readerChrome';
import { loadStats } from '../core/store';
import { summarize, formatDuration } from '../core/stats';
import AiFab from '../components/AiFab';
import { captureRef } from 'react-native-view-shot';
import { classifyEdgeGesture } from '../core/edgeSwipe';
import { shouldAcceptLayout } from '../core/layout';
import { dragOffset, stripFlipRange, fabPairBottom,
  createFlipQueue, footerModel, crossChapterPage,
  createSnapshotCache, snapKey, flipDurationForQueue,
  stripSlotLeft, flipLandDecision, flipWatchdogMs, queueOrphaned,
  releaseStripDecision } from '../core/pageFlip';
import { StatusBar } from 'expo-status-bar';
import { readerTextStyles } from '../core/readerTextStyle';
import { pageFromOffset, tapZone } from '../core/nativePager';
import NativeReaderView from '../components/NativeReaderView';
import {
  buildNativePages, buildNativeStyle, buildNativeHighlights,
  buildNativeSelection, settledAction, nativeIndexOfPage,
  parseNativeRects, nativePos,
} from '../core/nativeReader';
import { readerImageKey, snapshotImageUris } from '../core/readerImage';
import {
  AA_PRESETS, presetValues, matchAaPreset, snapshotAaPreset,
  FLIP_MODES, flipModeOf, settingsForFlipMode,
  classifyBrightnessGesture, brightnessFromDrag,
  AUTO_FLIP_SPEEDS, autoFlipLabel, SLEEP_OPTIONS, sleepMinutes,
  chapterTicks, chapterPreview, chapterNoteCounts, formatChapterMeta, tocRowState,
} from '../core/readerBar';

import { updateBook, addNote, deleteNote, updateNote, loadVocab, saveVocab } from '../core/store';
import { lookupWord } from '../core/dict';
import { addVocab, quoteCardSvg } from '../core/advanced';
import { Share } from 'react-native';
import * as FileSystem from 'expo-file-system';
import {
  THEMES, resolveTheme, FONT_OPTIONS, BG_PRESETS, TEXT_PRESETS, fontFamilyOf,
} from '../theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');

// 平台几何单一来源：正文/分页/页眉/页脚/工具栏共用（v0.6.7 页眉
// headerTop 一并进几何，修安卓顶栏压正文第一行、页脚切底）。
const GEO = readerGeometry(Platform.OS);


/** 页脚时钟 HH:MM（微信读书式页脚：章节名 + 时间/页码） */
function formatClock(d = new Date()) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export default function ReaderScreen({
  book, content, settings: rawSettings, position, listenPosition, playing,
  onBack, onListen, onListenAt, onTogglePlay, onPositionChange,
  onSettingsChange, onBookChange, onAiExplain, onOpenAi,
}) {
  // 阅读位置独立于听书：position=阅读进度；listenPosition 仅用于朗读高亮，
  // 翻页/目录/搜索只动阅读位置，不驱动播放器（同步开关开时由 App 层跟随）。
  // v0.5.7 有效设置：全局 + 单书排版覆盖（仅当前书籍开关开时）
  const settings = effectiveSettings(rawSettings, book.id);
  const applySettings = next => {
    // 改字号/行距/边距/段距/字体前先锚定当前页首段+偏移，重分页后按锚点恢复，
    // 杜绝滑杆拖动时页码跳动（锚点此前只在翻页时更新，面板改排版会用旧锚点）
    const pagKeys = ['fontSize', 'lineHeight', 'marginH', 'paraSpacing', 'fontFamily'];
    if (pagKeys.some(k => next[k] !== settings[k]) && pagesRef.current) {
      const a = anchorOfPage(pagesRef.current, pageRef.current);
      pageAnchorRef.current = { chapter: chapterRef.current, para: a.para, offset: a.offset };
    }
    onSettingsChange(applyReaderSettings(rawSettings, book.id, next));
  };
  // 只建一次的手势/定时回调经 ref 调最新 applySettings，防旧闭包回滚设置
  const applySettingsRef = useRef(applySettings);
  applySettingsRef.current = applySettings;
  // 滑杆同值去重：拖动中每帧 onChange 值未变不触发全局重渲染/落盘
  const applySlider = (key, value) => {
    if (settings[key] === value) return;
    applySettings({ ...settings, [key]: value });
  };
  const syncOn = !!settings.syncReadListenProgress;
  const listenPara = playing && listenPosition && listenPosition.chapter === position.chapter
    ? listenPosition.paragraph : -1;
  const { chapter, paragraph } = position;
  const [showBars, setShowBars] = useState(false); // 进入阅读直接文字模式，点按中央才呼出工具栏
  const [panel, setPanel] = useState(null); // toc | book | progress | brightness | aa
  const [tocTab, setTocTab] = useState('toc'); // search | toc | outline
  const [aaSub, setAaSub] = useState(null); // font | indent | flip | more
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [panelH, setPanelH] = useState(0); // 短面板实测高度（双圆钮上移定位）
  const [progressPreview, setProgressPreview] = useState(null); // 拖动预览章节
  const [autoFlipPaused, setAutoFlipPaused] = useState(false); // 自动翻页点按暂停
  const [brightnessPreview, setBrightnessPreview] = useState(null); // 左滑调亮度预览值
  const [sleepDimmed, setSleepDimmed] = useState(false); // 定时关闭到时渐暗提示
  const [noteQuery, setNoteQuery] = useState('');
  const [readerStats, setReaderStats] = useState(null);
  const toggleBars = () => setShowBars(v => { if (v) setPanel(null); return !v; });
  const togglePanel = key => {
    setPanelExpanded(false); setAaSub(null); setProgressPreview(null);
    setPanel(prev => (prev === key ? null : key));
  };
  const [query, setQuery] = useState('');
  const listRef = useRef(null);
  const offsetRef = useRef(0);
  const programmaticRef = useRef(0); // 程序化滚动屏蔽窗口（时间戳）
  const prevPosRef = useRef({ chapter, paragraph });
  const touchRef = useRef(null);
  const theme = resolveTheme(settings);
  const ch = content.chapters[chapter];
  const readMode = settings.readMode || 'page';
  const nativeListRef = useRef(null);
  const nativeSyncRef = useRef({ chapter: -1, page: -1 });
  const [layout, setLayout] = useState({ w: SCREEN_W, h: SCREEN_H });
  const layoutRef = useRef({ w: SCREEN_W, h: SCREEN_H }); // 实测宽，手势与条带统一口径（声明必须在赋值前，v0.5.10 热修复）
  layoutRef.current = layout;
  // 完整原生阅读器（v0.6.11）：TextKit/原生文本布局正文+原生分页。
  // 双页横屏仍走 JS 条带（原生单页分页口径不同），模块缺失回退原型。
  const nativeMode = readMode === 'page' && settings.pageFlipStyle === 'native' &&
    !(settings.featDualPage && layout.w > layout.h);
  const nativeAvailable = nativeMode && !!NativeReaderView;
  const [nativeSelRects, setNativeSelRects] = useState([]);
  const [nativeTarget, setNativeTarget] = useState({ index: 0, nonce: 0, animated: false });
  const nativeOriginRef = useRef({ chapter: -1, page: -1 }); // 原生落定来源，防外部跳页 effect 回环
  const nativeBrightnessRef = useRef({ start: null });
  const [page, setPageState] = useState(0);
  const pageRef = useRef(0); // 与 page 同步的 ref：连续手势不等渲染也能拿到最新页码
  const setPage = next => {
    pageRef.current = typeof next === 'function' ? next(pageRef.current) : next;
    setPageState(pageRef.current);
  };
  const pagesRef = useRef(null);
  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const syncChapterRef = useRef(null); // 上次同步的章节，切章时强制同步页码
  const pageAnchorRef = useRef({ chapter: -1, para: 0, offset: 0 }); // 分页锚定
  const pageCacheRef = useRef(new Map()); // 上下章分页预加载缓存
  const pageOptsRef = useRef(null); // 当前分页参数（相邻章窥视用）
  // 颜色自定义草稿：选色/输入即时预览，点保存才生效（与全局保存模式一致）
  const [colorDraft, setColorDraft] = useState({ bg: '', text: '', bgHex: '', textHex: '' });
  const [colorMsg, setColorMsg] = useState('');
  const tocRef = useRef(null);
  const [clock, setClock] = useState(() => formatClock());
  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (panel === 'aa' || panel === 'brightness') {
      setColorDraft({
        bg: settings.bgCustom || '', text: settings.textCustom || '',
        bgHex: settings.bgCustom || '', textHex: settings.textCustom || '',
      });
      setColorMsg('');
    }
    // 只在打开设置面板时载入草稿，避免保存后被外部 settings 变化覆盖编辑中内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);
  // v0.6.3 单一 stripAnim：静止 -w，拖动 setValue(-w+off)，松手对同一值起
  // native timing 到 -2w/0。旧版 pageAnim(拖动)/flipAnim(动画) 双值切换，
  // 交接帧要重建 interpolate 并等 React 提交新 transform，滑到中间松手必顿一下。
  const stripAnim = useRef(new Animated.Value(-SCREEN_W)).current;
  const barAnim = useRef(new Animated.Value(0)).current; // 工具栏滑入滑出
  const [flip, setFlip] = useState(null); // {dir, snap, plan, key}
  const flipKeyRef = useRef(0);
  const dragOffsetRef = useRef(0); // 横滑跟手当前偏移（松手吸附继承）
  const flipRef = useRef(false); // 翻页动画中：延迟选区帧布局更新，保动画帧率
  // v0.5.9 动画锁+队列：同一时刻只跑一翻，连点入队串行执行，杜绝多 timing 并行
  const flipQueueRef = useRef(createFlipQueue(4));
  const flipAnimRef = useRef(null); // stripAnim 动画单一所有者，可 stop
  const flipWatchdogRef = useRef(null); // 落定看门狗：回调丢失时强制落定释放队列
  const flipAdvancingRef = useRef(false); // 跨章落定后延一帧推进队列中（非孤儿）
  const snapCacheRef = useRef(createSnapshotCache()); // 快照身份缓存（跨翻页同引用）
  const pendingTurnRef = useRef(null); // 落定才执行的换页（动画中不 setPage）
  const [interactiveReady, setInteractiveReady] = useState(true); // 落定后选区片段 idle 挂载
  const landTimersRef = useRef([]);
  const footerAnim = useRef(new Animated.Value(1)).current; // 页脚翻页淡出/落定淡入
  // v0.4.8 选区重构：正文按字形簇逐片段渲染，每片段 onLayout 记录真实矩形，
  // 落点/手柄/高亮全部查真实帧（旧版行矩形+字宽估算推列，混排必然漂移）。
  const segFramesRef = useRef(new Map()); // key -> {para,start,end,rect(相对行容器)}
  const rowFramesRef = useRef(new Map()); // rowKey -> {x,y}
  const [layoutVersion, setLayoutVersion] = useState(0);
  const layoutRafRef = useRef(null);
  const scheduleLayoutUpdate = () => {
    if (layoutRafRef.current) return;
    // v0.5.8：翻页动画中不触发整页重渲染（数百片段 onLayout 曾逐帧 setState
    // 占满 JS 线程致卡顿拖影）；动画结束由 startFlip 回调补一次更新。
    // 静止时也合并到 120ms 后一次，避免挂载期连续重渲染。
    layoutRafRef.current = setTimeout(() => {
      layoutRafRef.current = null;
      if (!flipRef.current) setLayoutVersion(v => v + 1);
    }, 120);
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
  const clearSelection = () => { setSelection(null); setSelMenu(null); setActiveNoteId(null); setShowColors(false); setShowSelMore(false); setDragPoint(null); setNativeSelRects([]); };
  // 手势回调（panResponder 只建一次）读最新值：亮度手势开关/跟随系统/
  // 工具栏与选区状态/翻页方式/当前亮度，全部走 ref 不进依赖
  const gestureCtxRef = useRef({});
  gestureCtxRef.current = {
    brightnessGesture: settings.readerBrightnessGesture !== false,
    followSystem: !!settings.readerBrightnessFollowSystem,
    barsOpen: showBars || !!panel,
    selecting: !!selection || selectingRef.current,
    brightness: settings.readerBrightness ?? 1,
    flipStyle: settings.pageFlipStyle || 'slide',
    screenH: layout.h || SCREEN_H,
  };
  const brightnessDragRef = useRef(null); // {start} 左滑调亮度进行中
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const viewableRef = useRef([]); // 滚动模式可见段落
  const longPressTimerRef = useRef(null);
  useEffect(() => {
    Animated.timing(barAnim, { toValue: showBars ? 1 : 0, duration: 220, useNativeDriver: true }).start();
  }, [showBars, barAnim]);

  const dualPage = !!settings.featDualPage && layout.w > layout.h && readMode === 'page';
  const effMargin = Math.max(18, settings.marginH ?? READER_LAYOUT.marginH);
  const pages = useMemo(() => {
    const marginH = effMargin;
    const effW = dualPage ? layout.w / 2 : layout.w;
    // 宋体字形略宽、黑体略窄；安卓字体度量略宽于估算（多折一行压页码
    // 的来源之一），系数上调留安全余量，宁可少排一字不溢出。
    const charFactor = (settings.fontFamily === 'serif' ? 1.0 : 0.99) +
      (Platform.OS === 'android' ? 0.03 : 0);
    const charsPerLine = Math.max(8,
      Math.floor((effW - marginH * 2) / (settings.fontSize * charFactor)));
    const linePx = settings.fontSize * settings.lineHeight;
    // 首页章节标题按实际折行数占高（22pt 字、行高30+下边距16，长标题
    // 折两行时旧版固定 46pt 少算 30pt，首页末行压页码）
    const titleCpl = Math.max(6, Math.floor((effW - marginH * 2) / 22));
    const titleLines = Math.min(2, Math.max(1,
      Math.ceil(textWidth(ch.title || '') / titleCpl)));
    const { linesPerPage, firstPageLines } = pageCapacity(
      layout.h, settings.fontSize, settings.lineHeight, GEO, titleLines * 30 + 16);
    const paraSpacing = settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing;
    const opts = {
      charsPerLine, linesPerPage, firstPageLines, linePx,
      imageLines: Math.ceil((240 + paraSpacing + 8) / linePx),
      paraGapLines: paraSpacing / linePx,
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
    const result = getPages(chapter);
    pagesRef.current = result;
    return result;
  }, [ch, content, chapter, layout.w, layout.h, dualPage, settings.fontSize, settings.lineHeight, effMargin, settings.paraSpacing, settings.fontFamily]);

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
  const jsSelectionRects = useMemo(
    () => (selection ? toDisplayRects(rangeRectsFromSegments(activeIndex, selection)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, activeIndex, scrollY, readMode]);
  const selectionRects = nativeAvailable ? nativeSelRects : jsSelectionRects;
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

  useEffect(() => {
    if (panel === 'progress' || panel === 'book') {
      loadStats().then(setReaderStats).catch(() => {});
    }
  }, [panel]);
  // 自动翻页：进度面板选速度档位，间隔到自动下一页；面板/选区打开或
  // 点按暂停（autoFlipPaused）时暂停，继续时重新计时
  useEffect(() => {
    const sec = settings.autoFlipSec || 0;
    if (!sec || readMode !== 'page' || panel || selection || autoFlipPaused) return undefined;
    const t = setInterval(() => turnRef.current(1), sec * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.autoFlipSec, readMode, panel, selection, autoFlipPaused]);
  // 阅读定时关闭：与听书共用 settings.sleepTimer（同一设置同一档位）；
  // 进入阅读/改档位起计时，到时停自动翻页 + 渐暗提示（点按恢复）。
  // 听书同时播放时 App 侧定时会暂停朗读并提示，此处不重复弹窗。
  useEffect(() => {
    const min = sleepMinutes(settings.sleepTimer);
    if (!min) return undefined;
    const t = setTimeout(() => {
      const cur = settingsRef.current;
      if (cur.autoFlipSec) applySettingsRef.current({ ...cur, autoFlipSec: 0 });
      setAutoFlipPaused(false);
      setSleepDimmed(true);
    }, min * 60 * 1000);
    return () => clearTimeout(t);
    // applySettings 读最新 rawSettings/settingsRef，不入依赖防重置计时
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.sleepTimer]);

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

  useEffect(() => { if (!flipRef.current) stripAnim.setValue(-(layoutRef.current.w || SCREEN_W)); }, [chapter, readMode, layout.w, stripAnim]);
  // 原生原型：外部跳页（目录/搜索/进度条）同步滚动到目标页
  useEffect(() => {
    if (!nativeMode || !nativeListRef.current) return;
    const last = nativeSyncRef.current;
    if (last.chapter === chapter && last.page === page) return;
    nativeSyncRef.current = { chapter, page };
    try { nativeListRef.current.scrollToIndex({
      index: page + (chapter > 0 ? 1 : 0), animated: false }); } catch (e) {}
  }, [nativeMode, chapter, page]); // 切章/切模式/旋转条带回静止位
  useEffect(() => () => {
    landTimersRef.current.forEach(clearTimeout);
    if (flipWatchdogRef.current) clearTimeout(flipWatchdogRef.current);
  }, []);
  const jump = (c, p) => {
    pageAnchorRef.current = { chapter: c, para: p, offset: 0 };
    onPositionChange && onPositionChange({ chapter: c, paragraph: p });
  };
  const prevChapter = () => chapter > 0 && jump(chapter - 1, 0);
  const nextChapter = () => chapter < content.chapters.length - 1 && jump(chapter + 1, 0);

  const pageAnimRef = useRef(null);
  const resetPageAnim = (duration = 200) => {
    // v0.6.8 死锁根因修复：翻页动画中绝不许 reset。旧版松手/terminate/
    // 选区等路径无条件对同一 stripAnim 起回正 timing，RN 会停掉正在跑的
    // 翻页 timing，其回调 finished=false 早退——pendingTurn 不执行、
    // flipRef 永真、队列 active 永不释放，此后滑动不跟手、松手条带停
    // 在拖动中间值（「滑动就卡住了」+文字重叠错位）。
    if (flipRef.current) return false;
    // 单一动画所有者：先停旧动画再回静止位 -w，回调精确归位，
    // 杜绝双 timing 竞争导致页面卡在中间偏移（v0.5.5 彻底修复）
    if (pageAnimRef.current) pageAnimRef.current.stop();
    const rest = -(layoutRef.current.w || SCREEN_W);
    const anim = Animated.timing(stripAnim,
      { toValue: rest, duration, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    pageAnimRef.current = anim;
    // 被 stop 的旧回正动画回调不得再写 stripAnim（旧版不看 finished，
    // startFlip 停它时回调把条带拽回静止位并清掉慢拖继承偏移）
    const watchdog = setTimeout(() => {
      if (pageAnimRef.current === anim && !flipRef.current) {
        pageAnimRef.current = null;
        anim.stop(); // 同上：停掉仍在跑的回正动画再精确归位
        stripAnim.setValue(rest); dragOffsetRef.current = 0;
      }
    }, duration + 500);
    anim.start(({ finished }) => {
      clearTimeout(watchdog);
      if (!finished || pageAnimRef.current !== anim) return;
      pageAnimRef.current = null;
      stripAnim.setValue(rest); dragOffsetRef.current = 0;
    });
    return true;
  };
  // 纯文本页快照（不注册选区帧）：v0.5.9 不再自带页脚——页脚全屏只渲染一层
  // （外层 displayFooter），旧版三页各一份+外层一份共四份叠加是重影根因。
  const snapshotOf = (chapterIdx, title, paragraphs, pg, items, dualItems, total) =>
    snapCacheRef.current.get(snapKey(chapterIdx, pg, !!dualItems), () => ({
      key: snapKey(chapterIdx, pg, !!dualItems), chapterIdx,
      title, paragraphs, page: pg, items, dualItems, total,
    }));
  const currentSnapshot = () => snapshotOf(chapter, ch.title, ch.paragraphs, pageRef.current,
    pages[pageRef.current]?.items || [],
    dualPage ? (pages[pageRef.current + 1]?.items || []) : null, pages.length);
  // 相邻页快照（横滑窥视层）：同章取相邻页，跨章用同一分页参数算首/末页
  const adjacentSnapshot = (dir, basePage = pageRef.current) => {
    const step = dualPage ? 2 : 1;
    const target = basePage + dir * step;
    if (target >= 0 && target < pages.length) {
      return snapshotOf(chapter, ch.title, ch.paragraphs, target, pages[target]?.items || [],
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
    return snapshotOf(ci, content.chapters[ci].title, content.chapters[ci].paragraphs,
      pg, other[pg]?.items || [],
      dualPage ? (other[pg + 1]?.items || []) : null, other.length);
  };
  // 页脚单一数据源：翻页中保持旧值淡出，落定才切新页淡入（见 footerModel）
  const [displayFooter, setDisplayFooter] = useState(
    () => footerModel({ clock, chapterPage: 0, chapterPages: 1, bookPercent: 0 }));
  const footerSourceRef = useRef(null);
  footerSourceRef.current = { clock, chapterPage: page, chapterPages: pages.length, bookPercent: percent };
  useEffect(() => {
    if (!flip) setDisplayFooter(footerModel(footerSourceRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flip, page, chapter, pages.length, percent, clock]);

  // v0.6.2 同章翻页位置延后落盘：动画停稳才 jump（App setState+saveProgress），
  // 滑动/动画中零进度更新零存储；跨章需立即换章渲染故不延后。卸载时补刷防丢。
  const pendingJumpRef = useRef(null);
  const flushPendingJump = () => {
    const pj = pendingJumpRef.current;
    if (pj) { pendingJumpRef.current = null; jump(pj.chapter, pj.paragraph); }
  };
  useEffect(() => () => {
    const pj = pendingJumpRef.current;
    if (pj) { pendingJumpRef.current = null;
      onPositionChange && onPositionChange({ chapter: pj.chapter, paragraph: pj.paragraph }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const executeTurnRef = useRef(null);
  const advanceFlipQueue = () => {
    flipAdvancingRef.current = false;
    const next = flipQueueRef.current.finish();
    if (next !== null && executeTurnRef.current) executeTurnRef.current(next);
  };
  const advanceFlipQueueDeferred = () => {
    flipAdvancingRef.current = true;
    setTimeout(advanceFlipQueue, 0);
  };
  const startFlip = (dir, extraSnap = null) => {
    // v0.6.3 交接零重活：动画开始时不 setPage、不换槽位、不挂载任何页面。
    // 条带三页（prev/当前交互页/next）原样保留，只对拖动中的同一 stripAnim
    // 起 native timing；换页（setPage/跨章 jump）延后到落定回调 pendingTurn。
    // 旧版松手帧 setPage+setFlip 同批：三页快照全换新对象、当前交互页卸载、
    // 目标页+下下页数百字形簇同步挂载，JS 占满交接帧——滑到中间顿一下的根因。
    // v0.6.8：先捕获慢拖偏移、再失效旧 key、最后才 stop 旧动画——
    // 旧动画回调据 key 不符判定已被取代，不会误落定/误清偏移。
    const dragInherit = dragOffsetRef.current;
    const key = ++flipKeyRef.current;
    if (flipWatchdogRef.current) { clearTimeout(flipWatchdogRef.current); flipWatchdogRef.current = null; }
    if (pageAnimRef.current) { pageAnimRef.current.stop(); pageAnimRef.current = null; }
    if (flipAnimRef.current) { flipAnimRef.current.stop(); flipAnimRef.current = null; }
    landTimersRef.current.forEach(clearTimeout); landTimersRef.current = [];
    // 无动画翻页：整页直接落定，不跑条带动画（拖动也不跟手，见手势）
    if ((settingsRef.current.pageFlipStyle || 'slide') === 'none') {
      const apply = pendingTurnRef.current; pendingTurnRef.current = null;
      if (apply) apply();
      setFlip(null); flipRef.current = false;
      stripAnim.setValue(-(layoutRef.current.w || SCREEN_W));
      dragOffsetRef.current = 0;
      setShowBars(false); setPanel(null); barAnim.setValue(0);
      if (flipQueueRef.current.snapshot().queued.length > 0) {
        // 跨章落定后排队翻页须等新章渲染（executeTurn 闭包的 chapter/pages
        // 还是旧章，立即推进会按旧章页数算目标页）；同章立即推进不掉速
        if (apply && apply.crossChapter) advanceFlipQueueDeferred();
        else advanceFlipQueue();
      } else {
        flipQueueRef.current.finish(); // 释放 active（见 landFlip 同注）
        flushPendingJump();
        setInteractiveReady(true);
        scheduleLayoutUpdate();
      }
      return;
    }
    const w = layoutRef.current.w || SCREEN_W;
    const plan = stripFlipRange(dir, w, dragInherit,
      flipDurationForQueue(flipQueueRef.current.snapshot().queued.length));
    dragOffsetRef.current = 0; // 已折算进计划，连翻不重复继承
    flipRef.current = true;
    // 翻页开始自动收工具栏/面板并瞬时去遮罩阴影层，滑动中不叠半透明层掉帧
    setShowBars(false); setPanel(null); barAnim.setValue(0);
    setFlip({ dir, plan, key, extraSnap });
    Animated.timing(footerAnim, { toValue: 0, duration: 90, useNativeDriver: true }).start();
    stripAnim.setValue(plan.start);
    const anim = Animated.timing(stripAnim, {
      toValue: plan.end, duration: plan.duration,
      easing: Easing.out(Easing.cubic), useNativeDriver: true,
    });
    flipAnimRef.current = anim;
    // 落定幂等收尾：正常完成、被外部 timing 停掉（finished=false 且
    // key 仍当前）、看门狗超时三条路都汇到这里，保证 pendingTurn
    // 必执行、stripAnim 必回整页静止位 -w、队列必释放——任一路径
    // 都不再把条带留在中间值或把后续手势堵死（v0.6.8 死锁修复）。
    let landed = false;
    const landFlip = () => {
      if (landed || flipKeyRef.current !== key) return;
      landed = true;
      if (flipWatchdogRef.current) { clearTimeout(flipWatchdogRef.current); flipWatchdogRef.current = null; }
      // 看门狗/恢复落定时 native 动画可能还在跑：先停掉（回调因 landed
      // 守卫不重入），否则它会把已归位的条带再拽到 -2w/0 停错位
      if (flipAnimRef.current === anim) { flipAnimRef.current = null; anim.stop(); }
      flipRef.current = false;
      // 落定帧：换页与条带归位 -w 同批提交，槽位按 snap.key 绝对定位，
      // 目标页纯文本组件不卸载（left 2w→w 与 strip -2w→-w 净位移为零）。
      const apply = pendingTurnRef.current; pendingTurnRef.current = null;
      if (apply) apply();
      setFlip(null);
      stripAnim.setValue(-(layoutRef.current.w || SCREEN_W));
      dragOffsetRef.current = 0;
      Animated.timing(footerAnim, { toValue: 1, duration: 140, useNativeDriver: true }).start();
      // v0.6.7 快速连翻：邻页全程保持挂载（旧版落定卸载两邻页、70ms 后
      // 与下一翻同帧重挂两页数百字形簇，是连翻卡顿主因）；远邻页已在
      // 本翻动画中预挂（extraSnap），落定零同步挂载，队列立即推进。
      // 进度只在队列排空时提交一次（连翻中途不落盘不触发 App 重渲染）；
      // 选区片段仍推迟到排空后 idle 挂载，不挤占动画帧。
      setInteractiveReady(false);
      if (flipQueueRef.current.snapshot().queued.length > 0) {
        if (apply && apply.crossChapter) advanceFlipQueueDeferred();
        else advanceFlipQueue();
      } else {
        // v0.6.8 真根因：队列为空也必须 finish() 释放 active。v0.6.7 改
        // 立即推进时只在有排队时 advance，空队列落定后 active 永不释放，
        // 下一次滑动只入队永不执行、松手条带停中间——「滑动就卡住了」。
        flipQueueRef.current.finish();
        flushPendingJump(); // 停稳（队列排空）才落盘
        landTimersRef.current = [
          setTimeout(() => {
            setInteractiveReady(true);
            scheduleLayoutUpdate(); // 交互片段挂载后刷新选区帧索引
          }, 130),
        ];
      }
    };
    flipWatchdogRef.current = setTimeout(landFlip, flipWatchdogMs(plan.duration));
    anim.start(({ finished }) => {
      const decision = flipLandDecision({ key, currentKey: flipKeyRef.current, finished });
      if (decision === 'ignore-superseded') return; // 被更新一翻取代，旧动画不收尾
      landFlip(); // land / recover-land 同收尾，绝不早退留死锁
    });
  };
  const executeTurn = (dir, opts = {}) => {
    if (!opts.keepSelection) clearSelection();
    const target = dualPage
      ? (() => {
          const next = pageRef.current + dir * 2;
          if (next >= pages.length) return { kind: 'nextChapter' };
          if (next < 0) return { kind: 'prevChapter' };
          return { kind: 'page', page: next };
        })()
      : turnTarget(pageRef.current, dir, pages.length);
    if (target.kind === 'page') {
      const a = anchorOfPage(pages, target.page);
      pendingTurnRef.current = () => {
        setPage(target.page);
        pageAnchorRef.current = { chapter, para: a.para, offset: a.offset };
        pendingJumpRef.current = { chapter, paragraph: firstParaOfPage(pages, target.page) };
      };
      startFlip(dir, adjacentSnapshot(dir, target.page));
    } else if (target.kind === 'nextChapter' && chapter < content.chapters.length - 1) {
      // 跨章落点同样延后到落定：setPage(0) 与 jump 同批，首帧即新章第 1 页
      pendingTurnRef.current = () => {
        setPage(crossChapterPage(1, 1, dualPage));
        nextChapter();
      };
      pendingTurnRef.current.crossChapter = true; // 落定后排队翻页等新章渲染
      startFlip(dir); // 跨章远邻页落定后挂载（跨章低频，不预挂错章页）
    } else if (target.kind === 'prevChapter' && chapter > 0) {
      const adj = adjacentSnapshot(-1);
      const prevParas = content.chapters[chapter - 1].paragraphs.length;
      pendingTurnRef.current = () => {
        setPage(adj ? adj.page : crossChapterPage(-1, 1, dualPage));
        jump(chapter - 1, Math.max(0, prevParas - 1));
      };
      pendingTurnRef.current.crossChapter = true; // 落定后排队翻页等新章渲染
      startFlip(dir); // 跨章远邻页落定后挂载（同上）
    } else {
      pendingTurnRef.current = null; // 边界无落定换页，清残留防误执行
      resetPageAnim(); // 书首/书尾边界：不翻页，但必须推进队列防卡死
      advanceFlipQueue();
    }
  };
  executeTurnRef.current = executeTurn;
  const turnPage = (dir, opts = {}) => {
    if (nativeAvailable) {
      if (!opts.keepSelection) clearSelection();
      const cur = nativeIndexOfPage(pageRef.current, chapter);
      setNativeTarget(t => ({ index: cur + dir, nonce: t.nonce + 1, animated: true }));
      return 'start';
    }
    // 队列自愈：有 active 却无动画在跑=落定丢失的孤儿队列，重置后
    // 本次请求立即执行，不让后续滑动永久排队/丢弃停在中间页
    if (!flipAdvancingRef.current &&
        queueOrphaned(flipQueueRef.current.snapshot(), flipRef.current)) {
      flipQueueRef.current.reset();
      pendingTurnRef.current = null;
    }
    // 动画锁：翻页中点按只入队，当前动画落定后串行执行（上限 4，超出丢弃）
    const status = flipQueueRef.current.request(dir);
    if (status === 'start') executeTurn(dir, opts);
    return status;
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

  // 左边缘返回去重：热区 overlay 与分页手势可能同报一次，500ms 内只退一级
  const backAtRef = useRef(0);
  const backOnce = () => {
    const now = Date.now();
    if (now - backAtRef.current < 500) return;
    backAtRef.current = now;
    onBack && onBack();
  };
  const backOnceRef = useRef(backOnce);
  backOnceRef.current = backOnce;
  // 安卓系统返回：面板/选区打开时先关它们，否则交 App 逐级 pop（退阅读页）
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (selMenu || selection) { clearSelection(); return true; }
      if (panel) { setPanel(null); return true; }
      if (showBars) { setShowBars(false); return true; }
      return false;
    });
    return () => sub.remove();
    // clearSelection 为稳定语义的本地函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selMenu, selection, panel, showBars]);

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (_, g) => {
      brightnessDragRef.current = null;
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (flipRef.current) return; // 翻页动画中不进选区，防松手 reset 打断落定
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
      if (flipRef.current) return; // 翻页动画中不拖页：同一 stripAnim 不并行打架
      // 左侧上下滑调亮度：窄区 (28,56] 垂直主导才接管，与边缘返回/
      // 横滑翻页/长按选区互斥（判定见 core/readerBar，单测覆盖）
      const bctx = gestureCtxRef.current;
      if (!brightnessDragRef.current &&
          classifyBrightnessGesture({ x0: g.x0, dx: g.dx, dy: g.dy,
            enabled: bctx.brightnessGesture, followSystem: bctx.followSystem,
            barsOpen: bctx.barsOpen, selecting: bctx.selecting }) === 'brightness') {
        brightnessDragRef.current = { start: bctx.brightness };
        resetPageAnim(200); // 亮度接管前条带若已被横拖，先吸附回静止位
        if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      }
      if (brightnessDragRef.current) {
        const next = brightnessFromDrag(brightnessDragRef.current.start, g.dy, bctx.screenH);
        setBrightnessPreview(prev => (prev === next ? prev : next));
        return;
      }
      if (bctx.flipStyle === 'none') return; // 无动画：拖动不跟手，松手整页落定
      if (Math.abs(g.dx) > Math.abs(g.dy) && g.x0 > 28) {
        // 横滑 1:1 跟手（左边缘 28px 让给右滑返回，不拖页不窥视），
        // 底层露出相邻页窥视层，松手吸附翻页或回正；宽度用实测宽与条带同口径
        const w = layoutRef.current.w || SCREEN_W;
        const off = dragOffset(g.dx, w);
        dragOffsetRef.current = off;
        stripAnim.setValue(-w + off); // 拖动全程只写同一 Animated.Value，零 setState
      }
    },
    onPanResponderRelease: (_, g) => {
      // 亮度手势松手：落盘预览值，不触发翻页/工具栏/返回
      if (brightnessDragRef.current) {
        const bctx = gestureCtxRef.current;
        const next = brightnessFromDrag(brightnessDragRef.current.start, g.dy, bctx.screenH);
        brightnessDragRef.current = null;
        setBrightnessPreview(null);
        if (next !== bctx.brightness) {
          applySettingsRef.current({ ...settingsRef.current, readerBrightness: next });
        }
        if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
        resetPageAnim(200); // 早退路径也必须吸附条带（翻页中守卫自动跳过）
        return;
      }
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
        dx: g.dx, dy: g.dy, vx: g.vx, x0: g.x0, width: layoutRef.current.w || SCREEN_W, wasLong,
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
          resetPageAnim(200);
          return;
        }
        if (selectionRef.current) { clearSelection(); resetPageAnim(200); return; } // 点空白取消选区
      }
      if (classifyEdgeGesture({ screen: 'reader', x0: g.x0, dx: g.dx, dy: g.dy,
            vx: g.vx, width: layoutRef.current.w || SCREEN_W }) === 'back') {
        backOnceRef.current(); resetPageAnim(200);
      }
      else if (releaseStripDecision({ flipActive: flipRef.current, action }) === 'turn') {
        // next/prev：立即翻或入队（中途反向也入队，落定后反向翻回）
        const status = turnRef.current(action === 'next' ? 1 : -1);
        // 请求被丢弃且无动画在跑时条带无人收尾，必须吸附回静止位，
        // 否则停在拖动中间值（队列死锁时的可见症状）
        if (status === 'dropped' && !flipRef.current) resetPageAnim(200);
      }
      else if (releaseStripDecision({ flipActive: flipRef.current, action }) === 'snap-back') {
        if (action === 'bars') toggleBars();
        resetPageAnim(200);
      }
      // ignore-while-flipping：翻页中松手不 reset 不呼栏，落定收尾
    },
    onPanResponderTerminate: () => {
      if (brightnessDragRef.current) { brightnessDragRef.current = null; setBrightnessPreview(null); }
      if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
      if (selectingRef.current) { selectingRef.current = false; setSelecting(false); setSelMenu('selection'); }
      resetPageAnim(200); // 翻页中被 terminate 时守卫跳过，不打断落定
    },
  }), [stripAnim]);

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
      toggleBars();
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
    if ([...t].length > 20) {
      Alert.alert('选区太长', '超过 20 字的长句不适合进生词本，建议用划线笔记收藏整句。', [
        { text: '划线笔记', onPress: promptSelectionNote },
        { text: '关闭', style: 'cancel' },
      ]);
      return;
    }
    const entry = hit || lookupWord(t) || { word: t, meaning: '' };
    const paraText = ch.paragraphs[selection.startPara] || t;
    const list = addVocab(await loadVocab(), {
      word: entry.word, meaning: entry.meaning,
      context: paraText.slice(0, 160), bookTitle: book.title,
      bookId: book.id, chapter, paragraph: selection.startPara,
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
  // v0.6.1 锁定样式唯一来源：邻页预渲染/翻页中/落定选区页共用同一份，
  // 杜绝动画前后两套几何（justify 整段 vs 逐簇左对齐）致切页文字跳动
  const segStyles = useMemo(() => readerTextStyles({
    fontSize: settings.fontSize, lineHeight: settings.lineHeight,
    fontWeight: settings.fontWeight, fontFamily: fontFamilyOf(settings),
    color: theme.text,
  }), [theme.text, settings.fontSize, settings.lineHeight, settings.fontFamily, settings.fontWeight]);
  const paraTextStyleFor = (paragraphs, index) => [styles.para,
    segStyles[headingLevel(paragraphs[index])], {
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
    applySettings({ ...settings, [kind === 'bg' ? 'bgCustom' : 'textCustom']: key,
      ...(kind === 'bg' ? { paperTexture: 'none' } : {}) });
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
  // 片段样式按标题层级缓存（稳定引用让 SegmentText memo 真正生效，
  // 父级重渲染不再逐字重绘）
  const segStyleListen = useMemo(() => ({ ...segStyles[0], color: theme.accent }),
    [segStyles, theme.accent]);
  const segStyle = index => (index === listenPara && !headingLevel(ch.paragraphs[index])
    ? segStyleListen : segStyles[headingLevel(ch.paragraphs[index])]);
  const plainSegStyle = paraText => segStyles[headingLevel(paraText)];
  const stableSegLayout = useRef((key, para, start, end, f) => {
    registerSegFrame(key, { para, start, end }, f);
  }).current;
  const indentPx = (settings.firstLineIndent || 0) * settings.fontSize;
  // 同一字形簇行结构：interactive=落定当前页（登记选区帧），
  // 非 interactive=邻页/翻页中预渲染（无 onLayout、无异步测量回写）。
  // 两者样式/缩进/行宽完全一致，动画前后像素位置恒定不重排。
  const renderClusterRow = (rowKey, para, paraText, text, baseOffset, first, interactive) => (
    <View key={rowKey} style={styles.segRow}>
      {!!first && indentPx > 0 && !headingLevel(paraText) && (
        <View style={{ width: indentPx, height: 1 }} />
      )}
      {segmentText(text).map(seg => interactive ? (
        <SegmentText key={rowKey + ':' + seg.start}
          text={seg.text} style={segStyle(para)}
          segKey={rowKey + ':' + seg.start} para={para}
          start={baseOffset + seg.start} end={baseOffset + seg.end}
          onSegLayout={stableSegLayout} />
      ) : (
        <PlainSegText key={rowKey + ':' + seg.start}
          text={seg.text} style={plainSegStyle(paraText)} />
      ))}
    </View>
  );
  const renderSegments = (rowKey, para, text, baseOffset, first) =>
    renderClusterRow(rowKey, para, ch.paragraphs[para], text, baseOffset, first, true);

  // v0.6.6 纯文本页与交互页共用同一 PageBody 树（interactive 只切换
  // 片段类型/测量/点按）：落定后邻页变当前页、idle 后切交互，图片
  // 组件实例全程不卸载重挂，不再重新解码闪烁。memo 单页隔离不变。
  const stableRowLayout = useRef((key, f) => registerRowFrame(key, f)).current;
  const stableImagePress = useRef(name => setZoomImage(name)).current;
  const renderPageBody = (snap, interactive) => (
    <PageBody snap={snap} width={layout.w || SCREEN_W} interactive={interactive}
      marginH={effMargin}
      paraSpacing={settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing}
      indentPx={indentPx} segStyles={segStyles} segStyleListen={segStyleListen}
      listenPara={interactive ? listenPara : -1}
      bg={theme.bg} textColor={theme.text} lineColor={theme.line}
      imageDir={FileSystem.documentDirectory + 'images/' + book.id + '/'}
      onImagePress={stableImagePress} onSegLayout={stableSegLayout}
      onRowLayout={stableRowLayout} />
  );
  const bookmarkExists = (book.bookmarks || [])
    .some(m => m.chapter === chapter && m.paragraph === paragraph);
  const totalChars = chapterChars.reduce((n, c) => n + c, 0);
  // v0.6.7 阅读栏派生：有效亮度（跟随系统=不调暗，左滑预览优先）、
  // 目录每章笔记划线数、进度刻度与拖动预览百分比
  const effBrightness = settings.readerBrightnessFollowSystem ? 1
    : (brightnessPreview != null ? brightnessPreview : (settings.readerBrightness ?? 1));
  const noteCounts = useMemo(
    () => chapterNoteCounts(book.notes, content.chapters.length),
    [book.notes, content]);
  const progressTicks = useMemo(
    () => chapterTicks(content.chapters.length, 40), [content]);
  const previewModel = progressPreview != null
    ? chapterPreview(chapterChars, content.chapters.length > 1
        ? progressPreview / (content.chapters.length - 1) : 0)
    : null;
  const chapterExcerpt = useMemo(() => ch.paragraphs
    .filter(t => !isImagePara(t)).join('\n').slice(0, 6000), [ch]);
  const shareCurrent = () => {
    const excerpt = (ch.paragraphs[paragraph] || '').slice(0, 300);
    Share.share({ title: book.title,
      message: '《' + book.title + '》' + (book.author ? ' · ' + book.author : '') +
        '\n' + ch.title + (excerpt ? '\n\n' + excerpt : '') }).catch(() => {});
  };
  const exportNotes = () => {
    const lines = ['《' + book.title + '》笔记导出'];
    (book.bookmarks || []).forEach(m => lines.push(
      '\n【书签】' + (content.chapters[m.chapter]?.title || '') + '\n' + (m.excerpt || '')));
    notes.forEach(n => lines.push('\n【' +
      (n.kind === 'highlight' ? '划线' : '笔记') + '】' +
      (content.chapters[n.chapter]?.title || '') +
      (n.excerpt ? '\n' + n.excerpt : '') + (n.text ? '\n' + n.text : '')));
    if (lines.length === 1) { Alert.alert('还没有笔记', '先划线或写笔记再导出'); return; }
    Share.share({ title: '导出笔记', message: lines.join('\n') }).catch(() => {});
  };
  const moreMenu = () => {
    Alert.alert(book.title, ch.title, [
      { text: '书内搜索', onPress: () => { setTocTab('search'); setPanel('toc'); } },
      { text: '我的书签', onPress: () => setPanel('book') },
      { text: 'AI 助手', onPress: () => onOpenAi && onOpenAi() },
      { text: playing ? '听书中' : '听书',
        onPress: () => onListenAt ? onListenAt(chapter, paragraph) : onListen && onListen() },
      { text: '取消', style: 'cancel' },
    ]);
  };
  const noteItems = useMemo(() => [
    ...(book.bookmarks || []).map((m, i) =>
      ({ ...m, id: 'mark-' + (m.at || i), kind: 'bookmark', markIndex: i })),
    ...[...notes].reverse(),
  ].filter(item => {
    const q = noteQuery.trim();
    if (!q) return true;
    return (item.excerpt || '').includes(q) || (item.text || '').includes(q) ||
      (content.chapters[item.chapter]?.title || '').includes(q);
    // notes 引用随 book.notes 变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [book.bookmarks, book.notes, noteQuery, content]);

  // v0.5.8 三页条带邻页快照：页码/章节/排版变化时预计算并预挂载，
  // 拖动与翻页动画中不再临时挂载邻页（旧窥视层拖动首帧才挂载致掉帧）
  const prevSnap = useMemo(() => (readMode === 'page' ? adjacentSnapshot(-1, page) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readMode, page, chapter, pages, dualPage]);
  const nextSnap = useMemo(() => (readMode === 'page' ? adjacentSnapshot(1, page) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readMode, page, chapter, pages, dualPage]);
  const curSnap = useMemo(() => currentSnapshot(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page, chapter, pages, dualPage]);
  // v0.5.9 快照冻结：翻页首帧捕获三页条带，动画中 percent/clock/paragraph
  // 变化不重算条带内容，杜绝动画图层中途换页/重复渲染
  const stripFrozenRef = useRef({ key: 0, prev: null, cur: null, next: null });
  if (flip && stripFrozenRef.current.key !== flip.key) {
    stripFrozenRef.current = { key: flip.key, prev: prevSnap, cur: curSnap, next: nextSnap };
  }
  const stripPrev = flip ? stripFrozenRef.current.prev : prevSnap;
  const stripCur = flip ? stripFrozenRef.current.cur : curSnap;
  const stripNext = flip ? stripFrozenRef.current.next : nextSnap;
  // 邻页/当前页图片提前预解码：翻到图片页时已在缓存，不等挂载才解码
  const prefetchedRef = useRef(new Set());
  useEffect(() => {
    const dir = FileSystem.documentDirectory + 'images/' + book.id + '/';
    snapshotImageUris([stripPrev, stripCur, stripNext], dir)
      .filter(uri => !prefetchedRef.current.has(uri))
      .forEach(uri => { prefetchedRef.current.add(uri);
        Image.prefetch(uri).catch(() => {}); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripPrev, stripCur, stripNext, book.id]);

  // ---- 完整原生阅读器载荷与事件（v0.6.11）----
  const nativePagesJson = useMemo(() => {
    if (!nativeAvailable) return '[]';
    const prevSnapN = chapter > 0 ? adjacentSnapshot(-1, 0) : null;
    const nextSnapN = chapter < content.chapters.length - 1
      ? adjacentSnapshot(1, pages.length - 1) : null;
    const toSentinel = snap => snap && ({
      items: snap.items, paragraphs: snap.paragraphs,
      title: snap.title, pageIndex: snap.page,
    });
    return JSON.stringify(buildNativePages({
      pages, paragraphs: ch.paragraphs, title: ch.title,
      prev: toSentinel(prevSnapN), next: toSentinel(nextSnapN),
      imageDir: FileSystem.documentDirectory + 'images/' + book.id + '/',
    }));
    // adjacentSnapshot 读 pageOptsRef/缓存，pages/chapter 变化即重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeAvailable, pages, chapter, content, book.id]);
  const nativeStyleJson = useMemo(() => JSON.stringify(buildNativeStyle({
    fontSize: settings.fontSize, lineHeight: settings.lineHeight,
    fontFamily: settings.fontFamily || 'default',
    fontWeight: settings.fontWeight,
    textColor: theme.text, bgColor: theme.bg, accentColor: theme.accent,
    marginH: effMargin, topPad: GEO.topPad, bottomReserve: GEO.bottomReserve,
    paraSpacing: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing,
    indentPx,
  })), [settings.fontSize, settings.lineHeight, settings.fontFamily,
    settings.fontWeight, settings.paraSpacing, theme, effMargin, indentPx]);
  const nativeHighlightsJson = useMemo(
    () => JSON.stringify(buildNativeHighlights(book.notes, chapter)),
    [book.notes, chapter]);
  const nativeSelectionJson = useMemo(
    () => JSON.stringify(buildNativeSelection(selection)), [selection]);

  // 外部跳页（目录/搜索/进度/听读跟随/切章）同步原生滚动；
  // 原生落定来源与当前页一致时不回环滚动
  useEffect(() => {
    if (!nativeAvailable) return;
    const origin = nativeOriginRef.current;
    if (origin.chapter === chapter && origin.page === page) return;
    nativeOriginRef.current = { chapter, page };
    setNativeTarget(t => ({
      index: nativeIndexOfPage(page, chapter), nonce: t.nonce + 1, animated: false,
    }));
  }, [nativeAvailable, chapter, page]);

  const onNativeSettled = e => {
    const idx = e.nativeEvent.index;
    const action = settledAction(idx, {
      chapter, chapterCount: content.chapters.length, pageCount: pages.length,
    });
    setShowBars(false); setPanel(null); barAnim.setValue(0);
    if (action.kind === 'prevChapter') {
      const prevParas = content.chapters[chapter - 1].paragraphs.length;
      const adj = adjacentSnapshot(-1, 0);
      if (adj) {
        setPage(adj.page);
        nativeOriginRef.current = { chapter: chapter - 1, page: adj.page };
      }
      jump(chapter - 1, Math.max(0, prevParas - 1));
      return;
    }
    if (action.kind === 'nextChapter') {
      setPage(0);
      nativeOriginRef.current = { chapter: chapter + 1, page: 0 };
      jump(chapter + 1, 0);
      return;
    }
    nativeOriginRef.current = { chapter, page: action.page };
    if (action.page !== pageRef.current) {
      setPage(action.page);
      const a = anchorOfPage(pages, action.page);
      pageAnchorRef.current = { chapter, para: a.para, offset: a.offset };
      jump(chapter, firstParaOfPage(pages, action.page));
    }
  };
  const onNativeSelection = e => {
    const ev = e.nativeEvent;
    if (ev.phase === 'clear') { clearSelection(); return; }
    if (ev.phase === 'end') {
      selectingRef.current = false;
      setSelecting(false);
      const rects = parseNativeRects(ev.rectsJson);
      if (rects.length) setNativeSelRects(rects);
      if (selectionRef.current) setSelMenu('selection');
      return;
    }
    const pos = nativePos(ev);
    if (!pos) return;
    if (ev.phase === 'start') {
      anchorRef.current = pos;
      selectingRef.current = true;
      setSelecting(true);
      setActiveNoteId(null);
      setSelMenu(null);
      setSelection(expandSelection(ch.paragraphs, pos));
    } else if (ev.phase === 'drag') {
      if (anchorRef.current) setSelection(normalizeSelection(anchorRef.current, pos));
    } else if (ev.phase === 'handle') {
      const range = selectionRef.current;
      if (!range) return;
      const other = ev.which === 'start' ? rangeEnd(range) : rangeStart(range);
      setSelection(normalizeSelection(pos, other));
    }
  };
  const onNativeHighlightTap = e => {
    const note = notes.find(n => String(n.id) === String(e.nativeEvent.noteId));
    if (!note) return;
    setActiveNoteId(note.id);
    setSelection(highlightRange(note, ch.paragraphs));
    setNativeSelRects(parseNativeRects(e.nativeEvent.rectsJson));
    setSelMenu('highlight');
  };

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}
      onLayout={e => {
        const next = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
        // 状态栏显隐的容器高小差不重分页/不整树重渲染（见 core/layout）
        if (shouldAcceptLayout(layoutRef.current, next)) setLayout(next);
      }}>
      {/* 全屏沉浸：隐藏顶部状态栏，呼出工具栏时恢复显示 */}
      <StatusBar hidden={!showBars} animated
        style={settings.theme === 'night' ? 'light' : 'dark'} />
      {!!paperTexture(settings.paperTexture).line && (
        <View pointerEvents="none" style={styles.textureLayer}>
          {Array.from({ length: 40 }).map((_, i) => (
            <View key={i} style={{ height: 27, borderBottomWidth: 1,
              borderBottomColor: paperTexture(settings.paperTexture).line }} />
          ))}
        </View>
      )}
      {nativeAvailable ? (
        <View style={{ flex: 1, overflow: 'hidden', backgroundColor: theme.bg }}>
          {/* 完整原生阅读器（v0.6.11）：TextKit/原生文本布局正文，
              原生分页滑动+长按选区手柄+划线高亮+听读高亮；
              哨兵页跨章，选区菜单/划线数据与 JS 模式共用。 */}
          <NativeReaderView
            style={{ flex: 1 }}
            pagesJson={nativePagesJson}
            styleJson={nativeStyleJson}
            highlightsJson={nativeHighlightsJson}
            selectionJson={nativeSelectionJson}
            listenPara={listenPara}
            targetIndex={nativeIndexOfPage(page, chapter)}
            targetAnimated={nativeTarget.animated}
            targetNonce={nativeTarget.nonce}
            onPageSettled={onNativeSettled}
            onSelection={onNativeSelection}
            onSelectionRects={e => {
              if (selectionRef.current) {
                setNativeSelRects(parseNativeRects(e.nativeEvent.rectsJson));
              }
            }}
            onTap={e => {
              if (e.nativeEvent.zone === 'bars') toggleBars();
              else { setShowBars(false); setPanel(null); barAnim.setValue(0); }
            }}
            onHighlightTap={onNativeHighlightTap}
            onImageTap={e => setZoomImage(e.nativeEvent.name)}
            onSelectionEdge={e => maybeEdgeTurn(
              e.nativeEvent.dir > 0 ? layout.w - 10 : 10)}
          />
          {/* 左侧上下滑调亮度热区（28~56px，垂直主导才抢占，
              与边缘返回/横滑翻页/选区互斥，判定同 JS 模式） */}
          <View
            style={{ position: 'absolute', left: 28, top: 0, bottom: 0, width: 28 }}
            onMoveShouldSetResponderCapture={e => {
              const t = e.nativeEvent;
              if (nativeBrightnessRef.current.touchId !== t.identifier) {
                nativeBrightnessRef.current = {
                  start: null, touchId: t.identifier, x0: t.pageX, y0: t.pageY,
                  base: settings.readerBrightness ?? 1,
                };
              }
              const b = nativeBrightnessRef.current;
              const dx = t.pageX - b.x0;
              const dy = t.pageY - b.y0;
              return classifyBrightnessGesture({
                x0: b.x0, dx, dy,
                enabled: settings.readerBrightnessGesture !== false,
                followSystem: !!settings.readerBrightnessFollowSystem,
                barsOpen: showBars || !!panel,
                selecting: !!selection || selectingRef.current,
              }) === 'brightness';
            }}
            onResponderGrant={e => {
              nativeBrightnessRef.current = {
                start: settings.readerBrightness ?? 1,
                x0: e.nativeEvent.pageX, y0: e.nativeEvent.pageY,
                base: settings.readerBrightness ?? 1,
              };
            }}
            onResponderMove={e => {
              const b = nativeBrightnessRef.current;
              if (b.start == null) return;
              const next = brightnessFromDrag(
                b.base, e.nativeEvent.pageY - b.y0, layout.h || SCREEN_H);
              setBrightnessPreview(prev => (prev === next ? prev : next));
            }}
            onResponderRelease={e => {
              const b = nativeBrightnessRef.current;
              nativeBrightnessRef.current = { start: null };
              setBrightnessPreview(null);
              if (b.start == null) return;
              const next = brightnessFromDrag(
                b.base, e.nativeEvent.pageY - b.y0, layout.h || SCREEN_H);
              if (next !== (settings.readerBrightness ?? 1)) {
                applySettings({ ...settings, readerBrightness: next });
              }
            }}
            onResponderTerminate={() => {
              nativeBrightnessRef.current = { start: null };
              setBrightnessPreview(null);
            }}
          />
          <View pointerEvents="none" style={[styles.pageFooter,
            { bottom: GEO.footerBottom, left: effMargin, right: effMargin }]}>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.left}
            </Text>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.right}
            </Text>
          </View>
        </View>
      ) : nativeMode ? (
        <View style={{ flex: 1, overflow: 'hidden', backgroundColor: theme.bg }}>
          {/* 原生分页原型：系统原生横向分页滚动（iOS UIScrollView paging /
              Android 原生横滚吸附），与 JS 条带同分页结果 A/B 对比。
              哨兵页=上章末页/下章首页，滑到即跨章。原型暂不支持划线
              选区与听读高亮（纯文本页），切回滑动模式即恢复。 */}
          <FlatList
            key={'native-' + chapter + '-' + pages.length}
            ref={nativeListRef}
            horizontal pagingEnabled
            showsHorizontalScrollIndicator={false}
            data={[
              ...(chapter > 0 ? [{ sentinel: -1 }] : []),
              ...pages.map((_, i) => ({ page: i })),
              ...(chapter < content.chapters.length - 1 ? [{ sentinel: 1 }] : []),
            ]}
            keyExtractor={(it, i) => 'np-' + chapter + '-' + i}
            initialScrollIndex={page + (chapter > 0 ? 1 : 0)}
            getItemLayout={(_, i) => ({ length: layout.w || SCREEN_W,
              offset: (layout.w || SCREEN_W) * i, index: i })}
            windowSize={3} initialNumToRender={2} maxToRenderPerBatch={2}
            onMomentumScrollEnd={e => {
              const w = layout.w || SCREEN_W;
              const idx = pageFromOffset(e.nativeEvent.contentOffset.x, w,
                pages.length + (chapter > 0 ? 1 : 0) +
                (chapter < content.chapters.length - 1 ? 1 : 0));
              const off = chapter > 0 ? 1 : 0;
              if (chapter > 0 && idx === 0) {
                const prevParas = content.chapters[chapter - 1].paragraphs.length;
                jump(chapter - 1, Math.max(0, prevParas - 1)); return;
              }
              if (chapter < content.chapters.length - 1 && idx === pages.length + off) {
                jump(chapter + 1, 0); return;
              }
              const pg = Math.min(pages.length - 1, Math.max(0, idx - off));
              nativeSyncRef.current = { chapter, page: pg };
              if (pg !== pageRef.current) {
                setPage(pg);
                const a = anchorOfPage(pages, pg);
                pageAnchorRef.current = { chapter, para: a.para, offset: a.offset };
                jump(chapter, firstParaOfPage(pages, pg));
              }
              setShowBars(false); setPanel(null); barAnim.setValue(0);
            }}
            renderItem={({ item }) => {
              const w = layout.w || SCREEN_W;
              const snap = item.sentinel
                ? adjacentSnapshot(item.sentinel, item.sentinel > 0 ? pages.length - 1 : 0)
                : snapshotOf(chapter, ch.title, ch.paragraphs, item.page,
                    pages[item.page]?.items || [], null, pages.length);
              return (
                <Pressable style={{ width: w, flex: 1, overflow: 'hidden',
                    backgroundColor: theme.bg }}
                  onPress={e => {
                    const zone = tapZone(e.nativeEvent.locationX, w);
                    const off = chapter > 0 ? 1 : 0;
                    if (zone === 'bars') { toggleBars(); return; }
                    const cur = pageRef.current + off;
                    const target = cur + (zone === 'next' ? 1 : -1);
                    const total = pages.length + off +
                      (chapter < content.chapters.length - 1 ? 1 : 0);
                    if (target >= 0 && target < total && nativeListRef.current) {
                      nativeListRef.current.scrollToIndex({ index: target, animated: true });
                    }
                  }}>
                  {snap ? renderPageBody(snap, false) : null}
                </Pressable>
              );
            }}
          />
          <View pointerEvents="none" style={[styles.pageFooter,
            { bottom: GEO.footerBottom, left: effMargin, right: effMargin }]}>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.left}
            </Text>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.right}
            </Text>
          </View>
          {showBars && (
            <View pointerEvents="none" style={{ position: 'absolute', top: GEO.topPad - 18,
              alignSelf: 'center', backgroundColor: theme.bar, borderRadius: 10,
              paddingHorizontal: 10, paddingVertical: 3 }}>
              <Text style={{ fontSize: 11, color: theme.sub }}>
                原生分页原型 · 划线选区暂不支持，切回「滑动」恢复
              </Text>
            </View>
          )}
        </View>
      ) : readMode === 'page' ? (
        <View style={{ flex: 1, overflow: 'hidden' }} ref={pageBoxRef} {...panResponder.panHandlers}
          onLayout={() => {
            if (pageBoxRef.current && pageBoxRef.current.measureInWindow) {
              pageBoxRef.current.measureInWindow((x, y) => { pageOriginRef.current = { x, y }; });
            }
          }}>
          {/* v0.5.8 三页条带：邻页纯文本预挂载、当前页居中，条带宽 3w 静止 -w。
              拖动/翻页只动原生 transform，动画中零挂载；翻页中当前页先纯文本，
              动画结束再挂选区片段，避免数百片段挂载抢动画帧。 */}
          <Animated.View style={{ flex: 1, width: stripSlotLeft(3, layout.w || SCREEN_W),
            backgroundColor: theme.bg,
            transform: [
              { perspective: 1200 },
              { translateX: stripAnim },
              ...(flip && settings.pageFlipStyle === 'sim' ? [
                { rotateY: stripAnim.interpolate({
                    inputRange: [Math.min(flip.plan.start, flip.plan.end),
                      Math.max(flip.plan.start, flip.plan.end)],
                    outputRange: flip.dir > 0 ? ['0deg', '-14deg'] : ['14deg', '0deg'],
                    extrapolate: 'clamp' }) },
              ] : []),
            ] }}>
            {/* 槽位按 snap.key 绝对定位：落定换页时目标页组件不卸载只移 left，
                与 stripAnim 归位净位移为零，交接/落定帧均无页面挂载 */}
            {stripPrev ? (
              <View key={stripPrev.key} style={{ position: 'absolute', top: 0, bottom: 0,
                left: stripSlotLeft(0, layout.w || SCREEN_W),
                width: layout.w || SCREEN_W, overflow: 'hidden', backgroundColor: theme.bg }}>
                {renderPageBody(stripPrev, false)}
              </View>
            ) : (
              <View key="slot-prev-empty" style={{ position: 'absolute', top: 0, bottom: 0,
                left: stripSlotLeft(0, layout.w || SCREEN_W),
                width: layout.w || SCREEN_W, backgroundColor: theme.bg }} />
            )}
            <View key={stripCur.key} style={{ position: 'absolute', top: 0, bottom: 0,
              left: stripSlotLeft(1, layout.w || SCREEN_W), width: layout.w || SCREEN_W,
              overflow: 'hidden', backgroundColor: theme.bg }}>
              {renderPageBody(stripCur, interactiveReady)}
            </View>
            {stripNext ? (
              <View key={stripNext.key} style={{ position: 'absolute', top: 0, bottom: 0,
                left: stripSlotLeft(2, layout.w || SCREEN_W), width: layout.w || SCREEN_W,
                overflow: 'hidden', backgroundColor: theme.bg }}>
                {renderPageBody(stripNext, false)}
              </View>
            ) : (
              <View key="slot-next-empty" style={{ position: 'absolute', top: 0, bottom: 0,
                left: stripSlotLeft(2, layout.w || SCREEN_W), width: layout.w || SCREEN_W,
                backgroundColor: theme.bg }} />
            )}
            {flip && flip.extraSnap &&
              ![stripPrev, stripCur, stripNext].some(x => x && x.key === flip.extraSnap.key) && (
              <View key={flip.extraSnap.key} style={{ position: 'absolute', top: 0, bottom: 0,
                left: stripSlotLeft(flip.dir > 0 ? 3 : -1, layout.w || SCREEN_W),
                width: layout.w || SCREEN_W, overflow: 'hidden', backgroundColor: theme.bg }}>
                {renderPageBody(flip.extraSnap, false)}
              </View>
            )}
          </Animated.View>
          {/* 页脚单层渲染：唯一数据源 displayFooter，翻页中淡出、落定切新页淡入 */}
          <Animated.View pointerEvents="none" style={[styles.pageFooter,
            { bottom: GEO.footerBottom, left: effMargin, right: effMargin,
              opacity: Animated.multiply(
                barAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }), footerAnim) }]}>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.left}
            </Text>
            <Text style={[styles.pageFooterText, { color: theme.sub }]}>
              {displayFooter.right}
            </Text>
          </Animated.View>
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
          contentContainerStyle={[styles.body, { paddingTop: GEO.topPad, paddingHorizontal: effMargin }]}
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
              <Image source={{ uri: imageUri(imageParaName(item)) }} fadeDuration={0}
                style={{ width: '100%', height: 260, borderRadius: 12, backgroundColor: theme.bg }} resizeMode="contain" />
            </TouchableOpacity>
          ) : (
            <View onLayout={e => registerRowFrame('s' + index, e.nativeEvent.layout)}
              style={{ marginTop: headingLevel(item) ? 18 : 0,
              marginBottom: settings.paraSpacing ?? READER_LAYOUT.defaultParaSpacing,
              backgroundColor: highlightedParas.has(index) ? 'rgba(196,154,76,0.18)' : 'transparent' }}>
              {renderSegments('s' + index, index, item, 0, true)}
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

      <EdgeSwipeBack onBack={backOnce} />
      {/* AI 悬浮球：常驻可拖动贴边、位置记忆；工具栏收起时半透明不挡正文 */}
      {!selMenu && !selection && !panel && !showBars && settings.aiFabAlways && (
        <AiFab width={layout.w || SCREEN_W} height={layout.h || SCREEN_H}
          saved={settings.aiFabPos}
          translucent
          onSave={p => applySettings({ ...settings, aiFabPos: p })}
          onPress={() => onOpenAi && onOpenAi()} />
      )}

      {/* 划线/选区覆盖层（根坐标，分页与滚动共用；翻页过渡中隐藏防残影） */}
      {!flip && !nativeAvailable && highlightRects.flatMap(h => h.rects.map((r, ri) => (
        <View key={h.note.id + '-' + ri} pointerEvents="none"
          style={[styles.hlRect, { left: r.x, top: r.y, width: r.w, height: r.h,
            backgroundColor: highlightColor(h.note.color).bg,
            borderBottomColor: highlightColor(h.note.color).dot }]} />
      )))}
      {!flip && !nativeAvailable && selectionRects.map((r, ri) => (
        <View key={'sel-' + ri} pointerEvents="none"
          style={[styles.selRect, { left: r.x, top: r.y, width: r.w, height: r.h }]} />
      ))}
      {selection && selectionRects.length > 0 && selMenu !== 'highlight' && !nativeAvailable && (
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
              <Image source={{ uri: imageUri(zoomImage) }} fadeDuration={0}
                style={{ width: layout.w, height: layout.h * 0.85 }} resizeMode="contain" />
            )}
            <Text style={styles.zoomHint}>点按任意处关闭</Text>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* 顶部页眉（微信读书式）：章节标题左、书名右，小字不挤占正文；工具栏弹出时被其覆盖 */}
      <Animated.View pointerEvents="none" style={[styles.pageHeader,
        { top: GEO.headerTop, height: GEO.headerHeight,
          left: settings.marginH ?? READER_LAYOUT.marginH,
          right: settings.marginH ?? READER_LAYOUT.marginH,
          opacity: barAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}>
        <Text style={[styles.pageHeaderText, { color: theme.sub }]} numberOfLines={1}>
          {ch.title}
        </Text>
        <Text style={[styles.pageHeaderText, { color: theme.sub, flexShrink: 1 }]} numberOfLines={1}>
          {book.title}
        </Text>
      </Animated.View>

      {effBrightness < 1 && (
        <View pointerEvents="none" style={[styles.brightnessLayer,
          { opacity: (1 - effBrightness) * 0.55 }]} />
      )}
      {brightnessPreview != null && (
        <View pointerEvents="none" style={styles.brightnessPill}>
          <Ionicons name="sunny-outline" size={16} color="#F7F3EA" />
          <Text style={styles.brightnessPillText}>
            亮度 {Math.round(brightnessPreview * 100)}%</Text>
        </View>
      )}
      {sleepDimmed && (
        <Pressable style={styles.sleepDim} onPress={() => setSleepDimmed(false)}>
          <Text style={styles.sleepDimTitle}>定时关闭已到</Text>
          <Text style={styles.sleepDimSub}>自动翻页已停止 · 点按任意处继续阅读</Text>
        </Pressable>
      )}

      {/* v0.5.7 顶部极简栏：返回 + 书签/分享/更多（无章节标题） */}
      <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
        style={[styles.topBar, { paddingTop: GEO.barTopPad, backgroundColor: theme.bar, borderBottomColor: theme.line,
          opacity: barAnim,
          transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [-110, 0] }) }] }]}>
        <TouchableOpacity onPress={onBack} hitSlop={12} style={styles.topIconBtn}>
          <Ionicons name="chevron-back" size={26} color={theme.text} />
        </TouchableOpacity>
        <View style={{ flex: 1 }} />
        <View style={styles.topActions}>
          <TouchableOpacity hitSlop={8} style={styles.topIconBtn}
            onPress={() => { setTocTab('search'); setPanel('toc'); }}>
            <Ionicons name="search-outline" size={22} color={theme.text} />
          </TouchableOpacity>
          <TouchableOpacity onPress={addBookmark} hitSlop={8} style={styles.topIconBtn}>
            <Ionicons name={bookmarkExists ? 'bookmark' : 'bookmark-outline'} size={22}
              color={bookmarkExists ? theme.accent : theme.text} />
          </TouchableOpacity>
          <TouchableOpacity hitSlop={8} style={styles.topIconBtn}
            onPress={() => onListenAt ? onListenAt(chapter, paragraph) : onListen && onListen()}>
            <Ionicons name={playing ? 'headset' : 'headset-outline'} size={22}
              color={playing ? theme.accent : theme.text} />
          </TouchableOpacity>
          <TouchableOpacity onPress={shareCurrent} hitSlop={8} style={styles.topIconBtn}>
            <Ionicons name="share-outline" size={22} color={theme.text} />
          </TouchableOpacity>
          <TouchableOpacity onPress={moreMenu} hitSlop={8} style={styles.topIconBtn}>
            <Ionicons name="ellipsis-horizontal" size={22} color={theme.text} />
          </TouchableOpacity>
        </View>
      </Animated.View>

      {/* 右下「听」圆钮：随工具栏显隐，一键切听书并联动当前阅读位置；
          AI 圆钮为可拖悬浮球（AiFab，默认右下、拖动贴边记忆），不重复渲染 */}
      {/* 面板空白收起遮罩：全屏透明 Pressable 在正文之上、栏/面板之下，
          点击空白收起面板并拦截穿透手势，防误翻页/误滑正文 */}
      {!!panel && (
        <Pressable style={styles.panelMask} onPress={() => setPanel(null)} />
      )}

      {/* 自动翻页状态胶囊：点按暂停/继续（不挡正文点按翻页区之外） */}
      {!!settings.autoFlipSec && readMode === 'page' && !panel && !selection &&
        !sleepDimmed && (
        <View pointerEvents="box-none" style={[styles.autoFlipWrap,
          { bottom: showBars ? 104 : 34 }]}>
          <TouchableOpacity style={styles.autoFlipPill} activeOpacity={0.85}
            onPress={() => setAutoFlipPaused(v => !v)}>
            <Ionicons name={autoFlipPaused ? 'play' : 'pause'} size={14} color="#F7F3EA" />
            <Text style={styles.autoFlipText}>
              {autoFlipPaused
                ? '自动翻页已暂停 · 点按继续'
                : '自动翻页 ' + autoFlipLabel(settings.autoFlipSec) + ' · 点按暂停'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* AI / 听水平并排双圆钮：同尺寸同基线间距 12，随工具栏显隐，
          面板展开时上移到面板上沿上方，绝不压面板边缘（上拉全屏时隐藏） */}
      {showBars && !selMenu && !selection && !panelExpanded && (
        <View style={[styles.fabPair, {
          bottom: fabPairBottom(panel ? (panelH || panelHeight(layout.h || SCREEN_H, false)) : 0),
        }]}>
          <TouchableOpacity style={styles.pairFab} hitSlop={6}
            onPress={() => onOpenAi && onOpenAi()}>
            <Text style={styles.pairFabAiText}>AI</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.pairFab} hitSlop={6}
            onPress={() => onListenAt ? onListenAt(chapter, paragraph) : onListen && onListen()}>
            <Text style={styles.listenFabText}>{playing ? '听中' : '听'}</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* 底部半屏面板（非 Modal：上半屏正文实时可见，调样式即时预览） */}
      {!!panel && (
        <View onLayout={e => setPanelH(e.nativeEvent.layout.height)}
          style={[styles.readerPanel, {
          // 短面板自适应高度去空白（上限44%），长面板固定44%/上拉78%
          ...(isShortPanel(panel) && !panelExpanded
            ? { maxHeight: panelHeight(layout.h || SCREEN_H, false), paddingBottom: 18 }
            : { height: panelHeight(layout.h || SCREEN_H, panelExpanded) }),
          backgroundColor: theme.bar, borderTopColor: theme.line,
        }]}>
          <TouchableOpacity hitSlop={10} style={styles.panelHandleWrap}
            onPress={() => (panel === 'toc' || panel === 'book') &&
              setPanelExpanded(v => !v)}>
            <View style={[styles.dragHandle, { backgroundColor: theme.line }]} />
          </TouchableOpacity>
          {panel === 'toc' && (
            <View style={{ flex: 1 }}>
              <View style={[styles.segmented, { backgroundColor: theme.bg }]}>
                {[{ k: 'search', l: '搜本书' }, { k: 'toc', l: '目录' },
                  { k: 'outline', l: 'AI 大纲' }].map(t => (
                  <TouchableOpacity key={t.k} onPress={() => setTocTab(t.k)}
                    style={[styles.segment, tocTab === t.k &&
                      { backgroundColor: theme.accent }]}>
                    <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: '600',
                      color: tocTab === t.k ? (theme.onAccent || '#fff') : theme.sub }}>
                      {t.l}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {tocTab === 'search' && (
                <View style={{ flex: 1 }}>
                  <View style={[styles.searchWrap, { backgroundColor: theme.bg }]}>
                    <TextInput style={[styles.searchInput, { color: theme.text }]}
                      placeholder="输入关键词（至少 2 个字）" placeholderTextColor={theme.sub}
                      value={query} onChangeText={setQuery} returnKeyType="search" />
                  </View>
                  <Text style={[styles.searchCount, { color: theme.sub }]}>
                    {query.trim().length >= 2 ? `共 ${searchResults.length} 处命中` : ''}
                  </Text>
                  <FlatList data={searchResults}
                    keyExtractor={(r, i) => r.chapter + '-' + r.paragraph + '-' + i}
                    renderItem={({ item }) => (
                      <TouchableOpacity style={styles.resultItem}
                        onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                            {item.chapterTitle}</Text>
                          <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}
                            numberOfLines={2}>{item.snippet}</Text>
                        </View>
                      </TouchableOpacity>
                    )} />
                </View>
              )}
              {tocTab === 'outline' && (
                <View style={{ paddingHorizontal: 22, paddingTop: 18 }}>
                  <Text style={{ color: theme.sub, fontSize: 14, lineHeight: 22 }}>
                    用 AI 把本章整理成结构化大纲（结合原文，不编造）。生成在 AI 助手里完成，可继续追问或保存为笔记。
                  </Text>
                  <TouchableOpacity style={[styles.panelPrimaryBtn, { backgroundColor: theme.accent }]}
                    onPress={() => { setPanel(null);
                      onAiExplain && onAiExplain(chapterExcerpt, 'outline'); }}>
                    <Text style={{ color: theme.onAccent || '#fff', fontSize: 15, fontWeight: '700' }}>
                      生成本章 AI 大纲</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.panelGhostBtn, { borderColor: theme.line }]}
                    onPress={() => { setPanel(null);
                      onAiExplain && onAiExplain(chapterExcerpt, 'mindmap'); }}>
                    <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>
                      生成本章思维导图</Text>
                  </TouchableOpacity>
                </View>
              )}
              {tocTab === 'toc' && (
                <View style={{ flex: 1 }}>
                  <FlatList ref={tocRef} data={content.chapters}
                    keyExtractor={(_, i) => String(i)}
                    initialScrollIndex={Math.max(0, chapter - 2)}
                    getItemLayout={(_, i) => ({ length: 64, offset: 64 * i, index: i })}
                    onScrollToIndexFailed={() => {}}
                    contentContainerStyle={{ paddingBottom: 64 }}
                    renderItem={({ item, index }) => {
                      const rowState = tocRowState(index, chapter);
                      const meta = formatChapterMeta(chapterChars[index], noteCounts[index]);
                      return (
                      <TouchableOpacity style={[styles.tocItem,
                        { paddingLeft: 22 + tocLevel(item.title) * 18 }]}
                        onPress={() => { setPanel(null); jump(index, 0); }}>
                        <View style={{ flex: 1 }}>
                          <Text numberOfLines={1} style={{
                            fontSize: tocLevel(item.title) === 0 ? 16 : 15,
                            lineHeight: 21,
                            color: rowState === 'current' ? theme.accent
                              : rowState === 'read' ? theme.sub : theme.text,
                            fontWeight: rowState === 'current' || tocLevel(item.title) === 0
                              ? '700' : '400',
                          }}>
                            {item.title}
                          </Text>
                          {!!meta && (
                            <Text numberOfLines={1}
                              style={{ color: theme.sub, fontSize: 11.5, lineHeight: 16, marginTop: 2 }}>
                              {meta}</Text>
                          )}
                        </View>
                        {rowState === 'current' && (
                          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>
                            当前读到</Text>
                        )}
                        {rowState === 'read' && (
                          <View style={styles.tocReadMark}>
                            <Ionicons name="checkmark" size={13} color={theme.sub} />
                            <Text style={{ color: theme.sub, fontSize: 12 }}>已读</Text>
                          </View>
                        )}
                        {rowState === 'current' && (
                          <TouchableOpacity hitSlop={8} onPress={addBookmark}>
                            <Ionicons name={bookmarkExists ? 'bookmark' : 'bookmark-outline'}
                              size={18} color={theme.accent} />
                          </TouchableOpacity>
                        )}
                      </TouchableOpacity>
                      );
                    }} />
                  <View style={styles.tocFloatRow}>
                    <TouchableOpacity style={[styles.tocFloatBtn,
                      { backgroundColor: theme.bg, borderColor: theme.line }]}
                      onPress={() => tocRef.current?.scrollToIndex({
                        index: chapter, viewPosition: 0.3, animated: true })}>
                      <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>
                        ◎ 定位当前章</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.tocFloatBtn,
                      { backgroundColor: theme.bg, borderColor: theme.line }]}
                      onPress={() => tocRef.current?.scrollToEnd({ animated: true })}>
                      <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>
                        去底部 ↓</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </View>
          )}

          {panel === 'book' && (
            <View style={{ flex: 1 }}>
              <View style={styles.bookCard}>
                <View style={{ flex: 1, marginRight: 14 }}>
                  <Text numberOfLines={2} style={{ color: theme.text, fontSize: 18,
                    lineHeight: 25, fontWeight: '700' }}>{book.title}</Text>
                  {!!book.author && (
                    <Text numberOfLines={1} style={{ color: theme.sub, fontSize: 13,
                      lineHeight: 19, marginTop: 4 }}>{book.author}</Text>
                  )}
                  <Text style={{ color: theme.sub, fontSize: 13, lineHeight: 19, marginTop: 8 }}>
                    已读 {percent}% · 累计阅读 {formatDuration(readerStats ? summarize(readerStats).total : 0)}
                    {' · '}{notes.length} 条笔记
                  </Text>
                </View>
                <BookCover book={book} size="small" showProgress={false} />
              </View>
              <View style={styles.quickRow}>
                {[
                  { icon: 'git-network-outline', label: '思维导图',
                    fn: () => { setPanel(null); onAiExplain && onAiExplain(chapterExcerpt, 'mindmap'); } },
                  { icon: 'scale-outline', label: '反方律师',
                    fn: () => { setPanel(null); onAiExplain && onAiExplain(chapterExcerpt, 'counter'); } },
                  { icon: 'search-outline', label: '搜索笔记',
                    fn: () => setPanelExpanded(true) },
                  { icon: 'download-outline', label: '导出笔记', fn: exportNotes },
                ].map(q => (
                  <TouchableOpacity key={q.label} style={styles.quickItem} onPress={q.fn}>
                    <View style={[styles.quickIcon, { backgroundColor: theme.bg }]}>
                      <Ionicons name={q.icon} size={21} color={theme.accent} />
                    </View>
                    <Text style={{ color: theme.text, fontSize: 12, lineHeight: 17, marginTop: 5 }}>
                      {q.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={[styles.searchWrap, { backgroundColor: theme.bg, marginTop: 6 }]}>
                <TextInput style={[styles.searchInput, { color: theme.text }]}
                  placeholder="搜索本书笔记 / 划线 / 书签" placeholderTextColor={theme.sub}
                  value={noteQuery} onChangeText={setNoteQuery} returnKeyType="search" />
              </View>
              {noteItems.length === 0 ? (
                <Text style={[styles.emptyHint, { color: theme.sub }]}>
                  {noteQuery ? '没有匹配的笔记，换个关键词试试。'
                    : '还没有想法、划线或书签。长按正文即可划线写笔记，顶部书签图标可收藏当前位置。'}
                </Text>
              ) : (
                <FlatList data={noteItems} keyExtractor={n => n.id}
                  contentContainerStyle={{ paddingBottom: 20 }}
                  renderItem={({ item }) => (
                    <View style={styles.resultItem}>
                      <TouchableOpacity style={{ flex: 1 }}
                        onPress={() => { setPanel(null); jump(item.chapter, item.paragraph); }}>
                        <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                          {item.kind === 'bookmark' ? '书签'
                            : item.kind === 'highlight' ? '划线'
                            : item.kind === 'ai' ? 'AI 笔记' : '笔记'}
                          {' · '}{content.chapters[item.chapter]?.title ||
                            '第 ' + (item.chapter + 1) + ' 章'}
                        </Text>
                        {!!item.excerpt && (
                          <Text style={{ color: theme.sub, fontSize: 13, lineHeight: 20, marginTop: 4 }}
                            numberOfLines={2}>{item.excerpt}…</Text>
                        )}
                        {!!item.text && (
                          <Text style={{ color: theme.text, fontSize: 14, lineHeight: 21, marginTop: 4 }}>
                            {item.text}</Text>
                        )}
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => copyNoteItem(item)} hitSlop={8}>
                        <Text style={{ color: theme.accent, fontSize: 14, marginLeft: 12 }}>复制</Text>
                      </TouchableOpacity>
                      <TouchableOpacity hitSlop={8} onPress={async () => {
                        if (item.kind === 'bookmark') await deleteBookmark(item.markIndex);
                        else { const u = await deleteNote(book.id, item.id);
                          if (u) onBookChange(u); }
                      }}>
                        <Text style={{ color: '#B3402E', fontSize: 14, marginLeft: 12 }}>删除</Text>
                      </TouchableOpacity>
                    </View>
                  )} />
              )}
            </View>
          )}

          {panel === 'progress' && (
            <View style={{ paddingHorizontal: 22, paddingTop: 8 }}>
              <View style={styles.statRow}>
                <View style={styles.statCol}>
                  <Text style={[styles.statNum, { color: theme.text }]}>{percent}%</Text>
                  <Text style={[styles.statLabel, { color: theme.sub }]}>
                    {formatRemaining(totalChars, percent / 100)}</Text>
                </View>
                <View style={styles.statCol}>
                  <Text style={[styles.statNum, { color: theme.text }]}>
                    {formatDuration(readerStats ? summarize(readerStats).today : 0)}</Text>
                  <Text style={[styles.statLabel, { color: theme.sub }]}>今日阅读时长</Text>
                </View>
                <View style={styles.statCol}>
                  <Text style={[styles.statNum, { color: theme.text }]}>{notes.length} 条</Text>
                  <Text style={[styles.statLabel, { color: theme.sub }]}>笔记 / 划线</Text>
                </View>
              </View>
              {/* 拖动预览浮标：章名 + 全书百分比，松手才跳转 */}
              <View style={[styles.previewBubble, { backgroundColor: theme.bg,
                borderColor: progressPreview != null ? theme.accent : theme.line }]}>
                <Text numberOfLines={1} style={{ color: theme.text, fontSize: 14,
                  lineHeight: 20, fontWeight: '600', textAlign: 'center' }}>
                  {progressPreview != null
                    ? content.chapters[progressPreview]?.title : ch.title}
                </Text>
                <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17,
                  textAlign: 'center' }}>
                  {previewModel
                    ? '全书 ' + previewModel.percent + '% · 第 ' +
                      (previewModel.index + 1) + '/' + content.chapters.length +
                      ' 章' + (progressPreview !== chapter ? ' · 松手跳转' : '')
                    : '全书 ' + percent + '% · 第 ' + (chapter + 1) + '/' +
                      content.chapters.length + ' 章'}
                </Text>
              </View>
              <View style={styles.progressSliderRow}>
                <TouchableOpacity onPress={prevChapter} disabled={chapter === 0} hitSlop={6}
                  style={[styles.chapterSideBtn, { borderColor: theme.line,
                    opacity: chapter === 0 ? 0.4 : 1 }]}>
                  <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>
                    ‹ 上一章</Text>
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                  <ReaderSlider theme={theme}
                    ratio={progressPreview != null
                      ? (content.chapters.length > 1
                          ? progressPreview / (content.chapters.length - 1) : 0)
                      : (content.chapters.length > 1
                          ? chapter / (content.chapters.length - 1) : 0)}
                    onChange={r => setProgressPreview(chapterAtRatio(r, content.chapters.length))}
                    onRelease={r => {
                      const target = chapterAtRatio(r, content.chapters.length);
                      setProgressPreview(null);
                      if (target !== chapter) jump(target, 0);
                    }} />
                  {/* 章节刻度 */}
                  <View pointerEvents="none" style={styles.tickRow}>
                    {progressTicks.map((t, i) => (
                      <View key={i} style={[styles.tickDot, {
                        left: (t * 100) + '%', backgroundColor: theme.sub }]} />
                    ))}
                  </View>
                </View>
                <TouchableOpacity onPress={nextChapter} hitSlop={6}
                  disabled={chapter >= content.chapters.length - 1}
                  style={[styles.chapterSideBtn, { borderColor: theme.line,
                    opacity: chapter >= content.chapters.length - 1 ? 0.4 : 1 }]}>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: theme.accent }}>
                    下一章 ›</Text>
                </TouchableOpacity>
              </View>
              <Text style={{ color: theme.sub, fontSize: 12, textAlign: 'center', marginTop: 4 }}>
                {readMode === 'page' ? `第 ${page + 1}/${pages.length} 页`
                  : `第 ${paragraph + 1}/${ch.paragraphs.length} 段`}
              </Text>
              {/* 自动翻页速度档位 */}
              <View style={styles.panelChipRow}>
                <Text style={[styles.panelChipLabel, { color: theme.text }]}>自动翻页</Text>
                <View style={styles.panelChips}>
                  {AUTO_FLIP_SPEEDS.map(sec => {
                    const on = (settings.autoFlipSec || 0) === sec;
                    return (
                      <TouchableOpacity key={sec}
                        onPress={() => { setAutoFlipPaused(false);
                          applySettings({ ...settings, autoFlipSec: sec }); }}
                        style={[styles.panelChip, { borderColor: theme.line },
                          on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 13, lineHeight: 18,
                          color: on ? (theme.onAccent || '#fff') : theme.text }}>
                          {autoFlipLabel(sec)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
              {readMode !== 'page' && !!settings.autoFlipSec && (
                <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17, marginTop: 6 }}>
                  自动翻页在翻页模式下生效，当前为上下滚动。</Text>
              )}
              {/* 阅读定时关闭：与听书共用同一设置 */}
              <View style={styles.panelChipRow}>
                <Text style={[styles.panelChipLabel, { color: theme.text }]}>定时关闭</Text>
                <View style={styles.panelChips}>
                  {SLEEP_OPTIONS.map(o => {
                    const on = (settings.sleepTimer || 'off') === o.value;
                    return (
                      <TouchableOpacity key={o.value}
                        onPress={() => { setSleepDimmed(false);
                          applySettings({ ...settings, sleepTimer: o.value }); }}
                        style={[styles.panelChip, { borderColor: theme.line },
                          on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 13, lineHeight: 18,
                          color: on ? (theme.onAccent || '#fff') : theme.text }}>
                          {o.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
              <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17, marginTop: 6 }}>
                定时与听书共用同一设置：到时停止自动翻页并渐暗提示，
                听书播放中同时暂停朗读。</Text>
            </View>
          )}

          {panel === 'brightness' && (
            <ScrollView showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 20 }}>
              <View style={[styles.sliderRow,
                settings.readerBrightnessFollowSystem && { opacity: 0.35 }]}
                pointerEvents={settings.readerBrightnessFollowSystem ? 'none' : 'auto'}>
                <Ionicons name="sunny-outline" size={18} color={theme.sub} />
                <View style={{ flex: 1 }}>
                  <ReaderSlider theme={theme}
                    ratio={sliderRatio(settings.readerBrightness ?? 1, 0.3, 1)}
                    onChange={r => applySlider('readerBrightness', sliderValue(r, 0.3, 1, 0.01))} />
                </View>
                <Ionicons name="sunny" size={22} color={theme.accent} />
              </View>
              {[
                { label: '跟随系统亮度', sub: '开启后不调暗页面，亮度由系统决定',
                  value: !!settings.readerBrightnessFollowSystem,
                  fn: v => applySettings({ ...settings, readerBrightnessFollowSystem: v }) },
                { label: '左侧上下滑调亮度', sub: '翻页模式下在页面左侧上下滑动',
                  value: settings.readerBrightnessGesture !== false,
                  fn: v => applySettings({ ...settings, readerBrightnessGesture: v }) },
              ].map(row => (
                <View key={row.label} style={styles.brightToggleRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontSize: 15, lineHeight: 21 }}>
                      {row.label}</Text>
                    <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 17 }}>
                      {row.sub}</Text>
                  </View>
                  <TouchableOpacity hitSlop={8} onPress={() => row.fn(!row.value)}
                    style={[styles.miniSwitch,
                      { backgroundColor: row.value ? theme.accent : theme.line }]}>
                    <View style={[styles.miniSwitchDot,
                      { alignSelf: row.value ? 'flex-end' : 'flex-start' }]} />
                  </TouchableOpacity>
                </View>
              ))}
              <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 18, marginTop: 8 }}>
                页内亮度为遮罩调暗，不改变系统亮度。</Text>
              <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>颜色</Text>
              <View style={styles.themeBlockRow}>
                {['white', 'paper', 'eye', 'night'].map(k => {
                  const t = THEMES[k];
                  const on = settings.theme === k && !settings.bgCustom;
                  return (
                    <TouchableOpacity key={k} style={[styles.themeBlock,
                      { backgroundColor: t.bg, borderColor: on ? theme.accent : theme.line,
                        borderWidth: on ? 2 : 1 }]}
                      onPress={() => applySettings({ ...settings, theme: k,
                        bgCustom: '', textCustom: '', paperTexture: 'none' })}>
                      <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>
                        {t.name === '护眼' ? '护眼绿' : t.name}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>背景</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={{ flexDirection: 'row', gap: 10, paddingRight: 8 }}>
                  {PAPER_TEXTURES.map(t => {
                    const on = (settings.paperTexture || 'none') === t.key;
                    return (
                      <TouchableOpacity key={t.key} style={[styles.textureBlock,
                        { backgroundColor: t.bg || theme.bg,
                          borderColor: on ? theme.accent : theme.line,
                          borderWidth: on ? 2 : 1 }]}
                        onPress={() => applySettings({ ...settings,
                          paperTexture: t.key, bgCustom: t.bg })}>
                        {!!t.line && [0, 1, 2].map(i => (
                          <View key={i} style={{ height: 1, backgroundColor: t.line,
                            marginVertical: 5, alignSelf: 'stretch' }} />
                        ))}
                        <Text style={{ fontSize: 12, lineHeight: 17,
                          color: t.key === 'night' ? '#D7DEE0' : '#2B2620' }}>{t.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </ScrollView>
              <Text style={{ color: theme.sub, fontSize: 12, lineHeight: 18, marginTop: 12 }}>
                点选立刻生效并自动保存。更多自定义颜色在「A 排版 → 更多排版」里。
              </Text>
            </ScrollView>
          )}

          {panel === 'aa' && (
            <ScrollView showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 20 }}>
              {!aaSub && (<>
                <View style={styles.aaHeadRow}>
                  <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600' }}>
                    字体大小</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ color: theme.sub, fontSize: 13 }}>仅应用到当前书籍</Text>
                    <TouchableOpacity hitSlop={8}
                      onPress={() => onSettingsChange({ ...rawSettings,
                        readerPerBook: !rawSettings.readerPerBook })}
                      style={[styles.miniSwitch,
                        { backgroundColor: rawSettings.readerPerBook ? theme.accent : theme.line }]}>
                      <View style={[styles.miniSwitchDot,
                        { alignSelf: rawSettings.readerPerBook ? 'flex-end' : 'flex-start' }]} />
                    </TouchableOpacity>
                  </View>
                </View>
                <Text style={[styles.panelSectionLabel, { color: theme.sub, marginTop: 8 }]}>
                  排版预设</Text>
                <View style={styles.presetRow}>
                  {AA_PRESETS.map(pr => {
                    const on = matchAaPreset(settings, settings.readerCustomPreset) === pr.key;
                    return (
                      <TouchableOpacity key={pr.key}
                        onPress={() => applySettings({ ...settings, ...presetValues(pr) })}
                        style={[styles.panelChip, { borderColor: theme.line },
                          on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14, lineHeight: 20,
                          color: on ? (theme.onAccent || '#fff') : theme.text }}>
                          {pr.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                  {!!settings.readerCustomPreset && (() => {
                    const on = matchAaPreset(settings, settings.readerCustomPreset) === 'mine';
                    return (
                      <TouchableOpacity
                        onPress={() => applySettings({ ...settings,
                          ...snapshotAaPreset(settings.readerCustomPreset) })}
                        style={[styles.panelChip, { borderColor: theme.line },
                          on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14, lineHeight: 20,
                          color: on ? (theme.onAccent || '#fff') : theme.text }}>
                          我的预设</Text>
                      </TouchableOpacity>
                    );
                  })()}
                  {matchAaPreset(settings, settings.readerCustomPreset) === 'custom' && (
                    <View style={[styles.panelChip, { borderColor: theme.accent }]}>
                      <Text style={{ fontSize: 14, lineHeight: 20, color: theme.accent }}>
                        当前自定义</Text>
                    </View>
                  )}
                  <TouchableOpacity
                    onPress={() => applySettings({ ...settings,
                      readerCustomPreset: snapshotAaPreset(settings) })}
                    style={[styles.panelChip, { borderColor: theme.line }]}>
                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.accent }}>
                      保存当前为预设</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.sliderRow}>
                  <Text style={{ color: theme.sub, fontSize: 14 }}>A</Text>
                  <View style={{ flex: 1 }}>
                    <ReaderSlider theme={theme} centerLabel={String(settings.fontSize)}
                      ratio={sliderRatio(settings.fontSize, 14, 28)}
                      onChange={r => applySlider('fontSize', sliderValue(r, 14, 28, 1))} />
                  </View>
                  <Text style={{ color: theme.text, fontSize: 20, fontWeight: '600' }}>A</Text>
                </View>
                <View style={styles.dualSliderRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>边距</Text>
                    <View style={styles.sliderRow}>
                      <Text style={{ color: theme.sub, fontSize: 12 }}>小</Text>
                      <View style={{ flex: 1 }}>
                        <ReaderSlider theme={theme}
                          ratio={sliderRatio(settings.marginH ?? 22, 14, 34)}
                          onChange={r => applySlider('marginH', sliderValue(r, 14, 34, 1))} />
                      </View>
                      <Text style={{ color: theme.sub, fontSize: 12 }}>大</Text>
                    </View>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>行距</Text>
                    <View style={styles.sliderRow}>
                      <Text style={{ color: theme.sub, fontSize: 12 }}>紧</Text>
                      <View style={{ flex: 1 }}>
                        <ReaderSlider theme={theme}
                          ratio={sliderRatio(settings.lineHeight, 1.5, 2.1)}
                          onChange={r => applySlider('lineHeight', sliderValue(r, 1.5, 2.1, 0.05))} />
                      </View>
                      <Text style={{ color: theme.sub, fontSize: 12 }}>松</Text>
                    </View>
                  </View>
                </View>
                <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>主题</Text>
                <View style={styles.themeBlockRow}>
                  {['white', 'paper', 'eye', 'night'].map(k => {
                    const t = THEMES[k];
                    const on = settings.theme === k && !settings.bgCustom;
                    return (
                      <TouchableOpacity key={k} style={[styles.themeBlock,
                        { backgroundColor: t.bg, borderColor: on ? theme.accent : theme.line,
                          borderWidth: on ? 2 : 1, height: 44 }]}
                        onPress={() => applySettings({ ...settings, theme: k,
                          bgCustom: '', textCustom: '', paperTexture: 'none' })}>
                        <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>
                          {t.name === '护眼' ? '护眼绿' : t.name}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Text style={[styles.panelSectionLabel, { color: theme.sub }]}>纸张</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={{ flexDirection: 'row', gap: 10, paddingRight: 8 }}>
                    {PAPER_TEXTURES.map(t => {
                      const on = (settings.paperTexture || 'none') === t.key;
                      return (
                        <TouchableOpacity key={t.key} style={[styles.textureBlock,
                          { backgroundColor: t.bg || theme.bg, width: 68, height: 52,
                            borderColor: on ? theme.accent : theme.line,
                            borderWidth: on ? 2 : 1 }]}
                          onPress={() => applySettings({ ...settings,
                            paperTexture: t.key, bgCustom: t.bg })}>
                          <Text style={{ fontSize: 12, lineHeight: 17,
                            color: t.key === 'night' ? '#D7DEE0' : '#2B2620' }}>
                            {t.label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </ScrollView>
                <View style={styles.capsuleRow}>
                  {[
                    { k: 'font', l: '字体样式' },
                    { k: 'indent', l: '首行缩进' },
                    { k: 'flip', l: '翻页方式' },
                  ].map(c => (
                    <TouchableOpacity key={c.k} style={[styles.capsuleBtn,
                      { borderColor: theme.line }]} onPress={() => setAaSub(c.k)}>
                      <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
                        {c.l} ›</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TouchableOpacity style={[styles.panelGhostBtn, { borderColor: theme.line }]}
                  onPress={() => setAaSub('more')}>
                  <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>
                    更多排版（字重 / 段距 / 双页 / 护眼 / 自定义颜色）›</Text>
                </TouchableOpacity>
              </>)}
              {!!aaSub && (
                <TouchableOpacity hitSlop={8} style={{ paddingVertical: 6 }}
                  onPress={() => setAaSub(null)}>
                  <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>
                    ‹ 返回排版</Text>
                </TouchableOpacity>
              )}
              {aaSub === 'font' && (<>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>字体</Text>
                  <View style={styles.chips}>
                    {FONT_OPTIONS.map(o => (
                      <TouchableOpacity key={o.key}
                        onPress={() => applySettings({ ...settings, fontFamily: o.key })}
                        style={[styles.chip, { borderColor: theme.line },
                          settings.fontFamily === o.key &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: settings.fontFamily === o.key
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>字重</Text>
                  <View style={styles.chips}>
                    {[{ v: '400', l: '常规' }, { v: '500', l: '中等' },
                      { v: '700', l: '加粗' }].map(o => (
                      <TouchableOpacity key={o.v}
                        onPress={() => applySettings({ ...settings, fontWeight: o.v })}
                        style={[styles.chip, { borderColor: theme.line },
                          settings.fontWeight === o.v &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: settings.fontWeight === o.v
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              </>)}
              {aaSub === 'indent' && (
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>首行缩进</Text>
                  <View style={styles.chips}>
                    {[{ v: 0, l: '无缩进' }, { v: 2, l: '缩进 2 字' }].map(o => (
                      <TouchableOpacity key={o.l}
                        onPress={() => applySettings({ ...settings, firstLineIndent: o.v })}
                        style={[styles.chip, { borderColor: theme.line },
                          (settings.firstLineIndent || 0) === o.v &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: (settings.firstLineIndent || 0) === o.v
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}
              {aaSub === 'flip' && (<>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>翻页方式</Text>
                </View>
                <View style={styles.flipModeGrid}>
                  {FLIP_MODES.map(m => {
                    const on = flipModeOf(settings) === m.key;
                    return (
                      <TouchableOpacity key={m.key}
                        onPress={() => applySettings({ ...settings,
                          ...settingsForFlipMode(m.key) })}
                        style={[styles.flipModeItem, { borderColor: on ? theme.accent : theme.line },
                          on && { backgroundColor: theme.bg }]}>
                        <Text style={{ fontSize: 15, lineHeight: 21, fontWeight: '700',
                          color: on ? theme.accent : theme.text }}>{m.label}</Text>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: theme.sub,
                          marginTop: 2 }}>{m.desc}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>)}
              {aaSub === 'more' && (<>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>段落间距</Text>
                  <View style={styles.chips}>
                    {[{ v: 8, l: '紧凑' }, { v: 14, l: '标准' }, { v: 24, l: '宽松' }].map(o => (
                      <TouchableOpacity key={o.l}
                        onPress={() => applySettings({ ...settings, paraSpacing: o.v })}
                        style={[styles.chip, { borderColor: theme.line },
                          settings.paraSpacing === o.v &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: settings.paraSpacing === o.v
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>AI 按钮常驻</Text>
                  <View style={styles.chips}>
                    {[{ v: false, l: '随工具栏' }, { v: true, l: '半透明贴边' }].map(o => (
                      <TouchableOpacity key={o.l}
                        onPress={() => applySettings({ ...settings, aiFabAlways: o.v })}
                        style={[styles.chip, { borderColor: theme.line },
                          !!settings.aiFabAlways === o.v &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: !!settings.aiFabAlways === o.v
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>横屏双页</Text>
                  <View style={styles.chips}>
                    {[{ v: true, l: '开启' }, { v: false, l: '关闭' }].map(o => (
                      <TouchableOpacity key={o.l}
                        onPress={() => applySettings({ ...settings, featDualPage: o.v })}
                        style={[styles.chip, { borderColor: theme.line },
                          !!settings.featDualPage === o.v &&
                            { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                        <Text style={{ fontSize: 14,
                          color: !!settings.featDualPage === o.v
                            ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
                <View style={styles.settingRow}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>护眼提醒</Text>
                  <View style={styles.chips}>
                    {[{ v: false, l: '关闭' }, { v: 20, l: '20分钟' },
                      { v: 30, l: '30分钟' }, { v: 45, l: '45分钟' }].map(o => {
                      const on = o.v === false ? !settings.featEyeCare
                        : !!settings.featEyeCare && (settings.eyeCareMin || 30) === o.v;
                      return (
                        <TouchableOpacity key={o.l}
                          onPress={() => applySettings({ ...settings,
                            featEyeCare: o.v !== false,
                            eyeCareMin: o.v || settings.eyeCareMin || 30 })}
                          style={[styles.chip, { borderColor: theme.line },
                            on && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                          <Text style={{ fontSize: 14,
                            color: on ? (theme.onAccent || '#fff') : theme.text }}>{o.l}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
                <View style={[styles.colorSection, { paddingHorizontal: 0 }]}>
                  <Text style={[styles.settingLabel, { color: theme.text }]}>背景色</Text>
                  <View style={styles.colorSwatches}>
                    {BG_PRESETS.map(o => (
                      <TouchableOpacity key={o.key || 'theme'}
                        onPress={() => pickColor('bg', o.key)}
                        style={[styles.colorSwatch, { borderColor: theme.line,
                            backgroundColor: o.bg || baseTheme.bg },
                          (normalizeHex(colorDraft.bg) || '') === o.key &&
                            { borderColor: theme.accent, borderWidth: 2 }]}>
                        <Text style={{ fontSize: 11, lineHeight: 16,
                          color: o.bg && contrastRatio(o.bg, '#26221C') < 3
                            ? '#F7F3EA' : '#26221C' }}>{o.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <View style={styles.hexRow}>
                    <Text style={[styles.hexLabel, { color: theme.sub }]}>自定义</Text>
                    <TextInput style={[styles.hexInput, { color: theme.text,
                        borderColor: theme.line, backgroundColor: theme.bg }]}
                      value={colorDraft.bgHex} onChangeText={v => typeColorHex('bg', v)}
                      placeholder="#F7F3EA（留空跟随主题）" placeholderTextColor={theme.sub}
                      autoCapitalize="characters" autoCorrect={false} maxLength={7} />
                    <TouchableOpacity onPress={() => confirmHex('bg')} hitSlop={8}>
                      <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>
                        确认</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.settingLabel, { color: theme.text, marginTop: 18 }]}>
                    文字颜色</Text>
                  <View style={styles.colorSwatches}>
                    {TEXT_PRESETS.map(o => (
                      <TouchableOpacity key={o.key || 'theme'}
                        onPress={() => pickColor('text', o.key)}
                        style={[styles.colorSwatch, { borderColor: theme.line,
                            backgroundColor: previewBg },
                          (normalizeHex(colorDraft.text) || '') === o.key &&
                            { borderColor: theme.accent, borderWidth: 2 }]}>
                        <Text style={{ color: o.color || baseTheme.text, fontSize: 13,
                          lineHeight: 18, fontWeight: '700' }}>字</Text>
                        <Text style={{ color: o.color || baseTheme.text, fontSize: 10,
                          lineHeight: 14 }}>{o.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <View style={styles.hexRow}>
                    <Text style={[styles.hexLabel, { color: theme.sub }]}>自定义</Text>
                    <TextInput style={[styles.hexInput, { color: theme.text,
                        borderColor: theme.line, backgroundColor: theme.bg }]}
                      value={colorDraft.textHex} onChangeText={v => typeColorHex('text', v)}
                      placeholder="#26221C（留空跟随主题）" placeholderTextColor={theme.sub}
                      autoCapitalize="characters" autoCorrect={false} maxLength={7} />
                    <TouchableOpacity onPress={() => confirmHex('text')} hitSlop={8}>
                      <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>
                        确认</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={[styles.colorPreview,
                    { backgroundColor: previewBg, borderColor: theme.line }]}>
                    <Text style={{ color: previewText, fontSize: 16, lineHeight: 27 }}>
                      预览：读书使人充实，讨论使人机敏。</Text>
                  </View>
                  {previewContrast != null && previewContrast < 3 && (
                    <Text style={styles.colorWarn}>
                      提醒：背景与文字对比度较低，可能看不清，请确认预览效果。</Text>
                  )}
                  {!!colorMsg && (
                    <Text style={[styles.colorMsg,
                      { color: colorMsg.startsWith('✓') ? theme.accent : '#B3402E' }]}>
                      {colorMsg}</Text>
                  )}
                </View>
              </>)}
            </ScrollView>
          )}
        </View>
      )}

      {/* 底部极简 5 图标栏（无文字，选中高亮，点按切换半屏面板） */}
      <Animated.View pointerEvents={showBars ? 'auto' : 'none'}
        style={[styles.bottomBar, { paddingBottom: GEO.barBottomPad, backgroundColor: theme.bar, borderTopColor: theme.line,
          opacity: barAnim,
          transform: [{ translateY: barAnim.interpolate({ inputRange: [0, 1], outputRange: [170, 0] }) }] }]}>
        <View style={styles.iconBarRow}>
          {READER_TABS.map(t => {
            const on = panel === t.key;
            return (
              <TouchableOpacity key={t.key} hitSlop={8} style={styles.iconBarItem}
                onPress={() => togglePanel(t.key)}>
                <Ionicons name={t.icon} size={25}
                  color={on ? theme.accent : theme.sub} />
                <View style={[styles.iconBarDot,
                  { backgroundColor: on ? theme.accent : 'transparent' }]} />
              </TouchableOpacity>
            );
          })}
        </View>
      </Animated.View>
    </View>
  );
}

/** 预渲染字形簇（邻页/翻页中）：与 SegmentText 同样式同结构，无 onLayout 测量 */
const PlainSegText = React.memo(function PlainSegText({ text, style }) {
  return <Text style={style} allowFontScaling={false}>{text}</Text>;
});

/** 阅读图片：source 按 uri 记忆 + 关安卓默认 300ms 淡入（闪烁来源之一） */
const ReaderImage = React.memo(function ReaderImage({ uri, bg }) {
  const source = useMemo(() => ({ uri }), [uri]);
  return (
    <Image source={source} fadeDuration={0} resizeMode="contain"
      style={{ width: '100%', height: 240, borderRadius: 12, backgroundColor: bg }} />
  );
});

/**
 * 单页正文（邻页预渲染/翻页中/落定交互页共用同一棵树，v0.6.6）：
 * interactive 只切换片段组件（PlainSegText↔SegmentText 测量）、图片
 * 点按与行帧登记，容器/标题/段落/图片的 type 与 key 全程恒定——
 * 邻页落定变当前页、idle 后切交互时图片实例不卸载、不重新解码。
 * 几何（topPad/bottomReserve）与分页容量、页脚共用 GEO 单一来源；
 * 文本样式仍是 v0.6.1 锁定样式，动画前后像素位置恒定。
 */
const PageBody = React.memo(function PageBody({
  snap, width, marginH, paraSpacing, indentPx, segStyles, segStyleListen,
  listenPara, bg, textColor, lineColor, imageDir, interactive,
  onImagePress, onSegLayout, onRowLayout,
}) {
  const row = (rowKey, it, paraText, canInteract) => (
    <View key={rowKey} style={styles.segRow}>
      {!!it.first && indentPx > 0 && !headingLevel(paraText) && (
        <View style={{ width: indentPx, height: 1 }} />
      )}
      {segmentText(it.text).map(seg => canInteract ? (
        <SegmentText key={rowKey + ':' + seg.start}
          text={seg.text}
          style={it.para === listenPara && !headingLevel(paraText)
            ? segStyleListen : segStyles[headingLevel(paraText)]}
          segKey={rowKey + ':' + seg.start} para={it.para}
          start={it.start + seg.start} end={it.start + seg.end}
          onSegLayout={onSegLayout} />
      ) : (
        <PlainSegText key={rowKey + ':' + seg.start}
          text={seg.text} style={segStyles[headingLevel(paraText)]} />
      ))}
    </View>
  );
  const items = (list, isDual) => list.map((it, i) =>
    (it.para === 0 && it.first && isDupTitle(it.text, snap.title)) ? null
    : isImagePara(it.text) ? (
      <TouchableOpacity key={readerImageKey(it.para, imageParaName(it.text))}
        disabled={!interactive || isDual}
        onPress={() => onImagePress && onImagePress(imageParaName(it.text))}
        style={{ marginBottom: paraSpacing }}>
        <ReaderImage uri={imageDir + imageParaName(it.text)} bg={bg} />
      </TouchableOpacity>
    ) : (
      <View key={'p-' + it.para + '-' + it.start}
        onLayout={interactive && !isDual
          ? e => onRowLayout('p' + snap.page + ':' + i, e.nativeEvent.layout)
          : undefined}
        style={{ marginTop: it.first && headingLevel(it.text) ? 18 : 0,
          marginBottom: it.last ? paraSpacing : 0 }}>
        {row(isDual ? 'dual-' + i : 'p' + snap.page + ':' + i,
          it, snap.paragraphs[it.para], interactive && !isDual)}
      </View>
    ));
  return (
    <View pointerEvents={interactive ? 'auto' : 'none'}
      style={{ flex: 1, overflow: 'hidden', width, backgroundColor: bg,
        paddingLeft: marginH,
        paddingRight: snap.dualItems ? width / 2 + 12 : marginH,
        paddingTop: GEO.topPad, paddingBottom: GEO.bottomReserve }}>
      {snap.page === 0 && (
        <Text style={[styles.chapterTitle, { color: textColor, marginBottom: 16 }]}
          numberOfLines={2}>{snap.title}</Text>
      )}
      {items(snap.items, false)}
      {!!snap.dualItems && (
        <View pointerEvents="none" style={{ position: 'absolute', top: GEO.topPad,
          bottom: GEO.bottomReserve, left: width / 2 + 12,
          right: marginH, borderLeftWidth: 0.5, borderLeftColor: lineColor, paddingLeft: 16 }}>
          {items(snap.dualItems, true)}
        </View>
      )}
    </View>
  );
});

/** 选区手柄：圆点+竖线，可拖动精确调整起止字；拒绝父级手势抢占 */
/** 单个字形簇片段：真实布局帧是选区命中的唯一几何来源 */
const SegmentText = React.memo(function SegmentText({ text, style, segKey, para, start, end, onSegLayout }) {
  return (
    <Text style={style} allowFontScaling={false}
      onLayout={e => onSegLayout(segKey, para, start, end, e.nativeEvent.layout)}>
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

/** 全宽滑杆：拖动/点按映射比例，centerLabel 显示当前值（如字号） */
function ReaderSlider({ theme, ratio, onChange, onRelease, centerLabel }) {
  const [width, setWidth] = useState(0);
  const cbRef = useRef({});
  cbRef.current = { onChange, onRelease, width };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: e => {
      const w = cbRef.current.width;
      if (w > 0) cbRef.current.onChange(
        Math.min(1, Math.max(0, e.nativeEvent.locationX / w)));
    },
    onPanResponderMove: e => {
      const w = cbRef.current.width;
      if (w > 0) cbRef.current.onChange(
        Math.min(1, Math.max(0, e.nativeEvent.locationX / w)));
    },
    onPanResponderRelease: e => {
      const w = cbRef.current.width;
      if (w > 0 && cbRef.current.onRelease) cbRef.current.onRelease(
        Math.min(1, Math.max(0, e.nativeEvent.locationX / w)));
    },
  }), []);
  const r = Math.min(1, Math.max(0, ratio || 0));
  return (
    <View {...responder.panHandlers} style={styles.readerSlider}
      onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      <View pointerEvents="none" style={[styles.sliderTrack, { backgroundColor: theme.line }]}>
        <View style={[styles.sliderFill,
          { backgroundColor: theme.accent, width: Math.round(r * 100) + '%' }]} />
      </View>
      <View pointerEvents="none" style={[styles.readerSliderThumb,
        { backgroundColor: theme.accent, left: Math.max(0, r * width - 11) }]}>
        {!!centerLabel && (
          <Text style={{ color: theme.onAccent || '#fff', fontSize: 10,
            lineHeight: 13, fontWeight: '700' }}>{centerLabel}</Text>
        )}
      </View>
    </View>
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
  segRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', width: '100%' },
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
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 8, paddingTop: GEO.barTopPad, paddingBottom: 12,
            paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center',
            borderBottomWidth: 0.5 },
  topBtn: { fontSize: 15, lineHeight: 21 },
  topTitle: { flex: 1, flexShrink: 1, textAlign: 'center', fontSize: 16, lineHeight: 22, fontWeight: '600', marginHorizontal: 16 },
  topActions: { flexDirection: 'row', gap: 6, flexShrink: 0, marginLeft: 8, marginRight: 4 },
  bottomBar: { position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 8, paddingHorizontal: 20,
               paddingTop: 10, paddingBottom: 26, borderTopWidth: 0.5 },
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
  tocItem: { height: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, gap: 12 },
  tocReadMark: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  searchWrap: { marginHorizontal: 20, borderRadius: 12, paddingHorizontal: 14 },
  searchInput: { paddingVertical: 12, fontSize: 16 },
  searchCount: { fontSize: 12, paddingHorizontal: 22, marginTop: 10, marginBottom: 4 },
  resultItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingVertical: 13 },
  emptyHint: { fontSize: 14, lineHeight: 22, paddingHorizontal: 22, paddingTop: 20 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                paddingHorizontal: 0, paddingVertical: 10 },
  settingLabel: { fontSize: 16, lineHeight: 22 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  stepBtn: { borderWidth: 1, borderRadius: 19, width: 56, height: 40,
             alignItems: 'center', justifyContent: 'center' },
  stepValue: { fontSize: 17, lineHeight: 24, fontWeight: '600', minWidth: 28, textAlign: 'center' },
  chips: { flexDirection: 'row', gap: 10 },
  chip: { borderWidth: 1, borderRadius: 17, paddingHorizontal: 16, paddingVertical: 9, justifyContent: 'center' },
  pageHeader: { position: 'absolute', top: GEO.headerTop, left: 22, right: 22,
                height: GEO.headerHeight, flexDirection: 'row',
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
  topIconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  panelMask: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 5 },
  fabPair: { position: 'absolute', right: 16, flexDirection: 'row', gap: 12, zIndex: 9 },
  pairFab: { width: 50, height: 50, borderRadius: 25,
    backgroundColor: 'rgba(26,60,52,0.88)', alignItems: 'center',
    justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  pairFabAiText: { color: '#E8C87E', fontSize: 15, lineHeight: 20, fontWeight: '800' },
  listenFabText: { color: '#F7F3EA', fontSize: 15, lineHeight: 20, fontWeight: '800' },
  brightnessLayer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: '#000', zIndex: 3 },
  textureLayer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1 },
  readerPanel: { position: 'absolute', left: 0, right: 0, bottom: 72, zIndex: 7,
    borderTopWidth: 0.5, borderTopLeftRadius: 20, borderTopRightRadius: 20,
    shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 12,
    shadowOffset: { width: 0, height: -3 }, elevation: 8 },
  panelHandleWrap: { alignItems: 'center', paddingVertical: 4 },
  segmented: { flexDirection: 'row', marginHorizontal: 22, borderRadius: 12, padding: 3 },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: 9 },
  tocFloatRow: { position: 'absolute', bottom: 14, left: 0, right: 0,
    flexDirection: 'row', justifyContent: 'center', gap: 12 },
  tocFloatBtn: { borderWidth: 0.5, borderRadius: 17, paddingHorizontal: 16,
    paddingVertical: 8 },
  bookCard: { flexDirection: 'row', alignItems: 'flex-start',
    paddingHorizontal: 22, paddingTop: 10 },
  quickRow: { flexDirection: 'row', justifyContent: 'space-around',
    paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  quickItem: { alignItems: 'center', minWidth: 64 },
  quickIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center',
    justifyContent: 'center' },
  statRow: { flexDirection: 'row' },
  statCol: { flex: 1, alignItems: 'center' },
  statNum: { fontSize: 21, lineHeight: 28, fontWeight: '700' },
  statLabel: { fontSize: 12, lineHeight: 17, marginTop: 3, textAlign: 'center' },
  progressSliderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6 },
  chapterSideBtn: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 14,
    paddingVertical: 13, minWidth: 88, alignItems: 'center', justifyContent: 'center' },
  previewBubble: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 16,
    paddingVertical: 8, marginTop: 14, alignSelf: 'stretch' },
  tickRow: { height: 10, marginHorizontal: 11, position: 'relative' },
  tickDot: { position: 'absolute', top: 3, width: 3, height: 3, borderRadius: 1.5,
    marginLeft: -1.5, opacity: 0.55 },
  panelChipRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  panelChipLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', width: 62 },
  panelChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, flex: 1 },
  panelChip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 13,
    paddingVertical: 7, justifyContent: 'center' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  brightToggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 10 },
  flipModeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingVertical: 6 },
  flipModeItem: { width: '47%', borderWidth: 1, borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 12 },
  brightnessPill: { position: 'absolute', top: '42%', alignSelf: 'center', zIndex: 9,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(26,60,52,0.88)', borderRadius: 18,
    paddingHorizontal: 16, paddingVertical: 9 },
  brightnessPillText: { color: '#F7F3EA', fontSize: 14, lineHeight: 20, fontWeight: '700' },
  sleepDim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 6,
    backgroundColor: 'rgba(10,14,12,0.55)', alignItems: 'center',
    justifyContent: 'center', paddingHorizontal: 32 },
  sleepDimTitle: { color: '#F7F3EA', fontSize: 20, lineHeight: 28, fontWeight: '700' },
  sleepDimSub: { color: 'rgba(247,243,234,0.85)', fontSize: 14, lineHeight: 21,
    marginTop: 8, textAlign: 'center' },
  autoFlipWrap: { position: 'absolute', left: 0, right: 0, zIndex: 9,
    alignItems: 'center' },
  autoFlipPill: { flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(26,60,52,0.88)', borderRadius: 18,
    paddingHorizontal: 16, paddingVertical: 9 },
  autoFlipText: { color: '#F7F3EA', fontSize: 13, lineHeight: 19, fontWeight: '600' },
  progressBtnRow: { flexDirection: 'row', gap: 12, marginTop: 16,
    alignItems: 'center', justifyContent: 'space-between' },
  panelPrimaryBtn: { borderRadius: 22, paddingVertical: 13, alignItems: 'center',
    marginTop: 18 },
  panelGhostBtn: { borderWidth: 1, borderRadius: 22, paddingVertical: 12,
    alignItems: 'center', marginTop: 12, paddingHorizontal: 14 },
  panelSectionLabel: { fontSize: 13, lineHeight: 18, marginTop: 16, marginBottom: 10 },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dualSliderRow: { flexDirection: 'row', gap: 22 },
  readerSlider: { height: 36, justifyContent: 'center' },
  readerSliderThumb: { position: 'absolute', width: 22, height: 22, borderRadius: 11,
    alignItems: 'center', justifyContent: 'center' },
  themeBlockRow: { flexDirection: 'row', gap: 10 },
  themeBlock: { flex: 1, height: 52, borderRadius: 12, alignItems: 'center',
    justifyContent: 'center' },
  textureBlock: { width: 76, height: 64, borderRadius: 12, alignItems: 'center',
    justifyContent: 'center', paddingHorizontal: 8 },
  aaHeadRow: { flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', paddingVertical: 4 },
  miniSwitch: { width: 46, height: 27, borderRadius: 14, padding: 2.5,
    justifyContent: 'center' },
  miniSwitchDot: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' },
  capsuleRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  capsuleBtn: { flex: 1, borderWidth: 1, borderRadius: 20, paddingVertical: 12,
    alignItems: 'center' },
  iconBarRow: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' },
  iconBarItem: { alignItems: 'center', minWidth: 52, paddingVertical: 2 },
  iconBarDot: { width: 5, height: 5, borderRadius: 2.5, marginTop: 3 },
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
