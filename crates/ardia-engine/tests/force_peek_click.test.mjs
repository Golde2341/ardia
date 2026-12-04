import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = readFileSync(join(repository, "crates/ardia-engine/src/page_script.js"), "utf8");

class Node {
  constructor() {
    this._nodeType = 1;
    this.parentElement = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.ownerDocument = null;
    this.listeners = new Map();
  }
  get nodeType() {
    return this._nodeType;
  }
  get isConnected() {
    return true;
  }
  get namespaceURI() {
    return "http://www.w3.org/1999/xhtml";
  }
  get localName() {
    return this.tag ?? "div";
  }
  get isContentEditable() {
    return false;
  }
  get baseURI() {
    return "https://host.example/";
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  getAttributeNS() {
    return null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  querySelector() {
    return null;
  }
  addEventListener(name, fn, options) {
    const capture = options === true || (options && options.capture);
    const list = this.listeners.get(name) ?? [];
    list.push({ fn, capture: !!capture });
    this.listeners.set(name, list);
  }
  removeEventListener() {}
  get shadowRoot() {
    return null;
  }
}

class Anchor extends Node {
  constructor(href) {
    super();
    this.tag = "a";
    this.attributes.set("href", href);
    this._href = href;
  }
  get href() {
    return this._href;
  }
  click() {}
}

function makeContext() {
  const sent = [];
  const anchor = new Anchor("https://peek.example/target");
  anchor.ownerDocument = null;

  const docListeners = new Map();
  class DocumentClass {
    constructor() {
      this.readyState = "complete";
      this.documentElement = new Node();
      this.scrollingElement = new Node();
      this.body = new Node();
      this.hidden = false;
      this.visibilityState = "visible";
    }
    get baseURI() {
      return "https://host.example/";
    }
    addEventListener(name, fn, options) {
      const capture = options === true || (options && options.capture);
      const list = docListeners.get(name) ?? [];
      list.push({ fn, capture: !!capture });
      docListeners.set(name, list);
    }
    removeEventListener() {}
    querySelector() {
      return null;
    }
    createElement() {
      return new Anchor("");
    }
    getSelection() {
      const s = new SelectionStub();
      s._collapsed = true;
      return s;
    }
    elementFromPoint() {
      return anchor;
    }
  }
  const document = new DocumentClass();
  document.documentElement.ownerDocument = document;
  anchor.ownerDocument = document;

  const winListeners = new Map();
  const window = {
    top: null,
    parent: null,
    self: null,
    innerWidth: 1000,
    innerHeight: 800,
    origin: "https://host.example",
    location: { protocol: "https:", origin: "https://host.example", hostname: "host.example", href: "https://host.example/" },
    performance: { now: () => 1000 },
    document,
    addEventListener(name, fn, options) {
      const capture = options === true || (options && options.capture);
      const list = winListeners.get(name) ?? [];
      list.push({ fn, capture: !!capture });
      winListeners.set(name, list);
    },
    removeEventListener() {},
    getComputedStyle() {
      return { scrollSnapType: "none", writingMode: "horizontal-tb" };
    },
    requestAnimationFrame() {
      return 0;
    },
    setTimeout() {
      return 0;
    },
  };
  window.top = window;
  window.parent = window;
  window.self = window;
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get() { return 1; } });

  class EventBase {
    constructor(type, options = {}) {
      this.type = type;
      this._isTrusted = options.isTrusted !== false;
      this._button = options.button ?? 0;
      this._altKey = !!options.altKey;
      this._shiftKey = !!options.shiftKey;
      this._metaKey = !!options.metaKey;
      this._ctrlKey = !!options.ctrlKey;
      this._clientX = options.clientX ?? 0;
      this._clientY = options.clientY ?? 0;
      this._ts = options.timeStamp ?? 0;
      this.target = options.target ?? null;
      this._path = options.path ?? [];
      this._defaultPrevented = false;
      this._stopped = false;
    }
    get isTrusted() {
      return this._isTrusted;
    }
    get timeStamp() {
      return this._ts;
    }
    get eventPhase() {
      return this._phase ?? 2;
    }
    get defaultPrevented() {
      return this._defaultPrevented;
    }
    preventDefault() {
      this._defaultPrevented = true;
    }
    stopImmediatePropagation() {
      this._stopped = true;
    }
    stopPropagation() {}
    composedPath() {
      return this._path;
    }
  }
  class MouseEventBase extends EventBase {
    get button() {
      return this._button;
    }
    get altKey() {
      return this._altKey;
    }
    get shiftKey() {
      return this._shiftKey;
    }
    get metaKey() {
      return this._metaKey;
    }
    get ctrlKey() {
      return this._ctrlKey;
    }
    get clientX() {
      return this._clientX;
    }
    get clientY() {
      return this._clientY;
    }
  }

