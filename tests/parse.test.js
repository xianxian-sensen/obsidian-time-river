'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

const SECTION = `#### 🌊 河流
- @7:43-8:05  原神
- @ 19:20 - 19:50 数学错题
- @19：20-19：50 作业
-@8:54-9:15 刷抖音
- @21:00—22:00 阅读
- 这行没有时间
- @23:40-0:35 睡觉

#### ✅ 待办
- [ ] 不该被读进来
`;

test('各种写法都能读出来', () => {
  const entries = T.parseSection(SECTION, '河流');
  assert.equal(entries.length, 7, '应该 7 条（6 条有时间 + 1 条普通）');
  assert.equal(entries.filter((e) => e.kind === 'time').length, 6);

  const [a, b, c, d, e, plain, f] = entries;
  assert.equal(a.text, '原神');
  assert.equal(a.startMin, 7 * 60 + 43);
  assert.equal(a.endMin, 8 * 60 + 5);

  // 两边带空格的写法
  assert.equal(b.text, '数学错题');
  assert.equal(b.startMin, 19 * 60 + 20);
  assert.equal(b.endMin, 19 * 60 + 50);

  // 全角冒号
  assert.equal(c.text, '作业');
  assert.equal(c.startMin, 19 * 60 + 20);

  // -@ 之间没空格
  assert.equal(d.text, '刷抖音');
  assert.equal(d.startMin, 8 * 60 + 54);

  // 长破折号
  assert.equal(e.text, '阅读');
  assert.equal(e.endMin, 22 * 60);

  // 没有时间的普通行
  assert.equal(plain.kind, 'plain');
  assert.equal(plain.text, '这行没有时间');

  // 跨零点
  assert.equal(f.text, '睡觉');
  assert.equal(f.startMin, 23 * 60 + 40);
  assert.equal(f.endMin, 24 * 60 + 35);
});

test('小节后面的别的小节不会被吃进来', () => {
  const entries = T.parseSection(SECTION, '河流');
  assert.ok(!entries.some((e) => e.text.includes('不该被读进来')));
});

test('保留原始整行，便于精确改写', () => {
  const entries = T.parseSection(SECTION, '河流');
  assert.equal(entries[0].raw, '- @7:43-8:05  原神');
  assert.equal(entries[1].raw, '- @ 19:20 - 19:50 数学错题');
});

test('往里插一行：小节已存在', () => {
  const out = T.insertIntoSection('#### 🌊 河流\n- @7:43-8:05 原神\n\n#### ✅ 待办\n', '河流', '- @9:00-9:30 作业');
  assert.ok(out.includes('- @7:43-8:05 原神\n- @9:00-9:30 作业'));
  assert.ok(out.indexOf('#### ✅ 待办') > out.indexOf('作业'));
});

test('往里插一行：小节不存在就补一个', () => {
  const out = T.insertIntoSection('#### 📖 日记\n- 一句话\n', '河流', '- @1:00-2:00 x');
  assert.ok(out.includes('#### 🌊 河流'));
  assert.ok(out.includes('- @1:00-2:00 x'));
});

test('全角数字也能认', () => {
  const entries = T.parseSection('#### 🌊 河流\n- @７:４３-８:０５ 原神', '河流');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].startMin, 7 * 60 + 43);
  assert.equal(entries[0].endMin, 8 * 60 + 5);
});
