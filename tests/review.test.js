'use strict';

/* 月视图：月历网格、按天聚合、翻月、月缓存 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');
const stub = require('./helpers/obsidian-stub.js');

const RiverLogPlugin = loadMain();
const T = RiverLogPlugin.__internals;
const today = () => stub.moment().format('YYYY-MM-DD');

/* ---------- monthGrid ---------- */

test('月历：2026-11 从周日开始、30 天、首格前留 6 个空', () => {
  const g = T.monthGrid('2026-11');
  assert.equal(g.days.length, 30);
  assert.deepEqual(g.days[0], { day: '2026-11-01', num: 1 });
  assert.deepEqual(g.days[29], { day: '2026-11-30', num: 30 });
  // Mon=0 … Sun=6，11 月 1 号是周日 → 前面 6 个空位
  assert.equal(g.weeks[0].slice(0, 6).every((x) => x === null), true);
  assert.equal(g.weeks[0][6].day, '2026-11-01');
  assert.equal(g.weeks.length, 6, '6 个空位 + 30 天 = 36 格，正好多出一行');
  for (const w of g.weeks) assert.equal(w.length, 7);
});

test('月历：平年 2 月 28 天、闰年 29 天', () => {
  assert.equal(T.monthGrid('2026-02').days.length, 28);
  assert.equal(T.monthGrid('2024-02').days.length, 29);
  assert.equal(T.monthGrid('2024-02').days[28].day, '2024-02-29');
});

test('月历：坏月份返回空', () => {
  assert.deepEqual(T.monthGrid('2026-13').days, []);
  assert.deepEqual(T.monthGrid('').days, []);
  assert.deepEqual(T.monthGrid(null).days, []);
});

/* ---------- dayTotals ---------- */

const entry = (text, startMin, endMin) => ({ kind: 'time', text, startMin, endMin });

test('一天按活动聚合：按时长降序', () => {
  const totals = T.dayTotals([
    entry('早读', 420, 480),
    entry('写数学', 500, 560),
    entry('早读', 600, 610)
  ]);
  assert.equal(totals[0].name, '早读');
  assert.equal(totals[0].min, 70);
  assert.equal(totals[1].name, '写数学');
  assert.equal(totals[1].min, 60);
  assert.ok(totals[0].color);
});

test('超过 6 种合并成「其他」', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((t, i) => entry(t, i * 10, i * 10 + 10 - i));
  const totals = T.dayTotals(list);
  assert.equal(totals.length, 6);
  assert.equal(totals[totals.length - 1].name, '其他');
});

test('跨零点的条目不会算出负数', () => {
  const totals = T.dayTotals([{ kind: 'time', text: '睡觉', startMin: 1420, endMin: 30 }]);
  assert.equal(totals.length, 0, '负时长不出现在月视图里');
});

/* ---------- 翻月 / 模式 ---------- */

function mkPlugin(over) {
  const P = Object.create(RiverLogPlugin.prototype);
  P.settings = Object.assign({
    dailyFolder: '日记', dailyFormat: 'YYYY/MM/YYYY-MM-DD', sectionWord: '河流',
    historyMonth: null, reportMode: 'day', historyDay: null
  }, over || {});
  P.saves = 0;
  P.saveSettings = async () => { P.saves += 1; };
  P.refreshPanels = () => {};
  P._monthCache = new Map();
  P._dayCache = new Map();
  P.app = { vault: { getAbstractFileByPath: () => null, read: async () => '' } };
  return P;
}

test('翻月：往前倒、往前翻不过本月', async () => {
  const nowMonth = stub.moment().format('YYYY-MM');
  const P = mkPlugin({ historyMonth: nowMonth });
  await P.historyMonthStep(-1);
  const prev = P.historyMonth();
  assert.notEqual(prev, nowMonth);
  await P.historyMonthStep(1);
  assert.equal(P.historyMonth(), nowMonth);
  await P.historyMonthStep(1);
  assert.equal(P.historyMonth(), nowMonth, '未来月份要被夹住');
});

test('切日/月、点某天回日视图', async () => {
  const P = mkPlugin();
  await P.setReportMode('month');
  assert.equal(P.settings.reportMode, 'month');
  await P.setReportMode('乱写');
  assert.equal(P.settings.reportMode, 'day');

  await P.openReportDay('2026-11-20');
  assert.equal(P.settings.historyDay, '2026-11-20');
  assert.equal(P.settings.reportMode, 'day');
});

/* ---------- 月缓存 ---------- */

const pathOf = (day) => `日记/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}.md`;
const CONTENT = `#### 🌊 河流
- @7:10-7:55  早读
`;

function mkMonthPlugin(monthKey, mtime) {
  const P = mkPlugin({ historyMonth: monthKey });
  P.reads = 0;
  const files = {};
  for (const c of T.monthGrid(monthKey).days) files[pathOf(c.day)] = CONTENT;
  P.files = files;
  P.mtime = mtime;
  P.app = {
    vault: {
      getAbstractFileByPath(p) {
        if (!files[p]) return null;
        return { path: p, stat: { mtime: P.mtime, size: 100 } };
      },
      async read(file) { P.reads += 1; return files[file.path]; }
    }
  };
  return P;
}

test('月聚合：同 mtime 读两次不重复读盘，改动后重算', async () => {
  const nowMonth = stub.moment().format('YYYY-MM');
  const P = mkMonthPlugin(nowMonth, 1000);
  const a = await P.readMonthStats(nowMonth);
  const readsFirst = P.reads;
  assert.equal(a.length, T.monthGrid(nowMonth).days.length);
  assert.ok(a.every((x) => x.totalMin === 45));

  P.reads = 0;
  await P.readMonthStats(nowMonth);
  assert.equal(P.reads, 0, '命中月缓存，不再读盘');

  P.mtime = 2000;
  await P.readMonthStats(nowMonth);
  assert.ok(P.reads > 0, '文件变了要重算');
  assert.ok(readsFirst > 0);
});

test('readMonthStats 跨月不串：每个月的天都只有自己那月', async () => {
  const nowMonth = stub.moment().format('YYYY-MM');
  const P = mkMonthPlugin(nowMonth, 1000);
  const data = await P.readMonthStats(nowMonth);
  for (const d of data) assert.ok(d.day.startsWith(nowMonth));
});
