// 回归测试：Win10/Win11 兼容性、全屏置顶/任务栏遮挡保护与吸附窗口层级联动逻辑
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

const win = read('src-tauri/src/win.rs');
const lib = read('src-tauri/src/lib.rs');
const updater = read('src-tauri/src/updater.rs');
const setup = read('src/js/panel/page_setup.js');
const store = read('src/js/panel/store.js');
const panelIndex = read('src/js/panel/index.js');
const bridge = read('src/js/bridge.js');
const petState = read('src/js/pet/state.js');
const petSeat = read('src/js/pet/seat.js');
const petPhysics = read('src/js/pet/physics.js');
const petMain = read('src/js/pet/main.js');

// 1. 全屏置顶开启时禁用任务栏遮挡保护调整，且不覆盖已保存的值
ok(setup.includes('id="taskbar-guard-row"'), '设置页有 taskbar-guard-row 容器');
ok(setup.includes("switchHtml(p.taskbar_guard !== 0, 'taskbar_guard', p.pin_topmost !== 0)"), 'pin_topmost 开启时任务栏遮挡保护开关初始 disabled');
ok(setup.includes("if (tag === 'pin_topmost')"), '切换 pin_topmost 时动态联动禁用状态');
ok(setup.includes("sw.disabled = pinned;"), '切换 pin_topmost 即时更新 switch.disabled');
ok(!/PS\.cfg\.pet\.taskbar_guard\s*=/.test(setup), '切换 pin_topmost 不覆写用户保存的 taskbar_guard 配置');
ok(store.includes("if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;"), 'bindSwitches 拦截 disabled 开关点击');

// 2. 取消全屏置顶：不强行沉底、任务栏遮挡保护正常生效、全屏自动让位、吸附窗口仅高于目标窗口
ok(win.includes('pub fn demote_from_topmost(pet_hwnd: isize)'), 'win.rs 提供 demote_from_topmost');
ok(win.includes('fn place_just_above(pet_hwnd: isize, target_hwnd: isize) -> bool'), 'win.rs 提供精确吸附层置上函数');
ok(win.includes('fn is_pet_monitor_fullscreen(pet_hwnd: isize) -> bool'), 'win.rs 按桌宠所在显示器判定全屏');
ok(win.includes('fn intersects_visible_taskbar(pet_hwnd: isize, pet_r: &Rect) -> (bool, bool)'), 'win.rs 独立扫描任务栏重叠（不受后台浏览器/IDE干扰）');
ok(win.includes('SetWindowPos(pet_hwnd, HWND_TOP, 0, 0, 0, 0, flags);'), '开始拖拽时抬到普通层顶部且不抢 TOPMOST');
ok(win.includes('if PET_DRAGGING.load(Ordering::Relaxed)'), '拖拽途中不干扰层级，松手不强行沉底');
ok(win.includes('taskbar_guard: guard,') && win.includes('taskbar_intersects: intersects,'), '任务栏保护状态进入 Z 序决策表');
ok(!win.includes('set_notopmost_behind(pet_hwnd, if dragging'), '移除导致松手沉底的轮询强压逻辑');
ok(win.includes('pub fn set_pet_dragging(pet_hwnd: isize, on: bool)'), 'win.rs 按句柄跟踪拖拽并抬升普通层顶部');
ok(win.includes('pub fn set_dock_target(pet_hwnd: isize, target_hwnd: isize)'), 'win.rs 按句柄记录吸附窗口');
ok(lib.includes('fn set_dock_target(window: WebviewWindow, state: State<AppState>, hwnd: i64)'), 'lib.rs 暴露 set_dock_target 命令');
ok(lib.includes('platform::set_fullscreen(fullscreen);'), 'spawn_follow 同步全屏状态至 win.rs');
ok(lib.includes('platform::clear_dock_targets();'), '关闭 follow 时清理吸附目标');
ok(lib.includes('platform::demote_from_topmost(hwnd.0 as isize);'), 'save_config 关闭 pin_topmost 时立即降层');
ok(lib.includes('platform::demote_from_topmost(pet_hwnd);'), '启动时若 pin_topmost 为关立即降层');
ok(lib.includes('let _ = window.set_always_on_top(pin_top);'), 'show_pet 遵循 pin_topmost');
ok(lib.includes('let _ = win.set_always_on_top(pin_top);'), 'set_pets_hidden / single_instance 遵循 pin_topmost');
ok(lib.includes('.always_on_top(pin_top)'), 'set_instances 创建副宠遵循 pin_topmost');
const hideBlock = lib.slice(lib.indexOf('fn hide_panel_restore'), lib.indexOf('fn validate_summon_path'));
ok(!hideBlock.includes('w.set_always_on_top(true);'), 'hide_panel_restore 不再无条件置顶');

