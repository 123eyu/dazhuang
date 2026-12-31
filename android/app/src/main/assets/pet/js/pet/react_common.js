// 头部互动（interact）与事件互动（reactions）共用助手单源（stash32）：
// 两处曾各写一份同名 cfg/flags/计数/台词，口径靠人记同步。
import { engine, S, now, IS_MAIN } from './state.js';
import { normalizeInteractConfig, pickInteractLine } from '../shared/interact_logic.js';

/** 当前生效互动配置（每次读 S.cfg，面板改完保存即时生效不用重启）。 */
export function interactCfg() {
  return normalizeInteractConfig(S.cfg && S.cfg.pet && S.cfg.pet.interact);
}

/** 互动抑制判定基础 flags；各调用方以 extra 补自己的字段（形状不变）。 */
export function baseInteractFlags(extra = {}) {
  return {
    isMain: IS_MAIN,
    ready: S.ready,
    hidden: S.hidden,
    autoHidden: S.autoHidden,
    remind: !!S.remind,
    show: !!S.show,
    peek: !!S.peek,
    phys: !!S.phys,
    hoverPreview: !!S.hoverPreview,
    ...extra,
  };
}

export function bumpStat(key) {
  if (!S.cfg || !S.cfg.stat) return;
  S.cfg.stat[key] = (S.cfg.stat[key] || 0) + 1;
  S.dirty = true;
}

/** 按类别抽一句台词冒气泡（用户设定 > 角色包 > 全局默认，bubble 关不冒）。 */
export function sayInteract(cat, dur, nx, ny, t = now()) {
  const cfg = interactCfg();
  if (!cfg.bubble) return;
  const text = pickInteractLine(cfg.lines, S.charSpec && S.charSpec.interactLines, cat);
  if (text) engine.sayBubble(text, dur, nx, ny, t);
}

/** 硬状态 busy（重载/拖拽/抛飞/提醒/演出/预览）：主循环守护与 react
 *  看门狗共用；主循环另把动作淡化与预览保持期算 busy，看门狗不算。 */
export function hardStateBusy({ includeBlend = false, t = null } = {}) {
  return !!(S.reloading || (includeBlend && engine.blend) || S.dragging || S.phys
    || S.remind || S.show || S.hoverPreview
    || (t !== null && S.previewUntil && t < S.previewUntil));
}
