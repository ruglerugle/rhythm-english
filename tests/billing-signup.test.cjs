// 無料登録・取消のあとに決済画面へ進まないことのテスト（billing.js を模擬の画面と通信で動かす）
// 使い方: node --test tests/billing-signup.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'billing.js'), 'utf8');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

const makeApp = async () => {
  class Element {
    constructor() {
      Object.assign(this, { listeners: {}, dataset: {}, style: {}, open: false, hidden: false, value: '', textContent: '', innerHTML: '' });
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    fire(type, target = this) { (this.listeners[type] || []).forEach((fn) => fn({ type, target, key: '' })); }
    showModal() { this.open = true; }
    // 本物の <dialog> と同じく、close の知らせはあとから届く
    close(late) { if (this.open) { this.open = false; if (!late) setImmediate(() => this.fire('close')); } }
    querySelector() { return new Element(); }
    querySelectorAll() { return []; }
    insertAdjacentHTML() {}
    append() {}
    appendChild() {}
    replaceChildren() {}
    setAttribute() {}
    remove() {}
  }
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, new Element()); return els.get(id); };
  const calls = [];
  const gates = {}; // 応答を止めておく通信
  let signedIn = false;
  const fetchStub = async (url) => {
    calls.push(url);
    if (gates[url]) await gates[url];
    if (/\/(register|login)\/verify$/.test(url)) signedIn = true;
    const data = url.endsWith('/api/me') ? { signedIn, paid: false, name: 'test', usage: null }
      : url.endsWith('/api/register/verify') ? { recovery: 'TEST-CODE' }
        : url.endsWith('/api/checkout') ? { url: 'https://checkout.invalid/' } : {};
    return { ok: true, status: 200, json: async () => data };
  };
  const doc = new Element();
  Object.assign(doc, { body: new Element(), documentElement: new Element(), getElementById: $, createElement: () => new Element() });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const noop = () => {};
  const ctx = vm.createContext({
    $, Element, document: doc, fetch: fetchStub, console: { ...console, warn: noop }, URLSearchParams, URL, setTimeout: noop, clearTimeout: noop,
    location: { search: '', pathname: '/', hash: '', href: '' }, history: { replaceState: noop }, localStorage: storage, sessionStorage: storage,
    navigator: { credentials: { create: async () => ({}), get: async () => ({}) } }, PublicKeyCredential: class {}, alert: (m) => assert.fail(m), confirm: () => true,
    toast: noop, setFeedback: noop, addEventListener: noop,
    // アプリ本体の部品（サイトによって使うものが違う）
    hasLocked: () => false, refreshScreens: noop, renderHome: noop, syncRecord: async () => {}, SONGS: [], STAGES: {}, view: '',
  });
  ctx.window = ctx;
  // パスキーのデータの変換と、料金欄の描画は、このテストの対象外
  const started = /^initBilling\(\);/m.test(source);
  const stubs = "for (const f of ['creationOptions','requestOptions','registrationJSON','authenticationJSON']) if (!new RegExp('(const|let|function) ' + f + '\\\\b').test(SOURCE)) throw new Error(f);";
  ctx.SOURCE = source;
  const src = source.replace(/const (creationOptions|requestOptions|registrationJSON|authenticationJSON) = /g, 'const $1 = () => ({}); const $1Original = ')
    .replace(/(const renderPlan = |function renderPlan\(\) )/, (m) => (m.startsWith('const') ? 'const renderPlan = () => {}; const renderPlanOriginal = ' : 'var renderPlan = () => {}; function renderPlanOriginal() '));
  vm.runInContext(`${stubs}\n${src}\n${started ? '' : 'initBilling();'}`, ctx);
  await settle();
  const hit = (dataset) => Object.assign(new Element(), { closest: (sel) => (Object.keys(dataset).some((k) => sel.includes(`data-${k}`)) ? { dataset } : null) });
  // 押した知らせは、部品から document まで届く
  const press = (id, dataset) => { const target = hit(dataset); $(id).fire('click', target); doc.fire('click', target); };
  return {
    $,
    plan: (plan) => press('planBtns', { plan }),
    goto: (view) => press('acctDlg', { goto: view }),
    register: async () => { $('acctRegisterBtn').fire('click'); await settle(); if ($('acctRecoveryDone').onclick) $('acctRecoveryDone').onclick(); await settle(); },
    login: async () => { $('acctLoginBtn').fire('click'); await settle(); },
    // Esc・Android の「戻る」。late は、close の知らせが描画待ちで遅れている間（cancel はすぐ届く）
    esc: async (late = false) => { if (late) $('acctDlg').fire('cancel'); $('acctDlg').close(late); await settle(); },
    hold: (url) => { let open; gates[url] = new Promise((r) => { open = r; }); return () => { delete gates[url]; open(); return settle(); }; },
    checkouts: () => calls.filter((u) => u.endsWith('/api/checkout')).length,
    // 途中の失敗で決済に進まなかっただけ、を見逃さないため
    noError: () => assert.equal($('acctError').textContent, ''),
    registered: () => calls.some((u) => u.endsWith('/api/register/verify')),
  };
};
const free = ['signup', 'register', 'trial'].find((k) => source.includes(`what === '${k}'`));

test('有料版 → ログイン → 「無料で登録」と進んだら、決済画面へ進まない', async () => {
  for (const times of [1, 2]) {
    const app = await makeApp();
    app.plan('buy');
    for (let i = 0; i < times; i++) { app.goto('login'); app.goto('register'); }
    await app.register();
    assert.equal(app.registered(), true);
    app.noError();
    assert.equal(app.checkouts(), 0);
  }
});

test('有料版のまま登録・ログインしたら、これまでどおり決済画面へ1回進む', async () => {
  const a = await makeApp();
  a.plan('buy');
  await a.register();
  a.noError();
  assert.equal(a.checkouts(), 1);
  const b = await makeApp();
  b.plan('buy');
  b.goto('login');
  await b.login();
  b.noError();
  assert.equal(b.checkouts(), 1);
});

test('はじめから無料で登録したら、決済画面へ進まない', async () => {
  const app = await makeApp();
  app.plan(free);
  await app.register();
  assert.equal(app.registered(), true);
  app.noError();
  assert.equal(app.checkouts(), 0);
});

test('応答を待つ間に Esc で閉じたら、決済画面へ進まない', async () => {
  for (const late of [false, true]) for (const url of ['/api/login/options', '/api/login/verify', '/api/me']) {
    const app = await makeApp();
    app.plan('buy');
    app.goto('login');
    const release = app.hold(url);
    await app.login();
    await app.esc(late);
    await release();
    app.noError();
    assert.equal(app.checkouts(), 0, url);
  }
});

test('Esc で閉じたあとに申し込み直したら、決済画面へ進む', async () => {
  const app = await makeApp();
  app.plan('buy');
  await app.esc();
  app.plan('buy');
  await app.register();
  app.noError();
  assert.equal(app.checkouts(), 1);
});
