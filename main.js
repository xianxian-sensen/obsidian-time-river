'use strict';

/*
 * 河流打点 v0.2 —— 仿 aTimeLogger，但向"日记"低头
 *
 * 设计上承认三件事：
 *   1. aTimeLogger 的按钮是分类，你的河流是日记 —— 所以按钮只负责时间，文字随时能改。
 *   2. 你白天不一定会点，日记是晚上写的 —— 所以面板本身就得是"今天的河流"，能补、能改、能删。
 *   3. 插件不该是孤岛 —— 日记里能内嵌，外部可用 obsidian://time-river 一步触发。
 *
 * 数据格式还是你原来那一行：- @8:54-9:15  刷视频
 */

const {
  Plugin, ItemView, Modal, Notice, Setting, PluginSettingTab, MarkdownRenderChild,
  Platform, moment, normalizePath
} = require('obsidian');

const VIEW_TYPE = 'time-river-panel';
const PROTOCOL = 'time-river';

const DEFAULT_SETTINGS = {
  dailyFolder: '日记',
  dailyFormat: 'YYYY/MM/YYYY-MM-DD',
  sectionWord: '河流',
  minSeconds: 60,
  gapMinutes: 20,
  templatePath: '模板/日记.md',
  uiTab: 'timer',
  historyDay: null,   // 回顾页停在哪一天（'YYYY-MM-DD'，空就是今天）
  reportMode: 'day',  // 报表页看「日」还是「月」
  historyMonth: null, // 月视图停在哪个月（'YYYY-MM'，空就是本月）
  running: null, // { name, color, start, date }
  paused: null,  // { name, color } —— 暂停后等继续，前一段已经记掉了

  /* 番茄钟 */
  pomoPresets: [15, 25, 40, 60], // 常用番茄时间（分钟），长按可改
  pomoPick: 25,       // 这次选中的常用时间
  pomoBreak: 5,       // 短休息
  pomoLong: 15,       // 长休息
  pomoEvery: 4,       // 几个番茄之后长休息
  pomoStopRiver: true,// 番茄结束时顺手结束这一段河流
  pomo: null,         // { phase:'focus'|'break', task, start, end, paused, remainMs, totalMs }
  pomoDays: {},       // 'YYYY-MM-DD' -> { n: 个数, ms: 专注毫秒 }
  pomoLog: []         // 番茄流水 [{ date, task, min, start, end }]，只留最近 100 个
};

/* ---------------- 纯函数 ---------------- */

const todayKey = () => moment().format('YYYY-MM-DD');
const fmtHM = (ms) => moment(ms).format('H:mm');
const hmFromMin = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const isHeading = (line) => /^#{1,6}\s/.test(line);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 一段跑多久算「大概是忘了点」 */
const STALE_MS = 4 * 3600 * 1000;

const ENTRY_RE = /^(\s*)-\s*@\s*(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})\s+(.*)$/;

/* 行尾的时长字段：40m / 40 分钟 / 1h40m / 1 小时 40 分。
   暂停过的那段，起止跨度不等于真正专注的时间，这种行以时长字段为准。 */
