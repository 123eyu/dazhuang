// 暂存箱纯逻辑（零 DOM 依赖）：上限归一、淘汰、去重、入口分发、抽屉定位。
// Rust 侧 stash.rs 按同一口径实现存储；这里供前端与回归测试共用。

export const STASH_TEXT_MAX_DEFAULT = 20;
export const STASH_IMAGE_MAX_DEFAULT = 10;

/** 上限用户自设、全链不钳制：只防无效值（非有限/负数回默认），0 合法（该类不保留未置顶）。 */
export function normalizeStashMax(v, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return dflt;
  return Math.floor(n);
}

export function stashLimits(pet) {
  const p = pet || {};
  return {
    text: normalizeStashMax(p.stash_text_max, STASH_TEXT_MAX_DEFAULT),
    image: normalizeStashMax(p.stash_image_max, STASH_IMAGE_MAX_DEFAULT),
  };
}

/** 右键动作三选一；老配置无 right_action 时由 right_click 迁移（开→panel，关→off）。 */
export function resolveRightAction(pet) {
  const p = pet || {};
  if (p.right_action === 'panel' || p.right_action === 'stash' || p.right_action === 'off') {
    return p.right_action;
  }
  return p.right_click === 0 || p.right_click === false ? 'off' : 'panel';
}

/** 中键动作三选一；老配置无 middle_action 时由 stash_middle 迁移（开→stash，关→off）。 */
export function resolveMiddleAction(pet) {
  const p = pet || {};
  if (p.middle_action === 'stash' || p.middle_action === 'panel' || p.middle_action === 'off') {
    return p.middle_action;
  }
  return p.stash_middle === 0 || p.stash_middle === false ? 'off' : 'stash';
}

/**
 * 入口分发：给定触发方式与配置，返回要执行的动作或 null。
 * trigger: 'right' | 'middle' | 'hotkey' | 'ring' | 'tray-stash' | 'badge'
 */
export function stashEntryAction(trigger, pet) {
  const p = pet || {};
  const enabled = p.stash_enabled !== 0 && p.stash_enabled !== false;
  switch (trigger) {
    case 'right': {
      const a = resolveRightAction(p);
      if (a === 'panel') return 'open-panel';
      if (a === 'stash') return enabled ? 'open-stash' : null;
      return null;
    }
    case 'middle': {
      const a = resolveMiddleAction(p);
      if (a === 'panel') return 'open-panel';
      if (a === 'stash') return enabled ? 'open-stash' : null;
      return null;
    }
    case 'hotkey':
      return enabled && String(p.stash_key || '').trim() ? 'open-stash' : null;
    case 'ring':
      return enabled && (p.stash_ring === 1 || p.stash_ring === true) ? 'open-stash' : null;
    case 'tray-stash':
    case 'badge':
      return enabled ? 'open-stash' : null;
    default:
      return null;
  }
}

/**
 * 淘汰：items 按时间倒序（新→旧）。每类保留 max 条，置顶不计入淘汰且永不删
 * （置顶数可超过 max，用户自己置顶的不该被上限吃掉）。
 * 返回 { keep, evicted }，keep 保持原顺序。
 */
export function evictStashItems(items, limits) {
  const lim = {
    text: normalizeStashMax(limits && limits.text, STASH_TEXT_MAX_DEFAULT),
    image: normalizeStashMax(limits && limits.image, STASH_IMAGE_MAX_DEFAULT),
  };
  const seen = { text: 0, image: 0 };
  const keep = [];
  const evicted = [];
  for (const it of items || []) {
    if (!it || (it.kind !== 'text' && it.kind !== 'image')) continue;
    if (it.pinned) { keep.push(it); continue; }
    seen[it.kind] += 1;
    if (seen[it.kind] <= lim[it.kind]) keep.push(it);
    else evicted.push(it);
  }
  return { keep, evicted };
}

/** 去重：同 hash 已存在返回该条（调用方只更新时间、不新增、不弹提示）。 */
export function findStashDuplicate(items, hash) {
  if (!hash) return null;
  return (items || []).find(it => it && it.hash === hash) || null;
}

