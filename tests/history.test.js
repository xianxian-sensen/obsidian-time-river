'use strict';

/* 回顾页：读任意一天的河流、翻日子不越过今天 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');
const stub = require('./helpers/obsidian-stub.js');

const RiverLogPlugin = loadMain();

const fmt = (d) => stub.moment(d).format('YYYY-MM-DD');
const todayStr = () => stub.moment().format('YYYY-MM-DD');
const dayOffset = (n) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return d;
};

const CONTENT = `#### 🌊 河流
- @7:10-7:55  早读
- @8:30-9:40  写数学
- 这行没有时间

#### ✅ 待办
- [ ] 不该读进来
`;

function mkPlugin(files) {
  const P = Object.create(RiverLogPlugin.prototype);
  P.settings = {
    dailyFolder: '日记', dailyFormat: 'YYYY/MM/YYYY-MM-DD',
    sectionWord: '河流', minSeconds: 60, gapMinutes: 20,
    pomoDays: {}, historyDay: null
  };
  P.saved = 0;
  P.saveSettings = async () => { P.saved += 1; };
  P.refreshPanels = () => {};
  P.app = {
    vault: {
      getAbstractFileByPath(p) { return files[p] ? { path: p } : null; },
      async read(file) { return files[file.path]; }
    }
  };
  return P;
}

const pathOf = (day) => `日记/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}.md`;

test('readDay：能读任意一天，不建文件也不串到别的小节', async () => {
  const day = fmt(dayOffset(-1));
  const P = mkPlugin({ [pathOf(day)]: CONTENT });
  const { entries } = await P.readDay(day);
  assert.equal(entries.filter((e) => e.kind === 'time').length, 2);
  assert.equal(entries[0].text, '早读');
  assert.equal(entries.some((e) => e.text.includes('待办') || e.text.includes('不该读进来')), false);
});

test('readDay：没有那天的文件就安静返回空', async () => {
  const P = mkPlugin({});
  const { entries, lastEnd } = await P.readDay(fmt(dayOffset(-5)));
  assert.deepEqual(entries, []);
  assert.equal(lastEnd, null);
});

test('readToday 等价于读今天', async () => {
  const P = mkPlugin({ [pathOf(todayStr())]: CONTENT });
  const a = await P.readToday();
  const b = await P.readDay(todayStr());
  assert.equal(a.entries.length, b.entries.length);
});

test('翻日子：往回走、往前不越过今天、能一键回到今天', async () => {
  const P = mkPlugin({});
  P.settings.historyDay = fmt(dayOffset(-2));
  await P.historyStep(1);
  assert.equal(P.historyDay(), fmt(dayOffset(-1)));
  await P.historyStep(1);
  assert.equal(P.historyDay(), todayStr());
  // 今天再往后翻，停在今天
  await P.historyStep(1);
  assert.equal(P.historyDay(), todayStr());
  // 往回
  await P.historyStep(-3);
  assert.equal(P.historyDay(), fmt(dayOffset(-3)));
  await P.historyStep(10);
  assert.equal(P.historyDay(), todayStr());

  P.settings.historyDay = fmt(dayOffset(-7));
  await P.historyToday();
  assert.equal(P.historyDay(), todayStr());
});

test('historyDay 坏了就当今天', () => {
  const P = mkPlugin({});
  P.settings.historyDay = '不是日期';
  assert.equal(P.historyDay(), todayStr());
  P.settings.historyDay = '2026-13-40';
  assert.equal(P.historyDay(), '2026-13-40'); // 形状对就照用，翻页时会自己夹回今天
});