const DUR_HM_RE = /(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*(?:小时|时|hrs?|h)(?:\s*(\d{1,3}(?:\.\d+)?)\s*(?:分钟|分|mins?|m))?\s*$/i;
const DUR_M_RE = /(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*(?:分钟|分|mins?|m)\s*$/i;

/** 把行尾时长切下来；切不出来就原样返回 */
function splitDurSuffix(text) {
  const str = String(text || '');
  let m = str.match(DUR_HM_RE);
  if (m) {
    const min = Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0);
    const rest = str.replace(DUR_HM_RE, '').trim();
    if (min > 0 && min <= 1440 && rest) return { text: rest, durMin: min };
  }
  m = str.match(DUR_M_RE);
  if (m) {
    const min = Number(m[1]);
    const rest = str.replace(DUR_M_RE, '').trim();
    if (min > 0 && min <= 1440 && rest) return { text: rest, durMin: min };
  }
  return { text: str.trim(), durMin: null };
}

/** 这一段实际多长（分钟）：写了时长字段就用它，没有就用起止跨度 */
function entryMin(e) {
  if (!e) return 0;
  if (e.durMin != null) return e.durMin;
  return Math.max(0, (e.endMin || 0) - (e.startMin || 0));
}

/** 分钟数写回行尾的样子：40m / 1h40m */
function fmtDurSuffix(min) {
  const n = Math.round(Number(min) || 0);
  if (n <= 0) return '';
  if (n < 60) return `${n}m`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m === 0 ? `${h}h` : `${h}h${m}m`;
}

/** 一行日记的原文：新写的行一律带上行尾时长，和手写/导入的老行一个样 */
function entryLine(startMs, endMs, text, durMin) {
  const span = (Number(endMs) - Number(startMs)) / 60000;
  const min = durMin != null ? Number(durMin) : span;
  const tail = min > 0 ? fmtDurSuffix(Math.max(1, Math.round(min))) : '';
  return `- @${fmtHM(startMs)}-${fmtHM(endMs)}  ${String(text || '').trim()}${tail ? ` ${tail}` : ''}`;
}

/** 全角数字/冒号/＠/破折号 → 半角，只为匹配，显示仍用原始行 */
function normalizeWidths(str) {
  return String(str || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/：/g, ':')
    .replace(/＠/g, '@')
    .replace(/[–—]/g, '-');
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 跨天记到别的日记时，在提示里点明是哪天 */
function otherDayHint(startMs) {
  const d = moment(startMs).format('YYYY-MM-DD');
  return d === todayKey() ? '' : `（记到 ${moment(startMs).format('M月D日')}）`;
}

function fmtDuration(ms) {
  const min = Math.floor(Math.max(0, ms) / 60000);
  if (min < 1) return '不到 1 分钟';
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

/** 结算一段：够长才写成一行；tooShort 说明这段不算 */
function finishSegment(run, now, minMs) {
  if (!run || !run.start) return { written: null, tooShort: true };
  const elapsed = now - run.start;
  if (elapsed < minMs) return { written: null, tooShort: true };
  return { written: { start: run.start, end: now, text: run.name }, tooShort: false };
}

/** 在「河流」小节末尾插一行；小节不存在就补在文件最后 */
function insertIntoSection(content, word, line) {
  const lines = content.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isHeading(lines[i]) && lines[i].includes(word)) { start = i; break; }
  }
  if (start === -1) {
    const body = content.replace(/\s+$/, '');
    return `${body}\n\n#### 🌊 ${word}\n${line}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (isHeading(lines[i])) { end = i; break; }
  }
  let pos = end;
  while (pos > start + 1 && lines[pos - 1].trim() === '') pos--;
  lines.splice(pos, 0, line);
  if (pos + 1 < lines.length && isHeading(lines[pos + 1])) lines.splice(pos + 1, 0, '');
  return lines.join('\n');
}

/**
 * 解析河流小节。
 * 返回带 raw（原始整行）的条目，方便之后按原文精确改/删。
 * kind: 'time' = 有 @时间 的行（可编辑），'plain' = 其他列表行（只读）
 */
function parseSection(content, word) {
  const lines = content.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isHeading(lines[i]) && lines[i].includes(word)) { start = i; break; }
  }
  if (start === -1) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (isHeading(lines[i])) break;
    const raw = lines[i];
    const norm = normalizeWidths(raw);
    const m = norm.match(ENTRY_RE);
    if (m) {
      const sm = Number(m[2]) * 60 + Number(m[3]);
      let em = Number(m[4]) * 60 + Number(m[5]);
      if (em < sm) em += 1440;
      const { text, durMin } = splitDurSuffix(m[6]);
      out.push({ kind: 'time', startMin: sm, endMin: em, text, durMin, raw });
    } else if (/^\s*-\s+\S/.test(raw)) {
      out.push({ kind: 'plain', startMin: null, endMin: null, text: raw.replace(/^\s*-\s+/, ''), raw });
    }
  }
  return out;
}

/** 一天的日记内容 → 河流条目 + 末尾时间（纯函数，便于测试与缓存） */
function parseDayContent(day, content, sectionWord) {
  const entries = parseSection(content, sectionWord);
  const timed = entries.filter((e) => e.kind === 'time');
  let lastEnd = null;
  if (timed.length) {
    const maxEnd = timed.reduce((a, b) => Math.max(a, b.endMin), 0);
    lastEnd = moment(day, 'YYYY-MM-DD').startOf('day').valueOf() + maxEnd * 60000;
    if (lastEnd > Date.now()) lastEnd = null;
  }
  return { entries, lastEnd };
}

/** 月历网格：7 列、周一起；用 Date 算，测试桩也能跑 */
function monthGrid(monthKey) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return { weeks: [], days: [] };
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return { weeks: [], days: [] };
  const count = new Date(y, mo, 0).getDate();
  const firstDow = (new Date(y, mo - 1, 1).getDay() + 6) % 7; // 0 = 周一
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  const days = [];
  for (let d = 1; d <= count; d++) {
    const cell = { day: `${y}-${pad2(mo)}-${pad2(d)}`, num: d };
    cells.push(cell);
    days.push(cell);
  }
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return { weeks, days };
}

/** 一天里每个活动占多久；超过 maxParts 种就并成「其他」 */
function dayTotals(entries, maxParts) {
  const limit = Math.max(1, Number(maxParts) || 6);
  const map = new Map();
  for (const e of entries || []) {
    if (!e || e.kind !== 'time') continue;
    const name = String(e.text || '').trim() || '未命名';
    const cur = map.get(name) || { name, color: colorForEntry(name), min: 0 };
    cur.min += entryMin(e);
    map.set(name, cur);
  }
  const arr = [...map.values()].filter((x) => x.min > 0).sort((a, b) => b.min - a.min);
  if (arr.length <= limit) return arr;
  const head = arr.slice(0, limit - 1);
  const rest = arr.slice(limit - 1);
  head.push({
    name: '其他',
    color: '#94a3b8',
    min: rest.reduce((a, x) => a + x.min, 0)
  });
  return head;
}

/** 面板「要不要重建」的指纹：数据没变就别重建 DOM */
function statusKey(status, extra) {
  const e = (status && status.entries) || [];
  const x = extra || {};
  return [
    'tab:' + (x.tab || ''),
    'mode:' + (x.mode || ''),
    'day:' + (x.day || ''),
    'stamp:' + (x.stamp || ''),
    'run:' + (status && status.run ? `${status.run.name}@${Math.floor(status.run.start / 60000)}` : '-'),
    'paused:' + (status && status.paused ? status.paused.name : '-'),
    'gap:' + (status && status.gap ? Math.floor(status.gap.minutes) : '-'),
    'pomo:' + (x.pomo || '-'),
    'err:' + (x.err ? '1' : '0'),
    'undo:' + (x.undo || 0),
    'entries:' + e.map((x2) => `${x2.kind}:${x2.startMin}-${x2.endMin}:${x2.durMin == null ? '' : x2.durMin}:${x2.text}`).join('|')
  ].join('§');
}

function timeStrToMs(value, dayKey) {
  const raw = normalizeWidths(String(value || '').trim());
  const m = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const base = moment(dayKey, 'YYYY-MM-DD').startOf('day').valueOf();
  return base + (Number(m[1]) * 60 + Number(m[2])) * 60000;
}

function msToTimeStr(ms) {
  const m = moment(ms);
  return `${pad2(m.hour())}:${pad2(m.minute())}`;
}

/* ---------------- 插件 ---------------- */

class RiverLogPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.undoStack = [];
    this.lastWriteError = null;
    this.backdateOn = false;   // 「从更早开始」开关，只在内存里
    this.backdateAt = null;    // 用户选的开始时间点

    /* 性能相关的内部状态 */
    this._bootStart = Date.now();
    this._bootMs = 0;
    this._dayCache = new Map();
    this._refreshTimer = null;
    this._monthCache = new Map();
    this._pomoTimer = null;
    this._uiTimer = null;
    this._openViews = 0;

    this.registerView(VIEW_TYPE, (leaf) => new RiverPanelView(leaf, this));
    this.addRibbonIcon('activity', 'Time River', () => this.openPanel());

    this.addCommand({ id: 'open-panel', name: '打开河流面板', callback: () => this.openPanel() });
    this.addCommand({ id: 'quick-switch', name: '开始 / 切换（打字）…', callback: () => new QuickStartModal(this.app, this).open() });
    this.addCommand({ id: 'stop-current', name: '结束当前活动', callback: () => this.stopCurrent() });
    this.addCommand({ id: 'pomodoro', name: '番茄钟', callback: () => this.openPomodoro() });
    this.addCommand({ id: 'history', name: '回顾往日', callback: () => this.openHistory() });
    this.addCommand({ id: 'add-entry', name: '补记一段…', callback: () => this.openAddModal() });
    this.addCommand({ id: 'undo', name: '撤销上一步', callback: () => this.undo() });
    this.addCommand({ id: 'test-write', name: '测试写入（写一行再删掉）', callback: () => this.testWrite() });

    // 日记里写 ```river 就能出面板
    this.registerMarkdownCodeBlockProcessor('river', (source, el, ctx) => {
      const child = new RiverBlock(el, this, source);
      ctx.addChild(child);
    });

    // 外部一步触发：obsidian://time-river?do=start&name=游戏
    this.registerObsidianProtocolHandler(PROTOCOL, (params) => this.handleUri(params));

    this.addSettingTab(new RiverSettingTab(this.app, this));

    // 定时器都改成按需：没有面板不跑刷新，没有番茄不跑到点检查
    this.app.workspace.onLayoutReady(() => {
      // 让 Obsidian 先把首屏画完，再做恢复和事件订阅
      window.setTimeout(async () => {
        try {
          await this.recover();
          this.registerEvent(this.app.vault.on('modify', (f) => this.onDailyFileMaybe(f)));
          this.registerEvent(this.app.vault.on('create', (f) => this.onDailyFileMaybe(f)));
          if (this.settings.pomo && !this.settings.pomo.paused) this._startPomoTicker();
        } catch (e) {
          console.error('[time-river] ready failed', e);
        }
        this._layoutReady = true; // 先让 recover 清掉隔夜状态，再开始判到点
        this._bootMs = Date.now() - this._bootStart;
      }, 0);
    });
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  async loadSettings() {
    const data = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /* ----- 外部入口 ----- */

  async handleUri(params) {
    const doWhat = params.do || params.action || '';
    try {
      if (doWhat === 'start' || doWhat === 'switch') {
        const name = (params.name || '').trim();
        const minutes = Number(params.minutes || 0);
        if (minutes > 0) {
          // 直接记一段已经过去的时间：?do=gap&minutes=20&name=刷视频
          const end = Date.now();
          await this.writeLine(end - minutes * 60000, end, name || '未命名', todayKey());
          new Notice(`已补记 ${name || '一段'} ${minutes} 分钟`);
          this.refreshPanels();
          return;
        }
        if (name) { await this.startWith(name); return; }
        new QuickStartModal(this.app, this).open();
        return;
      }
      if (doWhat === 'stop') { await this.stopCurrent(); return; }
      if (doWhat === 'pomo' || doWhat === 'pomodoro' || doWhat === 'focus') {
        await this.openPomodoro();
        const name = (params.name || '').trim();
        const minutes = Number(params.minutes || params.min || 0);
        if (name || minutes > 0) await this.pomoStart(name, minutes);
        return;
      }
      if (doWhat === 'add' || doWhat === 'gap') {
        await this.openAddModal(params.name || params.text || '');
        return;
      }
      await this.openPanel();
    } catch (e) {
      console.error('[time-river] uri failed', e);
      new Notice('Time River：这个链接没处理成');
    }
  }

  /* ----- 面板 ----- */

  async openPanel() {
    const found = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    if (found.length) {
      this.app.workspace.revealLeaf(found[0]);
      return;
    }
    const mobile = Platform.isMobileApp || Platform.isMobile;
    let leaf = null;
    if (!mobile && this.app.workspace.getRightLeaf) leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) leaf = this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  /** 合并同一轮里的多次刷新；immediate 时立刻重绘 */
  refreshPanels(immediate) {
    if (immediate) {
      if (this._refreshTimer) { window.clearTimeout(this._refreshTimer); this._refreshTimer = null; }
      this.flushPanels();
      return;
    }
    if (this._refreshTimer) return;
    this._refreshTimer = window.setTimeout(() => {
      this._refreshTimer = null;
      this.flushPanels();
    }, 30);
  }

  flushPanels() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view && typeof leaf.view.refresh === 'function') leaf.view.refresh();
    }
    // 日记里的 ```river 内嵌块由 Obsidian 在文件变化后自己重绘
  }

  /* ----- 按需定时器 ----- */

  _startUiTicker() {
    if (this._uiTimer || typeof window === 'undefined') return;
    this._uiTimer = window.setInterval(() => {
      try { this.refreshPanels(); } catch (e) { console.error('[time-river] ui tick', e); }
    }, 60000);
    this.registerInterval(this._uiTimer);
  }

  _stopUiTicker() {
    if (!this._uiTimer) return;
    window.clearInterval(this._uiTimer);
    this._uiTimer = null;
  }

  _startPomoTicker() {
    if (this._pomoTimer || typeof window === 'undefined') return;
    this._pomoTimer = window.setInterval(() => {
      try { this.pomoTick(); } catch (e) { console.error('[time-river] pomo tick', e); }
    }, 1000);
    this.registerInterval(this._pomoTimer);
  }

  _stopPomoTicker() {
    if (!this._pomoTimer) return;
    window.clearInterval(this._pomoTimer);
    this._pomoTimer = null;
  }

  /** 只管「当天日记」和「回顾页当前那天」的修改 */
  onDailyFileMaybe(file) {
    if (!file || !file.path) return;
    const paths = [this.datePath(todayKey()), this.datePath(this.historyDay())];
    if (paths.indexOf(file.path) === -1) return;
    if (this._dayCache) this._dayCache.clear();
    if (this._monthCache) this._monthCache.clear();
    this.refreshPanels();
  }

  /** 文件版本戳：mtime + size，用来判断缓存与视图要不要刷新 */
  dayStamp(day) {
    const file = this.app.vault.getAbstractFileByPath(this.datePath(day));
    if (!file || !file.stat) return `${day}:0:0`;
    return `${day}:${file.stat.mtime || 0}:${file.stat.size || 0}`;
  }

  async openPomodoro() {
    this.settings.uiTab = 'pomo';
    await this.saveSettings();
    await this.openPanel();
    this.refreshPanels();
  }

  async openHistory() {
    this.settings.uiTab = 'reports';
    await this.saveSettings();
    await this.openPanel();
    this.refreshPanels();
  }

  /* ----- 打点 ----- */

  async startWith(name) {
    const text = String(name || '').trim();
    if (!text) return;
    const now = Date.now();
    const run = this.settings.running;
    if (run && run.name === text) return; // 同一件事，接着跑

    const prev = run ? JSON.parse(JSON.stringify(run)) : null;
    const minMs = this.settings.minSeconds * 1000;
    const make = (startMs) => ({
      name: text,
      color: colorForEntry(text),
      start: startMs,
      date: moment(startMs).format('YYYY-MM-DD')
    });

    let pending = null;
    if (run) {
      const done = finishSegment(run, now, minMs);
      if (done.tooShort) {
        // 打错/点错：这么短不算一段，并进新的
        this.settings.running = make(run.start);
      } else {
        pending = done.written;
        this.settings.running = make(now);
      }
    } else {
      this.settings.running = make(now);
    }
    this.settings.paused = null; // 开始新的，暂停状态作废

    // 界面先动，再落盘
    await this.saveSettings();
    this.refreshPanels();

    if (pending) {
      await this.writeLine(pending.start, pending.end, pending.text);
      const line = entryLine(pending.start, pending.end, pending.text);
      const dayKey = moment(pending.start).format('YYYY-MM-DD');
      this.pushUndo(`切到「${text}」`, async () => {
        this.settings.running = prev;
        await this.saveSettings();
        await this.removeLine(line, dayKey);
        this.refreshPanels();
      });
      new Notice(`已记 ${pending.text} · ${fmtDuration(pending.end - pending.start)}${otherDayHint(pending.start)}`);
      this.refreshPanels();
    }
  }

  /** endMs 传了就截到那个时间点（番茄到点时人还没回来，别把空隙算进去） */
  /** 忘了点开始：从指定的时刻起算，现在开始并接着计时 */
  async startBackdatedAt(name, atMs) {
    const text = String(name || '').trim();
    if (!text) return false;
    if (this.settings.running) return this.startWith(text);
    const at = Number(atMs);
    if (!Number.isFinite(at) || at <= 0) return false;

    const now = Date.now();
    if (at > now) { new Notice('开始时间不能在以后'); return false; }

    const { lastEnd } = await this.readToday();
    const dayStart = moment().startOf('day').valueOf();
    // 只夹到当天开头：你选的时间就是实际开始时间，被上一段占着也照用
    const start = Math.max(dayStart, at);
    if (now - start < 60000) return this.startWith(text);

    this.settings.running = {
      name: text,
      color: colorForEntry(text),
      start,
      date: moment(start).format('YYYY-MM-DD')
    };
    this.settings.paused = null;
    await this.saveSettings();
    this.refreshPanels();

    const overlap = lastEnd && start < lastEnd ? Math.round((lastEnd - start) / 60000) : 0;
    new Notice(`开始记「${text}」，从 ${fmtHM(start)} 算起${overlap > 0 ? `（和上一段重叠 ${overlap} 分钟）` : ''}`);
    return true;
  }

  async stopCurrent(endMs, opts) {
    const fromPomo = !!(opts && opts.fromPomo);
    const run = this.settings.running;
    if (!run) {
      if (this.settings.paused) { // 暂停中结束，就是不继续了
        const back = this.settings.paused;
        this.settings.paused = null;
        if (!fromPomo) this.stopLinkedPomo(back.name);
        await this.saveSettings();
        this.refreshPanels();
      }
      return;
    }
    const now = Date.now();
    const cut = Number(endMs) > 0 ? Math.min(Number(endMs), now) : now;
    const stopAt = Math.max(run.start + 1000, cut);
    const prev = JSON.parse(JSON.stringify(run));
    const done = finishSegment(run, stopAt, this.settings.minSeconds * 1000);

    this.settings.running = null;
    if (!fromPomo) this.stopLinkedPomo(run.name); // 计时页结束了，番茄也别再倒计时
    await this.saveSettings();
    this.refreshPanels();

    if (done.tooShort) {
      new Notice(`${run.name} 太短，没记`);
      this.refreshPanels();
      return;
    }

    const { start, end, text } = done.written;
    await this.writeLine(start, end, text);
    const line = entryLine(start, end, text);
    const dayKey = moment(start).format('YYYY-MM-DD');
    this.pushUndo('结束这一段', async () => {
      this.settings.running = prev;
      await this.saveSettings();
      await this.removeLine(line, dayKey);
      this.refreshPanels();
    });
    new Notice(`已记 ${text} · ${fmtDuration(end - start)}${otherDayHint(start)}`);
    this.refreshPanels();
  }

  /** 暂停：把已经跑的那段结算掉，记下名字等以后继续 */
  async pauseCurrent(opts) {
    const run = this.settings.running;
    if (!run) return;
    const fromPomo = !!(opts && opts.fromPomo);
    const now = Date.now();
    const prev = JSON.parse(JSON.stringify(run));
    const done = finishSegment(run, now, this.settings.minSeconds * 1000);
    if (done.tooShort) {
      new Notice('太短，先不记');
      return;
    }
    const { start, end, text } = done.written;
    this.settings.running = null;
    this.settings.paused = { name: run.name, color: run.color, date: moment(now).format('YYYY-MM-DD') };
    if (!fromPomo) this.pauseLinkedPomo(run.name); // 计时页暂停了，番茄也停表
    await this.saveSettings();
    this.refreshPanels();
    await this.writeLine(start, end, text);
    const line = entryLine(start, end, text);
    const dayKey = moment(start).format('YYYY-MM-DD');
    this.pushUndo('暂停这一段', async () => {
      this.settings.running = prev;
      this.settings.paused = null;
      await this.saveSettings();
      await this.removeLine(line, dayKey);
      this.refreshPanels();
    });
    new Notice(`已暂停 ${text} · 记了 ${fmtDuration(end - start)}${otherDayHint(start)}`);
    this.refreshPanels();
  }

  /** 继续：从暂停的东西重新开一段 */
  async resumePaused(opts) {
    const p = this.settings.paused;
    if (!p) return;
    const fromPomo = !!(opts && opts.fromPomo);
    const now = Date.now();
    this.settings.paused = null;
    this.settings.running = {
      name: p.name,
      color: p.color || colorForEntry(p.name),
      start: now,
      date: moment(now).format('YYYY-MM-DD')
    };
    if (!fromPomo) this.resumeLinkedPomo(p.name); // 计时页继续了，番茄也接着走
    await this.saveSettings();
    this.refreshPanels();
  }

  async recover() {
    const paused = this.settings.paused;
    if (paused && paused.date && paused.date !== todayKey()) {
      this.settings.paused = null;
      await this.saveSettings();
      new Notice('跨天了，昨天暂停的那段不继续了');
    }

    // 昨天没收尾的番茄：到点了就替他把计数和那一行收好，别一觉醒来全丢了
    const pomo = this.settings.pomo;
    if (pomo && pomo.start && moment(pomo.start).format('YYYY-MM-DD') !== todayKey()) {
      await this.recoverPomo(pomo);
    }
    const run = this.settings.running;
    if (!run || !run.start) return;
    const runDate = run.date || moment(run.start).format('YYYY-MM-DD');
    if (runDate === todayKey()) {
      if (Date.now() - run.start > STALE_MS) {
        new StaleSessionModal(this.app, this, run).open();
      }
      return;
    }

    const endOfDay = moment(runDate, 'YYYY-MM-DD').endOf('day').valueOf();
    const end = Math.min(endOfDay, Date.now());
    if (end - run.start >= this.settings.minSeconds * 1000) {
      await this.writeLine(run.start, end, run.name, runDate);
    }
    this.settings.running = null;
    await this.saveSettings();
    new Notice(`跨天了，${runDate} 的「${run.name}」截到 23:59 记上`);
  }

  /** 隔夜的番茄：到点了就收下，没到点让它继续跑，暂停的直接作废 */
  async recoverPomo(pomo) {
    const startDay = moment(pomo.start).format('YYYY-MM-DD');
    const pretty = moment(pomo.start).format('M月D日');
    if (pomo.phase === 'break') {
      this.settings.pomo = null;
      await this.saveSettings();
      return;
    }
    if (pomo.paused) {
      this.settings.pomo = null;
      await this.saveSettings();
      new Notice(`跨天了，${pretty}暂停的那个番茄不算了`);
      return;
    }
    if (Date.now() < pomo.end) return; // 跨零点还在跑的那种，让它跑完

    const n = this.countPomo(pomo.totalMs, pomo.task, pomo.start, pomo.end, startDay);
    const run = this.settings.running;
    if (this.settings.pomoStopRiver !== false && run && run.name === pomo.task && run.start <= pomo.end) {
      await this.stopCurrent(pomo.end, { fromPomo: true });
    }
    this.settings.pomo = null;
    await this.saveSettings();
    new Notice(`🍅 ${pretty}的第 ${n} 个番茄收好了，休息就不补了`);
  }

  /** 超时那段按指定时间收尾 */
  async finishStale(run, endMs) {
    const start = run.start;
    const end = Math.max(start + 1000, Math.min(endMs || Date.now(), Date.now()));
    this.settings.running = null;
    await this.saveSettings();
    if (end - start >= this.settings.minSeconds * 1000) {
      await this.writeLine(start, end, run.name, moment(start).format('YYYY-MM-DD'));
    }
    new Notice(`已记 ${run.name} ${fmtHM(start)}–${fmtHM(end)}`);
    this.refreshPanels();
  }

  /* ----- 番茄钟 ----- */

  pomoBreakMs() { return Math.max(1, Number(this.settings.pomoBreak) || 5) * 60000; }
  pomoLongMs() { return Math.max(1, Number(this.settings.pomoLong) || 15) * 60000; }

  /** 这次选中了几分钟：选中的常用时间优先，没了就第一个 */
  pomoPickedMin() {
    const presets = normPomoPresets(this.settings.pomoPresets);
    const pick = normPomoMin(this.settings.pomoPick);
    if (pick && presets.indexOf(pick) !== -1) return pick;
    return presets[0] || 25;
  }

  async setPomoPick(min) {
    const n = normPomoMin(min);
    if (!n) return;
    this.settings.pomoPick = n;
    await this.saveSettings();
  }

  /** 加一个常用时长；已经有了就直接选中它 */
  async addPomoPreset(min) {
    const n = normPomoMin(min);
    if (!n) { new Notice('时长得在 1–180 分钟之间'); return false; }
    const presets = normPomoPresets(this.settings.pomoPresets).slice();
    if (presets.indexOf(n) === -1) {
      if (presets.length >= 8) { new Notice('常用时间最多 8 个'); return false; }
      presets.push(n);
      this.settings.pomoPresets = presets;
    }
    this.settings.pomoPick = n;
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  /** 改第几个常用时长 */
  async setPomoPreset(index, min) {
    const n = normPomoMin(min);
    if (!n) { new Notice('时长得在 1–180 分钟之间'); return false; }
    const presets = normPomoPresets(this.settings.pomoPresets).slice();
    if (index < 0 || index >= presets.length) return false;
    const old = presets[index];
    presets[index] = n;
    // 改完去重（比如把 40 改成 25）
    const dedup = [];
    for (const v of presets) if (dedup.indexOf(v) === -1) dedup.push(v);
    this.settings.pomoPresets = dedup;
    if (this.settings.pomoPick === old || dedup.indexOf(this.settings.pomoPick) === -1) {
      this.settings.pomoPick = n;
    }
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  /** 删掉第几个常用时长，至少留一个 */
  async removePomoPreset(index) {
    const presets = normPomoPresets(this.settings.pomoPresets).slice();
    if (presets.length <= 1) { new Notice('至少留一个常用时间'); return false; }
    if (index < 0 || index >= presets.length) return false;
    presets.splice(index, 1);
    this.settings.pomoPresets = presets;
    if (presets.indexOf(this.settings.pomoPick) === -1) this.settings.pomoPick = presets[0];
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  pomoToday() {
    const map = this.settings.pomoDays || {};
    return map[todayKey()] || { n: 0, ms: 0 };
  }

  /* ---- 番茄和同名河流的联动 ---- */

  /** 当前番茄任务对应的那段河流；设置里关掉联动就永远返回 null */
  pomoLinkedRun(task) {
    if (this.settings.pomoStopRiver === false) return null;
    const run = this.settings.running;
    return run && run.name === task ? run : null;
  }

  /** 计时页结束了：同名番茄也别再倒计时 */
  stopLinkedPomo(name) {
    const p = this.settings.pomo;
    if (!p || p.task !== name || this.settings.pomoStopRiver === false) return false;
    this.settings.pomo = null;
    return true;
  }

  /** 计时页暂停了：同名番茄也停表 */
  pauseLinkedPomo(name) {
    const p = this.settings.pomo;
    if (!p || p.task !== name || p.paused || p.phase !== 'focus') return false;
    if (this.settings.pomoStopRiver === false) return false;
    p.remainMs = Math.max(0, p.end - Date.now());
    p.paused = true;
    return true;
  }

  /** 计时页继续了：同名番茄也接着走 */
  resumeLinkedPomo(name) {
    const p = this.settings.pomo;
    if (!p || p.task !== name || !p.paused) return false;
    if (this.settings.pomoStopRiver === false) return false;
    const left = Math.max(0, p.remainMs || 0);
    p.paused = false;
    p.end = Date.now() + left;
    p.start = p.end - (p.totalMs || left);
    return true;
  }

  /** 开一个番茄：名字优先用你打的字，其次用正在跑的那段；minutes 不传就用选中的常用时间 */
  async pomoStart(task, minutes) {
    this.primeAudio(); // 趁这次点击把声音通道打开，到点才响得出来
    const typed = String(task || '').trim();
    const runName = this.settings.running ? this.settings.running.name : '';
    const name = typed || runName || '专注';
    const min = normPomoMin(minutes) || this.pomoPickedMin();
    const ms = min * 60000;

    // 先把番茄状态挂好，再切河流：中间那次重绘已经是「进行中」，不会先闪一下空闲页
    const now = Date.now();
    this.settings.pomo = {
      phase: 'focus', task: name, lengthMin: min, start: now, end: now + ms,
      paused: false, remainMs: ms, totalMs: ms
    };
    this._startPomoTicker();

    if (typed && typed !== runName) await this.startWith(typed);
    else if (!runName) await this.startWith(name);

    await this.saveSettings();
    this.refreshPanels();
  }

  async pomoPause() {
    const p = this.settings.pomo;
    if (!p || p.paused) return;
    // 番茄暂停，河流也停：不然计时页还在偷偷记
    if (p.phase === 'focus' && this.pomoLinkedRun(p.task)) {
      await this.pauseCurrent({ fromPomo: true });
    }
    p.remainMs = Math.max(0, p.end - Date.now());
    p.paused = true;
    this._stopPomoTicker();
    await this.saveSettings();
    this.refreshPanels();
  }

  async pomoResume() {
    const p = this.settings.pomo;
    if (!p || !p.paused) return;
    const left = Math.max(0, p.remainMs || 0);
    p.paused = false;
    p.end = Date.now() + left;
    p.start = p.end - (p.totalMs || left);
    this._startPomoTicker();
    await this.saveSettings();
    // 番茄继续，河流也另起一段（计时页的「继续」）
    if (p.phase === 'focus' && this.settings.paused && this.settings.paused.name === p.task) {
      await this.resumePaused({ fromPomo: true });
    }
    this.refreshPanels();
  }

  /** 直接放弃，这个番茄不算数；已经做完的那段河流照样记上 */
  async pomoStop() {
    const p = this.settings.pomo;
    if (!p) return;
    this.settings.pomo = null;
    this._stopPomoTicker();
    await this.saveSettings();
    if (p.phase === 'focus' && this.pomoLinkedRun(p.task)) {
      await this.stopCurrent(undefined, { fromPomo: true });
    }
    this.refreshPanels();
  }

  /** 跳过：专注中 → 先收掉这段河流，再进休息；休息中 → 收起 */
  async pomoSkip() {
    const p = this.settings.pomo;
    if (!p) return;
    const now = Date.now();
    if (p.phase === 'focus') {
      const ms = pomoIsLongBreak(this.pomoToday().n + 1, this.settings.pomoEvery)
        ? this.pomoLongMs() : this.pomoBreakMs();
      this.settings.pomo = {
        phase: 'break', task: p.task, start: now, end: now + ms,
        paused: false, remainMs: ms, totalMs: ms
      };
      this._startPomoTicker();
      await this.saveSettings();
      if (this.pomoLinkedRun(p.task)) {
        await this.stopCurrent(undefined, { fromPomo: true });
      }
      this.refreshPanels();
      return;
    }
    this.settings.pomo = null;
    this._stopPomoTicker();
    await this.saveSettings();
    this.refreshPanels();
  }

  /** 每秒钟看一眼：到点了就把这一阶段收掉 */
  pomoTick() {
    if (!this._layoutReady) return;
    const p = this.settings.pomo;
    if (!p || p.paused) return;
    if (Date.now() < p.end) return;
    this.finishPomoPhase();
  }

  async finishPomoPhase() {
    if (this._pomoBusy) return;
    this._pomoBusy = true;
    try {
      const p = this.settings.pomo;
      if (!p || Date.now() < p.end) return;
      const now = Date.now();
      const late = now - p.end;

      if (p.phase === 'focus') {
        const day = moment(p.start).format('YYYY-MM-DD');
        const n = this.countPomo(p.totalMs, p.task, p.start, p.end, day);
        const long = pomoIsLongBreak(n, this.settings.pomoEvery);
        const brkMs = long ? this.pomoLongMs() : this.pomoBreakMs();
        this.chime();
        new Notice(`🍅 第 ${n} 个番茄完成，${long ? '长休息' : '休息'} ${Math.round(brkMs / 60000)} 分钟`);

        // 到点时人可能还没回来：那一段按到点时间收，别把空隙写进日记
        const run = this.settings.running;
        if (this.settings.pomoStopRiver !== false && run && run.name === p.task && run.start <= p.end) {
          await this.stopCurrent(p.end, { fromPomo: true });
          if (late > 60000) new Notice(`这段按到点时间收的（${Math.round(p.totalMs / 60000)} 分钟）`);
        }

        if (late > 10 * 60000) {
          // 过了很久才回来，休息就别补了
          this.settings.pomo = null;
          this._stopPomoTicker();
          new Notice('这个番茄早就走完了，休息就不补了');
        } else {
          this.settings.pomo = {
            phase: 'break', task: p.task, start: now, end: now + brkMs,
            paused: false, remainMs: brkMs, totalMs: brkMs
          };
        }
      } else {
        this.chime();
        new Notice('休息结束，回来吧');
        this.settings.pomo = null;
        this._stopPomoTicker();
      }
      await this.saveSettings();
    } catch (e) {
      console.error('[time-river] pomo finish failed', e);
    } finally {
      this._pomoBusy = false;
      this.refreshPanels();
    }
  }

  countPomo(ms, task, startMs, endMs, dateStr) {
    const day = dateStr || todayKey();
    const map = this.settings.pomoDays || (this.settings.pomoDays = {});
    const cur = map[day] || { n: 0, ms: 0 };
    cur.n += 1;
    cur.ms += Math.max(0, Number(ms) || 0);
    map[day] = cur;
    const keys = Object.keys(map).sort();
    while (keys.length > 90) {
      const k = keys.shift();
      if (k && k !== day) delete map[k];
    }

    // 每个番茄留一条记录，好让「专注」页下面有东西可看
    const log = Array.isArray(this.settings.pomoLog) ? this.settings.pomoLog : (this.settings.pomoLog = []);
    log.push({
      date: day,
      task: String(task || '').trim(),
      min: Math.max(1, Math.round((Number(ms) || 0) / 60000)),
      start: Number(startMs) || Date.now(),
      end: Number(endMs) || Date.now()
    });
    if (log.length > 100) log.splice(0, log.length - 100);
    return cur.n;
  }

  pomoLogToday() {
    const log = Array.isArray(this.settings.pomoLog) ? this.settings.pomoLog : [];
    const day = todayKey();
    return log.filter((x) => x && x.date === day).slice(-30);
  }

  /** 音频通道要在点击时建；到点再建，手机浏览器会拦着不让响 */
  primeAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this._audio) this._audio = new Ctx();
      if (this._audio.state === 'suspended' && this._audio.resume) this._audio.resume();
    } catch (e) { /* 没声音也能用 */ }
  }

  /** 一声提示音，外加手机震一下；静音失败就算了 */
  chime() {
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate([120, 80, 120]);
    } catch (e) { /* 没有震动就算了 */ }
    try {
      this.primeAudio();
      const ac = this._audio;
      if (!ac) return;
      const t0 = ac.currentTime;
      [660, 880].forEach((freq, i) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        const at = t0 + i * 0.22;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.16, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(at);
        osc.stop(at + 0.2);
      });
    } catch (e) { /* 没声音也能用 */ }
  }

  /* ----- 撤销 ----- */

  pushUndo(label, fn) {
    if (!Array.isArray(this.undoStack)) this.undoStack = [];
    this.undoStack.unshift({ label, fn });
    if (this.undoStack.length > 10) this.undoStack.length = 10;
    this.refreshPanels();
  }

  async undo() {
    if (!this.undoStack || !this.undoStack.length) { new Notice('没有可撤销的'); return; }
    const u = this.undoStack.shift();
    try {
      await u.fn();
      new Notice(`撤销：${u.label}`);
    } catch (e) {
      console.error('[time-river] undo failed', e);
      new Notice('撤销没成');
    }
    this.refreshPanels();
  }

  /* ----- 文件读写 ----- */

  datePath(dateStr) {
    const m = moment(dateStr, 'YYYY-MM-DD');
    // 关键：一定要补 .md。以前漏了，插件一直在找一个没后缀的空文件
    let fmt = String(this.settings.dailyFormat || 'YYYY/MM/YYYY-MM-DD').trim();
    fmt = fmt.replace(/\.md$/i, '');
    const folder = String(this.settings.dailyFolder || '日记').replace(/^\/+|\/+$/g, '');
    return normalizePath(`${folder}/${m.format(fmt)}.md`);
  }

  async ensureFolder(dir) {
    if (!dir) return;
    const parts = dir.split('/');
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        try { await this.app.vault.createFolder(cur); } catch (e) { /* 并发建过就算了 */ }
      }
    }
  }

  templaterPlugin() {
    const plugins = this.app.plugins && this.app.plugins.plugins;
    return plugins ? plugins['templater-obsidian'] : null;
  }

  /** 用哪份模板建新日记：设置里写死的优先，其次读 Templater 的文件夹模板 */
  resolveTemplatePath() {
    const set = String(this.settings.templatePath || '').trim();
    if (set) {
      const p = normalizePath(set);
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f && f.extension === 'md') return p;
    }
    const tp = this.templaterPlugin();
    const list = tp && tp.settings && Array.isArray(tp.settings.folder_templates)
      ? tp.settings.folder_templates : [];
    const folder = String(this.settings.dailyFolder || '').replace(/^\/+|\/+$/g, '');
    for (const it of list) {
      const f = String((it && it.folder) || '').replace(/^\/+|\/+$/g, '');
      if (!f || !it.template) continue;
      if (folder !== f && !folder.startsWith(`${f}/`)) continue;
      const p = normalizePath(String(it.template));
      const t = this.app.vault.getAbstractFileByPath(p);
      if (t && t.extension === 'md') return p;
    }
    return null;
  }

  /** 交给 Templater 按模板建，模板里的 JS（农历、节日）才会真的跑一遍 */
  async createFromTemplate(path) {
    const tplPath = this.resolveTemplatePath();
    if (!tplPath) return null;
    const tp = this.templaterPlugin();
    if (!tp || !tp.templater || typeof tp.templater.create_new_note_from_template !== 'function') return null;
    const tpl = this.app.vault.getAbstractFileByPath(tplPath);
    if (!tpl) return null;
    const dir = path.split('/').slice(0, -1).join('/');
    const base = path.split('/').pop().replace(/\.md$/i, '');
    try {
      const file = await tp.templater.create_new_note_from_template(tpl, dir, base, false);
      if (file && file.path) return file;
    } catch (e) {
      console.error('[time-river] templater create failed', e);
    }
    return null;
  }

  async ensureDailyFile(dateStr) {
    const path = this.datePath(dateStr);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing && existing.extension === 'md') return { file: existing, fresh: false };

    await this.ensureFolder(path.split('/').slice(0, -1).join('/'));

    // 1) 优先按他的日记模板建（Templater 语法的那份，会真的渲染）
    const viaTpl = await this.createFromTemplate(path);
    if (viaTpl) return { file: viaTpl, fresh: false };

    // 2) 其次是核心「日记」插件，但它只认「今天」
    const core = this.app.internalPlugins && this.app.internalPlugins.getPluginById
      ? this.app.internalPlugins.getPluginById('daily-notes') : null;
    const inst = core && core.instance;
    if (inst && typeof inst.createDailyNote === 'function' && dateStr === todayKey()) {
      try {
        const f = await inst.createDailyNote(moment(dateStr, 'YYYY-MM-DD'), false);
        if (f && f.path) return { file: f, fresh: true };
      } catch (e) { console.error('[time-river] createDailyNote failed', e); }
    }

    const again = this.app.vault.getAbstractFileByPath(path);
    if (again) return { file: again, fresh: true };

    // 3) 兜底：只建一个河流标题，不再假装格式是对的
    const f = await this.app.vault.create(path, `#### 🌊 ${this.settings.sectionWord}\n`);
    new Notice('没找到日记模板，这篇只建了河流标题；到插件设置里填一下模板路径');
    return { file: f, fresh: true };
  }

  async processFile(file, fn) {
    if (this.app.vault.process) return this.app.vault.process(file, fn);
    const content = await this.app.vault.read(file);
    const out = fn(content);
    if (out !== content) await this.app.vault.modify(file, out);
    return out;
  }

  async appendToSection(file, line, fresh) {
    if (fresh) await sleep(900); // 等 Templater 铺模板
    const apply = (content) => insertIntoSection(content, this.settings.sectionWord, line);
    await this.processFile(file, apply);
    const check = await this.app.vault.read(file);
    if (!check.includes(line)) {
      await sleep(700);
      await this.processFile(file, apply);
    }
  }

  async writeLine(startMs, endMs, text, dateStr) {
    if (endMs <= startMs) return;
    // 行属于「它开始的那一天」：23:50 开始、00:30 结束，要写进昨天
    const date = dateStr || moment(startMs).format('YYYY-MM-DD');
    const line = entryLine(startMs, endMs, text);
    try {
      const { file, fresh } = await this.ensureDailyFile(date);
      await this.appendToSection(file, line, fresh);
      const back = await this.app.vault.read(file);
      if (!back.includes(line)) throw new Error('写进去了但读回来没这行');
      this.lastWriteError = null;
    } catch (e) {
      console.error('[time-river] write failed', e);
      this.lastWriteError = e && e.message ? e.message : String(e);
      new Notice(`写河流失败：${this.lastWriteError}`);
      this.refreshPanels();
    }
  }

  /** 按原始整行替换，找不到就放弃（不瞎改） */
  async replaceLineIn(file, oldRaw, newRaw) {
    if (!file) return false;
    let ok = false;
    await this.processFile(file, (content) => {
      const lines = content.split('\n');
      const idx = lines.indexOf(oldRaw);
      if (idx === -1) return content;
      lines[idx] = newRaw;
      ok = true;
      return lines.join('\n');
    });
    return ok;
  }

  async replaceLine(oldRaw, newRaw) {
    const file = this.app.vault.getAbstractFileByPath(this.datePath(todayKey()));
    return this.replaceLineIn(file, oldRaw, newRaw);
  }

  async removeLine(raw, dateStr) {
    const file = this.app.vault.getAbstractFileByPath(this.datePath(dateStr || todayKey()));
    if (!file) return false;
    let ok = false;
    await this.processFile(file, (content) => {
      const lines = content.split('\n');
      const idx = lines.indexOf(raw);
      if (idx === -1) return content;
      lines.splice(idx, 1);
      // 只在删出来的位置收掉多余空行，别动文件其他地方
      if (lines[idx] !== undefined && lines[idx].trim() === ''
        && lines[idx - 1] !== undefined && lines[idx - 1].trim() === '') {
        lines.splice(idx, 1);
      }
      ok = true;
      return lines.join('\n');
    });
    return ok;
  }

  async editEntry(oldRaw, newText) {
    const m = oldRaw.match(ENTRY_RE);
    if (!m) return false;
    // 行尾要是有时长字段，改文字时留着它
    const { durMin } = splitDurSuffix(m[6]);
    const tail = durMin ? `  ${fmtDurSuffix(durMin)}` : '';
    const newRaw = `${m[1]}- @${m[2]}:${m[3]}-${m[4]}:${m[5]}  ${newText.trim()}${tail}`;
    if (newRaw === oldRaw) return true;
    const ok = await this.replaceLine(oldRaw, newRaw);
    if (ok) {
      this.pushUndo('改一条河流', async () => {
        await this.replaceLine(newRaw, oldRaw);
        this.refreshPanels();
      });
    }
    this.refreshPanels();
    return ok;
  }

  async updateEntry(oldRaw, startMs, endMs, text) {
    const t = (text || '').trim();
    if (!t) return false;
    if (endMs <= startMs) { new Notice('结束时间得在开始之后'); return false; }
    // 原来那行的时长是「真实专注时间」（和跨度不一样）才留着；只是复述跨度就跟着新时间重算
    const old = oldRaw.match(ENTRY_RE);
    let keepMin = null;
    if (old) {
      const dm = splitDurSuffix(old[6]).durMin;
      const sm0 = Number(old[2]) * 60 + Number(old[3]);
      let em0 = Number(old[4]) * 60 + Number(old[5]);
      if (em0 < sm0) em0 += 1440;
      if (dm != null && Math.abs(dm - (em0 - sm0)) >= 0.5) keepMin = dm;
    }
    const newRaw = entryLine(startMs, endMs, t, keepMin);
    if (newRaw === oldRaw) return true;
    const ok = await this.replaceLine(oldRaw, newRaw);
    if (ok) {
      this.pushUndo('改一段', async () => {
        await this.replaceLine(newRaw, oldRaw);
        this.refreshPanels();
      });
    } else {
      new Notice('没找到那一行，日记可能被改过了');
    }
    this.refreshPanels();
    return ok;
  }

  /** 写一行再删掉，验证"插件 → 日记"这条路通不通 */
  async testWrite() {
    this.lastWriteError = null;
    const now = Date.now();
    const line = entryLine(now, now + 60000, '写入测试');
    try {
      const { file, fresh } = await this.ensureDailyFile(todayKey());
      await this.appendToSection(file, line, fresh);
      const content = await this.app.vault.read(file);
      if (!content.includes(line)) throw new Error('写进去了但读回来没有这行');
      await this.removeLine(line);
      new Notice('写入链路正常，测试行已删掉');
    } catch (e) {
      this.lastWriteError = e && e.message ? e.message : String(e);
      console.error('[time-river] testWrite failed', e);
      this.refreshPanels();
      new Notice(`写入失败：${this.lastWriteError}`);
    }
  }

  async deleteEntry(raw) {
    const ok = await this.removeLine(raw);
    if (ok) {
      this.pushUndo('删一条河流', async () => {
        const { file } = await this.ensureDailyFile(todayKey());
        await this.appendToSection(file, raw, false);
        this.refreshPanels();
      });
    }
    this.refreshPanels();
    return ok;
  }

  /* ----- 补记 ----- */

  async openAddModal(prefill) {
    const { lastEnd } = await this.readToday();
    const now = Date.now();
    const start = lastEnd && lastEnd < now ? lastEnd : now - 30 * 60000;
    new EntryModal(this.app, this, { startMs: start, endMs: now, text: prefill || '' }).open();
  }

  async addEntry(startMs, endMs, text) {
    const t = (text || '').trim();
    if (!t) return false;
    if (endMs <= startMs) { new Notice('结束时间得在开始之后'); return false; }
    await this.writeLine(startMs, endMs, t, todayKey());
    const line = entryLine(startMs, endMs, t);
    this.pushUndo('补记一段', async () => {
      await this.removeLine(line);
      this.refreshPanels();
    });
    this.refreshPanels();
    return true;
  }

  /* ----- 读今天 ----- */

  /** 读某一天的河流（只读，不建文件） */
  async readDay(day) {
    const file = this.app.vault.getAbstractFileByPath(this.datePath(day));
    if (!file) return { entries: [], lastEnd: null };

    const cache = this._dayCache || (this._dayCache = new Map());
    const st = file.stat || null;
    const hasStat = !!(st && typeof st.mtime === 'number');
    if (hasStat) {
      const hit = cache.get(day);
      if (hit && hit.mtime === st.mtime && hit.size === (st.size || 0)) return hit.data;
    }

    let content = '';
    try { content = await this.app.vault.read(file); } catch (e) { return { entries: [], lastEnd: null }; }
    const data = parseDayContent(day, content, this.settings.sectionWord);

    if (hasStat) {
      cache.set(day, { mtime: st.mtime, size: st.size || 0, data });
      while (cache.size > 40) cache.delete(cache.keys().next().value);
    }
    return data;
  }

  async readToday() { return this.readDay(todayKey()); }

  async buildStatus() {
    const run = this.settings.running;
    const { entries, lastEnd } = await this.readToday();
    const now = Date.now();
    const gapEnd = run ? run.start : now;
    let gap = null;
    if (lastEnd && gapEnd > lastEnd) {
      const minutes = Math.round((gapEnd - lastEnd) / 60000);
      if (minutes >= this.settings.gapMinutes) gap = { start: lastEnd, end: gapEnd, minutes };
    }
    const timed = entries.filter((e) => e.kind === 'time');
    const totalMs = timed.reduce((a, e) => a + entryMin(e) * 60000, 0);
    let firstMin = null;
    if (timed.length) firstMin = timed.reduce((a, e) => Math.min(a, e.startMin), 1440);
    return { run, paused: this.settings.paused || null, entries, gap, now, totalMs, firstMin };
  }

  /** 打开某一天的日记；那天没有文件就提示，不新建 */
  async openDayNote(day, app) {
    const target = day || todayKey();
    const file = app.vault.getAbstractFileByPath(this.datePath(target));
    if (!file) {
      new Notice(`找不到 ${moment(target, 'YYYY-MM-DD').format('M月D日')} 的日记`);
      return;
    }
    try {
      const open = app.workspace.getLeavesOfType('markdown')
        .find((l) => l.view && l.view.file && l.view.file.path === file.path);
      if (open) { app.workspace.revealLeaf(open); return; }
      let leaf;
      try { leaf = app.workspace.getLeaf('tab'); } catch (e) { leaf = app.workspace.getLeaf(true); }
      await leaf.openFile(file);
    } catch (e) {
      console.error('[time-river] openDayNote failed', e);
      new Notice('打不开那天的日记');
    }
  }

  /* ----- 回顾：翻日子 ----- */

  historyDay() {
    const v = String(this.settings.historyDay || '');
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : todayKey();
  }

  async historyStep(delta) {
    const base = new Date(`${this.historyDay()}T00:00:00`);
    base.setDate(base.getDate() + (Number(delta) || 0));
    let day = moment(base).format('YYYY-MM-DD');
    const today = todayKey();
    if (day > today) day = today;
    this.settings.historyDay = day;
    await this.saveSettings();
    this.refreshPanels();
  }

  async historyToday() {
    this.settings.historyDay = todayKey();
    await this.saveSettings();
    this.refreshPanels();
  }

  /* ----- 报表：日 / 月 ----- */

  historyMonth() {
    const v = String(this.settings.historyMonth || '');
    return /^\d{4}-\d{2}$/.test(v) ? v : moment().format('YYYY-MM');
  }

  async historyMonthStep(delta) {
    const cur = this.historyMonth();
    const y = Number(cur.slice(0, 4));
    const mo = Number(cur.slice(5, 7));
    const d = new Date(y, mo - 1 + (Number(delta) || 0), 1);
    let key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    const nowKey = moment().format('YYYY-MM');
    if (key > nowKey) key = nowKey;
    this.settings.historyMonth = key;
    await this.saveSettings();
    this.refreshPanels();
  }

  async setReportMode(mode) {
    this.settings.reportMode = mode === 'month' ? 'month' : 'day';
    await this.saveSettings();
    this.refreshPanels();
  }

  async openReportDay(day) {
    this.settings.historyDay = day;
    this.settings.reportMode = 'day';
    await this.saveSettings();
    this.refreshPanels();
  }

  /** 这个月所有天的文件版本戳，用来判断月缓存/视图要不要重算 */
  monthStamp(monthKey) {
    const grid = monthGrid(monthKey);
    return grid.days.map((c) => this.dayStamp(c.day)).join(',');
  }

  /** 一个月的每日聚合；缓存按版本戳命中 */
  async readMonthStats(monthKey) {
    const stamp = this.monthStamp(monthKey);
    const cache = this._monthCache || (this._monthCache = new Map());
    const hit = cache.get(monthKey);
    if (hit && hit.stamp === stamp) return hit.data;

    const grid = monthGrid(monthKey);
    const data = [];
    for (const cell of grid.days) {
      const { entries } = await this.readDay(cell.day);
      const totals = dayTotals(entries);
      data.push({
        day: cell.day,
        num: cell.num,
        totals,
        totalMin: totals.reduce((a, x) => a + x.min, 0)
      });
    }
    cache.set(monthKey, { stamp, data });
    while (cache.size > 6) cache.delete(cache.keys().next().value);
    return data;
  }

  async openTodayNote(app) {
    try {
      const { file } = await this.ensureDailyFile(todayKey());
      if (!file) { new Notice('找不到今天的日记'); return; }
      const open = app.workspace.getLeavesOfType('markdown')
        .find((l) => l.view && l.view.file && l.view.file.path === file.path);
      if (open) { app.workspace.revealLeaf(open); return; }
      let leaf;
      try { leaf = app.workspace.getLeaf('tab'); } catch (e) { leaf = app.workspace.getLeaf(true); }
      await leaf.openFile(file);
    } catch (e) {
      console.error('[time-river] openTodayNote failed', e);
      new Notice('打不开今天的日记');
    }
  }
}

