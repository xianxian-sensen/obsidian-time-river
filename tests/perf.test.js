'use strict';

/* 性能：指纹跳过重建、读盘缓存、刷新合并、按需定时器 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');
const stub = require('./helpers/obsidian-stub.js');

const RiverLogPlugin = loadMain();
const T = RiverLogPlugin.__internals;
const today = () => stub.moment().format('YYYY-MM-DD');

const FOCUS = (over) => Object.assign({
  phase: 'focus', task: '写数学', start: 1000, end: 2000,
  paused: false, remainMs: 25 * 60000, totalMs: 25 * 60000
}, over || {});

/* ---------- statusKey ---------- */

const baseStatus = (over) => Object.assign({
  entries: [
    { kind: 'time', startMin: 420, endMin: 480, text: '早读' },
    { kind: 'time', startMin: 500, endMin: 560, text: '写数学' }
  ],
  run: null, paused: null, gap: null, now: Date.now(), totalMs: 120 * 60000, firstMin: 420
}, over || {});

const baseExtra = (over) => Object.assign({
  tab: 'timer', day: '2026-11-29', stamp: '2026-11-29:100:2000',
  pomo: '-', err: 0, undo: 0
}, over || {});

test('指纹：数据没变就算同一个，时间流逝不算变化', () => {
  const a = T.statusKey(baseStatus(), baseExtra());
  const b = T.statusKey(baseStatus({ now: Date.now() + 3600000 }), baseExtra());
  assert.equal(a, b, '只多了几秒不该触发重建');
});

test('指纹：条目/运行中/暂停/番茄/撤销数任何变化都会不同', () => {
  const base = T.statusKey(baseStatus(), baseExtra());
  const entryChanged = T.statusKey(baseStatus({
    entries: [{ kind: 'time', startMin: 420, endMin: 480, text: '早读' }]
  }), baseExtra());
  const runChanged = T.statusKey(baseStatus({ run: { name: '写数学', start: 1234 } }), baseExtra());
  const paused = T.statusKey(baseStatus({ paused: { name: '写数学' } }), baseExtra());
  const pomo = T.statusKey(baseStatus(), baseExtra({ pomo: 'focus:1234:0' }));
  const undo = T.statusKey(baseStatus(), baseExtra({ undo: 2 }));

  for (const k of [entryChanged, runChanged, paused, pomo, undo]) assert.notEqual(k, base);
});

/* ---------- readDay 缓存 ---------- */

function mkPlugin(files, stat) {
  const P = Object.create(RiverLogPlugin.prototype);
  P.settings = {
    dailyFolder: '日记', dailyFormat: 'YYYY/MM/YYYY-MM-DD', sectionWord: '河流',
    minSeconds: 60, gapMinutes: 20, running: null, paused: null
  };
  P._dayCache = new Map();
  P.reads = 0;
  P.app = {
    vault: {
      getAbstractFileByPath(p) {
        if (!files[p]) return null;
        return { path: p, stat: stat ? { mtime: stat.mtime, size: stat.size } : undefined };
      },
      async read(file) { P.reads += 1; return files[file.path]; }
    }
  };
  return P;
}

const pathOf = (day) => `日记/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}.md`;
const CONTENT = `#### 🌊 河流
- @7:10-7:55  早读
- @8:30-9:40  写数学
`;

test('同 mtime 读两次只读盘一次，mtime 变了才重读', async () => {
  const day = today();
  const P = mkPlugin({ [pathOf(day)]: CONTENT }, { mtime: 1000, size: 100 });
  await P.readDay(day);
  await P.readDay(day);
  assert.equal(P.reads, 1, '第二次应该命中缓存');
  P.app.vault.getAbstractFileByPath = (p) => (p === pathOf(day)
    ? { path: p, stat: { mtime: 2000, size: 120 } } : null);
  await P.readDay(day);
  assert.equal(P.reads, 2, 'mtime 变了要重读');
});

test('没有 stat 的桩环境退化为每次都读（不缓存）', async () => {
  const day = today();
  const P = mkPlugin({ [pathOf(day)]: CONTENT }, null);
  await P.readDay(day);
  await P.readDay(day);
  assert.equal(P.reads, 2);
});

/* ---------- 刷新合并 ---------- */

function mkRefreshPlugin() {
  const P = Object.create(RiverLogPlugin.prototype);
  P._refreshTimer = null;
  P.flushed = 0;
  P.app = {
    workspace: {
      getLeavesOfType: () => [{ view: { refresh: () => { P.flushed += 1; } } }]
    }
  };
  return P;
}

test('同一轮连续刷新只 flush 一次，immediate 立刻执行', () => {
  const pending = [];
  global.window = {
    setTimeout: (fn) => { pending.push(fn); return pending.length; },
    clearTimeout: (id) => { pending[id - 1] = null; }
  };
  try {
    const P = mkRefreshPlugin();
    P.refreshPanels();
    P.refreshPanels();
    P.refreshPanels();
    assert.equal(pending.filter(Boolean).length, 1, '30ms 内只排一次');
    pending.filter(Boolean).forEach((fn) => fn());
    assert.equal(P.flushed, 1, '只重绘一次');

    P.refreshPanels(true);
    assert.equal(P.flushed, 2, 'immediate 立即重绘');
  } finally {
    delete global.window;
  }
});

/* ---------- 按需定时器 ---------- */

test('定时器按需：启动 0 个，开面板 1 个，关面板 0 个；番茄同理', () => {
  const timers = [];
  global.window = {
    setInterval: (fn, ms) => { timers.push(ms); return timers.length; },
    clearInterval: (id) => { if (id) timers[id - 1] = 0; },
    setTimeout: () => 0,
    clearTimeout: () => {}
  };
  try {
    const P = Object.create(RiverLogPlugin.prototype);
    P._uiTimer = null;
    P._pomoTimer = null;
    P.registerInterval = () => {};

    assert.equal(timers.length, 0, '什么都不做时不该有定时器');

    P._startUiTicker();
    P._startUiTicker();
    assert.deepEqual(timers.filter(Boolean), [60000], 'UI 刷新只建一个');

    P._stopUiTicker();
    assert.deepEqual(timers.filter(Boolean), [], '关掉就清空');

    P._startPomoTicker();
    P._startPomoTicker();
    assert.deepEqual(timers.filter(Boolean), [1000], '番茄只建一个');
    P._stopPomoTicker();
    assert.deepEqual(timers.filter(Boolean), [], '番茄停掉就清空');
  } finally {
    delete global.window;
  }
});
