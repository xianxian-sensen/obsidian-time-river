'use strict';

const Module = require('node:module');
const path = require('node:path');
const stub = require('./obsidian-stub.js');

let cachedModule = null;

/** 把 main.js 在 obsidian 桩下加载一次，返回整个模块（插件类） */
function loadMain() {
  if (cachedModule) return cachedModule;
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'obsidian') return stub;
    return orig.apply(this, arguments);
  };
  try {
    cachedModule = require(path.join(__dirname, '..', '..', 'main.js'));
  } finally {
    Module._load = orig;
  }
  return cachedModule;
}

/** 只要内部纯函数 */
function load() {
  return loadMain().__internals;
}

module.exports = { load, loadMain };
