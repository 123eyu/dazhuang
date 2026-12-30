// 暂存抽屉（独立小窗，贴大壮侧边）：全部/文字/图片，点条目复制回剪贴板并关闭。
// 关闭时清空 DOM 释放缩略图内存；列表数据只在打开期间持有。
import { bridge } from './bridge.js';
import { filterStashItems, stashTimeLabel, applyStashSelect, selectAllStash, stashDragPayload, dragOutSuppressUntil, isDragOutClickSuppressed } from './shared/stash_logic.js';
import { esc } from './shared/modal.js';

const root = document.getElementById('stash-root');
let items = [];
let tab = 'all';
let vaultItems = null; // null=未解锁/未加载
let sel = 0;
let picked = { selected: [], anchor: null }; // Ctrl/Shift 多选（stash9）
let dragOutSuppressExpiry = 0; // 拖出结束后的误复制抑制过期时刻（stash10）
let dragOutCleanup = null;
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
  return tab === 'vault' ? [] : filterStashItems(items, tab, '');
}

function vaultBody() {
  if (vaultItems === null) {
    return `<div class="empty">密码本已锁定<br>
      <input id="vault-pw" type="password" placeholder="主密码" style="margin:10px 0;padding:7px 10px;border-radius:8px;border:1px solid #ccc;width:170px">
      <br><button id="vault-unlock" style="padding:7px 18px;border-radius:8px;border:0;background:#e8730c;color:#fff;cursor:pointer">解锁</button>
      <div id="vault-err" style="color:#c0392b;font-size:12px;margin-top:8px"></div>
      <div style="font-size:11.5px;margin-top:6px">忘主密码无法找回；首次使用到管理页设置</div></div>`;
  }
  if (!vaultItems.length) return '<div class="empty">密码本是空的<br>到管理页添加条目</div>';
  return vaultItems.map(it => `
    <div class="item" data-vid="${esc(it.id)}">
      <div class="body">
        <div class="text">${esc(it.name || '(未命名)')}</div>
        <div class="meta">${esc(it.account || '')} · 密码 ${'•'.repeat(Math.min(it.pw_len || 0, 16))}</div>
      </div>
      <div class="ops">
        <button data-vop="account" title="复制账号">账号</button>
        <button data-vop="password" title="复制密码">密码</button>
      </div>
    </div>`).join('');
}

async function refreshVault() {
  const st = await bridge.vaultStatus();
  if (!st.exists || !st.unlocked) { vaultItems = null; render(); return; }
  const data = await bridge.vaultList();
  vaultItems = data ? (data.items || []) : null;
  render();
}