/* ---------------- 颜色 / 时间小工具 ---------------- */

function hexToRgb(hex) {
  let h = String(hex || '#94a3b8').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6) h = '94a3b8';
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 深色块用白字，浅色块用深字 */
function inkOn(hex) {
  return luminance(hex) > 0.45 ? 'rgba(20,22,26,.86)' : '#ffffff';
}

function darken(hex, amount) {
  const [r, g, b] = hexToRgb(hex).map((v) => Math.max(0, Math.round(v * (1 - amount))));
  return `rgb(${r},${g},${b})`;
}

/* ---------------- 上色 ----------------
 * 不认词、不绑定任何项目。颜色只由文字本身算出来：
 * 同一句话永远是同一个颜色，不同的话大概率不同色。
 * 这样不用维护词表，也不会把某个人的生活写死在代码里。
 */

const PALETTE = [
  '#3b82f6', '#6366f1', '#8b5cf6', '#14b8a6', '#f59e0b', '#ef4444',
  '#0ea5e9', '#64748b', '#f97316', '#22d3ee', '#7c3aed', '#94a3b8'
];

function colorForEntry(text) {
  const t = String(text || '').trim();
  if (!t) return '#94a3b8';
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`;
}

function fmtDurMin(min) {
  const m = Math.round(Math.max(0, min));
  if (m < 1) return '不到 1 分';
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} 分`;
  return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
}

