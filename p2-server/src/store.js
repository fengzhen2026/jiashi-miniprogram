'use strict';

/**
 * 轻量本地持久化存储：JSON 文件 + 原子写入，零第三方依赖。
 * 表集合：chat_drafts / chat_memory_mirror / unionid_binding / push_claim /
 *         chat_context / msgid_log / subscription_quota / optout / sync_state
 * 后续迁移 SQLite / MySQL 时只需替换本模块，上层接口不变。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TABLES = [
  'chat_drafts',
  'chat_memory_mirror',
  'unionid_binding',
  'push_claim',
  'chat_context',
  'msgid_log',
  'subscription_quota',
  'optout',
  'sync_state',
  'event_log'
];

function emptyData() {
  const d = {};
  TABLES.forEach(function (t) { d[t] = []; });
  return d;
}

function createStore(opts) {
  const o = opts || {};
  const file = o.filePath || path.join(process.cwd(), 'data', 'p2-store.json');
  let data = emptyData();

  function load() {
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        data = emptyData();
        TABLES.forEach(function (t) {
          if (Array.isArray(parsed[t])) data[t] = parsed[t];
        });
      }
    } catch (e) {
      if (o.onError) o.onError(e);
      data = emptyData();
    }
    return data;
  }

  function save() {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  function table(name) {
    if (TABLES.indexOf(name) === -1) throw new Error('unknown table: ' + name);
    const rows = function () { return data[name]; };
    return {
      all: function () { return rows().slice(); },
      count: function (pred) { return pred ? rows().filter(pred).length : rows().length; },
      find: function (pred) { return rows().filter(pred || function () { return true; }).slice(); },
      findOne: function (pred) {
        for (let i = 0; i < rows().length; i++) if (pred(rows()[i])) return rows()[i];
        return null;
      },
      insert: function (row) {
        const copy = Object.assign({}, row);
        rows().push(copy);
        save();
        return copy;
      },
      update: function (pred, patchFn) {
        let n = 0;
        rows().forEach(function (row) {
          if (pred(row)) {
            const patch = typeof patchFn === 'function' ? patchFn(row) : patchFn;
            Object.assign(row, patch);
            n++;
          }
        });
        if (n) save();
        return n;
      },
      remove: function (pred) {
        const before = rows().length;
        data[name] = rows().filter(function (row) { return !pred(row); });
        if (before !== data[name].length) save();
        return before - data[name].length;
      }
    };
  }

  function randomId(len) {
    return crypto.randomBytes(Math.ceil((len || 16) / 2)).toString('hex').slice(0, len || 16);
  }

  load();
  return {
    file: file,
    tables: TABLES.slice(),
    load: load,
    save: save,
    table: table,
    randomId: randomId,
    raw: function () { return data; },
    reset: function () { data = emptyData(); save(); }
  };
}

module.exports = { createStore: createStore, TABLES: TABLES, emptyData: emptyData };
