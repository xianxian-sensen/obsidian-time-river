'use strict';

/* 新建日记时会不会走模板 —— 以前直接 create 一个只有河流标题的空文件 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');
const stub = require('./helpers/obsidian-stub.js');

const orig = Module._load;
Module._load = function (request) {
  if (request === 'obsidian') return stub;
  return orig.apply(this, arguments);
};
const RiverLogPlugin = require(path.join(__dirname, '..', 'main.js'));
Module._load = orig;

/** 造一个够用的假 app */
function makeApp(opts) {
  const made = { templater: [], created: [], folders: [] };
  const files = new Map();
  const todayKey = (() => {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  })();

  const vault = {
    getAbstractFileByPath(p) { return files.get(p) || null; },
    async createFolder(p) { made.folders.push(p); },
    async create(p, content) {
      const f = { path: p, extension: 'md', content };
      files.set(p, f);
      made.created.push({ path: p, content });
      return f;
    },
    async read(f) { return f.content || ''; },
    async process(f, fn) { f.content = fn(f.content || ''); return f.content; },
    getRoot() { return { path: '' }; }
  };

  // 模板文件预先放进去
  files.set('模板/日记.md', { path: '模板/日记.md', extension: 'md', content: '#### 周日 十月十九\n\n#### 📖 日记\n\n#### ✅ 待办\n\n#### 🌊 河流\n' });

  const plugins = { plugins: {} };
  if (opts.withTemplater) {
    plugins.plugins['templater-obsidian'] = {
      settings: { folder_templates: [{ folder: '日记', template: '模板/日记.md' }] },
      templater: {
        async create_new_note_from_template(tpl, folder, filename) {
          made.templater.push({ tpl: tpl.path, folder, filename });
          const p = `${folder}/${filename}.md`;
          const f = { path: p, extension: 'md', content: files.get('模板/日记.md').content };
          files.set(p, f);
          return f;
        }
      }
    };
  }

  const app = {
    vault,
    plugins,
    internalPlugins: opts.withCore ? {
      getPluginById() {
        return {
          instance: {
            async createDailyNote() {
              made.core = true;
              const f = { path: `日记/${todayKey}.md`, extension: 'md', content: 'core' };
              files.set(f.path, f);
              return f;
            }
          }
        };
      }
    } : { getPluginById() { return null; } }
  };
  return { app, made, files, todayKey };
}

function makePlugin(app, settings) {
  const p = Object.create(RiverLogPlugin.prototype);
  p.app = app;
  p.settings = Object.assign({
    dailyFolder: '日记',
    dailyFormat: 'YYYY/MM/YYYY-MM-DD',
    sectionWord: '河流',
    minSeconds: 60,
    gapMinutes: 20,
    templatePath: '模板/日记.md'
  }, settings || {});
  return p;
}

test('有 Templater 时，按模板建日记', async () => {
  const { app, made } = makeApp({ withTemplater: true });
  const plugin = makePlugin(app);
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}/${p2(d.getMonth() + 1)}/${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const { file, fresh } = await plugin.ensureDailyFile(`${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`);
  assert.equal(made.templater.length, 1, '应该调用 Templater 建文件');
  assert.equal(made.templater[0].folder, `日记/${d.getFullYear()}/${p2(d.getMonth() + 1)}`);
  assert.equal(made.templater[0].tpl, '模板/日记.md');
  assert.equal(fresh, false, '模板已经铺好了，不需要再等 Templater 的创建钩子');
  assert.ok(file.content.includes('🌊 河流'));
  assert.ok(day.length > 0);
});

test('没有 Templater 时退回核心日记插件（今天）', async () => {
  const { app, made } = makeApp({ withTemplater: false, withCore: true });
  const plugin = makePlugin(app, { templatePath: '' });
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const key = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  await plugin.ensureDailyFile(key);
  assert.equal(made.core, true);
});

test('什么都没有时兜底，并且只建河流标题', async () => {
  const { app, made } = makeApp({ withTemplater: false, withCore: false });
  const plugin = makePlugin(app, { templatePath: '' });
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const key = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const { fresh } = await plugin.ensureDailyFile(key);
  assert.equal(fresh, true);
  assert.equal(made.created.length, 1);
  assert.ok(made.created[0].content.includes('🌊 河流'));
});
