'use strict';
/** v0.6.8 统一选书组件（收起式）纯逻辑单测：
 * 拼音首字母/分组索引、搜索筛选、四种排序、最近使用、快捷卡、多选增删上限。 */
const assert = require('assert');
const p = require('../src/core/bookPicker068');

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); n++; };
const ids = list => list.map(b => b.id).join(',');

const mk = (id, title, extra) => ({
  id, title, author: '', category: '未分类', addedAt: 0, lastReadAt: 0,
  chapters: 100, progress: { chapter: 0, paragraph: 0, updatedAt: 0 },
  ...(extra || {}),
});
const reading = (chapter, lastReadAt) => ({
  progress: { chapter, paragraph: 0, updatedAt: lastReadAt }, lastReadAt,
});

const books = [
  mk('santi', '三体', { author: '刘慈欣', category: '科幻', addedAt: 300, ...reading(42, 9000) }),
  mk('renzhi', '认知觉醒', { author: '周岭', category: '成长', addedAt: 100, ...reading(10, 5000) }),
  mk('honglou', '红楼梦', { author: '曹雪芹', category: '小说', addedAt: 200, finished: true, ...reading(100, 1000) }),
  mk('agan', '阿甘正传', { author: '温斯顿·格卢姆', category: '小说', addedAt: 400 }),
  mk('atomic', 'Atomic Habits', { author: 'James Clear', category: '成长', addedAt: 500, ...reading(5, 7000) }),
  mk('sync', '围城', { author: '钱钟书', category: '小说', addedAt: 600, syncedOnly: true }),
];

/* 1 拼音首字母：汉字/书名号/英文/数字/空/繁体 */
{
  eq(p.pinyinInitial('三体'), 'S');
  eq(p.pinyinInitial('《认知觉醒》'), 'R', '跳过书名号');
  eq(p.pinyinInitial('【红楼梦】'), 'H', '跳过括号');
  eq(p.pinyinInitial('Atomic Habits'), 'A');
  eq(p.pinyinInitial('atomic'), 'A', '英文大写');
  eq(p.pinyinInitial('123 故事'), '#', '数字归 #');
  eq(p.pinyinInitial(''), '#');
  eq(p.pinyinInitial(null), '#');
  eq(p.pinyinInitial('舊唐書'), 'J', '繁体有读音');
  eq(p.pinyinInitial('龘'), 'D', '生僻字 Unihan 有读音');
}

/* 2 分组与索引：A-Z 在前、# 最后、组内排序 */
{
  const groups = p.groupByInitial([...books, mk('num', '1984')]);
  eq(groups.map(g => g.letter).join(','), 'A,H,R,S,W,#');
  eq(p.indexLetters(books).join(','), 'A,H,R,S,W');
  const aGroup = groups[0].books.map(b => b.title);
  eq(aGroup.length, 2, '阿甘/Atomic 同归 A');
  eq(p.groupByInitial([]).length, 0);
}

/* 3 展示模型：进度%/元信息/可选判定 */
{
  eq(p.bookPercent(books[0]), 42);
  eq(p.bookPercent(books[2]), 100, '已读完 100');
  eq(p.bookPercent(books[3]), 0, '待读 0');
  eq(p.bookMetaLabel(books[0]), '已读 42% · 100 章');
  eq(p.bookMetaLabel(books[2]), '已读完 · 100 章');
  eq(p.bookMetaLabel(books[3]), '待读 · 100 章');
  eq(p.bookMetaLabel(mk('x', '无章书', { chapters: 0 })), '待读', '无章节数不硬凑');
  eq(p.isSelectable(books[5]), false, '无正文默认不可选');
  eq(p.isSelectable(books[5], true), true, 'allowMissingContent 可选');
  eq(p.isSelectable(null), false);
}

/* 4 搜索/筛选/排除 */
{
  eq(ids(p.filterPickerBooks(books, { query: '三' })), 'santi', '书名搜索');
  eq(ids(p.filterPickerBooks(books, { query: '刘慈欣' })), 'santi', '作者搜索');
  eq(ids(p.filterPickerBooks(books, { query: 'JAMES' })), 'atomic', '作者不分大小写');
  eq(ids(p.filterPickerBooks(books, { status: 'reading' })), 'santi,renzhi,atomic');
  eq(ids(p.filterPickerBooks(books, { status: 'finished' })), 'honglou');
  eq(ids(p.filterPickerBooks(books, { status: 'todo' })), 'agan,sync');
  eq(ids(p.filterPickerBooks(books, { category: '小说' })), 'honglou,agan,sync');
  eq(ids(p.filterPickerBooks(books, { excludeIds: ['santi', 'agan'] })),
    'renzhi,honglou,atomic,sync', 'excludeIds 完全排除');
  eq(p.filterPickerBooks(books, { query: '不存在的书' }).length, 0);
  eq(p.categoriesOf(books).join(','), '科幻,成长,小说');
}

