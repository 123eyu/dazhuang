// 多帧素材懒加载纯逻辑（零 DOM）：首帧优先、其余帧空闲预热的排序/分片/保留上限。
// 引擎只负责执行（解码/编译/安装），决策口径集中在此便于回归断言。
//
// 紧急修复 A（真实包小黄人 289 帧/8 动作、画布 600×712、全局补边后单帧
// 编译画布约 8.48MiB）：旧口径必需集=全部轮换+绑定动作，384MB 上限被
// 必需集架空，懒补齐近满占空比编译 281 帧（名义 2.45GiB）致整机卡。
// 新口径：必需集只留当前+上一+urgent；保留上限 192MB 且预热逐帧严格
// 守上限（非当前动作下一帧会超限就不编）；分片占空比严格限流；淘汰后
// 不自动回预热队列（防乒乓），切到该动作时再由引擎重建队列。

// 已编译帧（canvas + 闭眼 canvas + 分组贴片 + 保留的源帧 canvas）
// 名义 RGBA 保留上限。预热逐帧检查：非当前动作的下一帧若会使保留量
// 超过上限则停编（占位保留、切到时再解）；当前动作必须能播，允许
// 超出，但编译前先按 LRU 淘汰非必需动作腾挪。轮换/绑定动作不再是
// 必需集——全轮换包里它们占满全部动作，必需集会把上限架空。
export const LAZY_RETAINED_CAP_BYTES = 192 * 1024 * 1024;

// 分片占空比：非紧急最多 1 帧/4ms、分片间隔至少 120ms、rIC timeout
// 拉长到 5000ms（真空闲才预热）；紧急（当前动作）最多 2 帧/8ms、
// 间隔至少 32ms。禁止 setTimeout(0) 连跑——单帧编译本身就可能远超
// 4ms（大画布绘制+闭眼合成+包围盒扫描），靠帧数上限+间隔把占空比
// 压到编译耗时/(编译耗时+间隔)，不再与游戏/拖拽抢满主线程。
export const LAZY_IDLE_TIMEOUT_MS = 5000;
export const LAZY_NONURGENT_INTERVAL_MS = 120;
export const LAZY_URGENT_INTERVAL_MS = 32;

// 必需集：只保留当前 + 上一（切换淡化/回切）+ urgent（刚切到的动作）。
// 轮换顺序与交互绑定只决定预热排序，不再豁免淘汰与上限。
export function essentialLazyIds({ act = null, prevAct = null, urgentAct = null } = {}) {
  const set = new Set([act, prevAct, urgentAct]);
  set.delete(null);
  set.delete(undefined);
  return set;
}

// 空闲预热顺序：当前动作 > 轮换动作 > 交互绑定动作 > 其余（保持声明顺序）。
// 只是顺序，不是必需集：排在前面的非当前动作同样受保留上限约束。
export function orderLazyActions(actionIds, { priority = null, loop = [], bindings = [] } = {}) {
  const known = new Set(actionIds || []);
  const out = [];
  const seen = new Set();
  const push = id => {
    if (id && known.has(id) && !seen.has(id)) { seen.add(id); out.push(id); }
  };
  push(priority);
  for (const id of loop || []) push(id);
  for (const id of bindings || []) push(id);
  for (const id of actionIds || []) push(id);
  return out;
}

// 单个分片预算：帧数上限是硬约束（单帧编译耗时不可控），maxMs 只在
// 帧数未满时提前让出；minIntervalMs 是相邻分片的最小间隔。
export function lazySliceBudget({ perfMode = false, urgent = false } = {}) {
  if (urgent) {
    return {
      maxMs: 8, maxFrames: 2,
      minIntervalMs: LAZY_URGENT_INTERVAL_MS,
      idleTimeoutMs: LAZY_IDLE_TIMEOUT_MS
    };
  }
  return {
    maxMs: 4, maxFrames: 1,
    minIntervalMs: perfMode ? LAZY_NONURGENT_INTERVAL_MS * 2 : LAZY_NONURGENT_INTERVAL_MS,
    idleTimeoutMs: LAZY_IDLE_TIMEOUT_MS
  };
}

export function estimateCompiledFrameBytes(cw, ch, { closed = false, groups = 0, sourceBytes = 0 } = {}) {
  const one = Math.max(1, cw || 1) * Math.max(1, ch || 1) * 4;
  return one * (1 + (closed ? 1 : 0) + Math.max(0, groups || 0))
    + Math.max(0, Number(sourceBytes) || 0);
}

