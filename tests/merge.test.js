'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();
const BASE = 1000000000; // 随便一个时间基点

const entry = (over) => Object.assign({ kind: 'time', text: '作业', startMin: 600, endMin: 660 }, over);

test('同名、紧接着、60 秒内 → 合并', () => {
  const last = entry();
  const lastEnd = BASE + 660 * 60000;
  assert.equal(T.shouldMergeLast(last, lastEnd, lastEnd + 1000, '作业'), true);
  assert.equal(T.shouldMergeLast(last, lastEnd, lastEnd + 60000, '作业'), true);
});

test('间隔超过 60 秒 → 不合并', () => {
  const last = entry();
  const lastEnd = BASE + 660 * 60000;
  assert.equal(T.shouldMergeLast(last, lastEnd, lastEnd + 61000, '作业'), false);
});

test('文字不一样 → 不合并', () => {
  const last = entry();
  const lastEnd = BASE + 660 * 60000;
  assert.equal(T.shouldMergeLast(last, lastEnd, lastEnd + 1000, '背书'), false);
});

test('跨零点的行不碰', () => {
  const last = entry({ startMin: 1400, endMin: 1475 });
  const lastEnd = BASE + 1475 * 60000;
  assert.equal(T.shouldMergeLast(last, lastEnd, lastEnd + 1000, '作业'), false);
});

test('上一行是普通行 → 不合并', () => {
  const last = { kind: 'plain', text: '作业', startMin: null, endMin: null };
  assert.equal(T.shouldMergeLast(last, BASE, BASE + 1000, '作业'), false);
});

test('没有上一行 → 不合并', () => {
  assert.equal(T.shouldMergeLast(null, null, BASE, '作业'), false);
});
