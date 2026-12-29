// 暂存页（仅桌面）：条目管理 + 开关/上限/入口定义 + 玩法说明。
// 安卓不显示此页（无剪贴板监听权限，长按面板行为不变）。
import { bridge } from '../bridge.js';
import {
  PS, esc, toast, scheduleSave, save, bindSwitches, switchHtml,
  cancelHotkeyCapture, normalizeHotkey, openModalDialog,
} from './store.js';
import { filterStashItems, stashTimeLabel, normalizeStashMax } from '../shared/stash_logic.js';

let stashItems = [];
let stashTab = 'all';
let stashQuery = '';
let stashDir = '';

function itemsHtml() {
  const list = filterStashItems(stashItems, stashTab, stashQuery);
  if (!list.length) {
    return `<div style="padding:28px 12px;text-align:center;color:rgb(var(--ink-2));font-size:13px;line-height:1.7">
      ${stashItems.length ? '没有符合筛选的条目' : '暂存箱是空的<br>复制文字或图片会自动存进来，也可以把图片文件拖到大壮身上'}</div>`;
  }
  return list.map(it => `
    <div class="row" style="align-items:flex-start">
      ${it.kind === 'image'
        ? `<img src="${it.thumb || ''}" alt="" style="width:52px;height:52px;object-fit:cover;border-radius:9px;flex:none;border:1px solid rgb(var(--line))">`
        : ''}
      <div class="grow" style="min-width:0">
        <div style="font-size:13px;line-height:1.5;word-break:break-all;white-space:pre-wrap;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${esc(it.kind === 'image' ? (it.name || '图片') : (it.text || ''))}</div>
        <div class="desc">${it.kind === 'image' ? `${it.w}×${it.h} · ` : ''}${stashTimeLabel(it.ts)}${it.pinned ? ' · ★ 置顶' : ''}${it.source === 'shot' ? ' · 截图' : it.source === 'drop' ? ' · 拖入' : ''}</div>
      </div>
      <div style="display:flex;gap:4px;flex:none">
        ${it.kind === 'text' ? `<button class="btn ghost" data-op="remind" data-id="${esc(it.id)}" title="用这条文字加提醒">提醒</button>` : ''}
        <button class="btn ghost" data-op="copy" data-id="${esc(it.id)}">复制</button>
        <button class="btn ghost" data-op="pin" data-id="${esc(it.id)}">${it.pinned ? '取消置顶' : '置顶'}</button>
        <button class="btn ghost" data-op="del" data-id="${esc(it.id)}">删除</button>
      </div>
    </div>`).join('');
}