/* 5 最近使用：解析容错/记录置顶/上限裁剪/已删书跳过 */
{
  eq(JSON.stringify(p.parseRecent('坏json')), '{}');
  eq(JSON.stringify(p.parseRecent(null)), '{}');
  eq(JSON.stringify(p.parseRecent('{"a":5,"b":"x","c":-1}')), '{"a":5}', '只留正数时间戳');
  let map = p.recordRecentUse({}, 'renzhi', 1000);
  map = p.recordRecentUse(map, 'santi', 2000);
  map = p.recordRecentUse(map, 'renzhi', 3000);
  eq(map.renzhi, 3000, '重复使用刷新时间');
  eq(ids(p.recentBooks(books, map)), 'renzhi,santi', '最近使用倒序');
  eq(ids(p.recentBooks(books, { ghost: 9999, santi: 1 })), 'santi', '已删书跳过');
  let big = {};
  for (let i = 0; i < 40; i++) big = p.recordRecentUse(big, 'b' + i, i, 30);
  eq(Object.keys(big).length, 30, '只保留最近 30 条');
  ok(!('b0' in big) && 'b39' in big, '裁掉最旧的');
  const before = { a: 1 };
  p.recordRecentUse(before, 'b', 2);
  eq(JSON.stringify(before), '{"a":1}', '不改原 map');
}

/* 6 四种排序 */
{
  eq(ids(p.sortPickerBooks(books, 'recentRead')),
    'santi,atomic,renzhi,honglou,sync,agan', '最近阅读倒序');
  eq(ids(p.sortPickerBooks(books, 'addedAt')),
    'sync,atomic,agan,santi,honglou,renzhi', '添加时间倒序');
  const byTitle = p.sortPickerBooks(books, 'title');
  eq(byTitle.map(b => p.pinyinInitial(b.title)).join(''), 'AAHRSW',
    '书名按拼音首字母');
  eq(byTitle[byTitle.length - 1].id, 'sync', '围城 W 最后');
  // 最近使用：用过的置顶（按使用时间），没用过的按最近阅读垫后
  const recent = { agan: 100, honglou: 200 };
  eq(ids(p.sortPickerBooks(books, 'recentUse', recent)),
    'honglou,agan,santi,atomic,renzhi,sync', '最近使用置顶');
  eq(ids(p.sortPickerBooks(books, 'recentUse', {})),
    ids(p.sortPickerBooks(books, 'recentRead')), '无使用记录退化为最近阅读');
  eq(ids(p.sortPickerBooks(books, '乱填的key', recent)),
    ids(p.sortPickerBooks(books, 'recentUse', recent)), '非法 sortKey 退化默认');
  const orig = [...books];
  p.sortPickerBooks(books, 'title');
  eq(ids(books), ids(orig), '不改原数组');
}

/* 7 过滤+排序一步到位 */
{
  const r = p.applyPickerQuery(books, {
    status: 'reading', sortKey: 'recentRead', excludeIds: ['atomic'],
  });
  eq(ids(r), 'santi,renzhi');
}

/* 8 未选态快捷卡：最近读 3 本 / 无阅读退化最近添加 / 无正文不进快捷卡 */
{
  const q = p.quickPicks(books, 3);
  eq(q.kind, 'read');
  eq(ids(q.books), 'santi,atomic,renzhi', '最近读 3 本');
  const unread = [mk('a', '甲书', { addedAt: 1 }), mk('b', '乙书', { addedAt: 2 }),
    mk('c', '丙书', { addedAt: 3, syncedOnly: true })];
  const q2 = p.quickPicks(unread, 3);
  eq(q2.kind, 'added', '没读过退化最近添加并如实标注');
  eq(ids(q2.books), 'b,a', '无正文不进快捷卡');
  eq(ids(p.quickPicks(books, 3, ['santi']).books), 'atomic,renzhi,honglou',
    'excludeIds 生效');
  eq(p.quickPicks([], 3).books.length, 0);
}

/* 9 多选增删：加入/取消/上限拒绝/无正文拒绝/计数文案 */
{
  let sel = [];
  let r = p.toggleSelection(sel, books[0], { max: 2 });
  eq(r.action, 'added'); sel = r.selected;
  r = p.toggleSelection(sel, books[1], { max: 2 });
  eq(r.action, 'added'); sel = r.selected;
  r = p.toggleSelection(sel, books[3], { max: 2 });
  eq(r.rejected, 'max', '超上限拒绝并给原因');
  eq(r.selected.length, 2, '拒绝时选择不变');
  r = p.toggleSelection(sel, books[0], { max: 2 });
  eq(r.action, 'removed', '已选再点取消');
  sel = r.selected;
  eq(ids(sel), 'renzhi');
  r = p.toggleSelection(sel, books[5], { max: 4 });
  eq(r.rejected, 'missing', '无正文拒绝');
  r = p.toggleSelection(sel, books[5], { max: 4, allowMissingContent: true });
  eq(r.action, 'added', 'allowMissingContent 可加无正文');
  eq(p.isSelected(r.selected, 'sync'), true);
  eq(ids(p.removeSelection(r.selected, 'sync')), 'renzhi', '点小封面取消单本');
  eq(p.selectionCountLabel(sel, 4), '已选 1/4 本');
  eq(p.selectionCountLabel(sel, 0), '已选 1 本');
  const before = [...sel];
  p.toggleSelection(sel, books[3], {});
  eq(ids(sel), ids(before), '不改原数组');
  eq(p.toggleSelection(sel, null, {}).rejected, 'missing');
}

console.log('v068e bookPicker068: ' + n + ' assertions passed');
