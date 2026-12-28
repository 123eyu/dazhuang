// 修复C: 全屏/隐藏懒帧暂停接线 + pet.ini 合并节流(至少2秒批量落盘,退出强制flush)
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  CONFIG_SAVE_THROTTLE_SEC, persistDelaySec, maxConfigWritesPerHour,
  snapshotUnchanged,
} from '../src/js/shared/persist_logic.js';
let n = 0; const ok = (name, c) => { assert(c, name); n++; };
const eq = (a, b, name) => { assert.deepStrictEqual(a, b, name); n++; };
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');

// ---------- 合并节流纯逻辑 ----------
eq(CONFIG_SAVE_THROTTLE_SEC, 2, '合并节流间隔2s');
eq(persistDelaySec(100, -Infinity), 0, '从未写过立即写(首写不等窗口)');
eq(persistDelaySec(100, null), 0, 'lastWrite为空立即写');
eq(persistDelaySec(102, 100), 0, '满2s立即写');
eq(persistDelaySec(103, 100), 0, '超2s立即写');
eq(persistDelaySec(101, 100), 1, '差1s等1s');
eq(persistDelaySec(100.5, 100), 1.5, '差0.5s等1.5s');
eq(persistDelaySec(99, 100), 2, '时钟回拨等待钳制到一个间隔');
eq(persistDelaySec(NaN, 100), 0, '坏now不推迟');
eq(persistDelaySec(101, 100, 0), 0, '坏间隔不推迟');
eq(persistDelaySec(101, 100, 1.2), 0.19999999999999996, '旧1.2s口径可复现');

// ---------- 量化: 连续真变化最高写盘频率 ----------
eq(maxConfigWritesPerHour(1.2), 3000, '旧: 最高3000次/小时(0.83次/秒)');
eq(maxConfigWritesPerHour(), 1800, '新: 最高1800次/小时(0.5次/秒)');
ok(Math.abs(1 / CONFIG_SAVE_THROTTLE_SEC - 0.5) < 1e-9, '新最高0.5次/秒');

// 模拟调度器: 变化每0.1s一次持续60s,窗口内变化并入同一次落盘
function simulateWrites(intervalSec, seconds = 60) {
  const writes = [];
  let lastWrite = -Infinity;
  let pendingFlushAt = null;
  for (let i = 0; i < seconds * 10; i++) {
    const t = i / 10;
    if (pendingFlushAt !== null && t >= pendingFlushAt - 1e-9) {
      writes.push(pendingFlushAt);
      lastWrite = pendingFlushAt;
      pendingFlushAt = null;
    }
    const delay = persistDelaySec(t, lastWrite, intervalSec);
    if (delay <= 0) { writes.push(t); lastWrite = t; }
    else if (pendingFlushAt === null) pendingFlushAt = t + delay;
  }
  return writes;
}
const oldWrites = simulateWrites(1.2);
const newWrites = simulateWrites(CONFIG_SAVE_THROTTLE_SEC);
ok(oldWrites.length >= 49 && oldWrites.length <= 51,
  `旧1.2s: 60s连续变化约50次写盘(实际${oldWrites.length})`);
ok(newWrites.length >= 29 && newWrites.length <= 31,
  `新2s: 60s连续变化约30次写盘(实际${newWrites.length})`);
ok(newWrites.length < oldWrites.length * 0.65, '合并后写盘次数降到旧的六成左右');
for (let i = 1; i < newWrites.length; i++) {
  ok(newWrites[i] - newWrites[i - 1] >= 2 - 1e-9,
    `相邻写盘间隔>=2s(${newWrites[i - 1]}->${newWrites[i]})`);
}
// 无变化不写(快照相同跳过,双层: JS快照 + Rust merged==old)
ok(snapshotUnchanged('[pet]\nx = 1\n', '[pet]\nx = 1\n'), '无变化快照跳过写盘=0次');