export function renderStash() {
  return {
    html() {
      const p = PS.cfg.pet;
      const on = p.stash_enabled !== 0;
      return `
      <div class="section setting-group">
        <div class="section-title">暂存箱</div>
        <div class="row"><div class="grow"><div class="label">启用暂存箱</div>
          <div class="desc">自动暂存复制的文字与图片，点条目复制回去。内容只存在本机 stash 文件夹，不进 pet.ini；Windows 上密码管理器标记的敏感内容、Excel 表格不入箱（macOS 靠暂停监听）</div></div>
          ${switchHtml(on, 'stash_enabled')}</div>
        <div class="row"><div class="grow"><div class="label">暂停自动监听</div>
          <div class="desc">暂停后复制不再入箱（托盘菜单也能暂停/恢复）</div></div>
          ${switchHtml(!!p.stash_paused, 'stash_paused', !on)}</div>
        <div class="grid2">
          <div class="row"><div class="grow"><div class="label">暂存文字</div></div>${switchHtml(p.stash_text !== 0, 'stash_text', !on)}</div>
          <div class="row"><div class="grow"><div class="label">暂存图片</div></div>${switchHtml(p.stash_image !== 0, 'stash_image', !on)}</div>
          <div class="row"><div class="grow"><div class="label">截图自动入箱</div></div>${switchHtml(p.stash_shot !== 0, 'stash_shot', !on)}</div>
          <div class="row"><div class="grow"><div class="label">圆环加「暂存」扇区</div></div>${switchHtml(!!p.stash_ring, 'stash_ring', !on)}</div>
        </div>
        <div class="row"><div class="grow"><div class="label">最高存储文字（条）</div>
          <div class="desc">默认 20，超限删最旧的未置顶；上限自设不钳制，填 0 表示不保留未置顶文字</div></div>
          <input class="input num-inline" type="number" id="stash-text-max" min="0" step="1" value="${normalizeStashMax(p.stash_text_max, 20)}" aria-label="最高存储文字条数"></div>
        <div class="row"><div class="grow"><div class="label">最高存储图片（张）</div>
          <div class="desc">默认 10，超限删最旧的未置顶；置顶永不自动删除</div></div>
          <input class="input num-inline" type="number" id="stash-image-max" min="0" step="1" value="${normalizeStashMax(p.stash_image_max, 10)}" aria-label="最高存储图片张数"></div>
        <div class="row"><div class="grow"><div class="label">暂存抽屉快捷键</div>
          <div class="desc">默认 Alt+V；清空输入框并保存可禁用。右键/中键动作在「设置」页定义</div></div>
          <input class="input" id="stashkey" readonly value="${esc(p.stash_key || '')}" style="width:126px" aria-label="暂存抽屉快捷键">
          <button class="btn" id="stashkey-cap">修改</button>
          <button class="btn ghost" id="stashkey-clear">禁用</button>
        </div>
        <div class="row"><div class="grow"><div class="label">打开抽屉</div>
          <div class="desc">贴在大壮旁边弹出，点条目复制并关闭；Esc 或点外面关闭</div></div>
          <button class="btn primary" id="stash-open-now" ${on ? '' : 'disabled'}>打开暂存抽屉</button>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">截图</div>
        <div class="row"><div class="grow"><div class="label">启用截图功能</div>
          <div class="desc">默认关闭；开启后可使用截图快捷键与「立即截图」，截图完成自动入暂存箱（受上方「截图自动入箱」开关控制）；工具栏「图钉」可把选区钉在屏幕上置顶拖动</div></div>${switchHtml(!!p.shot_enabled, 'shot_enabled')}</div>
        <div class="row" id="shot-key-row" style="opacity:${p.shot_enabled ? 1 : 0.52}"><div class="grow"><div class="label">截图快捷键</div>
          <div class="desc">框选、标注、文字、马赛克、图钉钉图与自定义保存路径</div></div>
          <input class="input" id="shotkey" readonly value="${esc(p.shot_key || 'Ctrl+Alt+S')}" style="width:126px" aria-label="截图快捷键">
          <button class="btn" id="shotkey-cap" ${p.shot_enabled ? '' : 'disabled'}>修改</button>
          <button class="btn primary" id="shot-now" ${p.shot_enabled ? '' : 'disabled'}>立即截图</button>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">已暂存 <span id="stash-count" style="font-weight:400;color:rgb(var(--ink-2))"></span></div>
        <div class="row" style="gap:8px">
          <div class="tabs" style="display:flex;gap:6px">
            ${[['all', '全部'], ['text', '文字'], ['image', '图片']].map(([k, n]) =>
              `<button class="btn ${stashTab === k ? 'primary' : 'ghost'}" data-stab="${k}">${n}</button>`).join('')}
          </div>
          <input class="input" id="stash-search" placeholder="搜索文字/图片名" value="${esc(stashQuery)}" style="flex:1" aria-label="搜索暂存条目">
        </div>
        <div id="stash-items"><div style="padding:18px;text-align:center;color:rgb(var(--ink-2));font-size:13px">加载中…</div></div>
        <div class="row">
          <div class="grow"><div class="desc" id="stash-dir"></div></div>
          <button class="btn ghost" id="stash-clear-unpinned">清空未置顶</button>
          <button class="btn ghost" id="stash-clear-all">全部清空</button>
        </div>
      </div>
      <div class="section setting-group">
        <div class="section-title">玩法说明</div>
        <div style="font-size:13px;line-height:1.8;color:rgb(var(--ink-2))">
          复制文字/图片自动入箱（同内容只更新时间，不重复存）；截图完成自动入箱；
          把 png/jpg/bmp 图片文件拖到大壮身上松手也能存。<br>
          打开抽屉：快捷键、中键点大壮、右键（在设置页把右键动作改成「打开暂存抽屉」）、
          圆环「暂存」扇区（需开启）、托盘菜单「暂存箱」。<br>
          点条目复制回剪贴板；文字条目可直接加提醒；置顶条目不被上限淘汰。
          复制后点大壮照常戳头拖拽，不会被暂存提示吃掉。
        </div>
      </div>`;
    },
    bind(scope) {
      const refreshList = async () => {
        const data = await bridge.stashList();
        stashItems = (data && data.items) || [];
        stashDir = (data && data.dir) || '';
        const box = scope.querySelector('#stash-items');
        if (!box) return; // 已切页
        box.innerHTML = itemsHtml();
        const cnt = scope.querySelector('#stash-count');
        if (cnt) {
          const t = stashItems.filter(i => i.kind === 'text').length;
          const im = stashItems.filter(i => i.kind === 'image').length;
          cnt.textContent = `文字 ${t} · 图片 ${im}`;
        }
        const dirEl = scope.querySelector('#stash-dir');
        if (dirEl && stashDir) dirEl.textContent = `存储位置：${stashDir}`;
        box.querySelectorAll('[data-op]').forEach(btn => {
          btn.addEventListener('click', async () => {
            const it = stashItems.find(x => x.id === btn.dataset.id);
            if (!it) return;
            const op = btn.dataset.op;
            if (op === 'copy') toast(await bridge.stashCopy(it.id) ? '已复制到剪贴板' : '复制失败');
            else if (op === 'pin') { await bridge.stashPin(it.id, !it.pinned); refreshList(); }
            else if (op === 'del') { await bridge.stashDelete(it.id); refreshList(); }
            else if (op === 'remind') {
              await bridge.setPanelPrefill(it.text || '');
              bridge.emit('panel-cmd', { cmd: 'prefill-remind', text: it.text || '' });
            }
          });
        });
      };
      PS._stashRefresh = refreshList;
      refreshList();

      bindSwitches(scope, (tag, val) => {
        PS.cfg.pet[tag] = val ? 1 : 0;
        if (tag === 'shot_enabled') {
          const on = !!PS.cfg.pet.shot_enabled;
          const row = scope.querySelector('#shot-key-row');
          const capBtn = scope.querySelector('#shotkey-cap');
          const shotBtn = scope.querySelector('#shot-now');
          if (row) row.style.opacity = on ? '1' : '0.52';
          if (capBtn) capBtn.disabled = !on;
          if (shotBtn) shotBtn.disabled = !on;
          if (!on && PS.captureHotkey) {
            cancelHotkeyCapture();
            if (capBtn) capBtn.textContent = '修改';
          }
        }
        scheduleSave();
        if (tag === 'stash_enabled' || tag === 'stash_paused') {
          // 总开关/暂停变化后重绘置灰状态
          setTimeout(() => { if (PS.page === 'stash') import('./store.js').then(m => m.render()); }, 60);
        }
      });
      const bindMax = (id, key, dflt) => {
        const el = scope.querySelector(id);
        if (!el) return;
        el.addEventListener('change', () => {
          const v = normalizeStashMax(el.value, dflt);
          el.value = v;
          PS.cfg.pet[key] = v;
          scheduleSave();
          setTimeout(refreshList, 500); // 保存后 Rust 按新上限淘汰，刷新列表
        });
      };
      bindMax('#stash-text-max', 'stash_text_max', 20);
      bindMax('#stash-image-max', 'stash_image_max', 10);

      scope.querySelectorAll('[data-stab]').forEach(btn => {
        btn.addEventListener('click', () => {
          stashTab = btn.dataset.stab;
          scope.querySelectorAll('[data-stab]').forEach(b => {
            b.className = 'btn ' + (b.dataset.stab === stashTab ? 'primary' : 'ghost');
          });
          const box = scope.querySelector('#stash-items');
          if (box) { box.innerHTML = itemsHtml(); refreshList(); }
        });
      });
      const search = scope.querySelector('#stash-search');
      if (search) search.addEventListener('input', () => {
        stashQuery = search.value;
        const box = scope.querySelector('#stash-items');
        if (box) box.innerHTML = itemsHtml();
        // 搜索重绘后按钮事件需重绑：走 refreshList 统一绑定（数据不变）
        refreshList();
      });
      const clearBtn = (id, keepPinned, title) => {
        const el = scope.querySelector(id);
        if (!el) return;
        el.addEventListener('click', () => {
          openModalDialog({
            title,
            bodyHtml: `<p style="margin:0;font-size:13px">确定${title}吗？图片文件会一并删除，不能恢复。</p>`,
            footHtml: '<button type="button" class="btn ghost" id="sc-cancel" autofocus>取消</button><button type="button" class="btn danger" id="sc-ok">确认清空</button>',
            onMount(dlg) {
              dlg.querySelector('#sc-cancel').addEventListener('click', () => dlg.close('cancel'));
              dlg.querySelector('#sc-ok').addEventListener('click', async () => {
                dlg.close('ok');
                await bridge.stashClear(keepPinned);
                refreshList();
              });
            },
          });
        });
      };
      clearBtn('#stash-clear-unpinned', true, '清空未置顶条目');
      clearBtn('#stash-clear-all', false, '全部清空暂存箱');

      const openNow = scope.querySelector('#stash-open-now');
      if (openNow) openNow.addEventListener('click', async () => {
        await bridge.closePanel();
        setTimeout(() => bridge.stashOpenDrawer(), 200);
      });

      const shk = scope.querySelector('#shotkey');
      const shcap = scope.querySelector('#shotkey-cap');
      const shotNowBtn = scope.querySelector('#shot-now');
      if (shotNowBtn) shotNowBtn.addEventListener('click', () => {
        if (!PS.cfg.pet.shot_enabled) return;
        bridge.closePanel();
        setTimeout(() => bridge.startShot(), 260);
      });
      if (shk && shcap) shcap.addEventListener('click', () => {
        cancelHotkeyCapture();
        PS.captureHotkey = true;
        shcap.textContent = '请按组合键…';
        const onKey = async e => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') { cancelHotkeyCapture(); shcap.textContent = '修改'; return; }
          const { mods, name } = normalizeHotkey(e);
          if (!name) return;
          if (!mods.length) { toast('请至少包含一个修饰键'); return; }
          const accel = [...mods, name].join('+');
          if (accel === PS.cfg.pet.hide_key || accel === PS.cfg.pet.stash_key) {
            toast('与已有快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          shcap.textContent = '修改';
          const prev = PS.cfg.pet.shot_key;
          const ok = await bridge.registerShotHotkey(accel);
          if (!ok) {
            shk.value = prev || 'Ctrl+Alt+S';
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          shk.value = accel;
          PS.cfg.pet.shot_key = accel;
          save();
          toast('截图快捷键已更新：' + accel);
        };
        PS.hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });

      const sk = scope.querySelector('#stashkey');
      const scap = scope.querySelector('#stashkey-cap');
      const sclear = scope.querySelector('#stashkey-clear');
      if (sclear) sclear.addEventListener('click', async () => {
        await bridge.registerStashHotkey('');
        PS.cfg.pet.stash_key = '';
        if (sk) sk.value = '';
        save();
        toast('暂存快捷键已禁用');
      });
      if (sk && scap) scap.addEventListener('click', () => {
        cancelHotkeyCapture();
        PS.captureHotkey = true;
        scap.textContent = '请按组合键…';
        const onKey = async e => {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') { cancelHotkeyCapture(); scap.textContent = '修改'; return; }
          const { mods, name } = normalizeHotkey(e);
          if (!name) return;
          if (!mods.length) { toast('请至少包含一个修饰键'); return; }
          const accel = [...mods, name].join('+');
          if (accel === PS.cfg.pet.hide_key || accel === PS.cfg.pet.shot_key) {
            toast('与已有快捷键相同，请换一个组合');
            return;
          }
          cancelHotkeyCapture();
          scap.textContent = '修改';
          const prev = PS.cfg.pet.stash_key;
          const ok = await bridge.registerStashHotkey(accel);
          if (!ok) {
            sk.value = prev || '';
            toast('快捷键注册失败，可能已被系统或其它软件占用');
            return;
          }
          sk.value = accel;
          PS.cfg.pet.stash_key = accel;
          save();
          toast('暂存快捷键已更新：' + accel);
        };
        PS.hotkeyHandler = onKey;
        document.addEventListener('keydown', onKey, true);
      });
    },
  };
}
