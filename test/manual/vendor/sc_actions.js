// Vendored, UNMODIFIED, from
// C:\Users\user\.pi\agent\skills\smart-crawler\assets\chrome_extension\sc_actions.js (the
// smart-crawler skill's own vendored copy of page-agent's action layer). Do not edit;
// re-vendor to update. HARNESS-ONLY: injected by test/manual/*.mjs via
// page.addInitScript()/page.evaluate() into throwaway-data-root browser sessions. This file
// is NOT imported anywhere under scripts/dashboard/client/src -- see the grep gate in
// control-wiring-audit.mjs's own self-check (Phase 3 of
// docs/plans/2026-07-31-page-agent-adoption.md, section 8 rule 1: "No component in the app
// may ever hold both the dehydrated text of untrusted content and an action primitive").
//
// Original header follows verbatim.
/*
 * sc_actions.js - robust page-action layer for smart-crawler headed driving.
 *
 * Ported (trimmed) from page-agent's page-controller:
 *   packages/page-controller/src/actions.ts  (clickElement, inputTextElement,
 *                                              selectOptionElement, scrollVertically/Horizontally)
 *   packages/page-controller/src/utils/index.ts (getNativeValueSetter, type guards, waitFor)
 *
 * page-agent is MIT licensed (repo LICENSE: MIT, (c) 2026 SimonLuvRamen /
 * Alibaba Group Holding Limited). This derivative retains that MIT notice.
 *
 * Deliberately DROPPED from the original: the SimulatorMask animated-cursor
 * events (movePointerToElement / clickPointer / enablePassThrough /
 * disablePassThrough). We have no mask overlay, so elementFromPoint hit-tests
 * the real element directly and clicks are pure synthetic events + .click().
 *
 * Injected once per page load into the MAIN world (alongside dom_tree.js) by
 * background.js get_state. Exposes window.__scActions = { click, type, select,
 * scroll }. All methods are async; callers await the returned promise.
 */
