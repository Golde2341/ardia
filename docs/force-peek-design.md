# Force-touch link peek: design + Look Up suppression spike

Scope v1: trackpad Force Touch (stage-2 deep click) over a link in a Chromium
page peeks that link through Ardia's existing peek machinery
(`Action::OpenPeekAt` / `OpenPeek`), gated on `settings.force_peek` (the
`forcePeek` config the setting branch adds). No stage-1 press-dim, no link
bump, no haptic (parked). Over a cross-origin iframe link: degrade to
`OpenPeek` (no `click_px`).

This builds on branch `feat/force-peek-setting`, which adds
`state.settings.force_peek`, the `"forcePeek"` field in `peek_config()`, and
the `forcePeek` variable + `config.forcePeek` plumbing in `page_script.js`.

## 1. Trigger: an NSEvent Pressure local monitor (NOT pressureChange:)

Ardia owns no Chromium view subclass, so there is nothing to override
`pressureChange:` / set `NSPressureConfiguration` on (confirmed: zero
`NSPressure` hits anywhere in the tree, and the Chromium page view is
`RenderWidgetHostViewMac`, framework-owned). The only reach into that view is
hit-testing from an `NSEvent` local monitor, exactly as `page_swipe.rs`
`install_monitor` and `peek_links.rs` `watch_mouse` already do.

Add `NSEventType::Pressure` to a local monitor (its own monitor, installed
alongside the swipe monitor from `install_page_swipes`). In the handler:

- read `event.stage()`; act only on `stage == 2` (deep click). Stage 1 is
  parked.
- confirm `event.pressure()` is finite (diagnostic only; stage gates the act).
- resolve the tab + page view under the event with the existing
  `scroll_zoom::page_tab_under(event)` / `page_view_under(event)` helpers
  (same hit-chain the swipe path uses).
- read `state.settings.force_peek`; if off, do nothing and let the event flow
  (native Look Up stays).
- map `event.locationInWindow()` -> the page view's local point -> CSS px.

### Point mapping

The window point is converted to the page view's coordinate space, then to CSS
px. The JS is handed the *view-local* point and the view width, and it does the
CSS conversion itself the same way Yab's `__yabPeekForce` does
(`unit = innerWidth / viewWidth`), then re-emits `x: cssX * devicePixelRatio`,
`y: cssY * devicePixelRatio` in the `peek` message — byte-identical to the
existing mouseup peek emit (`x: clientX(e) * scale`). So the Rust
`click_px()` / `OpenPeekAt` path is reused with no change: the force path and
the key-click path converge on the same `peek` message shape.

