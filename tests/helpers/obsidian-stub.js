'use strict';

/* 最小化的 obsidian 模块替身：只够让 main.js 被 require 进来 */
const p2 = (n) => String(n).padStart(2, '0');

function mk(d) {
  return {
    format(f) {
      const y = d.getFullYear();
      const mo = d.getMonth() + 1;
      const da = d.getDate();
      if (f === 'dddd') return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
      if (f === 'H:mm') return `${d.getHours()}:${p2(d.getMinutes())}`;
      return String(f)
        .replace(/YYYY/g, String(y))
        .replace(/MM/g, p2(mo))
        .replace(/DD/g, p2(da))
        .replace(/M月/g, `${mo}月`)
        .replace(/D日/g, `${da}日`);
    },
    valueOf() { return d.getTime(); },
    startOf() { const x = new Date(d); x.setHours(0, 0, 0, 0); return mk(x); },
    endOf() { const x = new Date(d); x.setHours(23, 59, 59, 999); return mk(x); },
    hour() { return d.getHours(); },
    minute() { return d.getMinutes(); }
  };
}

function moment(input, format) {
  if (input === undefined) return mk(new Date());
  if (typeof input === 'number') return mk(new Date(input));
  if (input instanceof Date) return mk(new Date(input));
  const s = String(input);
  if (format === 'YYYY-MM-DD') return mk(new Date(`${s}T00:00:00`));
  return mk(new Date(s));
}

class Noop {}

module.exports = {
  Plugin: Noop,
  ItemView: Noop,
  Modal: Noop,
  Notice: class { constructor() {} },
  Setting: Noop,
  PluginSettingTab: Noop,
  MarkdownRenderChild: Noop,
  Platform: { isMobileApp: false, isMobile: false, isDesktopApp: true },
  moment,
  normalizePath: (p) => p
};