  class URLImpl {
    constructor(href, base) {
      const url = new URL(href, base);
      this._href = url.href;
      this._hostname = url.hostname;
      this._protocol = url.protocol;
      this._origin = url.origin;
    }
    get href() {
      return this._href;
    }
    get hostname() {
      return this._hostname;
    }
    get protocol() {
      return this._protocol;
    }
    get origin() {
      return this._origin;
    }
  }
  function PageTransitionEventStub() {}
  Object.defineProperty(PageTransitionEventStub.prototype, "persisted", { configurable: true, get() { return false; } });
  function SelectionStub() {}
  Object.defineProperty(SelectionStub.prototype, "isCollapsed", { configurable: true, get() { return this._collapsed !== false; } });

  const dispatch = (listeners, event) => {
    for (const { fn } of listeners.get(event.type) ?? []) {
      fn(event);
      if (event._stopped) break;
    }
  };

  class Media extends Node {
    get paused() {
      return true;
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
  }
  function Navigator() {}
  const navigator = Object.create(Navigator.prototype);
  navigator.mediaDevices = undefined;
  navigator.userActivation = { isActive: false, hasBeenActive: false };
  navigator.mediaSession = { setActionHandler() {}, metadata: null };
  class MutationObserverStub {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  window.Navigator = Navigator;
  window.MutationObserver = MutationObserverStub;
  window.HTMLMediaElement = Media;

  const context = vm.createContext({
    window,
    document,
    location: window.location,
    self: window,
    navigator,
    performance: window.performance,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: () => {},
    getComputedStyle: window.getComputedStyle,
    requestAnimationFrame: window.requestAnimationFrame,
    setTimeout: window.setTimeout,
    queueMicrotask: (fn) => fn(),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    Node,
    Element: Node,
    HTMLElement: Node,
    HTMLAnchorElement: Anchor,
    HTMLAreaElement: Anchor,
    HTMLMediaElement: Media,
    MutationObserver: MutationObserverStub,
    EventTarget,
    Navigator,
    Document: DocumentClass,
    ShadowRoot: function ShadowRoot() {},
    Selection: SelectionStub,
    PageTransitionEvent: PageTransitionEventStub,
    Event: EventBase,
    MouseEvent: MouseEventBase,
    URL: URLImpl,
    Reflect,
    Proxy,
    Object,
    Array,
    Number,
    String,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    WeakSet,
    RegExp,
    Date,
    isFinite,
    console,
  });

  const receive = vm.runInContext(`(${source})`, context)((kind, json) => {
    sent.push({ kind, data: JSON.parse(json) });
  });

  return { window, document, anchor, sent, winListeners, docListeners, dispatch, EventBase, MouseEventBase, receive };
}

function configurePeek(h, forcePeek) {
  h.receive("peekConfig", JSON.stringify({ modifier: "shift", split: "altShift", trace: false, otherSites: false, forcePeek }));
}

function mouseEvent(h, type, opts) {
  const e = new h.MouseEventBase(type, { ...opts, path: [h.anchor] });
  e._ts = opts.timeStamp ?? 0;
  return e;
}

test("a shift-click peek suppresses its own trailing click (positive control: the peek path initialized)", () => {
  const h = makeContext();
  configurePeek(h, true);
  h.dispatch(h.winListeners, mouseEvent(h, "mousedown", { clientX: 100, clientY: 100 }));
  h.dispatch(h.winListeners, mouseEvent(h, "mouseup", { clientX: 100, clientY: 100, shiftKey: true, timeStamp: 5 }));
  const peek = h.sent.find((m) => m.kind === "peek");
  assert.ok(peek, "a shift-click over a link sends a peek");
  const click = mouseEvent(h, "click", { clientX: 100, clientY: 100, timeStamp: 5 });
  h.dispatch(h.winListeners, click);
  assert.equal(click.defaultPrevented, true, "the modifier peek cancels its trailing click");
});

test("B2: a force peek suppresses the trailing click so no tab opens", () => {
  const h = makeContext();
  configurePeek(h, true);
  h.dispatch(h.winListeners, mouseEvent(h, "mousedown", { clientX: 240, clientY: 96 }));
  h.receive("forcePeek", JSON.stringify({ x: 240, y: 96, width: 1000 }));
  const peek = h.sent.find((m) => m.kind === "peek" && m.data.key === "force");
  assert.ok(peek, "the force peek is sent for the link under the point");
  const click = mouseEvent(h, "click", { clientX: 240, clientY: 96, timeStamp: 9 });
  h.dispatch(h.winListeners, click);
  assert.equal(click.defaultPrevented, true, "the force peek cancels the trailing click");
  assert.equal(click._stopped, true, "the force peek stops the click reaching the page");
});

test("B2: with force peek off, a deep press neither peeks nor cancels the click", () => {
  const h = makeContext();
  configurePeek(h, false);
  h.dispatch(h.winListeners, mouseEvent(h, "mousedown", { clientX: 240, clientY: 96 }));
  h.receive("forcePeek", JSON.stringify({ x: 240, y: 96, width: 1000 }));
  assert.ok(!h.sent.some((m) => m.kind === "peek"), "no peek when the setting is off");
  const click = mouseEvent(h, "click", { clientX: 240, clientY: 96, timeStamp: 9 });
  h.dispatch(h.winListeners, click);
  assert.equal(click.defaultPrevented, false, "the normal click is left alone when force peek is off");
});
