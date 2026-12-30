//! 非全屏置顶（pin_topmost 关）模式下桌宠 Z 序决策的纯逻辑。
//!
//! 背景（kaiwen 反馈）：未开启全屏置顶时在网页上右键，桌宠被浏览器遮挡。
//! 旧逻辑在未吸附、未与任务栏重叠时什么都不做：右键激活浏览器后浏览器被
//! Windows 抬到普通窗口层顶部压住桌宠，前台/重排事件与周期巡检都不会把
//! 桌宠抬回来，于是被一直埋在浏览器下面。
//!
//! 目标行为：普通窗口（含浏览器右键菜单弹出/激活）不把桌宠压下去，桌宠
//! 保持在普通窗口之上；全屏程序、开始菜单、任务栏预览、右键菜单本身仍
//! 在桌宠之上（让位）；pin_topmost 开时不走本模块，行为不变。
//!
//! 本文件不依赖任何平台 API，win.rs 负责采集窗口状态、执行决策；
//! scripts/test_win_zorder_logic.mjs 用同一决策表做状态序列断言。

/// 桌宠上方某个窗口对 Z 序决策的分类。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AboveKind {
    /// 不影响决策：桌面/输入法/提示浮层、已在 TOPMOST 层的窗口
    /// （普通层抬升跨不过去，也不需要跨——开始菜单/任务栏预览/原生
    /// 菜单通常就在 TOPMOST 层，桌宠抬到普通层顶部自然在它们之下）、
    /// 桌宠自己的特效覆盖层、不与桌宠重叠的普通窗口。
    Ignore,
    /// 压在桌宠之上且与桌宠重叠的普通窗口（浏览器、IDE 等）：
    /// 桌宠应抬到它之上。
    Obscurer,
    /// 必须让位的窗口且位于普通层：开始菜单/搜索、任务栏预览、
    /// 右键菜单（含浏览器自绘的 owned popup 菜单）、托盘溢出、
    /// 本应用的设置面板等。桌宠最多抬到它正下方。
    Ceiling,
}

/// 必须让位的系统浮层类名（普通层时作为天花板，TOPMOST 层时自然在上）。
pub fn is_z_yield_class(cls: &str) -> bool {
    matches!(
        cls,
        "#32768" // 原生右键菜单
            | "Windows.UI.Core.CoreWindow" // 开始菜单/搜索（Win10/Win11）
            | "XamlExplorerHostIslandWindow" // Win11 开始菜单/搜索浮层
            | "TopLevelWindowForOverflowXamlIsland" // Win11 托盘溢出
            | "Xaml_WindowedPopupClass"
            | "NotifyIconOverflowWindow"
            | "TaskListThumbnailWnd" // 任务栏预览缩略图
            | "TaskListOverlayWnd"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
    )
}

