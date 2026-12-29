// 暂存抽屉（独立小窗，贴大壮侧边）：全部/文字/图片，点条目复制回剪贴板并关闭。
// 关闭时清空 DOM 释放缩略图内存；列表数据只在打开期间持有。
import { bridge } from './bridge.js';
import { filterStashItems, stashTimeLabel } from './shared/stash_logic.js';
import { esc } from './shared/modal.js';

const root = document.getElementById('stash-root');
let items = [];
let tab = 'all';
let sel = 0;
let toastTimer = 0;

function toast(msg) {
  const el = root.querySelector('.toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

function visible() {
  return filterStashItems(items, tab, '');
}

function render() {
  const list = visible();
  if (sel >= list.length) sel = Math.max(0, list.length - 1);
  const textN = items.filter(i => i.kind === 'text').length;
  const imgN = items.filter(i => i.kind === 'image').length;
  let body = '';
  if (!list.length) {
    body = `<div class="empty">暂存箱是空的<br>复制文字或图片会自动存进来<br>也可以把图片文件拖到大壮身上</div>`;
  } else if (tab === 'image') {
    body = `<div class="grid">${list.map((it, i) => `
      <div class="cell ${i === sel ? 'sel' : ''}" data-id="${esc(it.id)}" data-i="${i}" title="${esc(it.name || '图片')} ${it.w}×${it.h}">
        <img src="${it.thumb || ''}" alt="">
        ${it.pinned ? '<span class="pin">★</span>' : ''}
        <span class="badge">${stashTimeLabel(it.ts)}</span>
      </div>`).join('')}</div>`;
  } else {
    body = list.map((it, i) => it.kind === 'image' ? `
      <div class="item ${i === sel ? 'sel' : ''}" data-id="${esc(it.id)}" data-i="${i}">
        <img src="${it.thumb || ''}" alt="" style="width:44px;height:44px;object-fit:cover;border-radius:8px;flex:none">
        <div class="body">
          <div class="text">${esc(it.name || '图片')}</div>
          <div class="meta">${it.w}×${it.h} · ${stashTimeLabel(it.ts)} ${it.pinned ? '<span class="pin">★ 置顶</span>' : ''}</div>
        </div>
        <div class="ops">
          <button data-op="pin" title="${it.pinned ? '取消置顶' : '置顶'}">★</button>
          <button data-op="del" title="删除">✕</button>
        </div>
      </div>` : `
      <div class="item ${i === sel ? 'sel' : ''}" data-id="${esc(it.id)}" data-i="${i}">
        <div class="body">
          <div class="text">${esc(it.text || '')}</div>
          <div class="meta">${stashTimeLabel(it.ts)} ${it.pinned ? '<span class="pin">★ 置顶</span>' : ''}</div>
        </div>
        <div class="ops">
          <button data-op="remind" title="加提醒">⏰</button>
          <button data-op="pin" title="${it.pinned ? '取消置顶' : '置顶'}">★</button>
          <button data-op="del" title="删除">✕</button>
        </div>
      </div>`).join('');
  }
  root.innerHTML = `
    <div class="drawer">
      <div class="head" id="drag-head" title="拖动移动抽屉">
        <span class="title">暂存箱</span>
        <span class="count">文字 ${textN} · 图片 ${imgN}</span>
        <span class="spacer"></span>
        <button class="icon-btn" id="btn-manage" title="打开管理页">⚙</button>
        <button class="icon-btn" id="btn-close" title="关闭 (Esc)">✕</button>
      </div>
      <div class="tabs" role="tablist">
        ${[['all', '全部'], ['text', '文字'], ['image', '图片']].map(([k, n]) =>
          `<button role="tab" data-tab="${k}" class="${tab === k ? 'active' : ''}">${n}</button>`).join('')}
      </div>
      <div class="list" id="list">${body}</div>
      <div class="foot"><span>点击复制回剪贴板</span><span>↑↓ 选择 · Enter 复制</span></div>
      <div class="toast"></div>
    </div>`;
  bind();
}

async function refresh() {
  const data = await bridge.stashList();
  items = (data && data.items) || [];
  render();
}

async function copyItem(it) {
  if (!it) return;
  const ok = await bridge.stashCopy(it.id);
  if (ok) {
    toast('已复制');
    setTimeout(() => bridge.stashCloseDrawer(), 180);
  } else {
    toast('复制失败');
  }
}

let dragging = false;
function bindDrag() {
  const head = root.querySelector('#drag-head');
  if (!head) return;
  head.addEventListener('mousedown', async e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    dragging = true;
    await bridge.stashDrawerDragging(true);
    try {
      const win = window.__TAURI__ && window.__TAURI__.window
        && window.__TAURI__.window.getCurrentWindow();
      if (win && win.startDragging) await win.startDragging();
    } catch (_) { /* 拖拽失败不影响使用 */ }
  });
}
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  setTimeout(() => bridge.stashDrawerDragging(false), 350);
});

function bind() {
  bindDrag();
  root.querySelector('#btn-close').addEventListener('click', () => bridge.stashCloseDrawer());
  root.querySelector('#btn-manage').addEventListener('click', async () => {
    await bridge.stashCloseDrawer();
    bridge.openPanel('stash');
  });
  root.querySelectorAll('.tabs button').forEach(btn => {
    btn.addEventListener('click', () => { tab = btn.dataset.tab; sel = 0; render(); });
  });
  root.querySelectorAll('[data-id]').forEach(el => {
    el.addEventListener('click', async e => {
      const it = items.find(x => x.id === el.dataset.id);
      const opBtn = e.target.closest('[data-op]');
      if (opBtn && it) {
        e.stopPropagation();
        const op = opBtn.dataset.op;
        if (op === 'pin') { await bridge.stashPin(it.id, !it.pinned); refresh(); }
        else if (op === 'del') { await bridge.stashDelete(it.id); refresh(); }
        else if (op === 'remind') {
          await bridge.setPanelPrefill(it.text || '');
          await bridge.stashCloseDrawer();
          bridge.openPanel('remind');
        }
        return;
      }
      copyItem(it);
    });
    el.addEventListener('mouseenter', () => {
      sel = Number(el.dataset.i) || 0;
      root.querySelectorAll('[data-id]').forEach(x =>
        x.classList.toggle('sel', Number(x.dataset.i) === sel));
    });
  });
}

document.addEventListener('keydown', e => {
  const list = visible();
  if (e.key === 'Escape') { bridge.stashCloseDrawer(); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    sel = Math.min(Math.max(0, sel + (e.key === 'ArrowDown' ? 1 : -1)), Math.max(0, list.length - 1));
    render();
    const el = root.querySelector(`[data-i="${sel}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    copyItem(list[sel]);
  } else if (e.key === '1' || e.key === '2' || e.key === '3') {
    tab = ['all', 'text', 'image'][Number(e.key) - 1];
    sel = 0;
    render();
  }
});

async function boot() {
  try { await bridge.init(); } catch (_) { /* 忽略 */ }
  bridge.on('stash-open', () => { sel = 0; refresh(); });
  bridge.on('stash-changed', () => refresh());
  bridge.on('stash-closed', () => {
    // 关抽屉释放缩略图与列表内存，不常驻
    items = [];
    root.innerHTML = '';
  });
  refresh();
}
boot();