// ---------- main 调度接线 ----------
const main = read('../src/js/pet/main.js');
ok(main.includes('export function persist(force = false)'), 'persist带force参数');
ok(main.includes('persistDelaySec(now(), lastWriteStartedAt)'), '合并窗口按上次实际写盘时刻计');
ok(main.includes('clearTimeout(persistTimer)'), 'force取消合并窗口定时器');
ok(main.includes('if (S.dirty) persist();'), 'tick只把dirty交给调度器');
ok(!main.includes('await persist();'), 'apply不再await落盘(不堵面板串行队列)');
const quitAt = main.indexOf('await persist(true);');
ok(quitAt >= 0 && quitAt < main.indexOf('await bridge.quit();'),
  '退出先强制落盘再quit,不丢合并窗口内配置');
const onceSlice = main.slice(main.indexOf('export async function persistOnce()'));
ok(onceSlice.indexOf('snapshotUnchanged(snapshot, lastSavedSnapshot)')
  < onceSlice.indexOf('bridge.saveConfig(snapshot)'), '相同快照在saveConfig前跳过');
ok(onceSlice.indexOf('lastWriteStartedAt = now();')
  < onceSlice.indexOf('bridge.saveConfig(snapshot)'), '实际写盘才占合并窗口');
const cfgRs = read('../src-tauri/src/config.rs');
ok(cfgRs.indexOf('if merged == old') < cfgRs.indexOf('ini.tmp'),
  'config.rs合并后相同不写tmp不rename');
ok(cfgRs.includes('跨卷'), 'config.rs记录tmp保留同目录原因(跨卷rename失败)');

// ---------- 懒帧暂停接线 ----------
const state = read('../src/js/pet/state.js');
ok(state.includes('export function syncLazyPause()'), 'state导出syncLazyPause');
ok(state.includes('engine.setLazyPaused(!!(S.fullscreen || S.hidden || S.autoHidden || document.hidden));'),
  'syncLazyPause口径: 全屏/隐藏/自动隐藏/页面不可见任一即暂停');

const seat = read('../src/js/pet/seat.js');
const setHiddenSlice = seat.slice(seat.indexOf('export function setHidden'));
ok(setHiddenSlice.indexOf('S.hidden = hidden;') < setHiddenSlice.indexOf('syncLazyPause();'),
  'seat setHidden置位后sync');

// fullscreen: 所有pet窗口先置位+sync,之后才IS_MAIN判断
const fsSlice = main.slice(main.indexOf("bridge.on('fullscreen'"),
  main.indexOf("bridge.on('panel-open'"));
const fsSet = fsSlice.indexOf('S.fullscreen = !!(p && p.on);');
const fsSync = fsSlice.indexOf('syncLazyPause();');
const fsMain = fsSlice.indexOf('if (!IS_MAIN) return;');
ok(fsSet >= 0 && fsSync > fsSet && fsMain > fsSync,
  'fullscreen处理在IS_MAIN判断之前置位+sync(额外大壮也暂停)');

// visibilitychange 两处都sync
eq((main.match(/visibilitychange/g) || []).length, 2, 'visibilitychange共两处');
for (const m of main.matchAll(/visibilitychange/g)) {
  ok(main.slice(m.index, m.index + 160).includes('syncLazyPause();'),
    'visibilitychange后sync');
}

// main 四处 S.hidden 直写后都sync
const directWrites = [...main.matchAll(/S\.hidden = /g)];
eq(directWrites.length, 4, 'main S.hidden直写共四处');
for (const m of directWrites) {
  ok(main.slice(m.index, m.index + 280).includes('syncLazyPause();'),
    `S.hidden直写后sync @${m.index}`);
}
eq((main.match(/syncLazyPause\(\);/g) || []).length, 7,
  'main syncLazyPause调用共7处(fullscreen+2 visibility+4直写)');

// ---------- 安卓镜像 ----------
for (const f of ['js/pet/main.js', 'js/pet/state.js', 'js/pet/seat.js',
  'js/shared/persist_logic.js']) {
  eq(read(`../android/app/src/main/assets/pet/${f}`), read(`../src/${f}`),
    `安卓镜像同步 ${f}`);
}
console.log(`test_dev77fixC_lazy_persist: ${n} passed`);
