// Dev.77 精准修复第3项 + 紧急修复 A 回归：帧多的包启动加载慢/整机卡。
// 真实包背景：小黄人 289 帧/8 动作、画布 600×712、全局补边后单帧编译
// 画布约 8.48MiB；旧口径必需集=全部轮换+绑定架空 384MB 上限，懒补齐
// 近满占空比编译 281 帧（名义 2.45GiB）。新口径断言：必需集只留
// 当前+上一+urgent、保留上限 192MB 逐帧严格守（非当前超限不编）、
// 占空比限流（非紧急 1 帧/4ms 间隔≥120ms rIC 5000ms；紧急当前
// 2 帧/8ms 间隔≥32ms）、淘汰不自动回队防乒乓、setLazyPaused 门、
// 全局补边按内容估算+面积封顶。
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  orderLazyActions, lazySliceBudget, estimateCompiledFrameBytes,
  planEviction, shouldPrewarm, shouldCompileLazyFrame, essentialLazyIds,
  capGlobalPad, LAZY_RETAINED_CAP_BYTES,
  LAZY_IDLE_TIMEOUT_MS, LAZY_NONURGENT_INTERVAL_MS, LAZY_URGENT_INTERVAL_MS
} from '../src/js/shared/lazy_frames.js';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const MiB = 1024 * 1024;

// ---------- 纯逻辑：必需集 / 上限 / 占空比 / 淘汰 / 补边封顶 ----------
eq(LAZY_RETAINED_CAP_BYTES, 192 * MiB, '保留上限降到 192MB');
const essential = essentialLazyIds({ act: 'a0', prevAct: 'a1', urgentAct: 'a2' });
eq(JSON.stringify([...essential].sort()), JSON.stringify(['a0', 'a1', 'a2']),
  '必需集只保留当前+上一+urgent');
ok(!essential.has('a3'), '轮换/绑定动作不再是必需集');
eq(JSON.stringify(orderLazyActions(['a', 'b', 'c', 'd'], {
  priority: 'c', loop: ['b', 'c'], bindings: ['d', 'x']
})), JSON.stringify(['c', 'b', 'd', 'a']), '预热序仍为当前>轮换>绑定>其余（仅顺序）');

const idleBudget = lazySliceBudget({});
eq(idleBudget.maxFrames, 1, '非紧急分片最多 1 帧');
eq(idleBudget.maxMs, 4, '非紧急分片最多 4ms');
ok(idleBudget.minIntervalMs >= 120, '非紧急分片间隔至少 120ms');
eq(idleBudget.idleTimeoutMs, 5000, 'rIC timeout 拉长到 5000ms');
const urgentBudget = lazySliceBudget({ urgent: true });
eq(urgentBudget.maxFrames, 2, '紧急当前动作分片最多 2 帧');
eq(urgentBudget.maxMs, 8, '紧急当前动作分片最多 8ms');
ok(urgentBudget.minIntervalMs >= 32, '紧急分片间隔至少 32ms（无 setTimeout(0) 连跑）');
ok(lazySliceBudget({ perfMode: true }).minIntervalMs >= idleBudget.minIntervalMs,
  '性能模式非紧急间隔不更短');
eq(LAZY_NONURGENT_INTERVAL_MS, 120, '非紧急间隔常量 120ms');
eq(LAZY_URGENT_INTERVAL_MS, 32, '紧急间隔常量 32ms');
eq(LAZY_IDLE_TIMEOUT_MS, 5000, 'rIC timeout 常量 5000ms');

eq(estimateCompiledFrameBytes(600, 712, { closed: true }), 600 * 712 * 4 * 2,
  '编译帧字节估算含闭眼图');
eq(estimateCompiledFrameBytes(600, 712, { sourceBytes: 1024 * 576 * 4 }),
  600 * 712 * 4 + 1024 * 576 * 4, '编译帧字节估算含保留的源帧 canvas');