/* ---------------- 番茄钟小工具 ---------------- */

/** 倒计时显示：分:秒（只在番茄这个尺度用，不用小时） */
function pomoClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

function pomoRemainMs(p, now) {
  if (!p) return 0;
  if (p.paused) return Math.max(0, p.remainMs || 0);
  return Math.max(0, p.end - now);
}

/** 第 n 个番茄之后要不要长休息（n 从 1 开始） */
function pomoIsLongBreak(n, every) {
  const e = Math.max(0, Number(every) || 0);
  return e > 0 && n > 0 && n % e === 0;
}

/** 分钟数：1–180 的整数，其他一律作废 */
function normPomoMin(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 180) return null;
  return n;
}

/** 常用时间的兜底：去重、限量、坏了就回默认 */
function normPomoPresets(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const n = normPomoMin(item);
    if (n !== null && out.indexOf(n) === -1) out.push(n);
    if (out.length >= 8) break;
  }
  return out.length ? out : [15, 25, 40, 60];
}

function dayStartMs() { return moment().startOf('day').valueOf(); }

/** 今天的彩色分段：条目 + 正在跑的那一段 */
function collectSegments(status) {
  const segs = [];
  for (const e of status.entries) {
    if (e.kind !== 'time') continue;
    segs.push({
      start: e.startMin,
      end: Math.min(e.endMin, 1440),
      min: entryMin(e),
      text: e.text,
      color: colorForEntry(e.text),
      entry: e
    });
  }
  if (status.run) {
    const base = dayStartMs();
    const start = (status.run.start - base) / 60000;
    const end = (status.now - base) / 60000;
    if (end > start) {
      segs.push({
        start: Math.max(0, start),
        end: Math.min(end, 1440),
        min: end - start,
        text: status.run.name,
        color: status.run.color || colorForEntry(status.run.name),
        running: true
      });
    }
  }
  return segs.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
}

