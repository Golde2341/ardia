use std::sync::atomic::{AtomicBool, Ordering};

use ardia_state::TabId;
use serde_json::json;

use crate::coordinator::AppCoordinator;

pub const DEEP_CLICK_STAGE: isize = 2;

static OVER_LINK: AtomicBool = AtomicBool::new(false);
static FORCE_PEEK_ON: AtomicBool = AtomicBool::new(true);

pub fn stage_fires(stage: isize) -> bool {
    stage >= DEEP_CLICK_STAGE
}

pub fn note_over_link(over: bool) {
    OVER_LINK.store(over, Ordering::Relaxed);
}

pub fn over_link() -> bool {
    OVER_LINK.load(Ordering::Relaxed)
}

pub fn set_force_peek_on(on: bool) {
    FORCE_PEEK_ON.store(on, Ordering::Relaxed);
}

pub fn force_peek_on() -> bool {
    FORCE_PEEK_ON.load(Ordering::Relaxed)
}

pub fn swallows_look_up(stage: isize, force_peek_on: bool, over_link: bool) -> bool {
    stage_fires(stage) && force_peek_on && over_link
}

pub fn suppresses_look_up(force_peek_on: bool) -> bool {
    force_peek_on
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

    mac::disable_look_up();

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
        let force_peek_on = me.store().snapshot().settings.force_peek;
        me.force_peek_at(&tab, local.x, y, bounds.size.width);
        if swallows_look_up(stage, force_peek_on, over_link()) {
            return std::ptr::null_mut();
        }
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

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_char;

    use block2::{Block, RcBlock};
    use objc2::ffi;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::sel;
    use parking_lot::Mutex;

    static HOOKED: Mutex<bool> = Mutex::new(false);

    type QuickLook = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);

    pub(super) fn disable_look_up() {
        let mut hooked = HOOKED.lock();
        if *hooked {
            return;
        }
        for name in [c"RenderWidgetHostViewCocoa", c"WebContentsViewCocoa"] {
            swizzle(AnyClass::get(name));
        }
        *hooked = true;
    }

    fn swizzle(class: Option<&AnyClass>) {
        let Some(class) = class else {
            return;
        };
        let selector = sel!(quickLookWithEvent:);
        let method = unsafe { ffi::class_getInstanceMethod(class, selector) };
        if method.is_null() {
            return;
        }
        let inherited = unsafe { ffi::method_getImplementation(method) };
        let types = unsafe { ffi::method_getTypeEncoding(method) };
        let original: Option<QuickLook> = inherited.map(|imp| unsafe { std::mem::transmute(imp) });
        let block = RcBlock::new(move |this: *mut AnyObject, event: *mut AnyObject| {
            if super::suppresses_look_up(super::force_peek_on()) {
                return;
            }
            if let Some(original) = original {
                unsafe { original(this, selector, event) };
            }
        });
        let raw_block: *const Block<dyn Fn(*mut AnyObject, *mut AnyObject)> = &*block;
        let replacement: Imp =
            unsafe { ffi::imp_implementationWithBlock(raw_block.cast_mut().cast()) };
        let added = unsafe {
            ffi::class_addMethod(
                (class as *const AnyClass).cast_mut(),
                selector,
                replacement,
                types as *const c_char,
            )
        };
        if !added.as_bool() {
            unsafe { ffi::method_setImplementation(method, replacement) };
        }
        std::mem::forget(block);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_deep_click_fires() {
        assert!(!stage_fires(0));
        assert!(!stage_fires(1));
        assert!(stage_fires(2));
    }

    #[test]
    fn look_up_is_swallowed_only_on_a_deep_press_over_a_link_with_force_peek_on() {
        assert!(swallows_look_up(DEEP_CLICK_STAGE, true, true));
        assert!(!swallows_look_up(DEEP_CLICK_STAGE, false, true));
        assert!(!swallows_look_up(DEEP_CLICK_STAGE, true, false));
        assert!(!swallows_look_up(1, true, true));
        assert!(!swallows_look_up(0, true, true));
    }

    #[test]
    fn the_page_view_look_up_is_off_app_wide_exactly_when_force_peek_is_on() {
        assert!(suppresses_look_up(true));
        assert!(!suppresses_look_up(false));
    }
}