ok(shouldCompileLazyFrame({
  retainedBytes: LAZY_RETAINED_CAP_BYTES - 100, nextFrameBytes: 100
}), '非当前下一帧恰好不超上限可编');
ok(!shouldCompileLazyFrame({
  retainedBytes: LAZY_RETAINED_CAP_BYTES - 99, nextFrameBytes: 100
}), '非当前下一帧会超上限不编（严格守上限）');
ok(shouldCompileLazyFrame({
  isCurrent: true, retainedBytes: LAZY_RETAINED_CAP_BYTES * 2, nextFrameBytes: 100
}), '当前动作必须能播，超限仍可编（靠淘汰腾挪）');
ok(!shouldPrewarm(LAZY_RETAINED_CAP_BYTES - 1, LAZY_RETAINED_CAP_BYTES, 2),
  '预热估算含下一帧，达上限停');

const evict = planEviction([
  { id: 'cur', bytes: 300, evictableBytes: 200, lastUsed: 1, essential: true },
  { id: 'loopOld', bytes: 200, evictableBytes: 150, lastUsed: 2, essential: false },
  { id: 'bindNew', bytes: 200, evictableBytes: 150, lastUsed: 9, essential: false }
], 500);
eq(JSON.stringify(evict), JSON.stringify(['loopOld', 'bindNew']),
  '超限按 LRU 淘汰非必需（轮换/绑定也可淘汰），必需集不淘汰');
eq(planEviction([{ id: 'a', bytes: 10, evictableBytes: 5, lastUsed: 0, essential: false }], 500).length,
  0, '未超限不淘汰');

// 真实包模拟：289 帧/8 动作全轮换，单帧 8.48MiB，预热受 192MB 约束
{
  const counts = [37, 36, 36, 36, 36, 36, 36, 36];
  eq(counts.reduce((a, b) => a + b, 0), 289, '真实包 289 帧');
  const frameBytes = 8.48 * MiB;
  let retained = counts.length * frameBytes; // 每动作首帧
  let compiled = counts.length;
  // 全轮换预热非当前动作（a1..a7），逐帧守上限
  for (let a = 1; a < counts.length; a++) {
    for (let f = 1; f < counts[a]; f++) {
      if (!shouldCompileLazyFrame({ retainedBytes: retained, nextFrameBytes: frameBytes })) break;
      retained += frameBytes;
      compiled++;
    }
  }
  ok(retained <= LAZY_RETAINED_CAP_BYTES,
    `全轮换预热保留量 ${(retained / MiB).toFixed(1)}MiB ≤ 192MB`);
  eq(compiled, 22, '全轮换预热编译帧数受 192MB 约束（首帧 8 + 预热 14，非 281）');
  ok(compiled * frameBytes <= LAZY_RETAINED_CAP_BYTES, '预热编译名义量不超上限');
}

// 全局补边封顶：离群动作 1024×576 s=1.83 的补边需求被面积封顶
{
  const capped = capGlobalPad({ CW: 600, CH: 712, padL: 653, padR: 621, padT: 31, padB: 311 });
  ok(capped.capped, '离群补边触发封顶');
  ok((600 + capped.padL + capped.padR) * (712 + capped.padT + capped.padB) <= 3 * 600 * 712,
    '封顶后编译画布面积 ≤ 原画布 3 倍');
  ok(capped.padL > 0 && capped.padR > 0, '封顶等比收缩四边而非清零（原画布区域完整保留）');
  const small = capGlobalPad({ CW: 600, CH: 712, padL: 40, padR: 30, padT: 10, padB: 20 });
  ok(!small.capped && small.padL === 40 && small.padB === 20, '正常小补边不触发封顶、原样保留');
}

