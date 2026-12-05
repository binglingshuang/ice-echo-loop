//! 窗口与布局记忆（D-43）。
//!
//! 关闭时把窗口位置、尺寸、最大化状态写进 `window_state` 表；下次启动在窗口显示前
//! 恢复。若保存的位置已经不在任何显示器上（副屏被拔掉、分辨率变化），回退到主屏居中，
//! 避免出现「窗口在屏幕外打不开」的情况。
//!
//! 分栏宽度（`player.subtitle_width`）与列表排序筛选（`library.*`）走偏好表，见 prefsStore。

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

/// 允许的最小窗口尺寸，与 tauri.conf.json 的 minWidth / minHeight 一致。
pub const MIN_WIDTH: u32 = 960;
pub const MIN_HEIGHT: u32 = 640;

/// 窗口几何，单位为物理像素。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

impl Default for Geometry {
    fn default() -> Self {
        Self {
            x: 0,
            y: 0,
            width: 1280,
            height: 800,
            maximized: false,
        }
    }
}

impl Geometry {
    /// 解析库里存的 JSON；字段缺失或格式错误时当作没有记录。
    pub fn from_json(raw: &str) -> Option<Self> {
        let geometry: Geometry = serde_json::from_str(raw).ok()?;
        if geometry.width < MIN_WIDTH || geometry.height < MIN_HEIGHT {
            return None;
        }
        Some(geometry)
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".to_string())
    }
}

/// 进程内的窗口几何缓存：拖动 / 缩放时只更新内存，关闭时一次落库。
#[derive(Default)]
pub struct WindowMemory(Mutex<Option<Geometry>>);

impl WindowMemory {
    /// 记录当前窗口几何。最大化 / 最小化 / 全屏时保留上一次的普通尺寸，
    /// 只把 `maximized` 标记同步过去，避免「最大化关闭后还原成大窗口」。
    pub fn remember(&self, window: &WebviewWindow) {
        let maximized = window.is_maximized().unwrap_or(false);
        let transient = maximized
            || window.is_minimized().unwrap_or(false)
            || window.is_fullscreen().unwrap_or(false);

        let Ok(mut slot) = self.0.lock() else {
            return;
        };

        if transient {
            if let Some(geometry) = slot.as_mut() {
                geometry.maximized = maximized;
                return;
            }
            // 一启动就最大化：尺寸取当前值，位置交给恢复时的越界回退处理。
            if let Some(geometry) = capture(window) {
                *slot = Some(Geometry {
                    maximized,
                    ..geometry
                });
            }
            return;
        }

        if let Some(geometry) = capture(window) {
            *slot = Some(geometry);
        }
    }

    /// 启动时用库里读到的值初始化，保证「没拖动过窗口就关闭」也能原样保存。
    pub fn seed(&self, geometry: Geometry) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(geometry);
        }
    }

    pub fn snapshot(&self) -> Option<Geometry> {
        self.0.lock().ok().and_then(|slot| *slot)
    }
}

/// 读取窗口当前的几何；窗口已销毁时返回 `None`。
pub fn capture(window: &WebviewWindow) -> Option<Geometry> {
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Geometry {
        x: position.x,
        y: position.y,
        width: size.width.max(MIN_WIDTH),
        height: size.height.max(MIN_HEIGHT),
        maximized: window.is_maximized().unwrap_or(false),
    })
}

/// 判断保存的矩形有多少面积落在某个显示器内。
fn visible_area_ratio(window: &WebviewWindow, geometry: &Geometry) -> f64 {
    let Ok(monitors) = window.available_monitors() else {
        return 0.0;
    };

    let total = (geometry.width as f64) * (geometry.height as f64);
    if total <= 0.0 {
        return 0.0;
    }

    let mut best = 0.0_f64;
    for monitor in monitors {
        let origin = monitor.position();
        let size = monitor.size();
        let left = geometry.x.max(origin.x);
        let top = geometry.y.max(origin.y);
        let right = (geometry.x + geometry.width as i32).min(origin.x + size.width as i32);
        let bottom = (geometry.y + geometry.height as i32).min(origin.y + size.height as i32);
        let width = (right - left).max(0) as f64;
        let height = (bottom - top).max(0) as f64;
        // 至少要留出 160×60 的可点击区域，否则拖不动窗口。
        if width >= 160.0 && height >= 60.0 {
            best = best.max((width * height) / total);
        }
    }
    best
}

