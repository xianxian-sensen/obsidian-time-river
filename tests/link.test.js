'use strict';

/*
 * 番茄和同名河流的联动：
 * 番茄页按暂停/跳过/放弃不能留下计时页还在偷偷记；
 * 反过来在计时页结束/暂停，也要把同名番茄停掉。
 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');
const stub = require('./helpers/obsidian-stub.js');

const RiverLogPlugin = loadMain();

/** 造一个插件实例：只替换掉会碰文件和界面的部分 */
function mkPlugin(over) {
  const P = Object.create(RiverLogPlugin.prototype);
  const now = Date.now();
  P.settings = Object.assign({
    pomoFocus: 25, pomoBreak: 5, pomoLong: 15, pomoEvery: 4, pomoStopRiver: true,
    pomoPresets: [15, 25, 40, 60], pomoPick: 25, pomoDays: {}, pomoLog: [],
    running: null, paused: null, minSeconds: 60
  }, over || {});
  P.written = [];
  P.saveSettings = async () => {};
  P.refreshPanels = () => {};
  P.chime = () => {};
  P.primeAudio = () => {};
  P.writeLine = async (s, e, t) => { P.written.push({ start: s, end: e, text: t }); };
  P.pushUndo = () => {};
  P.removeLine = async () => {};
  P._layoutReady = true;
  P._now = now;
  return P;
}

const dayKey = () => stub.moment(Date.now()).format('YYYY-MM-DD');
const runningOn = (name, minutesAgo) => ({
  name, color: '#64748b',
  start: Date.now() - (minutesAgo || 10) * 60000,
  date: dayKey()
});
const focusOn = (task, over) => Object.assign({
  phase: 'focus', task,
  start: Date.now() - 10 * 60000, end: Date.now() + 15 * 60000,
  paused: false, remainMs: 25 * 60000, totalMs: 25 * 60000
}, over || {});

test('番茄页放弃：已做的河流记上，番茄不计数', async () => {
  const P = mkPlugin({ running: runningOn('写数学'), pomo: focusOn('写数学') });
  await P.pomoStop();
  assert.equal(P.settings.pomo, null);
  assert.equal(P.settings.running, null, '计时页不该还在记');
  assert.equal(P.written.length, 1);
  assert.equal(P.written[0].text, '写数学');
  assert.equal(P.settings.pomoDays[dayKey()], undefined, '放弃的番茄不算数');
});

test('番茄页跳过：记一段再进休息', async () => {
  const P = mkPlugin({ running: runningOn('背书'), pomo: focusOn('背书') });
  await P.pomoSkip();
  assert.equal(P.written.length, 1);
  assert.equal(P.settings.running, null);
  assert.equal(P.settings.pomo.phase, 'break');
});

test('番茄页暂停 → 河流暂停且已记一段；继续 → 另起一段', async () => {
  const P = mkPlugin({ running: runningOn('刷题'), pomo: focusOn('刷题') });
  await P.pomoPause();
  assert.equal(P.written.length, 1);
  assert.equal(P.settings.running, null);
  assert.equal(P.settings.pomo.paused, true);
  assert.ok(P.settings.paused && P.settings.paused.name === '刷题');
  assert.ok(P.settings.pomo.remainMs > 14 * 60000 && P.settings.pomo.remainMs <= 15 * 60000);

  await P.pomoResume();
  assert.equal(P.settings.pomo.paused, false);
  assert.ok(P.settings.running && P.settings.running.name === '刷题');
});

test('名字不一样：番茄只清自己，不动你正在做的别的事', async () => {
  const P = mkPlugin({ running: runningOn('吃饭'), pomo: focusOn('写数学') });
  await P.pomoStop();
  assert.equal(P.settings.running.name, '吃饭');
  assert.equal(P.written.length, 0);
  assert.equal(P.settings.pomo, null);
});

test('关掉联动：番茄停了河流照跑', async () => {
  const P = mkPlugin({ pomoStopRiver: false, running: runningOn('写数学'), pomo: focusOn('写数学') });
  await P.pomoStop();
  assert.equal(P.settings.pomo, null);
  assert.ok(P.settings.running, '关掉后不要碰河流');
  assert.equal(P.written.length, 0);
});

test('计时页结束 → 番茄跟着停', async () => {
  const P = mkPlugin({ running: runningOn('写数学'), pomo: focusOn('写数学') });
  await P.stopCurrent();
  assert.equal(P.settings.pomo, null);
  assert.equal(P.written.length, 1);
});

test('计时页暂停/继续 → 番茄跟着停表/继续', async () => {
  const P = mkPlugin({ running: runningOn('写数学'), pomo: focusOn('写数学') });
  await P.pauseCurrent();
  assert.ok(P.settings.pomo && P.settings.pomo.paused === true);

  await P.resumePaused();
  assert.equal(P.settings.pomo.paused, false);
  assert.ok(P.settings.running && P.settings.running.name === '写数学');
});

test('番茄内部收河流时带 fromPomo，不会反向把番茄带走', async () => {
  const P = mkPlugin({ running: runningOn('写数学'), pomo: focusOn('写数学') });
  await P.stopCurrent(undefined, { fromPomo: true });
  assert.ok(P.settings.pomo, '内部调用不能误伤番茄');
});