// ---------- DOM / ImageDecoder / fetch 桩 ----------
let decodeCalls = 0;
let stubFrameCount = 48;
let stubW = 768, stubH = 768;
let alphaPattern = null; // 'center' 时 96×96 缩略扫描只见中央内容
class FakeCtx {
  constructor(canvas) { this.canvas = canvas; }
  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const central = xx >= w * 0.375 && xx < w * 0.625 && yy >= h * 0.375 && yy < h * 0.625;
        data[(yy * w + xx) * 4 + 3] = (alphaPattern === 'center' && w === 96 && !central) ? 0 : 255;
      }
    }
    return { data, width: w, height: h };
  }
  measureText() { return { width: 10 }; }
  createLinearGradient() { return { addColorStop() {} }; }
}
const ctxProxy = canvas => new Proxy(new FakeCtx(canvas), {
  get(t, k) {
    if (k in t) return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    return () => {};
  },
  set(t, k, v) { t[k] = v; return true; }
});
class FakeCanvas {
  constructor() { this.width = 300; this.height = 150; this.style = {}; }
  getContext() { return ctxProxy(this); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.width, height: this.height }; }
}
globalThis.document = { createElement: () => new FakeCanvas(), hidden: false };
globalThis.window = { devicePixelRatio: 1, innerWidth: 1920, innerHeight: 1080 };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost' };
globalThis.ImageDecoder = class {
  static async isTypeSupported() { return true; }
  constructor() {
    this.tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: stubFrameCount } };
    this.completed = Promise.resolve();
  }
  async decode({ frameIndex }) {
    decodeCalls++;
    return {
      image: {
        displayWidth: stubW, displayHeight: stubH, codedWidth: stubW, codedHeight: stubH,
        duration: 100000, frameIndex, close() {}
      }
    };
  }
  close() {}
};
globalThis.requestIdleCallback = cb => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 0);
globalThis.fetch = async () => ({
  ok: true, status: 200,
  headers: { get: () => null },
  body: null,
  blob: async () => new Blob([new Uint8Array(64)], { type: 'image/webp' })
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, label, ms = 30000) {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await sleep(25);
  }
}

// ---------- 解码器 firstOnly ----------
const { decodeBlobMedia } = await import('../src/js/anim_decoder.js');
stubFrameCount = 48; stubW = 768; stubH = 768;
decodeCalls = 0;
const media = await decodeBlobMedia(
  new Blob([new Uint8Array(64)], { type: 'image/webp' }), 'x.webp', { firstOnly: true });
eq(media.frames.length, 1, 'firstOnly 只解首帧');
eq(media.totalFrames, 48, 'firstOnly 报告总帧数');
eq(decodeCalls, 1, 'firstOnly 解码调用 1 次');
const restIdx = [];
const delivered = await media.decodeRest(async (frame, i) => { restIdx.push(i); });
eq(delivered, 47, 'decodeRest 交付其余 47 帧');
eq(restIdx[0], 1, 'decodeRest 从第 2 帧开始');
eq(restIdx[46], 47, 'decodeRest 顺序到末帧');
decodeCalls = 0;
const media2 = await decodeBlobMedia(
  new Blob([new Uint8Array(64)], { type: 'image/webp' }), 'x.webp', { firstOnly: true });
let stopAt = 0;
await media2.decodeRest(async () => { stopAt++; return stopAt < 3; });
eq(stopAt, 3, 'decodeRest 可被调用方取消（换肤/淘汰）');
const redelivered = await media2.decodeRest(async () => true);
eq(redelivered, 47, 'decodeRest 可重跑（淘汰/重新入队后恢复补齐）');