// 前端吸附目标同步接线
ok(bridge.includes("TAURI.core.invoke('set_dock_target'"), 'bridge.js 调用 set_dock_target');
ok(petState.includes('export function syncDockTarget()'), 'pet/state.js 导出 syncDockTarget');
ok(petSeat.includes('syncDockTarget();'), 'pet/seat.js 落座同步吸附窗口');
ok(petPhysics.includes('syncDockTarget();'), 'pet/physics.js 拖拽吸附/脱离同步吸附窗口');
ok(petMain.includes('syncDockTarget();'), 'pet/main.js 应用配置同步吸附窗口');

// 3. Win10 / Win11 审查问题修复
ok(win.includes('let placeholder = if r.contains("Background") { "%V\\\\." } else { "%1" };'), 'set_summon_menu 修复盘符根目录引号转义');
ok(lib.includes('val.strip_suffix("\\\\.")'), 'summon_arg 规范化尾部 \\.');
ok(win.includes('"TopLevelWindowForOverflowXamlIsland"') && win.includes('"XamlExplorerHostIslandWindow"'), '补齐 Win11 浮层类名豁免');
const shellBlock = win.slice(win.indexOf('const SHELL_CLASS'), win.indexOf('fn visual_rect'));
ok(!shellBlock.includes('"Tauri Window"'), 'SHELL_CLASS 移除泛化的 Tauri Window');
ok(shellBlock.includes('"TopLevelWindowForOverflowXamlIsland"'), 'SHELL_CLASS 包含 Win11 托盘溢出窗口');
ok(win.includes('let flags = if reassert {'), 'raise_topmost_pair_ex reassert 去掉 SWP_ASYNCWINDOWPOS');
ok(lib.includes('if !restored_aux {'), 'set_pets_hidden 恢复面板/角色助手时不抢走焦点');
ok(lib.includes('async fn copy_image(') && lib.includes('spawn_blocking(move ||'), 'copy_image 改为异步 spawn_blocking');
ok(updater.includes('pub fn http_client_builder('), 'updater 暴露可复用代理客户端构建器');
ok(win.includes('crate::updater::http_client_builder(timeout)'), 'install_webview2 复用代理配置');
ok(lib.includes('updater::set_proxy(proxy_mode, proxy_url);'), 'ensure_webview2 前预加载代理配置');
ok(win.includes('let auto_hide_tb =') && win.includes('IsZoomed(hwnd)'), 'foreground_info 降低自动隐藏任务栏下的全屏误判');
ok(panelIndex.includes("applyDprZoom._mql.removeEventListener('change', applyDprZoom._onResize)"), 'applyDprZoom 跨多屏 DPR 变化时重建监听');