/** 按颜色聚合，给环形图用 */
function statsOf(segs) {
  const map = new Map();
  for (const s of segs) {
    const key = s.text.trim();
    const cur = map.get(key) || { color: s.color, name: key, min: 0 };
    cur.min += (s.min != null ? s.min : s.end - s.start);
    map.set(key, cur);
  }
  const arr = [...map.values()].sort((a, b) => b.min - a.min);
  const total = arr.reduce((a, b) => a + b.min, 0) || 1;
  return arr.map((x) => ({ ...x, pct: x.min / total }));
}

/* ---------------- 渲染 ---------------- */

async function renderRiverUI(container, plugin, opts) {
  const o = opts || {};
  const compact = !!o.compact;
  const tab = compact ? 'timer' : (o.tab || plugin.settings.uiTab || 'timer');

  // 正在打字就别重建
  const active = document.activeElement;
  if (active && container.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;

  const status = o.status || await plugin.buildStatus();
  const prevScroll = container.scrollTop || 0;
  container.empty();
  container.addClass('river-view');
  if (compact) container.addClass('is-compact');

  /* 写入失败红条 */
  if (plugin.lastWriteError) {
    const err = container.createDiv({ cls: 'river-err' });
    err.createSpan({ text: `写不进日记：${plugin.lastWriteError}` });
    const close = err.createEl('button', { text: '✕' });
    close.onclick = () => { plugin.lastWriteError = null; plugin.refreshPanels(); };
  }

  /* 分段控件 */
  if (!compact) {
    const seg = container.createDiv({ cls: 'river-seg' });
    const go = async (target) => {
      plugin.settings.uiTab = target;
      await plugin.saveSettings();
      if (o.refresh) o.refresh();
    };
    [['timer', '计时'], ['pomo', '专注'], ['reports', '报表']].forEach(([key, label]) => {
      const b = seg.createEl('button', { text: label, cls: tab === key ? 'is-on' : '' });
      b.onclick = () => go(key);
    });
  }

  const segs = collectSegments(status);
  const totalMin = segs.reduce((a, s) => a + (s.min != null ? s.min : s.end - s.start), 0);
  // 已结束部分的分钟数：每秒 tick 拿着它加运行中那段，不用重建整页
  const runMin = status.run ? (status.now - status.run.start) / 60000 : 0;
  container._riverBaseMin = Math.max(0, totalMin - runMin);

  if (tab === 'reports' && !compact) {
    await renderReportPane(container, plugin);
    return;
  }

  if (tab === 'pomo' && !compact) {
    renderPomoPane(container, plugin, status);
    return;
  }

  /* 日期行 */
  if (!compact) {
    const bar = container.createDiv({ cls: 'river-datebar' });
    const d = moment();
    const left = bar.createDiv({ cls: 'river-date' });
    left.createSpan({ text: d.format('M月D日') });
    left.createSpan({ cls: 'river-wd', text: d.format('dddd') });
    const right = bar.createDiv({ cls: 'river-total' });
    right.createSpan({ text: '今日 ' });
    right.createEl('b', { cls: 'river-total-live', text: fmtDurMin(totalMin) });
    container.createDiv({ cls: 'river-quote', text: '时间带走了我的洪水，但我亦为河流' });
  }

  /* 当前活动大卡 */
  const run = status.run;
  const paused = status.paused;
  const cur = container.createDiv({ cls: 'river-cur' + (run || paused ? '' : ' is-idle') });
  if (run) {
    const color = run.color || '#64748b';
    cur.style.background = `linear-gradient(135deg, ${color}, ${darken(color, 0.34)})`;
    const top = cur.createDiv({ cls: 'river-cur-top' });
    top.createSpan({ cls: 'river-cur-ic', text: run.emoji || '⏳' });
    top.createSpan({ text: run.name });
    cur.createDiv({ cls: 'river-timer', text: fmtClock(status.now - run.start) });
    const bot = cur.createDiv({ cls: 'river-cur-bot' });
    bot.createSpan({ text: `${fmtHM(run.start)} 开始` });
    const btns = bot.createDiv({ cls: 'river-cur-btns' });
    const pauseBtn = btns.createEl('button', { cls: 'river-stop is-ghost', text: '暂停' });
    pauseBtn.onclick = async (e) => { e.stopPropagation(); await plugin.pauseCurrent(); };
    const stop = btns.createEl('button', { cls: 'river-stop', text: '结束' });
    stop.onclick = async (e) => { e.stopPropagation(); await plugin.stopCurrent(); };
    if (status.now - run.start > STALE_MS) {
      cur.createDiv({ cls: 'river-cur-warn', text: '跑了半天，是不是忘了点下一件事' });
    }
  } else if (paused) {
    const color = paused.color || '#64748b';
    cur.style.background = `linear-gradient(135deg, ${color}, ${darken(color, 0.34)})`;
    const top = cur.createDiv({ cls: 'river-cur-top' });
    top.createSpan({ cls: 'river-cur-ic', text: '⏸' });
    top.createSpan({ text: `${paused.name} · 已暂停` });
    cur.createDiv({ cls: 'river-timer', text: '还要继续吗' });
    const bot = cur.createDiv({ cls: 'river-cur-bot' });
    bot.createSpan({ text: '暂停前那段已经记上了' });
    const btns = bot.createDiv({ cls: 'river-cur-btns' });
    const resume = btns.createEl('button', { cls: 'river-stop', text: '继续' });
    resume.onclick = async (e) => { e.stopPropagation(); await plugin.resumePaused(); };
    const drop = btns.createEl('button', { cls: 'river-stop is-ghost', text: '算了' });
    drop.onclick = async (e) => { e.stopPropagation(); await plugin.stopCurrent(); };
  } else {
    const lastSeg = segs.length ? segs[segs.length - 1] : null;
    const top = cur.createDiv({ cls: 'river-cur-top' });
    top.createSpan({ cls: 'river-cur-ic', text: '☁️' });
    top.createSpan({ text: '空闲中' });
    cur.createDiv({ cls: 'river-timer', text: '打字开始' });
    if (lastSeg) {
      const bot = cur.createDiv({ cls: 'river-cur-bot' });
      const gapMin = Math.max(0, (status.now - dayStartMs()) / 60000 - lastSeg.end);
      bot.createSpan({ text: `上一段 ${hmFromMin(lastSeg.end)} 结束 · 已过 ${fmtDurMin(gapMin)}` });
    }
  }

  if (prevScroll) container.scrollTop = prevScroll;

  /* 番茄在跑的话，计时页也提一句 */
  if (!compact) pomoMiniRow(container, plugin, status.now);

  /* 输入框：直接打字，回车就开始 / 切换 */
  const entryRow = container.createDiv({ cls: 'river-entry' });
  const input = entryRow.createEl('input', {
    type: 'text',
    cls: 'river-input',
    attr: { placeholder: run ? `在做「${run.name}」，打字就切换` : '在干嘛？打完回车就开始' }
  });
  const go = entryRow.createEl('button', { cls: 'river-go', text: run ? '切换' : '开始' });
  let backdateInput = null;
  const submit = async () => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    if (!run && plugin.backdateOn) {
      // 直接从时间框读，不依赖 change 事件什么时候来
      const at = (backdateInput && timeStrToMs(backdateInput.value, todayKey())) || plugin.backdateAt;
      if (!at) { new Notice('先选一个开始时间'); return; }
      input.value = '';
      plugin.backdateOn = false;
      plugin.backdateAt = null;
      await plugin.startBackdatedAt(v, at);
      return;
    }
    input.value = '';
    await plugin.startWith(v);
  };
  go.onclick = submit;
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
  });

  /* 忘了点开始：一个状态按钮，切到「从更早开始」再选时间 */
  if (!compact && !run) {
    const back = container.createDiv({ cls: 'river-backdate' });
    const on = !!plugin.backdateOn;
    const toggle = back.createEl('button', {
      cls: 'river-backdate-toggle' + (on ? ' is-on' : ''),
      text: '⏮ 从更早开始'
    });
    const timeWrap = back.createDiv({ cls: 'river-backdate-time' + (on ? '' : ' is-off') });
    timeWrap.createSpan({ cls: 'river-backdate-label', text: '开始于' });
    const timeInput = timeWrap.createEl('input', {
      type: 'time', cls: 'river-time-input river-backdate-input'
    });
    if (on && plugin.backdateAt) timeInput.value = msToTimeStr(plugin.backdateAt);
    backdateInput = timeInput;
    const syncTime = () => { plugin.backdateAt = timeStrToMs(timeInput.value, todayKey()); };
    timeInput.addEventListener('input', syncTime);
    timeInput.addEventListener('change', syncTime);
    toggle.onclick = () => {
      plugin.backdateOn = !plugin.backdateOn;
      if (!plugin.backdateOn) plugin.backdateAt = null;
      if (plugin.backdateOn) toggle.addClass('is-on');
      else toggle.removeClass('is-on');
      if (plugin.backdateOn) timeWrap.removeClass('is-off');
      else timeWrap.addClass('is-off');
    };
  }

  if (compact) {
    pomoMiniRow(container, plugin, status.now);
    const foot = container.createDiv({ cls: 'river-mini-foot' });
    foot.createSpan({
      text: segs.length ? `今天 ${segs.length} 条 · ${fmtDurMin(totalMin)}` : '今天还没记'
    });
    const more = foot.createEl('button', { text: '展开' });
    more.onclick = () => plugin.openPanel();
    return;
  }

  /* 空档 */
  if (status.gap) {
    const gap = container.createDiv({ cls: 'river-gap' });
    gap.createDiv({
      cls: 'river-gap-text',
      text: ''
    }).innerHTML = `<b>${hmFromMin(Math.floor((status.gap.start - dayStartMs()) / 60000))}–${hmFromMin(Math.floor((status.gap.end - dayStartMs()) / 60000))}</b> 空了 ${fmtDurMin(status.gap.minutes)}`;
    const btn = gap.createEl('button', { cls: 'river-gap-btn', text: '补上' });
    btn.onclick = () => new EntryModal(plugin.app, plugin, { startMs: status.gap.start, endMs: status.gap.end }).open();
  }

  /* 今天：点一下改，能删 */
  container.createDiv({ cls: 'river-sec-title', text: '今天' });
  const list = container.createDiv({ cls: 'river-log-list' });
  if (!status.entries.length && !run) {
    list.createDiv({ cls: 'river-empty', text: '今天的河流还空着' });
  } else {
    if (run) {
      const row = list.createDiv({ cls: 'river-log is-running' });
      const bar = row.createDiv({ cls: 'river-log-bar' });
      bar.style.background = run.color || '#64748b';
      const main = row.createDiv({ cls: 'river-log-main' });
      main.createDiv({ cls: 'river-log-name', text: `${run.emoji || ''} ${run.name}`.trim() });
      main.createDiv({ cls: 'river-log-time', text: `${fmtHM(run.start)} 起 · 计时中` });
      row.createDiv({ cls: 'river-log-dur', text: fmtDurMin((status.now - run.start) / 60000) });
    }
    status.entries.slice().reverse().forEach((e) => {
      if (e.kind !== 'time') {
        // 手写的、没有时间的行：只显示，不动它
        const prow = list.createDiv({ cls: 'river-log is-plain' });
        const pbar = prow.createDiv({ cls: 'river-log-bar' });
        pbar.style.background = 'var(--background-modifier-border)';
        const pmain = prow.createDiv({ cls: 'river-log-main' });
        pmain.createDiv({ cls: 'river-log-name', text: e.text });
        return;
      }
      const row = list.createDiv({ cls: 'river-log' });
      const bar = row.createDiv({ cls: 'river-log-bar' });
      bar.style.background = colorForEntry(e.text);
      const main = row.createDiv({ cls: 'river-log-main' });
      main.createDiv({ cls: 'river-log-name', text: e.text });
      main.createDiv({ cls: 'river-log-time', text: `${hmFromMin(e.startMin)}–${hmFromMin(e.endMin % 1440)}` });
      row.createDiv({ cls: 'river-log-dur', text: fmtDurMin(entryMin(e)) });
      row.onclick = () => new EntryModal(plugin.app, plugin, { entry: e }).open();
    });
  }

  /* 底部 */
  const foot = container.createDiv({ cls: 'river-foot' });
  const bAdd = foot.createEl('button', { cls: 'is-primary', text: '＋ 补一段' });
  bAdd.onclick = () => plugin.openAddModal('');
  if (plugin.undoStack && plugin.undoStack.length) {
    const bUndo = foot.createEl('button', { text: `撤销（还剩 ${plugin.undoStack.length} 步）` });
    bUndo.onclick = () => plugin.undo();
  }
  const bNote = foot.createEl('button', { text: '打开日记' });
  bNote.onclick = () => plugin.openTodayNote(plugin.app);

}