// ---------- 引擎规格工厂 ----------
const { Engine } = await import('../src/js/engine/engine.js');
function fakeSpec({ count = 20, blinkMode = 'auto', s = 0.62, ax = 384, ay = 594, filesPerAction = 1 } = {}) {
  const actions = [];
  for (let i = 0; i < count; i++) {
    actions.push({
      id: `a${i}`, label: `动作${i}`, category: 'idle', playback: 'loop',
      frameDur: 0.1, dwell: [8, 20], userEdited: true, skinOverrides: {},
      frames: Array.from({ length: filesPerAction }, () => ({
        file: 'https://example.test/x.webp', ax, ay, s
      })),
      blink: blinkMode === 'auto'
        ? { mode: 'auto', eyeFixed: [[300, 150, 340, 180], [420, 150, 460, 180]] }
        : { mode: 'off' },
      effects: {}
    });
  }
  return {
    id: 'lazytest', name: '懒加载测试', builtin: false, rev: 1,
    canvas: { width: 600, height: 712, anchorX: 284, anchorY: 496, headTopY: 125, feetY: 605, effectiveH: 470 },
    variants: [{ id: 'default' }],
    defaultAction: 'a0',
    bindings: { default: 'a0', drag: 'a1' },
    actions,
    actionMap: new Map(actions.map(a => [a.id, a]))
  };
}
const actDone = (eng, id) => eng.actionFrames.get(id).every(f => !f._pending);
const actPending = (eng, id) => eng.actionFrames.get(id).some(f => f._pending);

// ---------- 20 动作 × 48 帧：首帧优先 + 非当前严格守上限 ----------
stubFrameCount = 48; stubW = 768; stubH = 768; alphaPattern = null;
decodeCalls = 0;
const engine = new Engine(new FakeCanvas());
engine.setLoop(['a0', 'a1', 'a2'], ['a0', 'a1', 'a2'], false, {});
const t0 = performance.now();
await engine.load(fakeSpec({ blinkMode: 'off' }), 'default', {});
const loadMs = performance.now() - t0;
eq(decodeCalls, 20, `首帧前只解每动作首帧（20/960），load ${loadMs.toFixed(0)}ms`);
eq(engine.actionFrames.size, 20, '全部动作已知（hasAction 不缩水）');
ok(engine.hasAction('a19'), '未补齐动作 hasAction 仍真');
const frames0 = engine.actionFrames.get('a0');
eq(frames0.length, 48, '占位补齐帧数与总帧数一致');
ok(!frames0[0]._pending, '首帧已编译');
ok(frames0[1]._pending, '其余帧占位待补齐');
ok(frames0[1].canvas === frames0[0].canvas, '占位帧共享首帧 canvas（切到不闪不空、零额外位图）');
ok(engine.currentFrame(performance.now() / 1000), '首帧可立即渲染取帧');
ok(engine.unionContentBox(), '并集包围盒首帧阶段可算（缓存合并）');
ok(engine.actionContentBox('a0'), '动作包围盒首帧阶段可算');

// 当前 a0 紧急补齐（2 帧/32ms）；单帧估算含源帧约 3.88MiB，
// a0 编满后保留量已超 192MB，轮换 a1/a2 与绑定 a1 作为非当前动作
// 必须停编（旧口径它们是必需集会被编满架空上限）
await waitUntil(() => actDone(engine, 'a0'), 'current a0 drain');
await sleep(400);
eq(decodeCalls, 67, '只解首帧 20 + 当前动作 47，轮换/绑定非当前超限不编');
ok(actPending(engine, 'a1'), '轮换+绑定动作 a1 非当前超限停编占位');
ok(actPending(engine, 'a2'), '轮换动作 a2 非当前超限停编占位');
ok(engine._lazyRetained().total > LAZY_RETAINED_CAP_BYTES,
  '超限仅因当前动作必须能播+各动作首帧，非当前预热未再添帧');
ok(!engine._lazyCanCompile('a1'), '非当前动作下一帧超上限不可编');
ok(engine._lazyCanCompile('a0'), '当前动作恒可编');

// 切到未补齐动作：提到队首紧急补齐，上一动作 a0 受必需集保护
engine.setAction('a5', performance.now() / 1000, { dwell: 30 });
eq(engine._lazyQueue[0] && engine._lazyQueue[0].actId, 'a5', '切动作优先补齐该动作');
ok(engine.currentFrame(performance.now() / 1000).canvas, '切到未补齐动作仍有画面（占位兜底）');
await waitUntil(() => actDone(engine, 'a5'), 'urgent a5 drain');
eq(decodeCalls, 114, '紧急当前动作补齐再解 47 帧');
ok(actDone(engine, 'a0'), '上一动作 a0 必需集保护不淘汰');
ok(actPending(engine, 'a1'), 'a5 编满后轮换 a1 仍停编');
ok(!engine._lazyPendingActs.has('a5'), '紧急动作待补齐集移除');

