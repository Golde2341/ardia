use std::sync::Arc;

use ardia_app::{AppCoordinator, CoordinatorConfig};
use ardia_engine::{BrowserEngine, EngineTabId, MockBrowserEngine};
use ardia_state::actions::{Action, NewTab};
use ardia_state::ids::IdGen;
use ardia_state::persistence::session::{LoadOptions, SessionData};
use ardia_state::settings::SettingsPatch;
use ardia_state::windows::WindowKind;
use ardia_state::{BrowserState, BrowserStore, TabId, WindowId};

struct Harness {
    engine: Arc<MockBrowserEngine>,
    app: Arc<AppCoordinator>,
}

impl Harness {
    fn new(launch: &str) -> Self {
        let store = Arc::new(BrowserStore::in_memory(
            BrowserState::from_session(
                SessionData::fresh(LoadOptions::default()),
                1_795_000_000_000,
            ),
            IdGen::with_launch(launch),
        ));
        let engine = Arc::new(MockBrowserEngine::started());
        let shared: Arc<dyn BrowserEngine> = engine.clone();
        let app = AppCoordinator::new(store, shared, CoordinatorConfig::default());
        app.set_waker(|| {});
        app.start();
        let harness = Harness { engine, app };
        harness.pump();
        harness
    }

    fn pump(&self) {
        for _ in 0..12 {
            self.app.poll_parked();
            if self.app.pump().rounds == 0 && self.app.poll_parked() == 0 {
                break;
            }
        }
    }

    fn main_window(&self) -> WindowId {
        let state = self.app.store().snapshot();
        state
            .window_order
            .iter()
            .find(|id| {
                state
                    .window(id.as_str())
                    .is_some_and(|w| w.kind == WindowKind::Main)
            })
            .cloned()
            .expect("a main window")
    }

    fn open(&self, window: &WindowId, url: &str) -> TabId {
        let tab = self
            .app
            .dispatch_action(Action::NewTab {
                window: window.clone(),
                tab: NewTab {
                    url: Some(url.into()),
                    ..NewTab::default()
                },
            })
            .unwrap()
            .tab
            .unwrap();
        self.pump();
        tab
    }

    fn live(&self, tab: &TabId) -> EngineTabId {
        self.app.engine_tab(tab).expect("an engine tab")
    }

    fn force_peek(&self, engine: EngineTabId, url: &str) {
        self.engine
            .simulate_page_message(
                engine,
                "peek",
                &format!(
                    r#"{{"url":"{url}","key":"force","origin":"https://host.example","x":240.0,"y":96.0,"moved":0}}"#
                ),
                "",
                true,
            )
            .unwrap();
        self.pump();
    }

    fn set_force_peek(&self, on: bool) {
        self.app
            .dispatch_action(Action::UpdateSettings {
                patch: SettingsPatch::new().set("forcePeek", on),
                from_sync: false,
            })
            .unwrap();
        self.pump();
    }
}

#[test]
fn a_force_touch_over_a_link_opens_a_peek() {
    let h = Harness::new("force-peek-on");
    let window = h.main_window();
    let source = h.open(&window, "https://host.example/");
    let live = h.live(&source);

    h.force_peek(live, "https://peek.example/");

    let state = h.app.store().snapshot();
    let peek = state
        .shown_peek(window.as_str())
        .expect("a force touch over a link opens a peek");
    assert_eq!(peek.source_tab_id.as_ref(), Some(&source));
    assert_eq!(peek.click_px, Some([240.0, 96.0]));
}

#[test]
fn a_force_touch_opens_no_peek_when_the_setting_is_off() {
    let h = Harness::new("force-peek-off");
    let window = h.main_window();
    let source = h.open(&window, "https://host.example/");
    let live = h.live(&source);
    h.set_force_peek(false);

    h.force_peek(live, "https://peek.example/");

    let state = h.app.store().snapshot();
    assert!(
        state.shown_peek(window.as_str()).is_none(),
        "the force-peek setting gates the trigger"
    );
}