/* ---------------- 图表零件（报表 / 回顾共用） ---------------- */

function renderTimeline(container, segs) {
  const W = 340, H = 34, TOP = 4, HH = H - 8;
  let rects = '';
  let cursor = 0;
  const gaps = [];
  for (const s of segs) {
    if (s.start > cursor) gaps.push([cursor, s.start]);
    const x = (s.start / 1440) * W;
    const w = Math.max(1.5, ((s.end - s.start) / 1440) * W);
    rects += `<rect x="${x.toFixed(2)}" y="${TOP}" width="${w.toFixed(2)}" height="${HH}" rx="3" fill="${escapeXml(s.color)}">`
      + `<title>${escapeXml(s.text)} ${hmFromMin(Math.floor(s.start))}–${hmFromMin(Math.floor(s.end))}`
      + `${s.min != null && Math.abs(s.min - (s.end - s.start)) >= 0.5 ? ` · ${fmtDurMin(s.min)}` : ''}</title></rect>`;
    cursor = Math.max(cursor, s.end);
  }
  if (cursor < 1440) gaps.push([cursor, 1440]);
  let hatch = '';
  for (const [a, b] of gaps) {
    const x = (a / 1440) * W;
    const w = Math.max(1, ((b - a) / 1440) * W);
    hatch += `<rect x="${x.toFixed(2)}" y="${TOP}" width="${w.toFixed(2)}" height="${HH}" rx="3" fill="url(#river-hatch)"/>`;
  }
  const svg = `<svg class="river-timeline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`
    + `<defs><pattern id="river-hatch" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">`
    + `<rect width="6" height="6" fill="rgba(239,68,68,.06)"/><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(239,68,68,.35)" stroke-width="1.6"/></pattern></defs>`
    + `<rect x="0" y="${TOP}" width="${W}" height="${HH}" rx="5" fill="rgba(148,163,184,.12)"/>`
    + hatch + rects + '</svg>';

  const wrap = container.createDiv({ cls: 'river-timeline-wrap' });
  wrap.innerHTML = svg;
  const axis = container.createDiv({ cls: 'river-axis' });
  ['0', '6', '12', '18', '24'].forEach((t) => axis.createSpan({ text: t }));
  wrap.appendChild(axis);
}

function renderDonut(container, segs, totalMin) {
  const stats = statsOf(segs);
  const cx = 56, cy = 56, r = 42, sw = 15;
  const C = 2 * Math.PI * r;
  let off = 0;
  let parts = '';
  for (const s of stats) {
    const len = s.pct * C;
    parts += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${escapeXml(s.color)}" stroke-width="${sw}" `
      + `stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" `
      + `transform="rotate(-90 ${cx} ${cy})"><title>${escapeXml(s.name)}</title></circle>`;
    off += len;
  }
  const donutWrap = container.createDiv({ cls: 'river-donut-wrap' });
  const donut = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  donut.setAttribute('class', 'river-donut');
  donut.setAttribute('width', '112');
  donut.setAttribute('height', '112');
  donut.setAttribute('viewBox', '0 0 112 112');
  donut.innerHTML = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(148,163,184,.16)" stroke-width="${sw}"/>`
    + parts
    + `<text x="${cx}" y="${cy - 1}" text-anchor="middle" class="river-donut-num">${(totalMin / 60).toFixed(1)}h</text>`
    + `<text x="${cx}" y="${cy + 13}" text-anchor="middle" class="river-donut-cap">已记录</text>`;
  donutWrap.appendChild(donut);

  const legend = donutWrap.createDiv({ cls: 'river-legend' });
  stats.slice(0, 8).forEach((s) => {
    const row = legend.createDiv({ cls: 'river-leg' });
    const dot = row.createEl('i');
    dot.style.background = s.color;
    row.createSpan({ cls: 'river-leg-nm', text: s.name });
    row.createSpan({ cls: 'river-leg-vl', text: fmtDurMin(s.min) });
  });
}

/* 报表：今天和往日是同一页，用 ‹ › 翻 */
async function renderReportPane(container, plugin) {
  /* 日 / 月 切换 */
  const mode = plugin.settings.reportMode === 'month' ? 'month' : 'day';
  const toggle = container.createDiv({ cls: 'river-viewtoggle' });
  [['day', '日'], ['month', '月']].forEach(([key, label]) => {
    const b = toggle.createEl('button', { text: label, cls: key === mode ? 'is-on' : '' });
    b.onclick = () => plugin.setReportMode(key);
  });
  if (mode === 'month') {
    await renderMonthPane(container, plugin);
    return;
  }

  const today = todayKey();
  const day = plugin.historyDay();
  const isToday = day === today;
  const d = moment(day, 'YYYY-MM-DD');

  const { entries } = await plugin.readDay(day);
  const status = { entries, run: isToday ? plugin.settings.running : null, now: Date.now() };
  const segs = collectSegments(status);
  const totalMin = segs.reduce((a, x) => a + (x.min != null ? x.min : x.end - x.start), 0);
  const runMin = status.run ? (status.now - status.run.start) / 60000 : 0;
  container._riverBaseMin = Math.max(0, totalMin - runMin);

  /* 日期 + 翻页 */
  const bar = container.createDiv({ cls: 'river-hist-bar' });
  const prev = bar.createEl('button', { cls: 'river-hist-arrow', text: '‹' });
  prev.onclick = () => plugin.historyStep(-1);
  const mid = bar.createDiv({ cls: 'river-hist-day' });
  mid.createSpan({ text: isToday ? '今天' : d.format('M月D日') });
  mid.createSpan({ cls: 'river-wd', text: d.format('dddd') });
  const next = bar.createEl('button', { cls: 'river-hist-arrow', text: '›' });
  if (isToday) next.addClass('is-off');
  else next.onclick = () => plugin.historyStep(1);

  const sub = container.createDiv({ cls: 'river-hist-sub' });
  sub.createSpan({ text: totalMin > 0 ? `共 ${fmtDurMin(totalMin)} · ${segs.length} 段` : '这天的河流是空的' });
  if (isToday) sub.querySelector('span').addClass('river-total-live');
  if (!isToday) {
    const back = sub.createEl('button', { cls: 'river-hist-today', text: '回到今天' });
    back.onclick = () => plugin.historyToday();
  }

  const pomoDay = (plugin.settings.pomoDays || {})[day];
  if (pomoDay && pomoDay.n) {
    const pstat = container.createDiv({ cls: 'river-pomo-stat' });
    pstat.createSpan({ text: `🍅 ${isToday ? '今天' : '那天'} ${pomoDay.n} 个番茄 · 专注 ${fmtDurMin((pomoDay.ms || 0) / 60000)}` });
  }

  if (!segs.length) {
    container.createDiv({ cls: 'river-empty', text: '这天的河流是空的' });
    return;
  }

  container.createDiv({ cls: 'river-sec-title', text: '一条河' });
  renderTimeline(container, segs);

  container.createDiv({ cls: 'river-sec-title', text: '都花在哪' });
  renderDonut(container, segs, totalMin);

  /* 这段是「回顾」带来的那部分：那天的每一段都能点 */
  container.createDiv({ cls: 'river-sec-title', text: '这段做了什么' });
  const list = container.createDiv({ cls: 'river-log-list' });
  entries.slice().reverse().forEach((e) => {
    if (e.kind !== 'time') {
      const prow = list.createDiv({ cls: 'river-log is-plain' });
      const pbar = prow.createDiv({ cls: 'river-log-bar' });
      pbar.style.background = 'var(--background-modifier-border)';
      const pmain = prow.createDiv({ cls: 'river-log-main' });
      pmain.createDiv({ cls: 'river-log-name', text: e.text });
      return;
    }
    const row = list.createDiv({ cls: 'river-log' });
    const cbar = row.createDiv({ cls: 'river-log-bar' });
    cbar.style.background = colorForEntry(e.text);
    const main = row.createDiv({ cls: 'river-log-main' });
    main.createDiv({ cls: 'river-log-name', text: e.text });
    main.createDiv({ cls: 'river-log-time', text: `${hmFromMin(e.startMin)}–${hmFromMin(e.endMin % 1440)}` });
    row.createDiv({ cls: 'river-log-dur', text: fmtDurMin(entryMin(e)) });
    row.onclick = () => (isToday
      ? new EntryModal(plugin.app, plugin, { entry: e }).open()
      : plugin.openDayNote(day, plugin.app));
  });
}