// ---------- 淘汰 LRU 非当前 + 不自动回队防乒乓 + 切到重建 ----------
stubFrameCount = 48;
decodeCalls = 0;
const eng2 = new Engine(new FakeCanvas());
eng2.setLoop(['a0', 'a1', 'a2', 'a3', 'a4', 'a5'], ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'], false, {});
await eng2.load(fakeSpec({ count: 6, blinkMode: 'off' }), 'default', {});
await waitUntil(() => actDone(eng2, 'a0'), 'eng2 a0');
eng2.setAction('a1', performance.now() / 1000, { dwell: 30 });
await waitUntil(() => actDone(eng2, 'a1'), 'eng2 a1');
ok(actDone(eng2, 'a0'), 'a1 当前时上一 a0 不淘汰');
// 切 a2：必需集 {a2,a1,urgent a2}，a0 成非必需 LRU 被淘汰腾挪
eng2.setAction('a2', performance.now() / 1000, { dwell: 30 });
await waitUntil(() => actDone(eng2, 'a2'), 'eng2 a2');
ok(actPending(eng2, 'a0'), '非必需 LRU 动作 a0 被淘汰回占位');
ok(actDone(eng2, 'a1'), '上一动作 a1 不淘汰');
ok(!eng2._lazyQueue.some(t => t.actId === 'a0'), '淘汰后不自动重入预热队列');
const decodeAfterEvict = decodeCalls;
await sleep(500);
eq(decodeCalls, decodeAfterEvict, '淘汰后无自动重编（防乒乓）');
ok(actPending(eng2, 'a0'), '等待期间 a0 保持占位不自恢复');
// 切回 a0：_prioritizeLazy 从帧 _lazyTask 重建队列并补齐
eng2.setAction('a0', performance.now() / 1000, { dwell: 30 });
ok(eng2._lazyQueue.some(t => t.actId === 'a0') || eng2._lazyRunning,
  '切到被淘汰动作时队列已重建');
await waitUntil(() => actDone(eng2, 'a0'), 'eng2 a0 rebuilt drain');
ok(decodeCalls > decodeAfterEvict, '切回后重新解码补齐 a0');

// ---------- setLazyPaused 门：暂停只许当前、恢复补调度 ----------
stubFrameCount = 8;
decodeCalls = 0;
const eng3 = new Engine(new FakeCanvas());
eq(eng3.setLazyPaused(true), true, 'setLazyPaused(true) 生效');
await eng3.load(fakeSpec({ count: 3 }), 'default', {});
await waitUntil(() => actDone(eng3, 'a0'), 'paused current a0');
await sleep(400);
eq(decodeCalls, 10, '暂停时只补齐当前动作（首帧 3 + 当前 7）');
ok(actPending(eng3, 'a1') && actPending(eng3, 'a2'), '暂停时非当前动作停编占位');
ok(!eng3._lazyEligible({ actId: 'a1', gen: eng3._lazyCtx.gen }), '暂停门挡非当前任务');
ok(eng3._lazyEligible({ actId: 'a0', gen: eng3._lazyCtx.gen }), '暂停门放行当前任务');
eq(eng3.setLazyPaused(false), false, 'setLazyPaused(false) 恢复');
await waitUntil(() => actDone(eng3, 'a1') && actDone(eng3, 'a2'), 'resume drain', 20000);
eq(decodeCalls, 24, '恢复后补调度编满其余动作（任务未丢）');

// ---------- 静态序列包：后续文件占位 + 子帧拼接 ----------
stubFrameCount = 8;
decodeCalls = 0;
const eng4 = new Engine(new FakeCanvas());
await eng4.load(fakeSpec({ count: 2, filesPerAction: 3, blinkMode: 'off' }), 'default', {});
eq(decodeCalls, 2, '序列包首帧前只解每动作首文件首帧');
eq(eng4.actionFrames.get('a0').length, 10, '序列包占位帧数 = 首文件子帧7 + 后续文件占位2 + 首帧');
await waitUntil(() => actDone(eng4, 'a0'), 'seq a0 drain');
eq(eng4.actionFrames.get('a0').length, 24, '动态后续文件子帧拼接后帧数正确（3 文件×8）');
eng4.setAction('a1', performance.now() / 1000, { dwell: 30 });
await waitUntil(() => actDone(eng4, 'a1'), 'seq a1 drain');
eq(eng4.actionFrames.get('a1').length, 24, '序列包第二动作拼接帧数正确');
ok(eng4.actionFrames.get('a0').every((f, i) => f.idx === i), '拼接后帧 idx 连续');

// ---------- 全局补边：内容估算 + 面积封顶（离群宽图） ----------
stubFrameCount = 1; stubW = 1024; stubH = 576;
alphaPattern = null;
const engPadFull = new Engine(new FakeCanvas());
await engPadFull.load(fakeSpec({ count: 1, blinkMode: 'off', s: 1.83, ax: 512, ay: 288 }), 'default', {});
ok(engPadFull.CW * engPadFull.CH <= 3 * 600 * 712,
  `满幅内容离群图补边封顶：编译画布 ${engPadFull.CW}×${engPadFull.CH} 面积 ≤ 原画布 3 倍`);
ok(engPadFull.CW < 1874, '封顶后画布宽小于旧口径整图补边 1874');
alphaPattern = 'center';
const engPadCenter = new Engine(new FakeCanvas());
await engPadCenter.load(fakeSpec({ count: 1, blinkMode: 'off', s: 1.83, ax: 512, ay: 288 }), 'default', {});
alphaPattern = null;
ok(engPadCenter.CW < engPadFull.CW,
  `透明边距不撑画布：中央内容 CW=${engPadCenter.CW} < 满幅 CW=${engPadFull.CW}`);
ok(engPadCenter.CW <= 800, '中央内容补边只补实际溢出+余量');
stubW = 768; stubH = 768; stubFrameCount = 48;

// ---------- 接线断言 ----------
const engineSrc = read('../src/js/engine/engine.js');
ok(engineSrc.includes('firstOnly: true'), '引擎首帧解码接线');
ok(engineSrc.includes('requestIdleCallback'), '空闲预热接线');
ok(engineSrc.includes('_prioritizeLazy'), '切动作紧急补齐接线');
ok(engineSrc.includes('planEviction'), '保留上限淘汰接线');
ok(engineSrc.includes('setLazyPaused'), '暂停门接线');
ok(engineSrc.includes('essentialLazyIds'), '必需集收紧接线');
ok(engineSrc.includes('capGlobalPad'), '全局补边封顶接线');
ok(!engineSrc.includes('setTimeout(run, urgent ? 0'), '无 setTimeout(0) 连跑');
ok(!engineSrc.includes('timeout: 1000') && !engineSrc.includes('timeout: 800'),
  'rIC timeout 不再是旧的 1000/800');
const androidEngine = read('../android/app/src/main/assets/pet/js/engine/engine.js');
eq(androidEngine, engineSrc, '安卓镜像 engine.js 与 src 一致');
eq(read('../android/app/src/main/assets/pet/js/anim_decoder.js'),
  read('../src/js/anim_decoder.js'), '安卓镜像 anim_decoder.js 与 src 一致');
eq(read('../android/app/src/main/assets/pet/js/shared/lazy_frames.js'),
  read('../src/js/shared/lazy_frames.js'), '安卓镜像 lazy_frames.js 与 src 一致');

console.log(`test_dev77fix_lazy_frames: ${n} assertions passed`);