// 逐帧守上限：当前动作恒可编（必须能播，超限靠淘汰非必需腾挪）；
// 非当前动作（含上一/urgent/轮换/绑定）下一帧会超限就不编。
export function shouldCompileLazyFrame({
  isCurrent = false, retainedBytes = 0, nextFrameBytes = 0,
  capBytes = LAZY_RETAINED_CAP_BYTES
} = {}) {
  if (isCurrent) return true;
  return (Number(retainedBytes) || 0) + Math.max(0, Number(nextFrameBytes) || 0) <= capBytes;
}

// 是否还应继续空闲预热：保留量加上下一帧估算不超上限才继续。
export function shouldPrewarm(retainedBytes, capBytes = LAZY_RETAINED_CAP_BYTES, nextFrameBytes = 0) {
  return shouldCompileLazyFrame({ retainedBytes, nextFrameBytes, capBytes });
}

// 超限时挑淘汰对象：非必需、最近最少使用优先，直到预计降到上限内。
// actions: [{id, bytes, evictableBytes, lastUsed, essential}]
// 淘汰只释放非首帧编译画布；淘汰后不自动重入预热队列（引擎负责），
// 否则预热 A 淘汰 B、预热 B 再淘汰 A 会乒乓编译。切到被淘汰动作时
// 由引擎从帧的 _lazyTask 重建队列。
export function planEviction(actions, capBytes = LAZY_RETAINED_CAP_BYTES) {
  const list = Array.isArray(actions) ? actions : [];
  let total = list.reduce((a, x) => a + Math.max(0, Number(x && x.bytes) || 0), 0);
  if (total <= capBytes) return [];
  const cands = list
    .filter(x => x && !x.essential && (Number(x.evictableBytes) || 0) > 0)
    .sort((a, b) => (Number(a.lastUsed) || 0) - (Number(b.lastUsed) || 0));
  const out = [];
  for (const c of cands) {
    if (total <= capBytes) break;
    out.push(c.id);
    total -= Math.max(0, Number(c.evictableBytes) || 0);
  }
  return out;
}

// 全局补边封顶：补边后编译画布面积不超过原画布的 maxAreaRatio 倍。
// 旧口径每边最多补 max(640, 画布长边)，600×712 可撑到约
// 2024×2136（面积 10 倍），一个离群动作（1024×576、s=1.83）就把
// 全部帧的单帧画布撑到约 8.48MiB。封顶按比例等比收缩四边补边：
// 原画布区域完整保留（当前动作主体在原舞台内的部分永不裁），只有
// 溢出原画布、且超出封顶的极端伸展（手脚尖/透明边距）会被裁——
// 这是防单帧画布爆炸与保留上限失效的取舍，正常包补边远低于封顶、
// 不受影响。引擎另按首帧不透明内容而非整图矩形算补边需求，透明
// 边距不再撑大画布（见 engine.js 补边段注释）。
export const GLOBAL_PAD_MAX_AREA_RATIO = 3;
export function capGlobalPad({
  CW, CH, padL = 0, padT = 0, padR = 0, padB = 0,
  maxAreaRatio = GLOBAL_PAD_MAX_AREA_RATIO
} = {}) {
  const w = Math.max(1, Number(CW) || 1);
  const h = Math.max(1, Number(CH) || 1);
  const pl = Math.max(0, Number(padL) || 0);
  const pt = Math.max(0, Number(padT) || 0);
  const pr = Math.max(0, Number(padR) || 0);
  const pb = Math.max(0, Number(padB) || 0);
  const padW = pl + pr;
  const padH = pt + pb;
  const maxArea = w * h * Math.max(1, Number(maxAreaRatio) || 1);
  if ((w + padW) * (h + padH) <= maxArea || (!padW && !padH)) {
    return { padL: pl, padT: pt, padR: pr, padB: pb, capped: false, scale: 1 };
  }
  // 解 (w + f·padW)(h + f·padH) = maxArea 的正根 f∈(0,1)
  const a = padW * padH;
  const b = w * padH + h * padW;
  const c = w * h - maxArea;
  const f = a > 0
    ? (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a)
    : (maxArea / (padW ? h : w) - (padW ? w : h)) / (padW || padH);
  const scale = Math.min(1, Math.max(0, f));
  return {
    padL: Math.floor(pl * scale),
    padT: Math.floor(pt * scale),
    padR: Math.floor(pr * scale),
    padB: Math.floor(pb * scale),
    capped: true,
    scale
  };
}
