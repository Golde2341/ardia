use ardia_state::TabId;
use serde_json::json;

use crate::coordinator::AppCoordinator;

pub const DEEP_CLICK_STAGE: isize = 2;

pub fn stage_fires(stage: isize) -> bool {
    stage >= DEEP_CLICK_STAGE
}

impl AppCoordinator {
    pub(crate) fn force_peek_at(&self, tab: &TabId, view_x: f64, view_y: f64, view_width: f64) {
        if !self.store().snapshot().settings.force_peek {
            return;
        }
        let Some(engine) = self.engine() else {
            return;
        };
        let Some(engine_tab) = self.engine_tab(tab) else {
            return;
        };
        let asked = json!({ "x": view_x, "y": view_y, "width": view_width }).to_string();
        match engine.call_page(engine_tab, "forcePeek", &asked) {
            Ok(()) => log::debug!("force peek asked the page for the link at {view_x},{view_y}"),
            Err(problem) => log::debug!("force peek couldn't reach the page: {problem}"),
        }
    }
}

#[cfg(target_os = "macos")]
pub fn install(coordinator_ref: std::sync::Weak<AppCoordinator>) {
    use std::sync::OnceLock;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_app_kit::{NSEvent, NSEventType};
    use objc2_foundation::{NSPoint, NSRect};

    static COORDINATOR: OnceLock<std::sync::Weak<AppCoordinator>> = OnceLock::new();
    if COORDINATOR.set(coordinator_ref).is_err() {
        return;
    }

    let handler = RcBlock::new(move |event: std::ptr::NonNull<NSEvent>| -> *mut NSEvent {
        let shown = unsafe { event.as_ref() };
        if shown.r#type() != NSEventType::Pressure {
            return event.as_ptr();
        }
        let stage: isize = unsafe { msg_send![shown, stage] };
        if !stage_fires(stage) {
            return event.as_ptr();
        }
        let Some(me) = COORDINATOR.get().and_then(std::sync::Weak::upgrade) else {
            return event.as_ptr();
        };
        let Some(tab) = crate::scroll_zoom::page_tab_under(shown) else {
            return event.as_ptr();
        };
        let Some(view) = crate::scroll_zoom::page_view_under(shown) else {
            return event.as_ptr();
        };
        let in_window = shown.locationInWindow();
        let nothing: *const AnyObject = std::ptr::null();
        let local: NSPoint =
            unsafe { msg_send![&*view, convertPoint: in_window, fromView: nothing] };
        let bounds: NSRect = unsafe { msg_send![&*view, bounds] };
        let flipped: objc2::runtime::Bool = unsafe { msg_send![&*view, isFlipped] };
        let y = if flipped.as_bool() {
            local.y
        } else {
            bounds.size.height - local.y
        };
        me.force_peek_at(&tab, local.x, y, bounds.size.width);
        event.as_ptr()
    });
    let mask: u64 = 1 << NSEventType::Pressure.0;
    let monitor: Option<Retained<AnyObject>> = unsafe {
        msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: mask, handler: &*handler]
    };
    std::mem::forget(monitor);
    std::mem::forget(handler);
}

#[cfg(not(target_os = "macos"))]
pub fn install(_coordinator_ref: std::sync::Weak<AppCoordinator>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_deep_click_fires() {
        assert!(!stage_fires(0));
        assert!(!stage_fires(1));
        assert!(stage_fires(2));
    }
}
