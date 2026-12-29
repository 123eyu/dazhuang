// 截图钉图小窗：置顶贴原位置，拖动任意挪、滚轮缩放、双击/右键/✕关闭，关窗释放图片
const root = document.getElementById('pin-root');
const img = document.getElementById('pin-img');
const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);

async function closePin() {
  img.removeAttribute('src'); // 先断引用释放解码图
  try { await invoke('pin_close'); } catch (_) { /* 窗已销毁 */ }
}
document.getElementById('pin-close').addEventListener('click', e => {
  e.stopPropagation();
  closePin();
});
root.addEventListener('dblclick', e => { e.preventDefault(); closePin(); });
root.addEventListener('contextmenu', e => { e.preventDefault(); closePin(); });
let zoomAt = 0;
root.addEventListener('wheel', e => {
  e.preventDefault();
  const now = performance.now();
  if (now - zoomAt < 40) return; // 滚轮节流，避免连发 IPC
  zoomAt = now;
  invoke('pin_zoom', { dir: e.deltaY < 0 ? 1 : -1 }).catch(() => {});
}, { passive: false });

invoke('pin_take').then(url => {
  if (url) img.src = url;
  else closePin();
}).catch(() => closePin());