Window points -> view-local: `view.convertPoint:fromView:nil`, then flip y if
the view is not flipped (page views are top-left origin; match
`scroll_zoom`'s existing conversion).

## 2. Link-under-a-point: net-new JS + message + Rust bypass

The existing peek path has NO "link under an arbitrary point" entry:
`page_script.js` only emits `peek` from a real `mousedown`->`mouseup`, and
`peek_links.rs::decide()` -> `refusal()` demands a fresh, unused, recent real
mouse-up whose keys match. A force press has no such mouse-up.

### 2a. page_script.js: `handlers.forcePeek`

New message handler `forcePeek({ x, y, width })` (x/y are view-local points,
width is the view width in points). It:

1. bails if `!forcePeek` (the setting-branch flag) — so Look Up is never
   suppressed and no peek is sent when the setting is off.
2. `unit = innerWidth / width`; `cx = x * unit`, `cy = y * unit` (CSS px).
3. walks `document.elementFromPoint(cx, cy)` down through open shadow roots
   (like Yab's `under`), then up the parent chain to the nearest `<a>`/`<area>`
   with an http(s) href (reusing the existing `linkUrl` / `peekable` helpers).
4. if the hit is a cross-origin sub-frame element (`iframe`/`frame`/`embed`/
   `object`), emit `peek` WITHOUT x/y (so `click_px` is None -> `OpenPeek`).
5. otherwise emit `send("peek", { url, key: "force", origin, x: cx*scale,
   y: cy*scale, moved: 0 })`.
6. if no link, emit nothing (caller already let the event flow for Look Up —
   but see suppression note: we only suppress when a link is actually under
   the point, via the `webkitmouseforcewillbegin` listener, not here).

This reuses `linkUrl`, `peekable`, `linkAt`-style walking and the `scale`
(`devicePixelRatio`) already captured in the peek IIFE. It is net-new JS inside
that same closure, not a call into the existing mouseup path.

### 2b. peek_links.rs: force branch in `decide()`

`decide()` today refuses anything but `key == "site"` or a modifier key, and
gates non-site peeks on `refusal(mouse, ...)`. Add `key == "force"` as a third
first-class key, analogous to `"site"`:

- `"force"` maps to `LinkAction::Peek` when `state.settings.force_peek` is on
  (defence in depth: JS already gates, Rust re-checks so a spoofed message with
  the setting off cannot peek).
- `"force"` bypasses the `refusal()` mouse-up gate (it is a real force trigger,
  modelled on how `"site"` already skips `refusal()`, and distinct from the
  `peek_test_hooks()` env bypass).
- `http(url)` still required; `MAX_PEEK_URL` still enforced.
- main-frame-only `click_px` still applies (iframe degrades to `OpenPeek`),
  which is already how `click_px(&data, main_frame)` behaves — plus 2a sends no
  x/y for a sub-frame hit.

The `peek_link` dispatch (Split/Peek/navigate) is reused unchanged; a force
peek is a `LinkAction::Peek`.

### Telemetry

Count the force-peek path on `ardia-telemetry` counts, next to the existing
`page_swipe_takes` counter: `force_peek_opened` when a force peek dispatches,
`force_peek_no_link` when a deep click lands on no peekable link (so field data
shows the feature firing and its miss rate). Enum/count only, no URL — inside
the consent model.

## 3. Look Up suppression — SPIKE RESULT

Question: suppress the Mac's native dictionary "Look Up" that a force click
normally triggers, without a new engine hook?

Findings:

- The engine has zero force/pressure/quickLook code (grep: 0 hits for
  `forcewillbegin|quicklook|NSPressure|pressureChange` in `engine/`). The force
  behaviour is Chromium's stock `RenderWidgetHostViewMac`, which implements
  `quickLookWithEvent:` / `pressureChangeWithEvent:` and dispatches the Blink
  `webkitmouseforcewillbegin` / `webkitmouseforcedown` / `webkitmouseforceup`
  DOM events to the page. These are standard Blink events (not WebKit-only):
  Chromium's Mac force-touch path fires them, and a page calling
  `preventDefault()` on `webkitmouseforcewillbegin` cancels the view's Look Up,
  because that is exactly the contract Blink's force-touch handler honours.

- Route (a) — swallow the `Pressure` NSEvent in the app's local monitor
  (return nil): REJECTED for Chromium. A local monitor's nil return only blocks
  *further app-level dispatch* of that event; Chromium's
  `RenderWidgetHostViewMac` is a first-responder view that receives the
  pressure through AppKit's responder chain / its own `NSResponder` methods,
  and it has already begun `quickLook` by the time (or independently of
  whether) the local monitor returns. Local monitors are documented as
  observe-and-optionally-drop for *the current app's* dispatch, and the swipe
  monitor relies on that only to stop GPUI double-handling scroll — it does not
  prove Look Up can be cancelled this way. Treating (a) as unproven and not
  relying on it.

- Route (b) — JS `preventDefault` on `webkitmouseforcewillbegin`: VIABLE,
  pure app-side. The page_script (injected by ArdiaCore into every Chromium
  page) adds, inside the peek IIFE and gated on `forcePeek`:
  a capturing listener on `webkitmouseforcewillbegin` that, when a peekable
  link is under the event point (reuse `linkAt` on the event's target /
  `elementFromPoint` at its client coords), calls `e.preventDefault()`. That
  cancels the native Look Up before it starts, only over a link, only when the
  setting is on. This is exactly Yab's suppression (LinkPeek.swift:1760), and
  it needs no engine change.

### Verdict: pure app-side route works — NO engine hook needed, proceeding.

The suppression lives in JS (route b), not in the NSEvent monitor (route a).
The NSEvent Pressure monitor's job is only to *trigger the peek* (stage 2 ->
ask the page for the link -> dispatch `OpenPeekAt`); it does not try to cancel
Look Up. Suppression and trigger are decoupled:

- `webkitmouseforcewillbegin` + `preventDefault` (JS) stops Look Up over a link.
- `Pressure` stage-2 monitor (Rust) fires the peek.

One caveat to verify on-device (needs a build + trackpad, blocked on toolchain):
that Chromium here delivers `webkitmouseforcewillbegin` to the injected script's
world and that `preventDefault` there cancels Look Up in this engine build. The
driven-input test cannot prove the native Look Up negative (no WindowServer),
so this is called out as the on-device check that remains. If on-device shows
Chromium does NOT deliver that event to the isolated script world, suppression
would need an engine hook — that is the one escalation path, reported to the
conductor at that point, not before.

## Files

- NEW `crates/ardia-app/src/force_peek.rs` — the Pressure monitor, stage-2
  gate, hit-chain, point mapping, `call_page("forcePeek", ...)`, telemetry.
  Installed from `AppCoordinator::start` next to `scroll_zoom::install`.
- EDIT `crates/ardia-app/src/lib.rs`, `crates/ardia-app/src/coordinator.rs` —
  declare and install the monitor.
- EDIT `crates/ardia-engine/src/page_script.js` — `handlers.forcePeek`
  (elementFromPoint + open-shadow-root walk + `linkUrl`/`peekable` reuse) and
  the `webkitmouseforcewillbegin` capturing listener, both inside the peek IIFE.
- EDIT `crates/ardia-app/src/peek_links.rs` — the `"force"` key branch in
  `decide()` (bypasses the mouse-up `refusal()` gate, re-checks `force_peek`)
  and the `force_peek_opened` / `force_peek_no_link` telemetry counts.
- EDIT `crates/ardia-ui/src/settings/whats_sent.json` — the force-peek counts
  in the Usage group's peek-card copy.
- NEW `crates/ardia-app/tests/force_peek_driven.rs` — drives a real `peek`
  page-message with `key: "force"` through the coordinator; fails on main
  (force key refused, no peek) and passes with the trigger.

This branch is based directly on the merged `forcePeek` setting commit on main.

## WebKit force peek (net-new, mirrors the Chromium path)

The WebKit engine loads none of `page_script.js`; its peek trigger and link JS
are built from scratch, but they converge on the same `peek` page-message shape
(`key: "force"`) and the same `peek_links::decide` force branch, so the Rust
open path is shared with Chromium.

Scope v1: identical to Chromium. Trackpad Force Touch (stage-2 deep click) over
a link in a WebKit page peeks that link through `Action::OpenPeekAt` /
`OpenPeek`, gated on `settings.force_peek`. No stage-1 press-dim, link bump or
haptic. A cross-origin iframe link is not resolvable from the main-frame-only
script, so force peek over one does nothing (it never had a readable href).

### View side: Ardia owns `ArdiaWKWebView`

Unlike Chromium, Ardia owns the WebKit page view (`ArdiaWKWebView`), so the
trigger is a real `pressureChangeWithEvent:` override, not an NSEvent monitor:

- `pressureChangeWithEvent:` calls super, reads `event.stage`, and on the
  `<2 -> 2` edge (tracked per view so one deep click fires once) maps the
  window's `mouseLocationOutsideOfEventStream` to the view-local point (flipping
  y as `scroll_zoom` does) and runs `__ardiaForcePeek(x, y, width)` in the
  `ardia` world. The JS resolves the anchor under the point and posts the
  `peek` message; a miss counts `force_peek_no_link`.
