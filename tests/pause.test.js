'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();
const MIN = 60 * 1000; // 60 秒
const T0 = 1000000000;
const M = 60 * 1000;

test('够长才写', () => {
  const done = T.finishSegment({ name: '作业', start: T0 }, T0 + 10 * M, MIN);
  assert.equal(done.tooShort, false);
  assert.deepEqual(done.written, { start: T0, end: T0 + 10 * M, text: '作业' });
});

test('太短不写', () => {
  const done = T.finishSegment({ name: '作业', start: T0 }, T0 + 30000, MIN);
  assert.equal(done.tooShort, true);
  assert.equal(done.written, null);
});

test('没有在跑就不写', () => {
  assert.equal(T.finishSegment(null, T0, MIN).tooShort, true);
});

test('暂停再继续：分两段，总时长不含暂停时间', () => {
  // 10:00 开始，10:30 暂停；11:00 继续，11:10 结束
  const run1 = { name: '作业', start: T0 };
  const pause = T.finishSegment(run1, T0 + 30 * M, MIN);
  assert.equal(pause.written.start, T0);
  assert.equal((pause.written.end - pause.written.start) / M, 30);

  const run2 = { name: '作业', start: T0 + 60 * M };
  const stop = T.finishSegment(run2, T0 + 70 * M, MIN);
  assert.equal((stop.written.end - stop.written.start) / M, 10);

  const total = (pause.written.end - pause.written.start) + (stop.written.end - stop.written.start);
  assert.equal(total / M, 40, '总计 40 分钟，中间暂停的 30 分钟不算');
});

test('颜色只由文字决定，同一个词永远同色', () => {
  const a = T.colorForEntry('作业');
  const b = T.colorForEntry('作业');
  assert.equal(a, b);
  assert.match(a, /^#[0-9a-f]{6}$/i);
});

test('空文字也有兜底色', () => {
  assert.equal(T.colorForEntry(''), '#94a3b8');
  assert.equal(T.colorForEntry(null), '#94a3b8');
});
