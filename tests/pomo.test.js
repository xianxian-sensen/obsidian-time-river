'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

test('倒计时显示：分:秒，向上取整，不出现负数', () => {
  assert.equal(T.pomoClock(25 * 60000), '25:00');
  assert.equal(T.pomoClock(5 * 60000), '05:00');
  assert.equal(T.pomoClock(59 * 1000), '00:59');
  assert.equal(T.pomoClock(0), '00:00');
  assert.equal(T.pomoClock(-800), '00:00');
  // 还剩 1.2 秒也要显示 00:02，别提前跳到 00:00
  assert.equal(T.pomoClock(1200), '00:02');
});

test('剩余时间：跑着看 end，暂停看 remainMs', () => {
  const now = 1000000;
  const p = {
    phase: 'focus', start: now - 60000, end: now + 240000,
    totalMs: 300000, paused: false, remainMs: 300000
  };
  assert.equal(T.pomoRemainMs(p, now), 240000);
  assert.equal(T.pomoRemainMs(p, now + 240000), 0);
  assert.equal(T.pomoRemainMs(p, now + 999999), 0);
  assert.equal(T.pomoRemainMs(Object.assign({}, p, { paused: true, remainMs: 90000 }), now), 90000);
  assert.equal(T.pomoRemainMs(null, now), 0);
});

test('每第 4 个番茄才长休息', () => {
  assert.equal(T.pomoIsLongBreak(1, 4), false);
  assert.equal(T.pomoIsLongBreak(3, 4), false);
  assert.equal(T.pomoIsLongBreak(4, 4), true);
  assert.equal(T.pomoIsLongBreak(8, 4), true);
  assert.equal(T.pomoIsLongBreak(9, 4), false);
  // every 配成 0 等于永远不長休，别除零跳进长休
  assert.equal(T.pomoIsLongBreak(4, 0), false);
});

test('一个番茄走完 → 休息 5 分 → 回来，状态机不会卡在 0', () => {
  const FOCUS = 25 * 60000;
  const BRK = 5 * 60000;
  let now = 1700000000000;
  let p = { phase: 'focus', task: '写数学', start: now, end: now + FOCUS, totalMs: FOCUS, paused: false, remainMs: FOCUS };

  assert.equal(T.pomoRemainMs(p, now), FOCUS);
  assert.equal(T.pomoRemainMs(p, now + FOCUS), 0);

  // 到点：换成休息
  now += FOCUS;
  p = { phase: 'break', task: '写数学', start: now, end: now + BRK, totalMs: BRK, paused: false, remainMs: BRK };
  assert.equal(T.pomoClock(T.pomoRemainMs(p, now)), '05:00');
  now += BRK;
  assert.equal(T.pomoRemainMs(p, now), 0);
});

test('暂停一会儿不掉时间', () => {
  const now = 1700000000000;
  const p = { phase: 'focus', start: now, end: now + 600000, totalMs: 600000, paused: false, remainMs: 600000 };
  // 跑了 2 分钟，暂停
  const pausedAt = now + 120000;
  const left = T.pomoRemainMs(p, pausedAt);
  assert.equal(left, 480000);
  // 暂停 10 分钟后继续：剩余还是 8 分钟
  const resumeAt = pausedAt + 600000;
  const q = { phase: 'focus', start: resumeAt - (600000 - left), end: resumeAt + left, totalMs: 600000, paused: false, remainMs: 600000 };
  assert.equal(T.pomoClock(T.pomoRemainMs(q, resumeAt)), '08:00');
});

test('常用时长只收 1–180 的整数', () => {
  assert.equal(T.normPomoMin('25'), 25);
  assert.equal(T.normPomoMin(25.4), 25);
  assert.equal(T.normPomoMin(1), 1);
  assert.equal(T.normPomoMin(180), 180);
  assert.equal(T.normPomoMin(0), null);
  assert.equal(T.normPomoMin(-5), null);
  assert.equal(T.normPomoMin(181), null);
  assert.equal(T.normPomoMin('abc'), null);
  assert.equal(T.normPomoMin(undefined), null);
});

test('常用时间：去重、最多 8 个、坏了回默认', () => {
  assert.deepEqual(T.normPomoPresets([15, 25, 25, 40]), [15, 25, 40]);
  assert.deepEqual(T.normPomoPresets([]), [15, 25, 40, 60]);
  assert.deepEqual(T.normPomoPresets('25'), [15, 25, 40, 60]);
  assert.deepEqual(T.normPomoPresets([0, 'x', 200, 30]), [30]);
  assert.equal(T.normPomoPresets([1, 2, 3, 4, 5, 6, 7, 8, 9]).length, 8);
});
