'use strict';

const Module = require('node:module');
const path = require('node:path');
const stub = require('./obsidian-stub.js');

let cached = null;

/** 把 main.js 在 obsidian 桩下加载一次，返回内部纯函数 */
function load() {
  if (cached) return cached;
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'obsidian') return stub;
    return orig.apply(this, arguments);
  };
  try {
    cached = require(path.join(__dirname, '..', '..', 'main.js')).__internals;
  } finally {
    Module._load = orig;
  }
  return cached;
}

module.exports = { load };