(function () {
  "use strict";
  if (window.__scActions) return; // idempotent

  // ---- type guards (instanceof fails across iframes; use tagName) ----
  function isInput(el) { return !!el && el.nodeType === 1 && el.tagName === "INPUT"; }
  function isTextArea(el) { return !!el && el.nodeType === 1 && el.tagName === "TEXTAREA"; }
  function isSelect(el) { return !!el && el.nodeType === 1 && el.tagName === "SELECT"; }

  // Native value setter off the element's OWN prototype (iframe-safe). This is
  // the key to driving React-controlled inputs: React overrides the instance
  // `value` setter, so setting el.value directly is swallowed; the prototype
  // setter writes the real value, then a dispatched `input` event notifies React.
  function getNativeValueSetter(el) {
    var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
    return d && d.set ? d.set : null;
  }

  function waitFor(seconds) {
    return new Promise(function (resolve) { setTimeout(resolve, seconds * 1000); });
  }

  function scrollIntoViewIfNeeded(el) {
    try {
      if (typeof el.scrollIntoViewIfNeeded === "function") {
        el.scrollIntoViewIfNeeded();
      } else {
        el.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
      }
    } catch (e) {}
  }

  // ---- click ----
  var lastClickedElement = null;
  function blurLastClickedElement() {
    if (lastClickedElement) {
      try {
        lastClickedElement.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
        lastClickedElement.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
        lastClickedElement.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        lastClickedElement.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
        lastClickedElement.blur();
      } catch (e) {}
      lastClickedElement = null;
    }
  }

  // Full W3C Pointer Events + UI Events click sequence:
  // pointerover/enter -> mouseover/enter -> pointerdown -> mousedown ->
  // [focus] -> pointerup -> mouseup -> click. Hit-tests elementFromPoint so
  // events target the innermost element (matching real browser behavior).
  async function click(element) {
    blurLastClickedElement();
    lastClickedElement = element;

    scrollIntoViewIfNeeded(element);
    var frame = element.ownerDocument && element.ownerDocument.defaultView
      ? element.ownerDocument.defaultView.frameElement : null;
    if (frame) scrollIntoViewIfNeeded(frame);

    var rect = element.getBoundingClientRect();
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;

    var doc = element.ownerDocument;
    var hitTarget = null;
    try { hitTarget = doc.elementFromPoint(x, y); } catch (e) {}
    var target = (hitTarget && hitTarget.nodeType === 1 && element.contains(hitTarget))
      ? hitTarget : element;

    var pointerOpts = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: "mouse" };
    var mouseOpts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };

    try {
      // Hover
      target.dispatchEvent(new PointerEvent("pointerover", pointerOpts));
      target.dispatchEvent(new PointerEvent("pointerenter", Object.assign({}, pointerOpts, { bubbles: false })));
      target.dispatchEvent(new MouseEvent("mouseover", mouseOpts));
      target.dispatchEvent(new MouseEvent("mouseenter", Object.assign({}, mouseOpts, { bubbles: false })));
      // Press
      target.dispatchEvent(new PointerEvent("pointerdown", pointerOpts));
      target.dispatchEvent(new MouseEvent("mousedown", mouseOpts));
      // Focus the original (nearest focusable) element, not the hit-test target.
      try { element.focus({ preventScroll: true }); } catch (e) {}
      // Release
      target.dispatchEvent(new PointerEvent("pointerup", pointerOpts));
      target.dispatchEvent(new MouseEvent("mouseup", mouseOpts));
      // Activation behavior (navigation, submit) bubbles from target to ancestor.
      target.click();
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
    await waitFor(0.05);
    return { ok: true };
  }

  // ---- type ----
  // opts: { clearFirst, pressEnter }. Non-contenteditable uses the React-safe
  // native setter; contenteditable uses Plan A (synthetic beforeinput/input)
  // with a Plan B execCommand fallback if the text didn't land.
  async function type(element, text, opts) {
    opts = opts || {};
    var clearFirst = !!opts.clearFirst;
    var pressEnter = !!opts.pressEnter;
    text = String(text);

    var isCE = !!element.isContentEditable;
    if (!isInput(element) && !isTextArea(element) && !isCE) {
      return { ok: false, error: "element is not input, textarea, or contenteditable" };
    }

    await click(element);

    if (isCE) {
      var desired = clearFirst ? text : ((element.innerText || "") + text);
      // Plan A: synthetic events (works for React contenteditable, Quill).
      if (clearFirst) {
        if (element.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true, cancelable: true, inputType: "deleteContent"
        }))) {
          element.innerText = "";
          element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContent" }));
        }
      }
      if (element.dispatchEvent(new InputEvent("beforeinput", {
        bubbles: true, cancelable: true, inputType: "insertText", data: text
      }))) {
        element.innerText = desired;
        element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      }
      var planA = element.innerText.trim() === desired.trim();
      if (!planA) {
        // Plan B: execCommand (deprecated but integrates with undo/rich editors).
        try {
          element.focus();
          var d = element.ownerDocument;
          var selection = (d.defaultView || window).getSelection();
          var range = d.createRange();
          range.selectNodeContents(element);
          selection.removeAllRanges();
          selection.addRange(range);
          if (clearFirst) {
            d.execCommand("delete", false);
          } else {
            selection.collapseToEnd();
          }
          d.execCommand("insertText", false, text);
        } catch (e) {}
      }
      element.dispatchEvent(new Event("change", { bubbles: true }));
      element.blur();
    } else {
      var setter = getNativeValueSetter(element);
      var val = clearFirst ? text : ((element.value || "") + text);
      if (setter) {
        setter.call(element, val);
      } else {
        // Fallback: instance setter (non-React inputs).
        try { element.value = val; } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
      }
      // Notify frameworks (React onChange listens on `input`).
      element.dispatchEvent(new Event("input", { bubbles: true }));
      // Retain change dispatch for plain forms that only listen to `change`.
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }

    if (pressEnter) {
      var o = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
      try {
        element.dispatchEvent(new KeyboardEvent("keydown", o));
        element.dispatchEvent(new KeyboardEvent("keyup", o));
      } catch (e) {}
    }

    await waitFor(0.1);
    if (!isCE) blurLastClickedElement();
    return { ok: true };
  }

  // ---- select (ported from selectOptionElement) ----
  async function select(element, optionText) {
    if (!isSelect(element)) return { ok: false, error: "element is not a <select>" };
    var want = String(optionText).trim();
    var options = Array.prototype.slice.call(element.options);
    var opt = null;
    for (var i = 0; i < options.length; i++) {
      if ((options[i].textContent || "").trim() === want) { opt = options[i]; break; }
    }
    if (!opt) {
      // secondary match on value
      for (var j = 0; j < options.length; j++) {
        if (String(options[j].value).trim() === want) { opt = options[j]; break; }
      }
    }
    if (!opt) return { ok: false, error: 'option "' + optionText + '" not found' };
    element.value = opt.value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(0.1);
    return { ok: true, value: opt.value };
  }

  // ---- scroll (element-scoped; ported from scrollVertically/Horizontally) ----
  // Walks up from the element to the nearest scrollable ancestor and scrolls it.
  function scrollAxis(startEl, amount, axis) {
    var el = startEl;
    var attempts = 0;
    var vertical = axis === "y";
    while (el && attempts < 10) {
      var cs = window.getComputedStyle(el);
      var overflow = vertical ? cs.overflowY : cs.overflowX;
      var hasScrollable = /(auto|scroll|overlay)/.test(overflow);
      var canScroll = vertical
        ? el.scrollHeight > el.clientHeight
        : el.scrollWidth > el.clientWidth;
      if (hasScrollable && canScroll) {
        var before = vertical ? el.scrollTop : el.scrollLeft;
        var maxScroll = vertical
          ? el.scrollHeight - el.clientHeight
          : el.scrollWidth - el.clientWidth;
        var delta = amount / 3;
        if (delta > 0) delta = Math.min(delta, maxScroll - before);
        else delta = Math.max(delta, -before);
        if (vertical) el.scrollTop = before + delta; else el.scrollLeft = before + delta;
        var after = vertical ? el.scrollTop : el.scrollLeft;
        var actual = after - before;
        if (Math.abs(actual) > 0.5) {
          return { ok: true, scrolled: actual, container: el.tagName };
        }
      }
      if (el === document.body || el === document.documentElement) break;
      el = el.parentElement;
      attempts++;
    }
    return { ok: false, scrolled: 0, error: "no scrollable container found" };
  }

  async function scroll(element, dy, dx) {
    dy = dy || 0; dx = dx || 0;
    var res = { ok: true };
    if (dy) { var ry = scrollAxis(element, dy, "y"); res.y = ry; if (!ry.ok) res.ok = false; }
    if (dx) { var rx = scrollAxis(element, dx, "x"); res.x = rx; if (!rx.ok) res.ok = false; }
    return res;
  }

  window.__scActions = { click: click, type: type, select: select, scroll: scroll };
})();
