'use strict';

/* 忘了点开始：空闲时把起点往前拨到指定时刻，再接着计时 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');
const stub = require('./helpers/obsidian-stub.js');

const RiverLogPlugin = loadMain();
const MIN = 60000;
const today = () => stub.moment().format('YYYY-MM-DD');

function mkPlugin(over) {
  const P = Object.create(RiverLogPlugin.prototype);
  P.settings = Object.assign({
    running: null, paused: null, minSeconds: 60, gapMinutes: 20,
    sectionWord: '河流', dailyFolder: '日记', dailyFormat: 'YYYY/MM/YYYY-MM-DD'
  }, over || {});
  P.saveCalls = 0;
  P.saveSettings = async () => { P.saveCalls += 1; };
  P.refreshPanels = () => {};
  P.started = [];
  // 普通开始：从此刻起算
  P.startWith = async (name) => {
    P.started.push(name);
    P.settings.running = { name, start: Date.now(), date: today() };
  };
  P.lastEnd = null;
  P.readToday = async () => ({ entries: [], lastEnd: P.lastEnd });
  return P;
}

test('没记录时：从选定的时刻开始，并接着计时', async () => {
  const P = mkPlugin();
  const at = Date.now() - 10 * MIN;
  await P.startBackdatedAt('写数学', at);
  const run = P.settings.running;
  assert.ok(run, '要真的开始一段');
  assert.equal(run.name, '写数学');
  assert.equal(run.start, at);
  assert.equal(P.started.length, 0, '不该退回普通开始');
});

test('选的时间落在上一段里面：照用，不被夹', async () => {
  const P = mkPlugin();
  P.lastEnd = Date.now() - 3 * MIN;
  const at = Date.now() - 10 * MIN;
  await P.startBackdatedAt('刷题', at);
  assert.equal(P.settings.running.start, at, '你选的时间就是实际开始时间');
});

test('最早只能到今天零点', async () => {
  const P = mkPlugin();
  const dayStart = stub.moment().startOf('day').valueOf();
  await P.startBackdatedAt('早读', dayStart - 3 * 60 * MIN);
  assert.equal(P.settings.running.start, dayStart);
});

test('名称空着：什么都不做', async () => {
  const P = mkPlugin();
  const ok = await P.startBackdatedAt('   ', Date.now() - 10 * MIN);
  assert.equal(ok, false);
  assert.equal(P.settings.running, null);
  assert.equal(P.saveCalls, 0);
});

test('选的时间在以后：拒绝，别把计时搞乱', async () => {
  const P = mkPlugin();
  const ok = await P.startBackdatedAt('发呆', Date.now() + 10 * MIN);
  assert.equal(ok, false);
  assert.equal(P.settings.running, null);
});

test('已经在跑了：退回普通开始，不做往前拨', async () => {
  const P = mkPlugin({ running: { name: '吃饭', start: Date.now() - MIN, date: today() } });
  await P.startBackdatedAt('写数学', Date.now() - 30 * MIN);
  assert.deepEqual(P.started, ['写数学'], '应走 startWith');
  assert.ok(P.settings.running.start > Date.now() - 5000, '起点不该被往前拨');
});

test('选的时间离现在不到 1 分钟：退回普通开始', async () => {
  const P = mkPlugin();
  await P.startBackdatedAt('发呆', Date.now() - 30 * 1000);
  assert.deepEqual(P.started, ['发呆']);
  assert.ok(P.settings.running.start > Date.now() - 5000);
});

test('开始时会清掉暂停态，日期记成今天', async () => {
  const P = mkPlugin({ paused: { name: '旧任务', color: '#333', date: today() } });
  const at = Date.now() - 12 * MIN;
  await P.startBackdatedAt('整理笔记', at);
  assert.equal(P.settings.paused, null);
  assert.equal(P.settings.running.date, today());
});