/* 月视图：一个月一条河 */
async function renderMonthPane(container, plugin) {
  const monthKey = plugin.historyMonth();
  const monthLabel = moment(`${monthKey}-01`, 'YYYY-MM-DD').format('YYYY年M月');
  const nowMonth = moment().format('YYYY-MM');
  const today = todayKey();
  const data = await plugin.readMonthStats(monthKey);
  const totalMin = data.reduce((a, x) => a + x.totalMin, 0);
  const maxMin = data.reduce((a, x) => Math.max(a, x.totalMin), 0) || 1;
  const activeDays = data.filter((x) => x.totalMin > 0).length;

  /* 月份条 */
  const bar = container.createDiv({ cls: 'river-hist-bar' });
  const prev = bar.createEl('button', { cls: 'river-hist-arrow', text: '‹' });
  prev.onclick = () => plugin.historyMonthStep(-1);
  const mid = bar.createDiv({ cls: 'river-hist-day' });
  mid.createSpan({ text: monthLabel });
  const next = bar.createEl('button', { cls: 'river-hist-arrow', text: '›' });
  if (monthKey >= nowMonth) next.addClass('is-off');
  else next.onclick = () => plugin.historyMonthStep(1);

  const sub = container.createDiv({ cls: 'river-hist-sub' });
  sub.createSpan({
    text: totalMin > 0 ? `共 ${fmtDurMin(totalMin)} · 记了 ${activeDays} 天` : '这个月还没有记录'
  });

  /* 星期表头 + 网格 */
  const grid = monthGrid(monthKey);
  const byDay = new Map(data.map((x) => [x.day, x]));
  const head = container.createDiv({ cls: 'river-month-head' });
  ['一', '二', '三', '四', '五', '六', '日'].forEach((t) => head.createSpan({ text: t }));

  const body = container.createDiv({ cls: 'river-month-grid' });
  for (const row of grid.weeks) {
    for (const cell of row) {
      if (!cell) {
        body.createDiv({ cls: 'river-mcell is-empty' });
        continue;
      }
      const info = byDay.get(cell.day) || { totals: [], totalMin: 0 };
      const btn = body.createEl('button', { cls: 'river-mcell' });
      btn.createDiv({ cls: 'river-mnum' + (cell.day === today ? ' is-today' : ''), text: String(cell.num) });
      const barEl = btn.createDiv({ cls: 'river-mbar' });
      if (info.totalMin > 0) {
        const h = Math.max(3, Math.round((info.totalMin / maxMin) * 46));
        const stack = barEl.createDiv({ cls: 'river-mstack' });
        stack.style.height = `${h}px`;
        for (const t of info.totals) {
          const seg = stack.createDiv({ cls: 'river-mseg' });
          seg.style.height = `${Math.max(2, Math.round((t.min / info.totalMin) * 100))}%`;
          seg.style.background = t.color;
          seg.setAttr('title', `${t.name} · ${fmtDurMin(t.min)}`);
        }
      }
      btn.onclick = () => plugin.openReportDay(cell.day);
    }
  }

  /* 这个月都花在哪 */
  const legendMap = new Map();
  for (const d of data) {
    for (const t of d.totals) {
      const cur = legendMap.get(t.name) || { name: t.name, color: t.color, min: 0 };
      cur.min += t.min;
      legendMap.set(t.name, cur);
    }
  }
  const legendArr = [...legendMap.values()].sort((a, b) => b.min - a.min).slice(0, 6);
  if (legendArr.length) {
    container.createDiv({ cls: 'river-sec-title', text: '这个月都花在哪' });
    const legend = container.createDiv({ cls: 'river-month-legend' });
    legendArr.forEach((t) => {
      const chip = legend.createDiv({ cls: 'river-mlegend' });
      const dot = chip.createEl('i');
      dot.style.background = t.color;
      chip.createSpan({ cls: 'river-mlegend-nm', text: t.name });
      chip.createSpan({ cls: 'river-mlegend-vl', text: fmtDurMin(t.min) });
    });
  }
}

/* 番茄在跑时的一条窄提示，计时页和内嵌块共用 */
function pomoMiniRow(container, plugin, now) {
  const pm = plugin.settings.pomo;
  if (!pm) return null;
  const mini = container.createDiv({ cls: 'river-pomo-mini' });
  mini.createSpan({ cls: 'river-pomo-ic', text: pm.phase === 'break' ? '☕️' : '🍅' });
  mini.createSpan({ cls: 'river-pomo-mini-clock', text: pomoClock(pomoRemainMs(pm, now)) });
  mini.createSpan({ cls: 'river-pomo-task', text: pm.paused ? `${pm.task} · 已暂停` : pm.task });
  mini.onclick = () => plugin.openPomodoro();
  return mini;
}

/** 今天收掉的番茄，排成和「计时」页一样的行 */
function renderPomoLog(container, plugin) {
  const rows = plugin.pomoLogToday();
  if (!rows.length && !plugin.settings.pomo) return;
  container.createDiv({ cls: 'river-sec-title', text: '今天的番茄' });
  const list = container.createDiv({ cls: 'river-log-list' });
  if (!rows.length) {
    list.createDiv({ cls: 'river-empty', text: '这一颗收完，这里就有记录了' });
    return;
  }
  rows.slice().reverse().forEach((r) => {
    const row = list.createDiv({ cls: 'river-log is-pomo' });
    const bar = row.createDiv({ cls: 'river-log-bar' });
    bar.style.background = '#ef4444';
    const main = row.createDiv({ cls: 'river-log-main' });
    main.createDiv({ cls: 'river-log-name', text: `🍅 ${r.task || '专注'}` });
    main.createDiv({ cls: 'river-log-time', text: `${fmtHM(r.start)}–${fmtHM(r.end)}` });
    row.createDiv({ cls: 'river-log-dur', text: `${r.min} 分` });
  });
}

