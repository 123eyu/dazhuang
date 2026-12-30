// stash13 冒烟：拖图提示去虚线框改脑袋上方气泡 + 单张拖不进去回归修复。
// 按 kaiwen 真实操作顺序模拟状态序列；OLE 真实注册只能实机确认。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dropInAccept, dropBadgePos } from '../src/js/shared/stash_logic.js';

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const lib = read('src-tauri/src/lib.rs');
const petMain = read('src/js/pet/main.js');

// ── 1. 无虚线框，提示在脑袋上方 ──
ok(!petMain.includes("document.body.style.outline"), '拖图不再画虚线框');
ok(petMain.includes('松开存到暂存区') && petMain.includes('dropBadgePos'),
  '提示气泡保留并按脑袋锚点定位');
ok(petMain.includes('engine.eyeTopAnchorNorm'), '气泡锚点与台词气泡同源（眼框正上方）');
ok(petMain.includes('setInterval(placeDropBadge, 120)'),
  '提示期间低频跟随头部，关提示清定时器');
{
  // 侧卧头在右下：气泡居中在头上方且不溢出窗口
  const pos = dropBadgePos({
    anchorNx: 0.85, anchorNy: 0.8, W: 452, headroom: 220, petH: 556, dpr: 2,
    badgeW: 110, badgeH: 24, winW: 226, winH: 460,
  });
  ok(pos.left + 110 <= 226 && pos.left >= 2, '气泡水平钳制在窗口内');
  const headTopCss = (220 + 0.8 * 556) / 2;
  ok(pos.top + 24 <= headTopCss, '气泡在脑袋上方不压头');
  const pos2 = dropBadgePos({
    anchorNx: 0.5, anchorNy: 0.1, W: 226, headroom: 110, petH: 278, dpr: 1,
    badgeW: 110, badgeH: 24, winW: 226, winH: 460,
  });
  ok(Math.abs(pos2.left - (113 - 55)) < 0.01, '头居中时气泡居中');
  ok(pos2.top >= 2, '头贴顶时气泡不溢出上边');
}

// ── 2. 取消穿透提前到窗口矩形，提示仍只认可见像素 ──
ok(/let drop_hover = lbtn\s*\n\s*&& !held_inside\s*\n\s*&& opaque/.test(lib),
  '提示只在可见像素（stash12 口径不变）');
ok(/let drop_arm = lbtn\s*\n\s*&& !held_inside\s*\n\s*&& inside/.test(lib),
  '取消穿透提前到进入窗口矩形，给 OLE 注册留移动距离（stash13 根因修复）');
ok(lib.includes('let ignore = if drop_arm {'), 'drop_arm 期间不穿透，OLE 能选中桌宠');
ok(petMain.includes('dropInAccept({'), '落点按提示状态把关');

// ── 3. 真实顺序序列：进入可见区→提示→松手→入箱；透明区→无提示→松手不入 ──
{
  // 模拟前端提示状态机（与 pet/main.js showDropBadge 同口径）
  let badgeOn = false; let offAt = 0; let added = 0;
  const show = (on, t) => { if (on && !badgeOn) badgeOn = true; else if (!on && badgeOn) { badgeOn = false; offAt = t; } };
  const drop = (t, files) => {
    const accept = dropInAccept({ badgeOn, badgeOffAtMs: offAt, nowMs: t });
    show(false, t); offAt = 0;
    if (accept) added += files;
    return accept;
  };
  // 序列 A：拖入透明区（无提示）→ 移到人物身上（提示亮）→ 松手，单张入箱
  show(false, 1000);
  show(true, 1400);
  ok(drop(1800, 1) === true && added === 1, '可见像素上松手单张入箱，计数+1');
  // 序列 B：多张同理整批
  show(true, 3000);
  ok(drop(3400, 4) === true && added === 5, '可见像素上松手多张整批入箱');
  // 序列 C：全程透明区，无提示松手不入
  show(false, 5000);
  ok(drop(5400, 1) === false && added === 5, '透明区松手不入箱');
  // 序列 D：提示亮过、拖回透明区停住再松手（超宽限）不入
  show(true, 7000); show(false, 7300);
  ok(drop(7900, 1) === false && added === 5, '拖离人物停住再松手不入箱');
  // 序列 E：松手竞态——轮询先报提示熄灭、drag-drop 随后到，宽限内仍入
  show(true, 9000); show(false, 9400);
  ok(drop(9450, 1) === true && added === 6, '松手竞态宽限内入箱，不吞落点');
  // 序列 F：上一拖的熄灭时间不串到下一拖（drop 后已清零）
  ok(drop(20000, 1) === false && added === 6, '无提示的后续落点不借旧状态入箱');
}

// ── 4. 安卓镜像一致 ──
for (const f of ['js/pet/main.js', 'js/shared/stash_logic.js']) {
  ok(read('src/' + f) === read('android/app/src/main/assets/pet/' + f), `安卓镜像一致 ${f}`);
}
console.log(`test_stash13 ok (${n} assertions)`);
