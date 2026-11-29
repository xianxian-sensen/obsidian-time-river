'use strict';

/* 行尾时长字段：暂停过的那段，起止跨度不等于专注时间，以字段为准 */

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');

const RiverLogPlugin = loadMain();
const T = RiverLogPlugin.__internals;

const section = (lines) => ['#### 🌊 河流', ...lines, '', '#### 待办'].join('\n');

/* ---------- splitDurSuffix ---------- */

test('行尾 40m / 40 分 / 1h40m / 1 小时 40 分 都认得', () => {
  assert.deepEqual(T.splitDurSuffix('写作业 40m'), { text: '写作业', durMin: 40 });
  assert.deepEqual(T.splitDurSuffix('写作业 40 分钟'), { text: '写作业', durMin: 40 });
  assert.deepEqual(T.splitDurSuffix('写作业 40分'), { text: '写作业', durMin: 40 });
  assert.deepEqual(T.splitDurSuffix('写作业 40 min'), { text: '写作业', durMin: 40 });
  assert.deepEqual(T.splitDurSuffix('写作业 1h40m'), { text: '写作业', durMin: 100 });
  assert.deepEqual(T.splitDurSuffix('写作业 1小时40分'), { text: '写作业', durMin: 100 });
  assert.deepEqual(T.splitDurSuffix('写作业 2h'), { text: '写作业', durMin: 120 });
  assert.deepEqual(T.splitDurSuffix('写作业 1.5h'), { text: '写作业', durMin: 90 });
});

test('不像时长的尾巴不动：数字没单位、单位不对、纯数字行', () => {
  assert.deepEqual(T.splitDurSuffix('写作业 340'), { text: '写作业 340', durMin: null });
  assert.deepEqual(T.splitDurSuffix('跑了 5km'), { text: '跑了 5km', durMin: null });
  assert.deepEqual(T.splitDurSuffix('看 2026 年账'), { text: '看 2026 年账', durMin: null });
  assert.deepEqual(T.splitDurSuffix('40m'), { text: '40m', durMin: null }); // 只剩时长，没有正文
});

test('时长字段有上限：超过一天不认', () => {
  assert.equal(T.splitDurSuffix('写作业 2000m').durMin, null);
  assert.equal(T.splitDurSuffix('写作业 0m').durMin, null);
});

/* ---------- parseSection ---------- */

test('解析：时长字段从正文里切掉，条目带上 durMin', () => {
  const entries = T.parseSection(section(['- @8:00-8:50  写作业 40m']), '河流');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, '写作业');
  assert.equal(entries[0].durMin, 40);
  assert.equal(entries[0].startMin, 480);
  assert.equal(entries[0].endMin, 530);
});

test('解析：没写时长的行 durMin 是 null，正文照旧', () => {
  const entries = T.parseSection(section(['- @8:00-8:50  写作业']), '河流');
  assert.equal(entries[0].text, '写作业');
  assert.equal(entries[0].durMin, null);
});

test('解析：备注里带数字也不算时长（没单位）', () => {
  const entries = T.parseSection(section(['- @8:00-8:50  背单词 50 个']), '河流');
  assert.equal(entries[0].text, '背单词 50 个');
  assert.equal(entries[0].durMin, null);
});

/* ---------- entryMin ---------- */

test('entryMin：有时长用时长，没有用跨度', () => {
  assert.equal(T.entryMin({ startMin: 480, endMin: 530, durMin: 40 }), 40);
  assert.equal(T.entryMin({ startMin: 480, endMin: 530, durMin: null }), 50);
  assert.equal(T.entryMin({ startMin: 480, endMin: 530 }), 50);
  assert.equal(T.entryMin(null), 0);
});

test('跨度算出来是负的也不返回负数', () => {
  assert.equal(T.entryMin({ startMin: 1440, endMin: 1400 }), 0);
});

/* ---------- dayTotals ---------- */

test('按活动聚合时以时长字段为准', () => {
  const entries = T.parseSection(section([
    '- @8:00-8:50  写作业 40m',
    '- @9:00-9:30  写作业'
  ]), '河流');
  const totals = T.dayTotals(entries, 6);
  const hw = totals.find((t) => t.name === '写作业');
  assert.equal(hw.min, 70); // 40 + 30，不是 50 + 30
});

test('并「其他」时也按时长字段累加', () => {
  const lines = [];
  for (let i = 0; i < 8; i++) {
    lines.push(`- @${8 + i}:00-${8 + i}:59  事${i} 10m`);
  }
  const entries = T.parseSection(section(lines), '河流');
  const totals = T.dayTotals(entries, 3);
  assert.equal(totals.length, 3);
  const other = totals.find((t) => t.name === '其他');
  assert.equal(other.min, 60); // 并进去的 6 条 × 10 分
});

/* ---------- fmtDurSuffix ---------- */

test('写回行尾：40m / 1h / 1h40m', () => {
  assert.equal(T.fmtDurSuffix(40), '40m');
  assert.equal(T.fmtDurSuffix(60), '1h');
  assert.equal(T.fmtDurSuffix(100), '1h40m');
  assert.equal(T.fmtDurSuffix(0), '');
});

/* ---------- 指纹：改了时长字段要触发重绘 ---------- */

test('指纹：同一行只加了时长字段，指纹也得变', () => {
  const mk = (durMin) => T.statusKey({
    entries: [{ kind: 'time', startMin: 480, endMin: 530, text: '写作业', durMin }],
    run: null, paused: null, gap: null, now: 0, totalMs: 0, firstMin: null
  }, { tab: 'timer', day: '2025-07-24' });
  assert.notEqual(mk(null), mk(40), '40m 写上去之后必须重绘');
});

/* ---------- 新写的行一律带时长 ---------- */

const STUB = require('./helpers/obsidian-stub.js');
const ms = (day, h, m) => STUB.moment(`${day} ${h}:${String(m).padStart(2, '0')}`, 'YYYY-MM-DD H:mm').valueOf();

test('entryLine：新行末尾带时长，等于这段的跨度', () => {
  const day = '2026-11-29';
  assert.equal(T.entryLine(ms(day, 8, 0), ms(day, 8, 40), '写作业'), '- @8:00-8:40  写作业 40m');
  assert.equal(T.entryLine(ms(day, 9, 0), ms(day, 10, 0), '背书'), '- @9:00-10:00  背书 1h');
  assert.equal(T.entryLine(ms(day, 10, 0), ms(day, 11, 25), '数学'), '- @10:00-11:25  数学 1h25m');
});

test('entryLine：给了真实时长就按它写（暂停过的情况）', () => {
  const day = '2026-11-29';
  assert.equal(T.entryLine(ms(day, 8, 0), ms(day, 8, 50), '写作业', 40), '- @8:00-8:50  写作业 40m');
});

test('entryLine：不到一分钟也写 1m，不写 0m', () => {
  const day = '2026-11-29';
  assert.equal(T.entryLine(ms(day, 8, 0), ms(day, 8, 0) + 20000, '喝水'), '- @8:00-8:00  喝水 1m');
});

test('entryLine 写出来的行能被 parseSection 认回去（时长一致）', () => {
  const day = '2026-11-29';
  const line = T.entryLine(ms(day, 8, 0), ms(day, 8, 50), '写作业', 40);
  const e = T.parseSection(['#### 🌊 河流', line, '', '#### 待办'].join('\n'), '河流')[0];
  assert.equal(e.text, '写作业');
  assert.equal(e.durMin, 40);
  assert.equal(T.entryMin(e), 40);
  assert.equal(e.endMin - e.startMin, 50);
});