/** 当前动作可见像素盒 -> 屏幕锚点矩形（与开发者绿框 devOverlayRects 同口径）。
 * win: 窗口左上（屏幕单位）；lay: engine.layout()；box: actionContentBox 比例盒；
 * unit: 逻辑->屏幕单位倍率（Windows 物理像素=coordScale，macOS 逻辑点=1）。
 * 坏数据回退整窗矩形，绝不抛错。 */
export function visibleAnchorRect({ win = null, lay = null, box = null, unit = 1 } = {}) {
  const fin = v => Number.isFinite(v);
  const u = fin(unit) && unit > 0 ? unit : 1;
  const wx = win && fin(win.x) ? win.x : 0;
  const wy = win && fin(win.y) ? win.y : 0;
  const W = lay && fin(lay.W) && lay.W > 0 ? lay.W : 0;
  const H = lay && fin(lay.H) && lay.H > 0 ? lay.H : 0;
  if (W && H && box && [box.x, box.y, box.w, box.h].every(fin) && box.w > 0 && box.h > 0) {
    const baseW = fin(lay.baseW) && lay.baseW > 0 ? lay.baseW : W;
    const petH = fin(lay.petH) && lay.petH > 0 ? lay.petH : H;
    const vx = Math.max(0, Math.min(W, (lay.padL || 0) + box.x * baseW));
    const vy = Math.max(0, Math.min(H, (lay.padT || 0) + (lay.headroom || 0) + box.y * petH));
    const vw = Math.max(1, Math.min(W - vx, box.w * baseW));
    const vh = Math.max(1, Math.min(H - vy, box.h * petH));
    return { x: wx + vx * u, y: wy + vy * u, w: vw * u, h: vh * u };
  }
  return { x: wx, y: wy, w: W * u, h: H * u };
}

/** 抽屉失焦是否关闭：拖动中/刚拖完宽限内不关（原生拖拽会短暂失焦）。 */
export function drawerBlurShouldClose({ dragging = false, dragEndedAt = 0, nowMs = 0, graceMs = 500 } = {}) {
  if (dragging) return false;
  if (dragEndedAt && nowMs - dragEndedAt < graceMs) return false;
  return true;
}

/** 抽屉定位：紧贴锚点（可见像素盒）左右外侧，优先右、不足翻左，钳制工作区。 */
export function stashDrawerPlacement(pet, drawer, work, gap = 6) {
  const pw = Math.max(0, pet.w || 0);
  const dw = Math.max(0, drawer.w || 0);
  const dh = Math.max(0, drawer.h || 0);
  const rightX = pet.x + pw + gap;
  const leftX = pet.x - gap - dw;
  let x;
  if (rightX + dw <= work.x + work.w) x = rightX;
  else if (leftX >= work.x) x = leftX;
  else x = Math.min(Math.max(work.x, rightX), Math.max(work.x, work.x + work.w - dw));
  // 纵向与桌宠中心对齐后钳制
  const cy = pet.y + (pet.h || 0) / 2;
  let y = cy - dh / 2;
  y = Math.min(Math.max(work.y, y), Math.max(work.y, work.y + work.h - dh));
  return { x: Math.round(x), y: Math.round(y) };
}

/** 列表筛选：tab all/text/image + 搜索词（文字内容/图片名），置顶在前、其余时间倒序。 */
export function filterStashItems(items, tab = 'all', query = '') {
  const q = String(query || '').trim().toLowerCase();
  const list = (items || []).filter(it => {
    if (!it) return false;
    if (tab === 'text' && it.kind !== 'text') return false;
    if (tab === 'image' && it.kind !== 'image') return false;
    if (q) {
      const hay = it.kind === 'text' ? String(it.text || '') : String(it.name || '');
      if (!hay.toLowerCase().includes(q)) return false;
    }
    return true;
  });
  return list.sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return (b.ts || 0) - (a.ts || 0);
  });
}

export function stashTimeLabel(ts, nowMs) {
  const t = Number(ts) || 0;
  if (!t) return '';
  const d = new Date(t);
  const now = new Date(nowMs || Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return `昨天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}