function render() {
  const list = visible();
  if (sel >= list.length) sel = Math.max(0, list.length - 1);
  const textN = items.filter(i => i.kind === 'text').length;
  const imgN = items.filter(i => i.kind === 'image').length;
  let body = '';
  if (tab === 'vault') {
    body = vaultBody();
  } else if (!list.length) {
    body = `<div class="empty">暂存箱是空的<br>复制文字或图片会自动存进来<br>也可以把图片文件拖到大壮身上</div>`;
  } else if (tab === 'image') {
    body = `<div class="grid">${list.map((it, i) => `
      <div class="cell ${i === sel ? 'sel' : ''}" data-id="${esc(it.id)}" data-i="${i}" title="${esc(it.name || '图片')} ${it.w}×${it.h}">
        <img src="${it.thumb || ''}" alt="" draggable="false">
        ${it.pinned ? '<span class="pin">★</span>' : ''}${picked.selected.includes(it.id) ? '<span class="check">✓</span>' : ''}
        <span class="badge">${stashTimeLabel(it.ts)}</span>
      </div>`).join('')}</div>`;
  } else {
    body = list.map((it, i) => it.kind === 'image' ? `
      <div class="item ${i === sel ? 'sel' : ''}" data-id="${esc(it.id)}" data-i="${i}">
        <img src="${it.thumb || ''}" alt="" draggable="false" style="width:44px;height:44px;object-fit:cover;border-radius:8px;flex:none">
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
        <span class="count">文字 ${textN} · 图片 ${imgN}${picked.selected.length ? ` · 已选 ${picked.selected.length}` : ''}</span>
        <span class="spacer"></span>
        <button class="icon-btn" id="btn-manage" title="打开管理页">⚙</button>
        <button class="icon-btn" id="btn-close" title="关闭 (Esc)">✕</button>
      </div>
      <div class="tabs" role="tablist">
        ${[['all', '全部'], ['text', '文字'], ['image', '图片'], ['vault', '密码']].map(([k, n]) =>
          `<button role="tab" data-tab="${k}" class="${tab === k ? 'active' : ''}">${n}</button>`).join('')}
      </div>
      <div class="list" id="list">${body}</div>
      <div class="foot"><span>${tab === 'vault' ? '复制后自动清剪贴板，不回流暂存箱' : '点击直接粘贴到光标处（可在管理页关闭）'}</span><span>↑↓ 选择 · Enter 复制</span></div>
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
  // 点击直达粘贴（stash11）：复制后恢复目标窗口焦点并 Ctrl+V 到光标处；
  // 开关关/目标失效时 Rust 只复制并返回原因，抽屉由 Rust 关闭时不重复关
  const res = await bridge.stashCopyPaste(it.id);
  if (res === 'pasted') return; // 已粘贴到目标窗口，抽屉已关
  if (res === 'copied-no-target') return; // 已复制，桌宠气泡提示手动粘贴
  if (res === 'copied') {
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
    btn.addEventListener('click', () => {
      tab = btn.dataset.tab; sel = 0; picked = { selected: [], anchor: null };
      if (tab === 'vault') refreshVault(); else render();
    });
  });
  const vUnlock = root.querySelector('#vault-unlock');
  if (vUnlock) {
    const doUnlock = async () => {
      const err = await bridge.vaultUnlock(root.querySelector('#vault-pw').value);
      if (err) { root.querySelector('#vault-err').textContent = err; return; }
      refreshVault();
    };
    vUnlock.addEventListener('click', doUnlock);
    root.querySelector('#vault-pw').addEventListener('keydown', e => { if (e.key === 'Enter') doUnlock(); });
  }
  root.querySelectorAll('[data-vid]').forEach(el => {
    el.querySelectorAll('[data-vop]').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        const err = await bridge.vaultCopy(el.dataset.vid, btn.dataset.vop);
        if (err) { toast(err); refreshVault(); return; }
        toast('已复制，稍后自动清');
        setTimeout(() => bridge.stashCloseDrawer(), 500);
      });
    });
  });
  root.querySelectorAll('[data-id]').forEach(el => {
    el.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('[data-op]')) return;
      // 关原生拖拽/文本选中：原生 img 拖拽只带单张缩略图，会抢掉 OLE 多文件拖出（stash10）
      e.preventDefault();
      if (dragOutCleanup) dragOutCleanup();
      const startX = e.clientX, startY = e.clientY;
      const dragId = el.dataset.id;
      let started = false;
      const cleanup = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', cleanup);
        window.removeEventListener('blur', cleanup);
        if (dragOutCleanup === cleanup) dragOutCleanup = null;
      };
      const onMove = async ev => {
        if (started || Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        started = true;
        const payload = stashDragPayload(visible(), picked.selected, dragId);
        try {
          const dropped = await bridge.stashDragOut(payload.ids);
          if (dropped) toast(`已拖出 ${payload.ids.length} 条`);
        } catch (err) { toast(String(err)); }
        finally {
          cleanup();
          dragOutSuppressExpiry = dragOutSuppressUntil(Date.now());
        }
      };
      dragOutCleanup = cleanup;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', cleanup);
      window.addEventListener('blur', cleanup);
    });
    el.addEventListener('dragstart', e => e.preventDefault());
    el.addEventListener('click', async e => {
      if (isDragOutClickSuppressed(dragOutSuppressExpiry, Date.now())) return;
      if ((e.ctrlKey || e.metaKey || e.shiftKey) && !e.target.closest('[data-op]')) {
        const ids = visible().map(x => x.id);
        picked = applyStashSelect(picked, ids, Number(el.dataset.i) || 0,
          { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
        render();
        return;
      }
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
  if (e.key === 'Escape') {
    if (picked.selected.length) { picked = { selected: [], anchor: null }; render(); return; }
    bridge.stashCloseDrawer(); return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && tab !== 'vault'
      && !e.target.closest('input')) {
    e.preventDefault();
    picked = selectAllStash(visible().map(x => x.id));
    render();
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    sel = Math.min(Math.max(0, sel + (e.key === 'ArrowDown' ? 1 : -1)), Math.max(0, list.length - 1));
    render();
    const el = root.querySelector(`[data-i="${sel}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    copyItem(list[sel]);
  } else if (['1', '2', '3', '4'].includes(e.key) && !e.target.closest('input')) {
    tab = ['all', 'text', 'image', 'vault'][Number(e.key) - 1];
    sel = 0;
    if (tab === 'vault') refreshVault(); else render();
  }
});

async function boot() {
  try { await bridge.init(); } catch (_) { /* 忽略 */ }
  bridge.on('stash-open', () => { sel = 0; picked = { selected: [], anchor: null }; refresh(); });
  bridge.on('stash-changed', () => refresh());
  bridge.on('stash-closed', () => {
    // 关抽屉释放缩略图与列表内存，不常驻
    items = [];
    vaultItems = null;
    picked = { selected: [], anchor: null };
    root.innerHTML = '';
  });
  refresh();
}
boot();
