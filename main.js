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
  running: null, // { name, color, start, date }
  paused: null   // { name, color } —— 暂停后等继续，前一段已经记掉了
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
      out.push({ kind: 'time', startMin: sm, endMin: em, text: m[6].trim(), raw });
    } else if (/^\s*-\s+\S/.test(raw)) {
      out.push({ kind: 'plain', startMin: null, endMin: null, text: raw.replace(/^\s*-\s+/, ''), raw });
    }
  }
  return out;
}

function timeStrToMs(value, dayKey) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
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

    this.registerView(VIEW_TYPE, (leaf) => new RiverPanelView(leaf, this));
    this.addRibbonIcon('activity', '河流打点', () => this.openPanel());

    this.addCommand({ id: 'open-panel', name: '打开河流面板', callback: () => this.openPanel() });
    this.addCommand({ id: 'quick-switch', name: '开始 / 切换（打字）…', callback: () => new QuickStartModal(this.app, this).open() });
    this.addCommand({ id: 'stop-current', name: '结束当前活动', callback: () => this.stopCurrent() });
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
    this.registerInterval(window.setInterval(() => this.refreshPanels(), 60000));
    this.app.workspace.onLayoutReady(() => this.recover());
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
      if (doWhat === 'add' || doWhat === 'gap') {
        await this.openAddModal(params.name || params.text || '');
        return;
      }
      await this.openPanel();
    } catch (e) {
      console.error('[time-river] uri failed', e);
      new Notice('河流打点：这个链接没处理成');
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

  refreshPanels() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view && typeof leaf.view.refresh === 'function') leaf.view.refresh();
    }
    // 日记里的 ```river 内嵌块由 Obsidian 在文件变化后自己重绘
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
      const line = `- @${fmtHM(pending.start)}-${fmtHM(pending.end)}  ${pending.text}`;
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

  async stopCurrent() {
    const run = this.settings.running;
    if (!run) {
      if (this.settings.paused) { // 暂停中结束，就是不继续了
        this.settings.paused = null;
        await this.saveSettings();
        this.refreshPanels();
      }
      return;
    }
    const now = Date.now();
    const prev = JSON.parse(JSON.stringify(run));
    const done = finishSegment(run, now, this.settings.minSeconds * 1000);

    this.settings.running = null;
    await this.saveSettings();
    this.refreshPanels();

    if (done.tooShort) {
      new Notice(`${run.name} 太短，没记`);
      this.refreshPanels();
      return;
    }

    const { start, end, text } = done.written;
    await this.writeLine(start, end, text);
    const line = `- @${fmtHM(start)}-${fmtHM(end)}  ${text}`;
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
  async pauseCurrent() {
    const run = this.settings.running;
    if (!run) return;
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
    await this.saveSettings();
    this.refreshPanels();
    await this.writeLine(start, end, text);
    const line = `- @${fmtHM(start)}-${fmtHM(end)}  ${text}`;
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
  async resumePaused() {
    const p = this.settings.paused;
    if (!p) return;
    const now = Date.now();
    this.settings.paused = null;
    this.settings.running = {
      name: p.name,
      color: p.color || colorForEntry(p.name),
      start: now,
      date: moment(now).format('YYYY-MM-DD')
    };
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
    const line = `- @${fmtHM(startMs)}-${fmtHM(endMs)}  ${text}`;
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
    const newRaw = `${m[1]}- @${m[2]}:${m[3]}-${m[4]}:${m[5]}  ${newText.trim()}`;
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
    const newRaw = `- @${fmtHM(startMs)}-${fmtHM(endMs)}  ${t}`;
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
    const line = `- @${fmtHM(now)}-${fmtHM(now + 60000)}  写入测试`;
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
    const line = `- @${fmtHM(startMs)}-${fmtHM(endMs)}  ${t}`;
    this.pushUndo('补记一段', async () => {
      await this.removeLine(line);
      this.refreshPanels();
    });
    this.refreshPanels();
    return true;
  }

  /* ----- 读今天 ----- */

  async readToday() {
    const day = todayKey();
    const file = this.app.vault.getAbstractFileByPath(this.datePath(day));
    if (!file) return { entries: [], lastEnd: null };
    let content = '';
    try { content = await this.app.vault.read(file); } catch (e) { return { entries: [], lastEnd: null }; }
    const entries = parseSection(content, this.settings.sectionWord);
    const timed = entries.filter((e) => e.kind === 'time');
    let lastEnd = null;
    if (timed.length) {
      const maxEnd = timed.reduce((a, b) => Math.max(a, b.endMin), 0);
      lastEnd = moment(day, 'YYYY-MM-DD').startOf('day').valueOf() + maxEnd * 60000;
      if (lastEnd > Date.now()) lastEnd = null;
    }
    return { entries, lastEnd };
  }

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
    const totalMs = timed.reduce((a, e) => a + (e.endMin - e.startMin) * 60000, 0);
    let firstMin = null;
    if (timed.length) firstMin = timed.reduce((a, e) => Math.min(a, e.startMin), 1440);
    return { run, paused: this.settings.paused || null, entries, gap, now, totalMs, firstMin };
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

function dayStartMs() { return moment().startOf('day').valueOf(); }

/** 今天的彩色分段：条目 + 正在跑的那一段 */
function collectSegments(status) {
  const segs = [];
  for (const e of status.entries) {
    if (e.kind !== 'time') continue;
    segs.push({
      start: e.startMin,
      end: Math.min(e.endMin, 1440),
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
    cur.min += s.end - s.start;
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

  const status = await plugin.buildStatus();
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
    const bTimer = seg.createEl('button', { text: '计时', cls: tab === 'timer' ? 'is-on' : '' });
    const bReport = seg.createEl('button', { text: '报表', cls: tab === 'reports' ? 'is-on' : '' });
    bTimer.onclick = async () => {
      plugin.settings.uiTab = 'timer';
      await plugin.saveSettings();
      if (o.refresh) o.refresh();
    };
    bReport.onclick = async () => {
      plugin.settings.uiTab = 'reports';
      await plugin.saveSettings();
      if (o.refresh) o.refresh();
    };
  }

  const segs = collectSegments(status);
  const totalMin = segs.reduce((a, s) => a + (s.end - s.start), 0);

  if (tab === 'reports' && !compact) {
    renderReportPane(container, plugin, status, segs, totalMin);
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
    right.createEl('b', { text: fmtDurMin(totalMin) });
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

  /* 输入框：直接打字，回车就开始 / 切换 */
  const entryRow = container.createDiv({ cls: 'river-entry' });
  const input = entryRow.createEl('input', {
    type: 'text',
    cls: 'river-input',
    attr: { placeholder: run ? `在做「${run.name}」，打字就切换` : '在干嘛？打完回车就开始' }
  });
  const go = entryRow.createEl('button', { cls: 'river-go', text: run ? '切换' : '开始' });
  const submit = async () => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    input.value = '';
    await plugin.startWith(v);
  };
  go.onclick = submit;
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
  });

  if (compact) {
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
      row.createDiv({ cls: 'river-log-dur', text: fmtDurMin(e.endMin - e.startMin) });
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

function renderReportPane(container, plugin, status, segs, totalMin) {
  const bar = container.createDiv({ cls: 'river-datebar' });
  const d = moment();
  const left = bar.createDiv({ cls: 'river-date' });
  left.createSpan({ text: d.format('M月D日') });
  left.createSpan({ cls: 'river-wd', text: d.format('dddd') });
  const right = bar.createDiv({ cls: 'river-total' });
  right.createSpan({ text: '共 ' });
  right.createEl('b', { text: fmtDurMin(totalMin) });

  /* 24 小时时间轴 */
  container.createDiv({ cls: 'river-sec-title', text: '一条河' });
  const W = 340, H = 34, TOP = 4, HH = H - 8;
  let rects = '';
  let cursor = 0;
  const gaps = [];
  for (const s of segs) {
    if (s.start > cursor) gaps.push([cursor, s.start]);
    const x = (s.start / 1440) * W;
    const w = Math.max(1.5, ((s.end - s.start) / 1440) * W);
    rects += `<rect x="${x.toFixed(2)}" y="${TOP}" width="${w.toFixed(2)}" height="${HH}" rx="3" fill="${escapeXml(s.color)}">`
      + `<title>${escapeXml(s.text)} ${hmFromMin(Math.floor(s.start))}–${hmFromMin(Math.floor(s.end))}</title></rect>`;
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

  /* 环形图 */
  container.createDiv({ cls: 'river-sec-title', text: '都花在哪' });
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

/* ---------------- 面板视图 ---------------- */

class RiverPanelView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this._seq = 0;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Time River'; }
  getIcon() { return 'activity'; }

  async onOpen() {
    this.registerInterval(window.setInterval(() => this.tick(), 1000));
    await this.refresh();
  }

  /** 只改计时器文字，不重绘整块，避免闪烁 */
  tick() {
    const run = this.plugin.settings.running;
    const el = this.contentEl.querySelector('.river-timer');
    if (!el || !run) return;
    el.setText(fmtClock(Date.now() - run.start));
  }

  async refresh() {
    const seq = ++this._seq;
    await renderRiverUI(this.contentEl, this.plugin, {
      tab: this.plugin.settings.uiTab,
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
    const run = this.plugin.settings.running;
    const el = this.containerEl.querySelector('.river-timer');
    if (!el || !run) return;
    el.setText(fmtClock(Date.now() - run.start));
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

    const updateHint = () => {
      const s = timeStrToMs(startInput.value, todayKey());
      const e = timeStrToMs(endInput.value, todayKey());
      if (s === null || e === null) { durHint.setText(''); return; }
      const span = e > s ? e - s : e + 24 * 3600 * 1000 - s;
      durHint.setText(fmtDuration(span));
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


    const hint = containerEl.createDiv({ cls: 'river-setting-hint' });
    hint.createEl('p', { text: '没有固定选项：面板里直接打字，回车就开始，打新的就切换。' });
    hint.createEl('p', { text: '在日记里写一行 ```river 就能直接内嵌这个面板。' });
    hint.createEl('p', { text: '外部一步打点：obsidian://time-river?do=start&name=健身' });
    hint.createEl('p', { text: '补一段过去的时间：obsidian://time-river?do=start&name=健身&minutes=20' });
  }
}

/* 给测试用的内部函数；插件本身不依赖它 */
RiverLogPlugin.__internals = {
  ENTRY_RE,
  normalizeWidths,
  parseSection,
  insertIntoSection,
  finishSegment,
  colorForEntry,
  collectSegments,
  statsOf,
  fmtDuration,
  fmtClock,
  fmtDurMin
};

module.exports = RiverLogPlugin;