- `quickLookWithEvent:` calls super unless `force_peek` is on and the last
  `webkitmouseforcewillbegin` was over a peekable link, so dictionary Look Up
  still works off a link and when the setting is off.

### JS side: `assets/webkit/force_peek.js` (ardia world, main frame, doc end)

A WKUserScript mirroring Chromium's `handlers.forcePeek` + the
`webkitmouseforcewillbegin` listener: `elementFromPoint` walking open shadow
roots, `linkUrl`/`peekable` with the same guards (http(s), no `download`, not
in an editable), and `innerWidth / width` -> CSS px -> `* devicePixelRatio`.
`webkitmouseforcewillbegin` `preventDefault`s over a peekable link (the primary
Look Up suppression, as Yab does) and reports whether it held, driving the
`quickLook:` fallback. The `forcePeek` flag is pushed from `reconcile` via
`__ardiaForcePeekConfig` and re-checked in `peek_links::decide`, so a stale or
spoofed message with the setting off cannot peek.

### On-device check that remains

As on Chromium, the native Look Up negative cannot be proved without a
WindowServer (the driven test drives the `peek` message, not a real press).
To verify in a build with a trackpad: a Force Touch over a link peeks and shows
no dictionary panel; a Force Touch off a link, and any Force Touch with the
setting off, still shows the native Look Up. This is the one path the harness
cannot cover.
