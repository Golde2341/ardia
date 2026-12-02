(() => {
  if (window.__ardiaForcePeek) return;
  let forcePeek = true;
  const apply = Function.prototype.apply;
  const getter = (proto, name) => {
    const get = Object.getOwnPropertyDescriptor(proto, name).get;
    return (o) => apply.call(get, o, []);
  };
  const localName = getter(Element.prototype, "localName");
  const namespace = getter(Element.prototype, "namespaceURI");
  const anchorHref = getter(HTMLAnchorElement.prototype, "href");
  const areaHref = getter(HTMLAreaElement.prototype, "href");
  const baseURI = getter(Node.prototype, "baseURI");
  const nodeType = getter(Node.prototype, "nodeType");
  const isContentEditable = getter(HTMLElement.prototype, "isContentEditable");
  const ratio = getter(window, "devicePixelRatio");
  const clientX = getter(MouseEvent.prototype, "clientX");
  const clientY = getter(MouseEvent.prototype, "clientY");
  const isTrusted = getter(Event.prototype, "isTrusted");
  const hasAttribute = Element.prototype.hasAttribute;
  const getAttribute = Element.prototype.getAttribute;
  const getAttributeNS = Element.prototype.getAttributeNS;
  const preventDefault = Event.prototype.preventDefault;
  const test = RegExp.prototype.test;
  const elementFromPoint = Document.prototype.elementFromPoint;
  const shadowRootOf = (() => {
    const get = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot");
    return get && get.get;
  })();
  const rootElementFromPoint = ShadowRoot.prototype && ShadowRoot.prototype.elementFromPoint;
  const URLCtor = URL;
  const SVG = "http://www.w3.org/2000/svg";
  const XHTML = "http://www.w3.org/1999/xhtml";
  const post = (data) => {
    try {
      window.webkit.messageHandlers.ardia.postMessage({ kind: "peek", data, frame: "" });
    } catch (e) {}
  };
  const held = (on) => {
    try {
      window.webkit.messageHandlers.ardia.postMessage({ kind: "peekForce", data: { held: on }, frame: "" });
    } catch (e) {}
  };
  const linkUrl = (el) => {
    const name = localName(el);
    if (name !== "a" && name !== "area") return null;
    if (namespace(el) === SVG) {
      const raw = apply.call(getAttribute, el, ["href"]) ?? apply.call(getAttributeNS, el, ["http://www.w3.org/1999/xlink", "href"]);
      return raw === null ? "" : new URLCtor(raw, baseURI(el)).href;
    }
    if (!apply.call(hasAttribute, el, ["href"])) return "";
    return name === "a" ? anchorHref(el) : areaHref(el);
  };
  const inEditable = (el) => {
    for (let node = el; node && nodeType(node) === 1; node = node.parentElement) {
      if (namespace(node) === XHTML) return isContentEditable(node);
    }
    return false;
  };
  const peekable = (hit) =>
    !!hit && !!hit.url && !apply.call(hasAttribute, hit.link, ["download"]) && apply.call(test, /^https?:/i, [hit.url]) && !inEditable(hit.link);
  const under = (x, y) => {
    let el = apply.call(elementFromPoint, document, [x, y]);
    let depth = 0;
    while (el && shadowRootOf && rootElementFromPoint && depth < 32) {
      const root = apply.call(shadowRootOf, el, []);
      if (!root) break;
      const inner = apply.call(rootElementFromPoint, root, [x, y]);
      if (!inner || inner === el) break;
      el = inner;
      depth++;
    }
    return el;
  };
  const anchorFrom = (el) => {
    for (let node = el; node && nodeType(node) === 1; node = node.parentElement) {
      const url = linkUrl(node);
      if (url !== null) return { link: node, url };
    }
    return null;
  };
  window.__ardiaForcePeekConfig = (on) => {
    forcePeek = on !== false;
  };
  window.__ardiaForcePeek = (x, y, width) => {
    if (!forcePeek) return false;
    const unit = width > 0 ? innerWidth / width : 1;
    const cx = x * unit;
    const cy = y * unit;
    const hit = anchorFrom(under(cx, cy));
    if (!peekable(hit)) return false;
    const scale = ratio(window);
    post({ url: hit.url, key: "force", origin: location.origin, x: cx * scale, y: cy * scale, moved: 0 });
    return true;
  };
  addEventListener(
    "webkitmouseforcewillbegin",
    (e) => {
      if (!isTrusted(e)) return;
      const over = forcePeek && peekable(anchorFrom(under(clientX(e), clientY(e))));
      held(over);
      if (over) apply.call(preventDefault, e, []);
    },
    true,
  );
})();