// 4. pin_topmost 关时普通窗口不得压住桌宠（kaiwen：网页右键后桌宠被浏览器遮挡）
// 决策表在 src-tauri/src/zorder_logic.rs（纯逻辑，含 Rust 单测）；此处用同一
// 决策表的 JS 转写跑状态序列，并断言 Rust 源码关键分支与转写一致防漂移。
const zlogic = read('src-tauri/src/zorder_logic.rs');
ok(lib.includes('mod zorder_logic;'), 'lib.rs 挂载 zorder_logic 纯逻辑模块');
ok(win.includes('use crate::zorder_logic::{'), 'win.rs 使用 zorder_logic 决策表');
ok(win.includes('fn scan_above_pet(pet_hwnd: isize, pet_r: &Rect) -> (bool, isize, bool, bool)'), 'win.rs 扫描桌宠上方窗口分类并报让位浮层 yield_above 与 topmost 遮挡');
ok(win.includes('topmost_obscurer_above'), 'yield_above/topmost 遮挡进入 Z 序决策表');
ok(win.includes('!is_z_exempt_class(&cls)') && win.includes('(is_z_yield_overlay_class(&cls) || popup_owned)'),
  'yield_above 只认让位浮层类或 owned popup 且排除豁免类');
ok(!win.includes('menu_above') && !zlogic.includes('menu_above'), '旧 menu_above 已扩义为 yield_above，无残留');
ok(win.includes('fn raise_normal_layer(pet_hwnd: isize, insert_after: isize, has_topmost: bool)'), 'win.rs 普通层抬升执行函数');
ok(win.includes('ZAction::RaiseNormalTop => {') && win.includes('raise_normal_layer(pet_hwnd, HWND_TOP, has_topmost);'), '普通窗口遮挡时抬到普通层顶部 HWND_TOP');
ok(win.includes('ZAction::RaiseBelowCeiling => {') && win.includes('raise_normal_layer(pet_hwnd, ceiling_hwnd, has_topmost);'), '菜单/开始菜单在上方时只抬到其正下方');
ok(win.includes('let popup_owned = (unsafe { GetWindowLongW(cur, GWL_STYLE) } & WS_POPUP) != 0'), '浏览器自绘右键菜单按 WS_POPUP+owner 识别');
ok(!/raise_normal_layer[\s\S]{0,1200}HWND_TOPMOST/.test(win.slice(win.indexOf('fn raise_normal_layer'), win.indexOf('fn ensure_above_taskbar_ex'))), '普通层抬升不进 TOPMOST 层（开始菜单/预览仍在上）');
for (const cls of ['#32768', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TaskListThumbnailWnd', 'TaskListOverlayWnd', 'NotifyIconOverflowWindow']) {
  ok(zlogic.includes(`"${cls}"`), `zorder_logic 让位类名包含 ${cls}`);
}
ok(zlogic.includes('pub fn is_z_yield_overlay_class(cls: &str) -> bool {'), 'zorder_logic 提供让位浮层类判定（排除任务栏本体）');
ok(setup.includes('关闭后保持在普通窗口之上，遇到全屏应用、开始菜单自动让位'), '设置页全屏置顶说明与新行为一致');

// --- 决策表 JS 转写（与 zorder_logic.rs 一一对应） ---
const YIELD = new Set(['#32768', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow',
  'TopLevelWindowForOverflowXamlIsland', 'Xaml_WindowedPopupClass', 'NotifyIconOverflowWindow',
  'TaskListThumbnailWnd', 'TaskListOverlayWnd', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);
const EXEMPT = new Set(['Progman', 'WorkerW', 'IME', 'MSCTFIME UI', 'tooltips_class32', 'ApplicationFrameInputSinkWindow']);
// 让位浮层类 = 让位类排除任务栏本体（与 is_z_yield_overlay_class 对应）
function isYieldOverlayClass(cls) {
  return YIELD.has(cls) && cls !== 'Shell_TrayWnd' && cls !== 'Shell_SecondaryTrayWnd';
}
// win.rs scan_above_pet 的 yield_above 判定转写：上方可见非 cloaked 窗口中，
// 与桌宠重叠的让位浮层或 owned popup（排除豁免类与桌宠自身/特效覆盖层）
function yieldAboveWin(cls, { popupOwned = false, overlaps = true, overlay = false } = {}) {
  return !overlay && !EXEMPT.has(cls) && overlaps && (isYieldOverlayClass(cls) || popupOwned);
}
function classify(cls, { ours = false, overlay = false, popupOwned = false, topmost = false, overlaps = true } = {}) {
  if (overlay) return 'Ignore';
  if (ours) return topmost ? 'Ignore' : 'Ceiling';
  if (YIELD.has(cls) || popupOwned) return topmost ? 'Ignore' : 'Ceiling';
  if (EXEMPT.has(cls) || topmost) return 'Ignore';
  return overlaps ? 'Obscurer' : 'Ignore';
}
function summarize(kinds) {
  const top = kinds.lastIndexOf('Obscurer');
  let ceiling = -1;
  if (top >= 0) {
    // stash11：天花板在遮挡之下（面板被任务管理器盖住）不封顶
    ceiling = kinds.findIndex((k, i) => i > top && k === 'Ceiling');
  } else {
    ceiling = kinds.indexOf('Ceiling');
  }
  return { obscurer: top >= 0, ceiling: ceiling >= 0 ? ceiling : null };
}
function decision(s) {
  if (s.dragging) return 'None';
  if (s.fullscreen) return 'DemoteOnly';
  if (s.dockTopmost) return 'JustAboveDock';
  if (s.guard && s.taskbarIntersects) {
    if (s.hasTopmost && !s.behindTaskbar) {
      return (s.topmostObscurer && !s.yieldAbove) ? 'RaiseTopmostTaskbar' : 'None';
    }
    if (!s.yieldAbove) return 'RaiseTopmostTaskbar';
    if (s.hasTopmost) return 'None';
  }
  if (s.hasTopmost && s.topmostObscurer && !s.yieldAbove) return 'RaiseTopmostTaskbar';
  if (s.obscurer || s.hasTopmost) return s.ceiling ? 'RaiseBelowCeiling' : 'RaiseNormalTop';
  return 'None';
}
const S = (over = {}) => Object.assign({
  dragging: false, fullscreen: false, dockTopmost: false, guard: false,
  taskbarIntersects: false, behindTaskbar: false, yieldAbove: false,
  hasTopmost: false, obscurer: false, ceiling: false, topmostObscurer: false,
}, over);
// Rust 决策分支与转写逐条对应（防漂移）
for (const frag of ['if s.dragging {', 'if s.fullscreen_same_monitor {', 'if s.dock_topmost {',
  'if s.taskbar_guard && s.taskbar_intersects {', 'if s.has_topmost && !s.behind_taskbar {',
  'if !s.yield_above {', 'if s.obscurer_above || s.has_topmost {',
  'ZAction::RaiseBelowCeiling', 'ZAction::RaiseNormalTop']) {
  ok(zlogic.includes(frag), `zorder_logic 决策分支存在: ${frag}`);
}

// 序列 A：普通窗口激活（网页点击/右键激活浏览器）-> 抬升 -> 稳定不刷
ok(decision(S({ obscurer: true })) === 'RaiseNormalTop', '普通窗口激活压住桌宠 -> 抬到普通层顶部');
ok(decision(S()) === 'None', '抬升后无遮挡 -> 不再动作');
// 序列 B：浏览器右键菜单出现（owned popup 在上、浏览器压住）-> 抬到菜单正下方；
// 菜单关闭 -> 稳定；再次激活浏览器 -> 抬到普通层顶部
{
  const kinds = [classify('Chrome_WidgetWin_1'), classify('Chrome_WidgetWin_1', { popupOwned: true })];
  const sum = summarize(kinds);
  ok(sum.obscurer && sum.ceiling === 1, '右键菜单序列：浏览器为遮挡、菜单为天花板');
  ok(decision(S({ obscurer: sum.obscurer, ceiling: sum.ceiling !== null })) === 'RaiseBelowCeiling',
    '右键菜单出现 -> 桌宠仍在浏览器之上、菜单之下');
  ok(decision(S()) === 'None', '右键菜单关闭后稳定');
  ok(decision(S({ obscurer: true })) === 'RaiseNormalTop', '菜单关闭后浏览器再激活 -> 抬回普通层顶部');
  // 原生 #32768 菜单（TOPMOST 层）不作天花板，HWND_TOP 自然在其下
  ok(classify('#32768', { topmost: true }) === 'Ignore', '原生菜单在 TOPMOST 层时不作天花板');
  ok(classify('#32768') === 'Ceiling', '原生菜单在普通层时作天花板');
}
// 序列 C：全屏前台 -> 让位（即使被压住/占 TOPMOST）；退出全屏 -> 抬回
ok(decision(S({ fullscreen: true, obscurer: true, hasTopmost: true })) === 'DemoteOnly', '全屏前台 -> 撤 TOPMOST 让位');
ok(decision(S({ obscurer: true })) === 'RaiseNormalTop', '退出全屏后普通窗口压住 -> 抬回');
// 序列 D：开始菜单/任务栏预览 -> 让位（TOPMOST 层自然在上；普通层作天花板）
{
  ok(classify('Windows.UI.Core.CoreWindow', { topmost: true }) === 'Ignore', '开始菜单 TOPMOST 层不作天花板');
  ok(classify('TaskListThumbnailWnd', { topmost: true }) === 'Ignore', '任务栏预览 TOPMOST 层不作天花板');
  const sum = summarize([classify('Chrome_WidgetWin_1'), classify('XamlExplorerHostIslandWindow')]);
  ok(decision(S({ obscurer: sum.obscurer, ceiling: sum.ceiling !== null })) === 'RaiseBelowCeiling',
    '开始菜单普通层 -> 只抬到其正下方');
  ok(decision(S({ ceiling: true })) === 'None', '只有开始菜单在上、无普通遮挡 -> 不动作');
}
// 序列 E：任务栏遮挡保护原有行为不回退
ok(decision(S({ guard: true, taskbarIntersects: true, behindTaskbar: true })) === 'RaiseTopmostTaskbar',
  '任务栏保护：被任务栏压住 -> 抬 TOPMOST');
ok(decision(S({ guard: true, taskbarIntersects: true, hasTopmost: true })) === 'None',
  '任务栏保护：已在任务栏之上 -> 保持不降层');
ok(decision(S({ guard: true, taskbarIntersects: true, behindTaskbar: true, yieldAbove: true, obscurer: true, ceiling: true })) === 'RaiseBelowCeiling',
  '任务栏保护+原生菜单开着 -> 不抢 TOPMOST，只抬到菜单正下方');
ok(decision(S({ guard: true, taskbarIntersects: true, behindTaskbar: true, yieldAbove: true, hasTopmost: true, obscurer: true, ceiling: true })) === 'None',
  '任务栏保护+菜单开着+已 TOPMOST -> 等菜单关闭不先降层');
// 序列 G（P1-2）：坐任务栏+开始菜单/任务栏预览/浏览器 popup 让位，关闭后恢复
{
  // yield_above 判定：让位浮层/owned popup 重叠才算，任务栏本体/豁免/自身/不重叠不算
  ok(yieldAboveWin('Windows.UI.Core.CoreWindow') && yieldAboveWin('XamlExplorerHostIslandWindow'),
    '开始菜单/搜索浮层重叠 -> yield_above');
  ok(yieldAboveWin('TaskListThumbnailWnd') && yieldAboveWin('TaskListOverlayWnd'),
    '任务栏预览重叠 -> yield_above');
  ok(yieldAboveWin('Chrome_WidgetWin_1', { popupOwned: true }), '浏览器 owned popup 重叠 -> yield_above');
  ok(!yieldAboveWin('Shell_TrayWnd') && !yieldAboveWin('Shell_SecondaryTrayWnd'),
    '任务栏本体不算让位浮层（坐任务栏仍要压住它）');
  ok(!yieldAboveWin('tooltips_class32', { popupOwned: true }), '豁免类 owned popup 不算让位');
  ok(!yieldAboveWin('Chrome_WidgetWin_1', { popupOwned: true, overlay: true }), '桌宠自身/特效覆盖层不算让位');
  ok(!yieldAboveWin('Windows.UI.Core.CoreWindow', { overlaps: false }), '不重叠的开始菜单不阻止压任务栏');
  const sitting = over => S(Object.assign(
    { guard: true, taskbarIntersects: true, behindTaskbar: true, yieldAbove: true }, over));
  ok(decision(sitting({})) === 'None', '坐任务栏+开始菜单（TOPMOST 层）-> 不跳到开始菜单上面');
  ok(decision(sitting({ obscurer: true })) === 'RaiseNormalTop',
    '坐任务栏+开始菜单+浏览器遮挡 -> 只抬普通层顶部（仍在开始之下）');
  ok(decision(sitting({ obscurer: true, ceiling: true })) === 'RaiseBelowCeiling',
    '坐任务栏+任务栏预览/浏览器 popup（普通层天花板）-> 抬到浮层正下方');
  ok(decision(sitting({ ceiling: true })) === 'None', '坐任务栏+预览单独在上方 -> 不动作盖预览');
  ok(decision(sitting({ hasTopmost: true, obscurer: true, ceiling: true })) === 'None',
    '坐任务栏+让位浮层+已 TOPMOST 被压住 -> 等浮层关闭不先降层');
  ok(decision(sitting({ yieldAbove: false })) === 'RaiseTopmostTaskbar',
    '让位浮层关闭后 -> 恢复抬 TOPMOST 压任务栏');
  ok(decision(sitting({ yieldAbove: false, hasTopmost: true })) === 'RaiseTopmostTaskbar',
    '让位浮层关闭后（已 TOPMOST 被任务栏压住）-> 恢复抬 TOPMOST 压任务栏');
}
// 序列 F：吸附/拖拽/面板
ok(decision(S({ dockTopmost: true, obscurer: true })) === 'JustAboveDock', '吸附 TOPMOST 窗口 -> 精确贴其正上方');
ok(decision(S({ obscurer: true })) === 'RaiseNormalTop', '吸附普通窗口时普通窗口仍不能压住桌宠');
ok(decision(S({ dragging: true, obscurer: true })) === 'None', '拖拽途中不干扰层级');
ok(classify('Tauri Window', { ours: true }) === 'Ceiling', '设置面板作天花板，桌宠不盖面板');
ok(classify('Chrome_WidgetWin_1', { overlaps: false }) === 'Ignore', '不重叠的普通窗口不触发抬升');
// 交错旧口径（优先让位封顶）已被 stash11 取代：面板被任务管理器盖住时
// 封顶会让桌宠永久沉底，见文件末尾 stash11 序列。

console.log(`test_win_zorder_logic: ${n} assertions passed`);

// stash11 序列：面板开着被任务管理器盖住（天花板在遮挡之下）-> 不封顶抬普通层顶部
{
  const sum = summarize(['Ceiling', 'Obscurer']);
  ok(sum.obscurer && sum.ceiling === null, 'stash11 面板被盖住时天花板不封顶');
  ok(decision(S({ obscurer: true, ceiling: sum.ceiling !== null })) === 'RaiseNormalTop',
    'stash11 桌宠抬普通层顶部不被任务管理器永久压住');
  ok(decision(S({ guard: true, taskbarIntersects: true, hasTopmost: true, topmostObscurer: true })) === 'RaiseTopmostTaskbar',
    'stash11 置顶任务管理器压住已 TOPMOST 桌宠 -> 层内重抬');
  ok(decision(S({ topmostObscurer: true })) === 'None', 'stash11 关置顶不跨层压置顶窗口');
}