/** 短按 = 选中，长按 = 编辑；同一个按钮两种手势 */
function bindTapAndHold(el, onTap, onHold) {
  let timer = null;
  let held = false;
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
  el.addEventListener('pointerdown', () => {
    held = false;
    stop();
    timer = setTimeout(() => { timer = null; held = true; onHold(); }, 550);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((name) => el.addEventListener(name, stop));
  el.onclick = (ev) => {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (held) { held = false; return; }
    stop();
    onTap();
  };
}

/* ---------------- 番茄钟面板 ---------------- */

function renderPomoPane(container, plugin) {
  const s = plugin.settings;
  const p = s.pomo || null;
  const now = Date.now();
  const breakMin = Math.max(1, Number(s.pomoBreak) || 5);
  const longMin = Math.max(1, Number(s.pomoLong) || 15);
  const every = Math.max(1, Number(s.pomoEvery) || 4);
  const presets = normPomoPresets(s.pomoPresets);
  let pickMin = plugin.pomoPickedMin();
  const today = plugin.pomoToday();

  const bar = container.createDiv({ cls: 'river-datebar' });
  const left = bar.createDiv({ cls: 'river-date' });
  left.createSpan({ text: moment().format('M月D日') });
  left.createSpan({ cls: 'river-wd', text: moment().format('dddd') });
  const right = bar.createDiv({ cls: 'river-total' });
  right.createSpan({ text: '今天 ' });
  right.createSpan({ cls: 'river-pomo-ic', text: '🍅' });
  right.createEl('b', { text: String(today.n) });
  right.createSpan({ text: ' 个' });

  const isBreak = !!p && p.phase === 'break';
  const name = p ? p.task : '';
  const color = isBreak ? '#14b8a6' : colorForEntry(name || '专注');

  const card = container.createDiv({ cls: 'river-pomo' + (isBreak ? ' is-break' : '') });
  card.style.background = `linear-gradient(150deg, ${color}, ${darken(color, 0.4)})`;

  const top = card.createDiv({ cls: 'river-pomo-top' });
  top.createSpan({ cls: 'river-pomo-ic', text: isBreak ? '☕️' : '🍅' });
  top.createSpan({ cls: 'river-pomo-mode', text: p ? (isBreak ? '休息' : '专注') : '番茄钟' });
  if (p) top.createSpan({ cls: 'river-pomo-task', text: p.task });

  const focusMs = pickMin * 60000;
  const remain = p ? pomoRemainMs(p, now) : focusMs;
  const totalMs = p ? (p.totalMs || focusMs) : focusMs;
  const frac = totalMs > 0 ? Math.max(0, Math.min(1, remain / totalMs)) : 0;

  const ringWrap = card.createDiv({ cls: 'river-pomo-ring' });
  const R = 70;
  const C = 2 * Math.PI * R;
  ringWrap.innerHTML = '<svg viewBox="0 0 160 160" class="river-pomo-svg">'
    + `<circle cx="80" cy="80" r="${R}" class="river-pomo-track"/>`
    + `<circle cx="80" cy="80" r="${R}" class="river-pomo-arc" `
    + `stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - frac)).toFixed(2)}" `
    + 'transform="rotate(-90 80 80)"/></svg>';
  ringWrap.createDiv({ cls: 'river-pomo-clock', text: pomoClock(remain) });
  ringWrap.createDiv({
    cls: 'river-pomo-cap',
    text: !p ? `专注 ${pickMin} 分钟` : (p.paused ? '已暂停' : (isBreak ? '休息一下' : `专注 ${Math.round((p.totalMs || focusMs) / 60000)} 分钟`))
  });

  if (p) {
    const btns = card.createDiv({ cls: 'river-pomo-btns' });
    const mk = (text, cls, fn) => {
      const b = btns.createEl('button', { cls: `river-stop ${cls || ''}`, text });
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      return b;
    };
    if (p.paused) mk('继续', '', () => plugin.pomoResume());
    else mk('暂停', '', () => plugin.pomoPause());
    mk(isBreak ? '不歇了' : '跳过', 'is-ghost', () => plugin.pomoSkip());
    mk('放弃', 'is-ghost', () => plugin.pomoStop());
  } else {
    // 占住按钮那一行的高度：开始前后卡片一样大，不跳
    card.createDiv({ cls: 'river-pomo-btns is-placeholder' });
  }

  /* 空闲时：常用时间 + 打字开始 */
  if (!p) {
    container.createDiv({ cls: 'river-sec-title', text: '从常用番茄时间开始' });

    const grid = container.createDiv({ cls: 'river-pomo-presets' });
    const note = container.createDiv({ cls: 'river-pomo-note', text: '长按各常用时间可更改' });
    const entryRow = container.createDiv({ cls: 'river-entry' });
    const input = entryRow.createEl('input', {
      type: 'text', cls: 'river-input',
      attr: { placeholder: `这 ${pickMin} 分钟做什么？` }
    });

    const paintPick = (min) => {
      pickMin = min;
      grid.querySelectorAll('.river-pomo-chip').forEach((c) => {
        if (!c.dataset || !c.dataset.min) return;
        if (c.dataset.min === String(min)) c.addClass('is-on');
        else c.removeClass('is-on');
      });
      const clockEl = container.querySelector('.river-pomo-clock');
      if (clockEl) clockEl.setText(pomoClock(min * 60000));
      const capEl = container.querySelector('.river-pomo-cap');
      if (capEl) capEl.setText(`专注 ${min} 分钟`);
      const hintEl = container.querySelector('.river-pomo-hint');
      if (hintEl) hintEl.setText(`${min} 分专注 · ${breakMin} 分短休 · ${longMin} 分长休 · 每 ${every} 个长休`);
      input.setAttribute('placeholder', `这 ${min} 分钟做什么？`);
    };

    presets.forEach((min, i) => {
      const chip = grid.createEl('button', {
        cls: 'river-pomo-chip' + (min === pickMin ? ' is-on' : ''),
        text: pomoClock(min * 60000)
      });
      chip.dataset.min = String(min);
      bindTapAndHold(
        chip,
        async () => { paintPick(min); await plugin.setPomoPick(min); },
        () => new PomoPresetModal(plugin.app, plugin, { index: i, minutes: min }).open()
      );
    });

    const plus = grid.createEl('button', { cls: 'river-pomo-chip is-add', text: '＋' });
    plus.onclick = () => new PomoPresetModal(plugin.app, plugin, { minutes: 30 }).open();

    const startBtn = container.createEl('button', { cls: 'river-pomo-start', text: '开始' });
    const submit = async () => {
      startBtn.disabled = true;
      try { await plugin.pomoStart(input.value.trim(), pickMin); }
      finally { startBtn.disabled = false; }
    };
    startBtn.onclick = submit;
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    void note;
  }

  renderPomoLog(container, plugin);

  const hint = container.createDiv({ cls: 'river-pomo-hint' });
  hint.setText(`${pickMin} 分专注 · ${breakMin} 分短休 · ${longMin} 分长休 · 每 ${every} 个长休`);
  hint.onclick = () => {
    try {
      plugin.app.setting.open();
      plugin.app.setting.openTabById('time-river');
    } catch (e) { /* 老版本没有这个入口就算了 */ }
  };
}

/* ---------------- 面板视图 ---------------- */

class RiverPanelView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this._seq = 0;
    this._lastKey = '';
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Time River'; }
  getIcon() { return 'activity'; }

  async onOpen() {
    this.plugin._openViews = (this.plugin._openViews || 0) + 1;
    if (this.plugin._startUiTicker) this.plugin._startUiTicker();
    await this.refresh();
  }

  async onClose() {
    this.plugin._openViews = Math.max(0, (this.plugin._openViews || 1) - 1);
    if (!this.plugin._openViews && this.plugin._stopUiTicker) this.plugin._stopUiTicker();
  }

  /** 只改计时器文字，不重绘整块，避免闪烁 */
  tick() {
    const now = Date.now();
    const run = this.plugin.settings.running;
    const el = this.contentEl.querySelector('.river-timer');
    if (el && run) el.setText(fmtClock(now - run.start));

    const totalEl = this.contentEl.querySelector('.river-total-live');
    if (totalEl && typeof this.contentEl._riverBaseMin === 'number') {
      const extra = run ? (now - run.start) / 60000 : 0;
      totalEl.setText(fmtDurMin(this.contentEl._riverBaseMin + extra));
    }
    if (run) {
      const dur = this.contentEl.querySelector('.river-log.is-running .river-log-dur');
      if (dur) dur.setText(fmtDurMin((now - run.start) / 60000));
    }

    const p = this.plugin.settings.pomo;
    if (p && !p.paused) {
      const t = pomoClock(pomoRemainMs(p, now));
      this.contentEl.querySelectorAll('.river-pomo-clock, .river-pomo-mini-clock').forEach((n) => n.setText(t));
    }
  }

  async refresh() {
    // 正在输入就什么都别动，下次刷新再重建（否则指纹会被提前记下，界面永远不更新）
    const active = document.activeElement;
    if (active && this.contentEl.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) {
      this._lastKey = '';
      return;
    }
    const seq = ++this._seq;
    const tab = this.plugin.settings.uiTab || 'timer';
    const mode = tab === 'reports'
      ? (this.plugin.settings.reportMode === 'month' ? 'month' : 'day')
      : '';
    const day = tab === 'reports'
      ? (mode === 'month' ? this.plugin.historyMonth() : this.plugin.historyDay())
      : todayKey();
    const status = await this.plugin.buildStatus();
    const pomo = this.plugin.settings.pomo;
    const stamp = mode === 'month'
      ? this.plugin.monthStamp(this.plugin.historyMonth())
      : (this.plugin.dayStamp ? this.plugin.dayStamp(day) : '');
    const extra = {
      tab,
      mode,
      day,
      stamp,
      pomo: pomo ? `${pomo.phase}:${pomo.start}:${pomo.paused ? 1 : 0}` : '-',
      err: this.plugin.lastWriteError ? 1 : 0,
      undo: (this.plugin.undoStack || []).length
    };

    const key = statusKey(status, extra);
    if (key === this._lastKey && this.contentEl.firstChild) {
      this.tick(); // 数据没变，只把秒数推一下
      return;
    }
    this._lastKey = key;

    await renderRiverUI(this.contentEl, this.plugin, {
      tab,
      status,
      refresh: () => this.refresh()
    });
    if (seq !== this._seq) return;
  }
}

/* ---------------- 日记内嵌块 ---------------- */

class RiverBlock extends MarkdownRenderChild {
  constructor(el, plugin, source) {
    super(el);
    this.plugin = plugin;
    this.source = source || '';
  }

  async onload() {
    this.containerEl.addClass('river-block');
    this.registerInterval(window.setInterval(() => this.tick(), 1000));
    await this.renderAgain();
  }

  tick() {
    const now = Date.now();
    const run = this.plugin.settings.running;
    const el = this.containerEl.querySelector('.river-timer');
    if (el && run) el.setText(fmtClock(now - run.start));
    const p = this.plugin.settings.pomo;
    if (p && !p.paused) {
      const t = pomoClock(pomoRemainMs(p, now));
      this.containerEl.querySelectorAll('.river-pomo-clock, .river-pomo-mini-clock').forEach((n) => n.setText(t));
    }
  }

  async renderAgain() {
    await renderRiverUI(this.containerEl, this.plugin, { compact: true });
  }
}

/* ---------------- 弹窗：补一段 ---------------- */

class EntryModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
    this.entry = this.opts.entry || null;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('river-entry-modal');
    const editing = !!this.entry;
    contentEl.createEl('h3', { text: editing ? '改这一段' : '补一段' });

    const base = dayStartMs();
    const toInput = (min) => `${pad2(Math.floor((min % 1440) / 60))}:${pad2(min % 60)}`;

    const times = contentEl.createDiv({ cls: 'river-times' });
    const startInput = times.createEl('input', { type: 'time', cls: 'river-time-input' });
    const endInput = times.createEl('input', { type: 'time', cls: 'river-time-input' });
    times.createSpan({ cls: 'river-times-sep', text: '→' });

    if (editing) {
      startInput.value = toInput(this.entry.startMin);
      endInput.value = toInput(this.entry.endMin);
    } else {
      startInput.value = msToTimeStr(this.opts.startMs || Date.now() - 1800000);
      endInput.value = msToTimeStr(this.opts.endMs || Date.now());
    }

    const durHint = contentEl.createDiv({ cls: 'river-times-sep' });
    durHint.style.fontSize = '12px';
    durHint.style.marginBottom = '8px';

    const input = contentEl.createEl('input', {
      type: 'text', cls: 'river-modal-input', attr: { placeholder: '这段时间在干嘛' }
    });
    if (editing) input.value = this.entry.text;
    else if (this.opts.text) input.value = this.opts.text;

    const recMin = editing ? this.entry.durMin : null;
    const updateHint = () => {
      const s = timeStrToMs(startInput.value, todayKey());
      const e = timeStrToMs(endInput.value, todayKey());
      if (s === null || e === null) { durHint.setText(''); return; }
      const span = e > s ? e - s : e + 24 * 3600 * 1000 - s;
      durHint.setText(recMin != null ? `跨度 ${fmtDuration(span)} · 记为 ${fmtDurMin(recMin)}` : fmtDuration(span));
    };
    startInput.addEventListener('input', updateHint);
    endInput.addEventListener('input', updateHint);
    updateHint();

    const row = contentEl.createDiv({ cls: 'river-modal-actions' });
    if (editing) {
      const del = row.createEl('button', { cls: 'river-modal-del', text: '删掉' });
      del.onclick = async () => {
        this.close();
        await this.plugin.deleteEntry(this.entry.raw);
      };
    }
    const cancel = row.createEl('button', { text: '算了' });
    const ok = row.createEl('button', { cls: 'mod-cta', text: editing ? '改好' : '写进去' });

    const submit = async () => {
      const day = todayKey();
      const s = timeStrToMs(startInput.value, day);
      let e = timeStrToMs(endInput.value, day);
      if (s === null || e === null) { new Notice('时间没填对'); return; }
      if (e <= s) e += 24 * 3600 * 1000;
      const text = input.value.trim();
      if (!text) { new Notice('写点什么再存'); return; }
      const okSave = editing
        ? await this.plugin.updateEntry(this.entry.raw, s, e, text)
        : await this.plugin.addEntry(s, e, text);
      if (okSave) this.close();
    };
    ok.onclick = submit;
    cancel.onclick = () => this.close();
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    input.focus();
    void base;
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：选活动 ---------------- */

class QuickStartModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('river-entry-modal');
    contentEl.createEl('h3', { text: '现在在干嘛' });

    const input = contentEl.createEl('input', {
      type: 'text', cls: 'river-modal-input', attr: { placeholder: '打完回车就开始' }
    });
    const row = contentEl.createDiv({ cls: 'river-modal-actions' });
    const stopBtn = row.createEl('button', { text: '结束当前' });
    const ok = row.createEl('button', { cls: 'mod-cta', text: '开始' });

    const submit = async () => {
      const v = input.value.trim();
      if (!v) { input.focus(); return; }
      this.close();
      await this.plugin.startWith(v);
    };
    ok.onclick = submit;
    stopBtn.onclick = async () => { this.close(); await this.plugin.stopCurrent(); };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    input.focus();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：跑了半天的还在跑 ---------------- */

class StaleSessionModal extends Modal {
  constructor(app, plugin, run) {
    super(app);
    this.plugin = plugin;
    this.run = run;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('river-entry-modal');
    contentEl.createEl('h3', { text: '这段还在跑' });
    contentEl.createDiv({
      cls: 'river-modal-range',
      text: `「${this.run.name}」从 ${fmtHM(this.run.start)} 跑到刚才，已经 ${fmtDuration(Date.now() - this.run.start)}`
    });
    contentEl.createDiv({ cls: 'river-times-sep', text: '是忘了切下一件事吗？' });

    const row = contentEl.createDiv({ cls: 'river-times' });
    row.createSpan({ cls: 'river-times-sep', text: '结束在' });
    const input = row.createEl('input', { type: 'time', cls: 'river-time-input' });
    input.value = msToTimeStr(Date.now());

    const actions = contentEl.createDiv({ cls: 'river-modal-actions' });
    const keep = actions.createEl('button', { text: '继续跑' });
    const stopAt = actions.createEl('button', { text: '按上面的时间' });
    const stopNow = actions.createEl('button', { cls: 'mod-cta', text: '结束在现在' });

    keep.onclick = () => this.close();
    stopNow.onclick = async () => { this.close(); await this.plugin.finishStale(this.run, Date.now()); };
    stopAt.onclick = async () => {
      const t = timeStrToMs(input.value, todayKey());
      this.close();
      await this.plugin.finishStale(this.run, t == null ? Date.now() : t);
    };
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：改常用番茄时间 ---------------- */

class PomoPresetModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('river-entry-modal');
    const editing = typeof this.opts.index === 'number';
    contentEl.createEl('h3', { text: editing ? '改这个常用时间' : '加一个常用时间' });

    const row = contentEl.createDiv({ cls: 'river-times' });
    const input = row.createEl('input', {
      type: 'number', cls: 'river-time-input river-pomo-input',
      attr: { min: '1', max: '180', inputmode: 'numeric' }
    });
    input.value = String(normPomoMin(this.opts.minutes) || 25);
    row.createSpan({ cls: 'river-times-sep', text: '分钟' });

    const actions = contentEl.createDiv({ cls: 'river-modal-actions' });
    if (editing) {
      const del = actions.createEl('button', { cls: 'river-modal-del', text: '删掉' });
      del.onclick = async () => {
        this.close();
        await this.plugin.removePomoPreset(this.opts.index);
      };
    }
    const cancel = actions.createEl('button', { text: '算了' });
    const ok = actions.createEl('button', { cls: 'mod-cta', text: '存下' });

    const submit = async () => {
      const min = normPomoMin(input.value);
      if (!min) { new Notice('时长得在 1–180 分钟之间'); return; }
      const done = editing
        ? await this.plugin.setPomoPreset(this.opts.index, min)
        : await this.plugin.addPomoPreset(min);
      if (done) this.close();
    };
    ok.onclick = submit;
    cancel.onclick = () => this.close();
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    input.focus();
    if (input.select) input.select();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 设置 ---------------- */

class RiverSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('日记文件夹')
      .setDesc('跟核心「日记」设置里的文件夹一致')
      .addText((t) => t.setValue(this.plugin.settings.dailyFolder)
        .onChange(async (v) => {
          this.plugin.settings.dailyFolder = v.trim() || '日记';
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('日记路径格式')
      .setDesc('moment 格式，跟核心日记设置一致')
      .addText((t) => t.setValue(this.plugin.settings.dailyFormat)
        .onChange(async (v) => {
          this.plugin.settings.dailyFormat = v.trim() || 'YYYY/MM/YYYY-MM-DD';
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('河流小节关键词')
      .setDesc('标题里含这个词就算河流小节')
      .addText((t) => t.setValue(this.plugin.settings.sectionWord)
        .onChange(async (v) => {
          this.plugin.settings.sectionWord = v.trim() || '河流';
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('新日记用哪份模板')
      .setDesc('填模板文件的路径，比如 模板/日记.md。留空就用 Templater 里配的文件夹模板')
      .addText((t) => t.setValue(this.plugin.settings.templatePath || '')
        .onChange(async (v) => {
          this.plugin.settings.templatePath = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('少于多少秒不记')
      .setDesc('点错了没超过这个时长，就不写行，直接并进下一段')
      .addText((t) => t.setValue(String(this.plugin.settings.minSeconds))
        .onChange(async (v) => {
          const n = parseInt(v, 10);
          if (Number.isFinite(n) && n >= 0) {
            this.plugin.settings.minSeconds = n;
            await this.plugin.saveSettings();
          }
        }));

    new Setting(containerEl)
      .setName('空档提示（分钟）')
      .setDesc('上一段结束到现在超过这么多分钟就提醒补记')
      .addText((t) => t.setValue(String(this.plugin.settings.gapMinutes))
        .onChange(async (v) => {
          const n = parseInt(v, 10);
          if (Number.isFinite(n) && n >= 0) {
            this.plugin.settings.gapMinutes = n;
            await this.plugin.saveSettings();
          }
        }));

    containerEl.createEl('h3', { text: '番茄钟' });

    const numSetting = (name, desc, key, min) => {
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) => t.setValue(String(this.plugin.settings[key]))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            if (Number.isFinite(n) && n >= (min == null ? 1 : min)) {
              this.plugin.settings[key] = n;
              await this.plugin.saveSettings();
            }
          }));
    };

    new Setting(containerEl)
      .setName('常用番茄时间')
      .setDesc('「专注」页那排按钮，用逗号隔开（分钟）；面板里长按也能改')
      .addText((t) => t.setValue(normPomoPresets(this.plugin.settings.pomoPresets).join(', '))
        .onChange(async (v) => {
          const list = String(v).split(/[,，\s]+/).map((x) => normPomoMin(x)).filter((x) => x !== null);
          if (!list.length) return;
          this.plugin.settings.pomoPresets = list.slice(0, 8);
          if (list.indexOf(this.plugin.settings.pomoPick) === -1) this.plugin.settings.pomoPick = list[0];
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        }));
    numSetting('短休息（分钟）', '一个番茄之后歇多久，默认 5', 'pomoBreak', 1);
    numSetting('长休息（分钟）', '几个番茄之后歇久一点，默认 15', 'pomoLong', 1);
    numSetting('几个番茄一次长休息', '默认 4 个', 'pomoEvery', 1);

    new Setting(containerEl)
      .setName('番茄和这段时间联动')
      .setDesc('开着：番茄页的暂停、跳过、放弃、到点都同步到计时页，日记里刚好落一行；关掉就两边各管各的')
      .addToggle((t) => t.setValue(this.plugin.settings.pomoStopRiver !== false)
        .onChange(async (v) => {
          this.plugin.settings.pomoStopRiver = v;
          await this.plugin.saveSettings();
        }));


    const hint = containerEl.createDiv({ cls: 'river-setting-hint' });
    hint.createEl('p', { text: '没有固定选项：面板里直接打字，回车就开始，打新的就切换。' });
    hint.createEl('p', { text: '在日记里写一行 ```river 就能直接内嵌这个面板。' });
    hint.createEl('p', { text: '外部一步打点：obsidian://time-river?do=start&name=健身' });
    hint.createEl('p', { text: '补一段过去的时间：obsidian://time-river?do=start&name=健身&minutes=20' });
    hint.createEl('p', { text: '直接开番茄：obsidian://time-river?do=pomo&name=写作业&minutes=40' });
  }
}

/* 给测试用的内部函数；插件本身不依赖它 */
RiverLogPlugin.__internals = {
  ENTRY_RE,
  splitDurSuffix,
  entryMin,
  fmtDurSuffix,
  entryLine,
  normalizeWidths,
  parseSection,
  insertIntoSection,
  finishSegment,
  colorForEntry,
  collectSegments,
  statsOf,
  fmtDuration,
  fmtClock,
  fmtDurMin,
  pomoClock,
  pomoRemainMs,
  pomoIsLongBreak,
  normPomoMin,
  normPomoPresets,
  statusKey,
  parseDayContent,
  monthGrid,
  dayTotals,
  renderRiverUI,
  renderPomoPane
};

module.exports = RiverLogPlugin;