/// 在窗口显示前恢复几何：位置越界时回退到主屏居中。
///
/// 返回真正生效的几何（最大化之前的位置尺寸），调用方应把它存进 [`WindowMemory`]，
/// 这样「恢复时被夹小或回退」的结果在下次关闭时也会被写回，不会反复用同一个越界值。
pub fn apply(window: &WebviewWindow, geometry: Geometry) -> tauri::Result<Geometry> {
    let width = geometry.width.max(MIN_WIDTH);
    let height = geometry.height.max(MIN_HEIGHT);

    let effective = if visible_area_ratio(window, &geometry) >= 0.4 {
        window.set_size(PhysicalSize::new(width, height))?;
        window.set_position(PhysicalPosition::new(geometry.x, geometry.y))?;
        Geometry {
            width,
            height,
            ..geometry
        }
    } else {
        let fallback = center_on_primary(window, width, height)?;
        window.set_size(PhysicalSize::new(fallback.width, fallback.height))?;
        window.set_position(PhysicalPosition::new(fallback.x, fallback.y))?;
        fallback
    };

    #[cfg(not(target_os = "android"))]
    if geometry.maximized {
        window.maximize()?;
    }

    Ok(Geometry {
        maximized: geometry.maximized,
        ..effective
    })
}

/// 主屏（拿不到主屏时用第一个显示器）上的居中位置，并把尺寸夹到屏幕内。
fn center_on_primary(
    window: &WebviewWindow,
    width: u32,
    height: u32,
) -> tauri::Result<Geometry> {
    let monitor = match window.primary_monitor()? {
        Some(monitor) => Some(monitor),
        None => window.available_monitors()?.into_iter().next(),
    };

    let Some(monitor) = monitor else {
        return Ok(Geometry {
            width,
            height,
            ..Geometry::default()
        });
    };

    let origin = monitor.position();
    let screen = monitor.size();
    // 留 24px 边距，避免贴到任务栏或屏幕边缘。
    let usable_w = screen.width.saturating_sub(48).max(MIN_WIDTH.min(screen.width));
    let usable_h = screen.height.saturating_sub(48).max(MIN_HEIGHT.min(screen.height));
    let width = width.min(usable_w);
    let height = height.min(usable_h);

    Ok(Geometry {
        x: origin.x + ((screen.width as i32 - width as i32) / 2).max(0),
        y: origin.y + ((screen.height as i32 - height as i32) / 2).max(0),
        width,
        height,
        maximized: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_too_small_or_broken_state() {
        assert!(Geometry::from_json("{}").is_none());
        assert!(Geometry::from_json("not json").is_none());
        assert!(
            Geometry::from_json(r#"{"x":0,"y":0,"width":320,"height":200,"maximized":false}"#)
                .is_none(),
            "小于最小窗口尺寸的记录应被忽略"
        );
    }

    #[test]
    fn round_trips_through_json() {
        let geometry = Geometry {
            x: -1200,
            y: 64,
            width: 1440,
            height: 900,
            maximized: true,
        };
        let parsed = Geometry::from_json(&geometry.to_json()).unwrap();
        assert_eq!(parsed, geometry);
    }

    #[test]
    fn missing_maximized_field_defaults_to_false() {
        let parsed =
            Geometry::from_json(r#"{"x":10,"y":20,"width":1280,"height":800}"#).unwrap();
        assert!(!parsed.maximized);
    }
}