/// 必须让位的浮层类名：让位类排除任务栏本体（Shell_TrayWnd /
/// Shell_SecondaryTrayWnd）——坐任务栏时与任务栏重叠正是要抬升压住它的
/// 理由，不能反过来当让位理由；开始菜单/搜索、任务栏预览、原生菜单、
/// 托盘溢出等浮层与桌宠重叠且位于其上方时，任务栏保护不得抢 TOPMOST
/// 把它们盖住（P1-2：旧逻辑只认原生菜单 #32768，开始/预览/浏览器
/// owned popup 都会被坐任务栏的抬升盖住）。
pub fn is_z_yield_overlay_class(cls: &str) -> bool {
    is_z_yield_class(cls) && !matches!(cls, "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

/// 与桌宠层级无关的浮层类名：既不算遮挡，也不作天花板。
pub fn is_z_exempt_class(cls: &str) -> bool {
    matches!(
        cls,
        "Progman"
            | "WorkerW"
            | "IME"
            | "MSCTFIME UI"
            | "tooltips_class32"
            | "ApplicationFrameInputSinkWindow"
    )
}

/// 分类桌宠上方的一个窗口。
///
/// - `ours`：本进程窗口（设置面板/校准器等，桌宠特效覆盖层另传 `overlay`）
/// - `popup_owned`：WS_POPUP 且有 owner——浏览器右键菜单（Chrome/Edge 的
///   Chrome_WidgetWin_1 popup、Firefox 的 MozillaDropShadowWindowClass）、
///   下拉框、模态对话框都属此类，桌宠应让位到其下方而不是盖住菜单
/// - `topmost`：该窗口已在 TOPMOST 层
/// - `overlaps`：与桌宠矩形重叠
pub fn classify_above(
    cls: &str,
    ours: bool,
    overlay: bool,
    popup_owned: bool,
    topmost: bool,
    overlaps: bool,
) -> AboveKind {
    if overlay {
        return AboveKind::Ignore;
    }
    if ours {
        // 设置面板等本应用窗口：桌宠不盖住它（与全屏置顶模式下
        // 面板靠 bring_window_to_front 处理不同，这里直接让位）
        return if topmost {
            AboveKind::Ignore
        } else {
            AboveKind::Ceiling
        };
    }
    if is_z_yield_class(cls) || popup_owned {
        return if topmost {
            AboveKind::Ignore
        } else {
            AboveKind::Ceiling
        };
    }
    if is_z_exempt_class(cls) || topmost {
        return AboveKind::Ignore;
    }
    if overlaps {
        AboveKind::Obscurer
    } else {
        AboveKind::Ignore
    }
}

/// 汇总桌宠上方窗口（按从下到上、即 GW_HWNDPREV 遍历顺序）：
/// 返回（是否有普通窗口压住桌宠，天花板窗口下标）。
///
/// 天花板只取「位于所有遮挡窗口之上的最低让位窗口」：桌宠插到它正下方
/// 即可同时高于普通窗口、低于菜单/开始菜单。若让位窗口在遮挡窗口之下
/// （交错，如设置面板开着又被任务管理器盖住，面板在下、任务管理器在上），
/// 旧逻辑取最低让位窗口封顶，桌宠被永久压在遮挡窗口之下（stash11 实机：
/// 面板+任务管理器+钉图时桌宠跑到后面）。此时不设天花板，桌宠抬到普通
/// 层顶部——面板暂时被桌宠盖住，用户点面板时面板 bring_to_front 后
/// 天花板重新位于遮挡之上，桌宠自动退回面板正下方。菜单/开始菜单在
/// 遮挡之上时天花板照常生效，绝不盖住它们。
pub fn summarize_above(kinds: &[AboveKind]) -> (bool, Option<usize>) {
    let highest_obscurer = kinds.iter().rposition(|k| *k == AboveKind::Obscurer);
    let ceiling = match highest_obscurer {
        Some(top) => kinds
            .iter()
            .enumerate()
            .skip(top + 1)
            .find(|(_, k)| **k == AboveKind::Ceiling)
            .map(|(i, _)| i),
        None => kinds.iter().position(|k| *k == AboveKind::Ceiling),
    };
    (highest_obscurer.is_some(), ceiling)
}

/// 一轮 Z 序协调的输入状态（win.rs 采集）。
#[derive(Clone, Copy, Debug, Default)]
pub struct ZState {
    /// 正在拖拽（开始拖拽时已抬到普通层顶部，途中不干扰）
    pub dragging: bool,
    /// 桌宠所在显示器有全屏前台程序
    pub fullscreen_same_monitor: bool,
    /// 吸附目标存在且本身在 TOPMOST 层（须贴在它正上方才能不被它压住）
    pub dock_topmost: bool,
    /// 任务栏遮挡保护开关
    pub taskbar_guard: bool,
    /// 桌宠与可见任务栏/预览重叠
    pub taskbar_intersects: bool,
    /// 桌宠已被任务栏压在下面
    pub behind_taskbar: bool,
    /// 让位浮层正在桌宠上方且与桌宠重叠：开始菜单/搜索、任务栏预览、
    /// 原生/浏览器右键菜单（owned popup）、托盘溢出等（不含任务栏本体，
    /// 见 is_z_yield_overlay_class；win.rs 扫描可见、非 cloaked 的上方
    /// 窗口，排除豁免类与桌宠自身/特效覆盖层）
    pub yield_above: bool,
    /// 桌宠当前占着 TOPMOST 层
    pub has_topmost: bool,
    /// 有普通窗口压在桌宠之上且重叠
    pub obscurer_above: bool,
    /// 桌宠上方有必须让位的普通层窗口（菜单/开始菜单/预览/面板）
    pub ceiling_above: bool,
    /// 有 TOPMOST 层普通窗口压在桌宠之上且重叠（如任务管理器开着
    /// 「始终置顶」）。桌宠已在 TOPMOST 层时必须在层内重新抬到最上，
    /// 否则决策为 None 被永久压住（stash11）；桌宠不在 TOPMOST 层时
    /// 不跨层（尊重关置顶口径）。
    pub topmost_obscurer_above: bool,
}

/// 一轮 Z 序协调的决策（win.rs 执行）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ZAction {
    /// 什么都不做（已在正确层级，避免每轮巡检都 SetWindowPos）
    None,
    /// 仅撤下 TOPMOST（全屏让位）
    DemoteOnly,
    /// 精确插到吸附目标正上方（吸附目标在 TOPMOST 层时）
    JustAboveDock,
    /// 任务栏遮挡保护：抬到 TOPMOST 层压住任务栏（原有行为）
    RaiseTopmostTaskbar,
    /// 抬到普通窗口层顶部（HWND_TOP，不进 TOPMOST 层，
    /// 因此仍在开始菜单/任务栏预览/原生菜单之下）
    RaiseNormalTop,
    /// 抬到天花板窗口正下方（高于普通窗口、低于菜单/开始菜单/面板）
    RaiseBelowCeiling,
}

pub fn z_decision(s: &ZState) -> ZAction {
    if s.dragging {
        return ZAction::None;
    }
    // 全屏让位优先于一切抬升
    if s.fullscreen_same_monitor {
        return ZAction::DemoteOnly;
    }
    if s.dock_topmost {
        return ZAction::JustAboveDock;
    }
    if s.taskbar_guard && s.taskbar_intersects {
        if s.has_topmost && !s.behind_taskbar {
            // 已在任务栏之上的 TOPMOST 层：一般保持，别降层也别重复抬；
            // 但有 TOPMOST 普通窗口（如置顶的任务管理器）压在上面时，
            // 必须在 TOPMOST 层内重新抬到最上（让位浮层开着时除外）
            if s.topmost_obscurer_above && !s.yield_above {
                return ZAction::RaiseTopmostTaskbar;
            }
            return ZAction::None;
        }
        if !s.yield_above {
            return ZAction::RaiseTopmostTaskbar;
        }
        if s.has_topmost {
            // 已在 TOPMOST 层只是被任务栏/让位浮层压住：等浮层关闭后
            // 下一轮再抬，绝不先降到普通层（会瞬间沉到任务栏后面闪烁）
            return ZAction::None;
        }
        // 让位浮层（开始菜单/任务栏预览/右键菜单等）开着且桌宠在普通
        // 层：不抢 TOPMOST 盖浮层，落穿到下面的普通层抬升——有普通层
        // 天花板抬到其正下方（RaiseBelowCeiling），浮层在 TOPMOST 层
        // 而普通窗口压着桌宠则抬普通层顶部（RaiseNormalTop，仍在浮层
        // 之下），两者皆无则 None；浮层关闭后下一轮再压任务栏
    }
    // 已占 TOPMOST 层（任务栏保护/拖出保层残留）又被 TOPMOST 普通窗口
    // 压住：层内重抬，不降层；让位浮层开着时等它关闭
    if s.has_topmost && s.topmost_obscurer_above && !s.yield_above {
        return ZAction::RaiseTopmostTaskbar;
    }
    if s.obscurer_above || s.has_topmost {
        // 有普通窗口压住桌宠，或桌宠还占着不该占的 TOPMOST 层
        // （任务栏保护不成立时）：抬回普通窗口之上
        if s.ceiling_above {
            ZAction::RaiseBelowCeiling
        } else {
            ZAction::RaiseNormalTop
        }
    } else {
        ZAction::None
    }
}

#[cfg(test)]
mod tests {
    use super::AboveKind::*;
    use super::*;

    fn base() -> ZState {
        ZState::default()
    }

    #[test]
    fn ordinary_activation_raises_then_stable() {
        // 网页右键/点击激活浏览器，浏览器压住桌宠 -> 抬到普通层顶部
        let mut s = base();
        s.obscurer_above = true;
        assert_eq!(z_decision(&s), ZAction::RaiseNormalTop);
        // 抬升后无遮挡 -> 不再动作（巡检不刷 SetWindowPos）
        s.obscurer_above = false;
        assert_eq!(z_decision(&s), ZAction::None);
    }

    #[test]
    fn context_menu_keeps_pet_above_browser_below_menu() {
        // 浏览器右键菜单（owned popup，普通层）在桌宠上方、浏览器压住桌宠
        let kinds = [Obscurer, Ceiling];
        let (obscurer, ceiling) = summarize_above(&kinds);
        assert!(obscurer);
        assert_eq!(ceiling, Some(1));
        let mut s = base();
        s.obscurer_above = obscurer;
        s.ceiling_above = ceiling.is_some();
        assert_eq!(z_decision(&s), ZAction::RaiseBelowCeiling);
        // 菜单关闭、桌宠已在浏览器之上 -> 稳定
        let (obscurer, ceiling) = summarize_above(&[]);
        s.obscurer_above = obscurer;
        s.ceiling_above = ceiling.is_some();
        assert_eq!(z_decision(&s), ZAction::None);
    }

    #[test]
    fn fullscreen_yields_even_when_obscured() {
        let mut s = base();
        s.fullscreen_same_monitor = true;
        s.obscurer_above = true;
        s.has_topmost = true;
        assert_eq!(z_decision(&s), ZAction::DemoteOnly);
        // 退出全屏后普通窗口仍压着 -> 抬回
        s.fullscreen_same_monitor = false;
        s.has_topmost = false;
        assert_eq!(z_decision(&s), ZAction::RaiseNormalTop);
    }

    #[test]
    fn start_menu_and_preview_yield() {
        // 开始菜单/任务栏预览在 TOPMOST 层：分类为 Ignore，
        // 桌宠抬到普通层顶部仍在它们之下
        assert_eq!(
            classify_above("Windows.UI.Core.CoreWindow", false, false, false, true, true),
            Ignore
        );
        assert_eq!(
            classify_above("TaskListThumbnailWnd", false, false, false, true, true),
            Ignore
        );
        // 若在普通层：作为天花板，桌宠只抬到它正下方
        assert_eq!(
            classify_above("XamlExplorerHostIslandWindow", false, false, false, false, true),
            Ceiling
        );
        let (obscurer, ceiling) = summarize_above(&[Obscurer, Ceiling]);
        let mut s = base();
        s.obscurer_above = obscurer;
        s.ceiling_above = ceiling.is_some();
        assert_eq!(z_decision(&s), ZAction::RaiseBelowCeiling);
    }

    #[test]
    fn taskbar_guard_unchanged() {
        let mut s = base();
        s.taskbar_guard = true;
        s.taskbar_intersects = true;
        s.behind_taskbar = true;
        assert_eq!(z_decision(&s), ZAction::RaiseTopmostTaskbar);
        // 已压在任务栏之上：保持，不降层
        s.behind_taskbar = false;
        s.has_topmost = true;
        assert_eq!(z_decision(&s), ZAction::None);
        // 原生菜单开着时不抢 TOPMOST 盖菜单
        s.has_topmost = false;
        s.behind_taskbar = true;
        s.yield_above = true;
        s.obscurer_above = true;
        s.ceiling_above = true;
        assert_eq!(z_decision(&s), ZAction::RaiseBelowCeiling);
        // 已在 TOPMOST 层被菜单/任务栏压住：等菜单关闭，不先降层闪烁
        s.has_topmost = true;
        assert_eq!(z_decision(&s), ZAction::None);
        s.yield_above = false;
        assert_eq!(z_decision(&s), ZAction::RaiseTopmostTaskbar);
    }

    #[test]
    fn yield_overlay_class_excludes_taskbar_itself() {
        // 让位浮层：开始菜单/搜索、任务栏预览、原生菜单、托盘溢出
        for cls in [
            "#32768",
            "Windows.UI.Core.CoreWindow",
            "XamlExplorerHostIslandWindow",
            "TopLevelWindowForOverflowXamlIsland",
            "Xaml_WindowedPopupClass",
            "NotifyIconOverflowWindow",
            "TaskListThumbnailWnd",
            "TaskListOverlayWnd",
        ] {
            assert!(is_z_yield_overlay_class(cls), "{cls} 应为让位浮层类");
        }
        // 任务栏本体不是让位理由（坐任务栏正是要压住它）；
        // 普通窗口/豁免类也不是
        for cls in [
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
            "Chrome_WidgetWin_1",
            "tooltips_class32",
            "Progman",
        ] {
            assert!(!is_z_yield_overlay_class(cls), "{cls} 不应为让位浮层类");
        }
    }

    #[test]
    fn taskbar_guard_yields_to_start_preview_and_browser_popup() {
        // P1-2：关置顶+任务栏保护、坐任务栏（被任务栏压住）时，
        // 开始菜单/任务栏预览/浏览器右键 popup 在上方重叠 -> 不抢
        // TOPMOST 盖浮层，落穿普通层抬升或 None；浮层关闭后恢复压任务栏
        let sitting = |yield_above, obscurer_above, ceiling_above| {
            let mut s = base();
            s.taskbar_guard = true;
            s.taskbar_intersects = true;
            s.behind_taskbar = true;
            s.yield_above = yield_above;
            s.obscurer_above = obscurer_above;
            s.ceiling_above = ceiling_above;
            s
        };
        // 开始菜单（TOPMOST 层，不作天花板）+ 无普通遮挡 -> None，
        // 桌宠留在开始菜单之下，不跳到上面
        assert_eq!(z_decision(&sitting(true, false, false)), ZAction::None);
        // 开始菜单开着但浏览器压着桌宠 -> 只抬普通层顶部（仍在开始之下）
        assert_eq!(
            z_decision(&sitting(true, true, false)),
            ZAction::RaiseNormalTop
        );
        // 任务栏预览（普通层作天花板）+ 普通遮挡 -> 抬到预览正下方
        assert_eq!(
            z_decision(&sitting(true, true, true)),
            ZAction::RaiseBelowCeiling
        );
        // 任务栏预览单独在上方、无普通遮挡 -> None，不触发抬升盖预览
        assert_eq!(z_decision(&sitting(true, false, true)), ZAction::None);
        // 浏览器右键 owned popup（天花板）+ 浏览器遮挡 -> 菜单正下方
        assert_eq!(
            z_decision(&sitting(true, true, true)),
            ZAction::RaiseBelowCeiling
        );
        // 已在 TOPMOST 层被浮层/任务栏压住 -> 等浮层关闭，不先降层闪烁
        let mut s = sitting(true, true, true);
        s.has_topmost = true;
        assert_eq!(z_decision(&s), ZAction::None);
        // 让位浮层关闭（yield_above 回落）-> 下一轮恢复压任务栏，
        // 普通层与已 TOPMOST 两种起点都恢复 RaiseTopmostTaskbar
        assert_eq!(
            z_decision(&sitting(false, false, false)),
            ZAction::RaiseTopmostTaskbar
        );
        s.yield_above = false;
        assert_eq!(z_decision(&s), ZAction::RaiseTopmostTaskbar);
    }

    #[test]
    fn dock_and_dragging() {
        let mut s = base();
        s.dock_topmost = true;
        s.obscurer_above = true;
        assert_eq!(z_decision(&s), ZAction::JustAboveDock);
        // 吸附普通窗口时普通窗口仍不能压住桌宠
        s.dock_topmost = false;
        assert_eq!(z_decision(&s), ZAction::RaiseNormalTop);
        s.dragging = true;
        assert_eq!(z_decision(&s), ZAction::None);
    }

    #[test]
    fn interleaved_ceiling_below_obscurer_does_not_cap() {
        // 让位窗口在遮挡窗口之下（交错，如面板被任务管理器盖住）：
        // 不设天花板，桌宠抬普通层顶部，不被永久压在遮挡之下（stash11）
        let (obscurer, ceiling) = summarize_above(&[Ceiling, Obscurer]);
        assert!(obscurer);
        assert_eq!(ceiling, None);
        let mut s = base();
        s.obscurer_above = true;
        s.ceiling_above = ceiling.is_some();
        assert_eq!(z_decision(&s), ZAction::RaiseNormalTop);
        // 面板被用户点到最前（天花板回到遮挡之上）-> 退回面板正下方
        let (obscurer, ceiling) = summarize_above(&[Obscurer, Ceiling]);
        assert!(obscurer);
        assert_eq!(ceiling, Some(1));
    }

    #[test]
    fn topmost_obscurer_reraises_within_band() {
        // 坐任务栏已 TOPMOST、置顶任务管理器压在上面 -> 层内重抬
        let mut s = base();
        s.taskbar_guard = true;
        s.taskbar_intersects = true;
        s.has_topmost = true;
        s.topmost_obscurer_above = true;
        assert_eq!(z_decision(&s), ZAction::RaiseTopmostTaskbar);
        // 让位浮层开着 -> 等关闭，不盖开始菜单
        s.yield_above = true;
        assert_eq!(z_decision(&s), ZAction::None);
        // 不坐任务栏但已占 TOPMOST 层被压 -> 同样层内重抬
        let mut s = base();
        s.has_topmost = true;
        s.topmost_obscurer_above = true;
        assert_eq!(z_decision(&s), ZAction::RaiseTopmostTaskbar);
        // 桌宠不在 TOPMOST 层（关置顶）：不跨层压置顶窗口
        let mut s = base();
        s.topmost_obscurer_above = true;
        assert_eq!(z_decision(&s), ZAction::None);
    }

    #[test]
    fn classify_popup_menu_and_panel() {
        // Chrome 右键菜单：owned popup
        assert_eq!(
            classify_above("Chrome_WidgetWin_1", false, false, true, false, true),
            Ceiling
        );
        // 浏览器主窗口：无 owner 的普通窗口，重叠即遮挡
        assert_eq!(
            classify_above("Chrome_WidgetWin_1", false, false, false, false, true),
            Obscurer
        );
        // 不重叠的普通窗口不触发抬升
        assert_eq!(
            classify_above("Chrome_WidgetWin_1", false, false, false, false, false),
            Ignore
        );
        // 本应用设置面板：天花板；特效覆盖层：忽略
        assert_eq!(classify_above("Tauri Window", true, false, false, false, true), Ceiling);
        assert_eq!(classify_above("Tauri Window", true, true, false, true, true), Ignore);
    }
}
