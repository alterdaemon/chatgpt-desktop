/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

(() => {
  if (window.__specShellVimiumNavigation) {
    return;
  }

  const HINT_ALPHABET = "asdfghjklqwertyuiopzxcvbnm";
  const HINT_OVERLAY_SELECTOR = "[data-specshell-hints='true']";
  const VERTICAL_STEP = 72;
  const HORIZONTAL_STEP = 48;
  const MAX_HINT_CANDIDATES = 420;
  const KEY_SEQUENCE_TIMEOUT_MS = 1500;
  const MIN_VISIBLE_HINT_SIZE = 6;
  const HISTORY_JUMP_TIMEOUT_MS = 60000;
  // Hints and scrolling work from roles, visibility and layout rather than from the identity
  // of site containers, so a site redesign that renames or moves them cannot remove a region
  // of the window from navigation.
  const PRIMARY_INPUT_SELECTOR = "#prompt-textarea, form [role='textbox'][contenteditable='true'], form textarea";
  const INTERACTIVE_SELECTOR = [
    "a[href]",
    "button",
    "summary",
    "[role='button']",
    "[role='link']",
    "[role='menuitem']",
    "input[type='button']",
    "input[type='submit']",
    "input[type='reset']"
  ].join(",");
  const SUPPLEMENTAL_INTERACTIVE_SELECTOR = [
    INTERACTIVE_SELECTOR,
    "[tabindex]:not([tabindex='-1'])",
    "[aria-haspopup='menu']",
    "[aria-expanded]"
  ].join(",");
  const EDITABLE_SELECTOR = [
    "textarea",
    "input:not([type='button']):not([type='checkbox']):not([type='color']):not([type='file']):not([type='hidden']):not([type='image']):not([type='radio']):not([type='range']):not([type='reset']):not([type='submit'])",
    "[contenteditable='true']",
    "[contenteditable='']",
    "[role='textbox']"
  ].join(",");

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function isEditableElement(element) {
    if (!element || !(element instanceof Element)) {
      return false;
    }

    if (element.closest("input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']")) {
      return true;
    }

    if (element instanceof HTMLInputElement) {
      const inputType = (element.type || "text").toLowerCase();
      return !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(inputType);
    }

    return element.isContentEditable;
  }

  function isEditableContext() {
    if (document.designMode === "on") {
      return true;
    }

    const activeElement = document.activeElement;
    if (isEditableElement(activeElement)) {
      return true;
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return false;
    }

    const anchorNode = selection.anchorNode;
    const anchorElement = anchorNode instanceof Element ? anchorNode : anchorNode && anchorNode.parentElement;
    return isEditableElement(anchorElement);
  }

  function isVisible(element) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    if (!canInteractWithElement(element)) {
      return false;
    }

    const rects = Array.from(element.getClientRects()).filter((rect) => rect.width > MIN_VISIBLE_HINT_SIZE && rect.height > MIN_VISIBLE_HINT_SIZE);
    return rects.some((rect) => rect.bottom >= 0 && rect.right >= 0 && rect.top <= window.innerHeight && rect.left <= window.innerWidth);
  }

  function getActiveTranscript() {
    // SPA navigation retains earlier conversations in hidden DOM subtrees.
    return [...document.querySelectorAll("main [data-app-action-timeline-scroll]")].find(isVisible) || null;
  }

  function getVisibleHintMetrics(element) {
    if (!(element instanceof HTMLElement)) {
      return null;
    }

    // Geometry first: collection now spans the whole document, and most elements in long
    // lists are off screen, so reject them before the costlier ancestor style walk.
    const rect = element.getBoundingClientRect();
    if (rect.width <= MIN_VISIBLE_HINT_SIZE || rect.height <= MIN_VISIBLE_HINT_SIZE) {
      return null;
    }

    const intersectionArea = getViewportIntersectionArea(rect);
    if (intersectionArea <= 0) {
      return null;
    }

    if (!canInteractWithElement(element)) {
      return null;
    }

    return { rect, intersectionArea };
  }

  function hasVisibleRendering(element) {
    for (let current = element; current; current = current.parentElement) {
      const style = window.getComputedStyle(current);
      if (
        style.visibility === "hidden" ||
        style.display === "none" ||
        Number.parseFloat(style.opacity || "1") <= 0.01 ||
        current.hasAttribute("inert") ||
        current.getAttribute("aria-hidden") === "true"
      ) {
        return false;
      }

      if (current === element && style.pointerEvents === "none") {
        return false;
      }
    }

    return true;
  }

  function canInteractWithElement(element) {
    return hasVisibleRendering(element) && !element.hasAttribute("disabled") && element.getAttribute("aria-disabled") !== "true";
  }

  function getHintRect(element) {
    const rects = Array.from(element.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
    return rects.find((rect) => rect.bottom >= 0 && rect.right >= 0 && rect.top <= window.innerHeight && rect.left <= window.innerWidth) || null;
  }

  function getHintProbePoint(rect) {
    return {
      x: clamp(Math.round(rect.left + Math.min(Math.max(rect.width * 0.35, 8), rect.width / 2)), 0, Math.max(0, window.innerWidth - 1)),
      y: clamp(Math.round(rect.top + Math.min(Math.max(rect.height * 0.35, 8), rect.height / 2)), 0, Math.max(0, window.innerHeight - 1))
    };
  }

  function getInteractiveCandidate(element, selector) {
    if (!(element instanceof HTMLElement)) {
      return null;
    }

    return element.matches(selector) ? element : element.closest(selector);
  }

  function isHintOverlayElement(element) {
    return element instanceof HTMLElement && element.closest(HINT_OVERLAY_SELECTOR) instanceof HTMLElement;
  }

  function getCandidatePriority(element) {
    if (!(element instanceof HTMLElement)) {
      return -1;
    }

    if (element instanceof HTMLAnchorElement && element.href) {
      return 6;
    }

    if (element instanceof HTMLButtonElement) {
      return 5;
    }

    if (element.matches("summary, input[type='button'], input[type='submit'], input[type='reset']")) {
      return 4;
    }

    if (element.getAttribute("role") === "button" || element.getAttribute("role") === "link" || element.getAttribute("role") === "menuitem") {
      return 3;
    }

    if (element.hasAttribute("aria-haspopup") || element.hasAttribute("aria-expanded")) {
      return 2;
    }

    if (element.hasAttribute("tabindex")) {
      return 1;
    }

    return 0;
  }

  function resolveInteractiveFromStack(nodes, selector) {
    let bestCandidate = null;
    let bestPriority = -1;

    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || isHintOverlayElement(node)) {
        continue;
      }

      const candidate = getInteractiveCandidate(node, selector);
      if (!(candidate instanceof HTMLElement)) {
        continue;
      }

      const priority = getCandidatePriority(candidate);
      if (priority > bestPriority) {
        bestCandidate = candidate;
        bestPriority = priority;
      }

      if (priority >= 5) {
        break;
      }
    }

    return bestCandidate;
  }

  function resolveInteractiveAtPoint(x, y, selector) {
    return resolveInteractiveFromStack(document.elementsFromPoint(x, y), selector);
  }

  function resolveInteractiveAtRect(rect, selector) {
    if (!rect) {
      return null;
    }

    const probe = getHintProbePoint(rect);
    return resolveInteractiveAtPoint(probe.x, probe.y, selector);
  }

  function getViewportIntersectionArea(rect) {
    const width = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
    const height = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
    if (width <= 0 || height <= 0) {
      return 0;
    }

    return width * height;
  }

  function isScrollable(element, axis) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    const style = window.getComputedStyle(element);
    const overflow = axis === "x" ? style.overflowX : style.overflowY;
    const allowed = overflow === "auto" || overflow === "scroll" || overflow === "overlay";
    if (!allowed) {
      return false;
    }

    if (axis === "x") {
      return element.scrollWidth - element.clientWidth > 8;
    }

    return element.scrollHeight - element.clientHeight > 8;
  }

  function findScrollableAtPoint(x, y, axis) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (!isHintOverlayElement(element) && isScrollable(element, axis) && isVisible(element)) {
        return element;
      }
    }

    return null;
  }

  // Scroll target, in order: the scrollable region around the focused element, then the
  // scrollable region under the last known pointer position, then the main conversation
  // region, then the document. The first match wins and keys never chain to another region,
  // so a key that cannot scroll the chosen region does not move an unrelated one.
  function pickScrollTarget(axis, pointer) {
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    for (let current = activeElement; current; current = current.parentElement) {
      if (isScrollable(current, axis) && isVisible(current)) {
        return current;
      }
    }

    if (
      pointer &&
      pointer.x >= 0 && pointer.y >= 0 &&
      pointer.x < window.innerWidth && pointer.y < window.innerHeight
    ) {
      const underPointer = findScrollableAtPoint(pointer.x, pointer.y, axis);
      if (underPointer) {
        return underPointer;
      }
    }

    const main = document.querySelector("main");
    // The default is the conversation itself, not whichever nested code/card
    // scroller happens to pass under a viewport probe as the thread moves.
    // Explicit focus and pointer contexts above still take precedence.
    if (axis === "y") {
      const transcript = getActiveTranscript();
      if (transcript && isScrollable(transcript, axis)) return transcript;
    }
    const mainRect = main instanceof HTMLElement ? main.getBoundingClientRect() : null;
    const hasMainRect = mainRect && mainRect.width > 0 && mainRect.height > 0;
    const regionLeft = hasMainRect ? Math.max(0, mainRect.left) : 0;
    const regionRight = hasMainRect ? Math.min(window.innerWidth, mainRect.right) : window.innerWidth;
    const regionTop = hasMainRect ? Math.max(0, mainRect.top) : 0;
    const regionBottom = hasMainRect ? Math.min(window.innerHeight, mainRect.bottom) : window.innerHeight;
    const centerX = Math.round((regionLeft + regionRight) / 2);
    const regionHeight = regionBottom - regionTop;
    const probePoints = [
      [centerX, Math.round(regionTop + regionHeight * 0.5)],
      [centerX, Math.round(regionTop + regionHeight * 0.25)],
      [centerX, Math.round(regionTop + regionHeight * 0.75)]
    ];

    for (const [x, y] of probePoints) {
      const found = findScrollableAtPoint(x, y, axis);
      if (found) {
        return found;
      }
    }

    return document.scrollingElement || document.documentElement;
  }

  function getNodeDepth(element) {
    let depth = 0;

    for (let current = element; current; current = current.parentElement) {
      depth += 1;
    }

    return depth;
  }

  // The whole document is the hint root. Occlusion resolution in pickHintTargetElement keeps
  // page elements that sit under an open menu, popover or dialog out of the hint set.
  function getHintRoot() {
    return document.body instanceof HTMLElement ? document.body : null;
  }

  function collectInteractiveElements(root, selector) {
    if (!(root instanceof HTMLElement)) {
      return [];
    }

    return root.matches(selector)
      ? [root, ...root.querySelectorAll(selector)]
      : Array.from(root.querySelectorAll(selector));
  }

  function pickHintTargetElement(element, root) {
    if (!(element instanceof HTMLElement) || !(root instanceof HTMLElement)) {
      return null;
    }

    const metrics = getVisibleHintMetrics(element);
    if (!metrics) {
      return null;
    }

    const resolvedElement = resolveVisibleInteractiveElement(metrics.rect);
    if (!(resolvedElement instanceof HTMLElement) || !root.contains(resolvedElement) || !areRelatedInteractiveElements(element, resolvedElement)) {
      return null;
    }

    const resolvedMetrics = getVisibleHintMetrics(resolvedElement);
    if (!resolvedMetrics) {
      return null;
    }

    return {
      element: resolvedElement,
      rect: resolvedMetrics.rect,
      intersectionArea: resolvedMetrics.intersectionArea,
      depth: getNodeDepth(resolvedElement)
    };
  }

  function collectHintCandidatesFromRoot(root, selector, seen) {
    if (!(root instanceof HTMLElement)) {
      return [];
    }

    const scoredCandidates = [];
    const candidates = collectInteractiveElements(root, selector);

    for (const element of candidates) {
      if (!(element instanceof HTMLElement) || seen.has(element) || isHintOverlayElement(element)) {
        continue;
      }

      const candidate = pickHintTargetElement(element, root);
      if (!candidate || seen.has(candidate.element)) {
        continue;
      }

      seen.add(candidate.element);
      scoredCandidates.push({
        ...candidate,
        root
      });
    }

    return scoredCandidates;
  }

  function getHintCandidates(root) {
    if (!(root instanceof HTMLElement)) {
      return [];
    }

    const scoredCandidates = collectHintCandidatesFromRoot(root, INTERACTIVE_SELECTOR, new Set());

    scoredCandidates.sort((left, right) => {
      if (left.rect.top !== right.rect.top) {
        return left.rect.top - right.rect.top;
      }

      if (left.rect.left !== right.rect.left) {
        return left.rect.left - right.rect.left;
      }

      if (right.intersectionArea !== left.intersectionArea) {
        return right.intersectionArea - left.intersectionArea;
      }

      return right.depth - left.depth;
    });

    return scoredCandidates.slice(0, MAX_HINT_CANDIDATES);
  }

  function createHintCodes(count) {
    const codes = [];
    let length = 1;

    // Every label in a session has the same length: mixing a with aa makes
    // the complete label a impossible to select with prefix-based matching.
    while (HINT_ALPHABET.length ** length < count) {
      length += 1;
    }

    const build = (prefix, remaining) => {
      if (codes.length >= count) {
        return;
      }

      if (remaining === 0) {
        codes.push(prefix);
        return;
      }

      for (const char of HINT_ALPHABET) {
        build(prefix + char, remaining - 1);
        if (codes.length >= count) {
          return;
        }
      }
    };

    build("", length);
    return codes;
  }

  function isPrintableKey(event) {
    return event.key.length === 1 && !/\s/.test(event.key);
  }

  function resolveActivatableElement(hint) {
    const directElement = hint && hint.element;
    if (directElement instanceof HTMLElement && directElement.isConnected) {
      const directRect = directElement.getBoundingClientRect();
      if (getViewportIntersectionArea(directRect) > 0) {
        return directElement;
      }
    }

    const rect = hint && hint.rect;
    const candidate = resolveInteractiveAtRect(rect, SUPPLEMENTAL_INTERACTIVE_SELECTOR);
    if (candidate instanceof HTMLElement) {
      return candidate;
    }

    return directElement instanceof HTMLElement ? directElement : null;
  }

  function dispatchPointerActivation(element, rect) {
    if (!(element instanceof HTMLElement) || !rect) {
      return;
    }

    const probe = getHintProbePoint(rect);
    const eventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: probe.x,
      clientY: probe.y,
      button: 0
    };

    for (const eventName of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const EventCtor = eventName.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      element.dispatchEvent(new EventCtor(eventName, eventInit));
    }

  }

  function activateElement(element, hint, alternate) {
    if (!(element instanceof HTMLElement) || !element.isConnected) {
      return;
    }

    const anchor = element instanceof HTMLAnchorElement ? element : element.closest("a[href]");

    element.focus({ preventScroll: false });

    dispatchPointerActivation(element, hint && hint.rect);

    if (anchor instanceof HTMLAnchorElement && anchor.href) {
      if (alternate) {
        window.open(anchor.href, "_blank", "noopener");
        return;
      }

      anchor.click();
      return;
    }

    if (typeof element.click === "function") {
      element.click();
    }

    if (element.getAttribute("role") === "button" || element.getAttribute("role") === "link") {
      for (const key of ["Enter", " "]) {
        element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }));
        element.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, composed: true }));
      }
    }
  }

  function resolveVisibleInteractiveElement(rect) {
    const candidate = resolveInteractiveAtRect(rect, SUPPLEMENTAL_INTERACTIVE_SELECTOR);
    if (candidate instanceof HTMLElement) {
      return candidate;
    }

    return null;
  }

  function areRelatedInteractiveElements(left, right) {
    if (!(left instanceof HTMLElement) || !(right instanceof HTMLElement)) {
      return false;
    }

    return left === right || left.contains(right) || right.contains(left);
  }

  class VimiumNavigationController {
    constructor() {
      this.enabled = false;
      this.historyPatched = false;
      this.originalHistoryMethods = {};
      this.hintMode = null;
      this.overlay = null;
      this.hints = [];
      this.hintRefreshFrame = null;
      this.hintMutationObserver = null;
      this.hintLayoutDirty = false;
      this.frameRingStyles = [];
      this.pendingSequence = "";
      this.pendingSequenceTimer = null;
      this.historyJump = null;
      // Last known pointer position, used to choose which scrollable region keys act on.
      this.pointer = null;
      this.boundPointerMove = (event) => {
        this.pointer = { x: event.clientX, y: event.clientY };
      };
      this.boundKeydown = (event) => this.handleKeydown(event);
      this.boundPageCleanup = () => {
        this.exitHintMode();
        this.cancelHistoryJump();
      };
      this.boundVisibilityCleanup = () => {
        if (document.hidden) {
          this.exitHintMode();
          this.cancelHistoryJump();
        }
      };
      this.boundHintModeCleanup = () => {
        this.exitHintMode();
        this.cancelHistoryJump();
      };
      this.boundRouteCleanup = () => {
        if (!this.enabled) {
          return;
        }

        this.exitHintMode();
        this.cancelHistoryJump();
        this.pointer = null;
      };
    }

    enable() {
      if (this.enabled) {
        return;
      }

      this.enabled = true;
      window.addEventListener("keydown", this.boundKeydown, true);
      window.addEventListener("mousemove", this.boundPointerMove, { capture: true, passive: true });
      window.addEventListener("pagehide", this.boundPageCleanup);
      window.addEventListener("blur", this.boundVisibilityCleanup);
      document.addEventListener("visibilitychange", this.boundVisibilityCleanup);
      this.patchHistory();
      window.addEventListener("popstate", this.boundRouteCleanup);
      window.addEventListener("hashchange", this.boundRouteCleanup);
    }

    disable() {
      if (!this.enabled) {
        return;
      }

      this.enabled = false;
      window.removeEventListener("keydown", this.boundKeydown, true);
      window.removeEventListener("mousemove", this.boundPointerMove, { capture: true });
      this.pointer = null;
      window.removeEventListener("pagehide", this.boundPageCleanup);
      window.removeEventListener("blur", this.boundVisibilityCleanup);
      document.removeEventListener("visibilitychange", this.boundVisibilityCleanup);
      window.removeEventListener("popstate", this.boundRouteCleanup);
      window.removeEventListener("hashchange", this.boundRouteCleanup);
      this.restoreHistory();
      this.exitHintMode();
      this.clearPendingSequence();
      this.cancelHistoryJump();
    }

    attachHintModeListeners() {
      window.addEventListener("resize", this.boundHintModeCleanup);
      window.addEventListener("scroll", this.boundHintModeCleanup, true);
      document.addEventListener("mousedown", this.boundHintModeCleanup, true);

      const observedRoot = this.hintMode && this.hintMode.root;
      if (typeof MutationObserver === "function" && observedRoot instanceof HTMLElement) {
        this.hintMutationObserver = new MutationObserver(() => {
          this.markHintLayoutDirty();
        });
        this.hintMutationObserver.observe(observedRoot, {
          childList: true,
          subtree: true
        });
      }
    }

    detachHintModeListeners() {
      window.removeEventListener("resize", this.boundHintModeCleanup);
      window.removeEventListener("scroll", this.boundHintModeCleanup, true);
      document.removeEventListener("mousedown", this.boundHintModeCleanup, true);

      if (this.hintMutationObserver) {
        this.hintMutationObserver.disconnect();
        this.hintMutationObserver = null;
      }

      if (this.hintRefreshFrame) {
        window.cancelAnimationFrame(this.hintRefreshFrame);
        this.hintRefreshFrame = null;
      }
    }

    patchHistory() {
      if (this.historyPatched) {
        return;
      }

      this.historyPatched = true;

      const wrap = (methodName) => {
        const original = history[methodName];
        if (typeof original !== "function") {
          return;
        }

        this.originalHistoryMethods[methodName] = original;

        history[methodName] = (...args) => {
          const previousUrl = location.href;
          const result = original.apply(history, args);
          if (this.enabled) {
            if (location.href !== previousUrl) this.boundRouteCleanup();
            else if (this.hintMode) this.exitHintMode();
          }
          return result;
        };
      };

      wrap("pushState");
      wrap("replaceState");
    }

    restoreHistory() {
      if (!this.historyPatched) {
        return;
      }

      for (const methodName of ["pushState", "replaceState"]) {
        const original = this.originalHistoryMethods[methodName];
        if (typeof original === "function") {
          history[methodName] = original;
        }
      }

      this.originalHistoryMethods = {};
      this.historyPatched = false;
    }

    handleKeydown(event) {
      if (!this.enabled || event.defaultPrevented || event.isComposing || event.repeat) {
        return;
      }

      if (event.key !== "Shift" && event.key !== "CapsLock") this.cancelHistoryJump();

      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (this.hintMode) {
        this.handleHintKeydown(event);
        return;
      }

      if (this.handlePendingSequence(event)) {
        return;
      }

      if (event.key === "Shift" || event.key === "CapsLock") {
        return;
      }

      if (event.key === "Escape" && this.exitEditableContext(event)) {
        this.clearPendingSequence();
        return;
      }

      if (isEditableContext()) {
        this.clearPendingSequence();
        return;
      }

      switch (event.key.toLowerCase()) {
        case "g":
          if (event.key === "G" || event.shiftKey) {
            this.clearPendingSequence();
            event.preventDefault();
            event.stopPropagation();
            this.scrollToEdge("bottom");
            break;
          }

          this.startPendingSequence("g");
          event.preventDefault();
          event.stopPropagation();
          break;
        case "j":
          this.clearPendingSequence();
          this.scrollBy(0, VERTICAL_STEP, event);
          break;
        case "k":
          this.clearPendingSequence();
          this.scrollBy(0, -VERTICAL_STEP, event);
          break;
        case "h":
          this.clearPendingSequence();
          this.scrollBy(-HORIZONTAL_STEP, 0, event);
          break;
        case "l":
          this.clearPendingSequence();
          this.scrollBy(HORIZONTAL_STEP, 0, event);
          break;
        case "d":
          this.clearPendingSequence();
          this.scrollBy(0, Math.round(window.innerHeight * 0.5), event);
          break;
        case "u":
          this.clearPendingSequence();
          this.scrollBy(0, -Math.round(window.innerHeight * 0.5), event);
          break;
        case "f":
          this.clearPendingSequence();
          event.preventDefault();
          event.stopPropagation();
          this.enterHintMode(event.key === "F");
          break;
        default:
          if (isPrintableKey(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
          this.clearPendingSequence();
          break;
      }
    }

    handlePendingSequence(event) {
      if (this.pendingSequence !== "g") {
        return false;
      }

      if (event.key === "Escape") {
        this.clearPendingSequence();
        return false;
      }

      if (event.key.toLowerCase() === "g" && (event.key === "G" || event.shiftKey)) {
        this.clearPendingSequence();
        return false;
      }

      if (event.key === "g") {
        event.preventDefault();
        event.stopPropagation();
        this.clearPendingSequence();
        this.scrollToEdge("top");
        return true;
      }

      if (event.key === "i") {
        event.preventDefault();
        event.stopPropagation();
        this.clearPendingSequence();
        this.focusPrimaryInput();
        return true;
      }

      if (isPrintableKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        this.clearPendingSequence();
        return true;
      }

      if (event.key === "Shift" || event.key === "CapsLock") {
        return false;
      }

      this.clearPendingSequence();
      return false;
    }

    startPendingSequence(sequence) {
      this.pendingSequence = sequence;

      if (this.pendingSequenceTimer) {
        window.clearTimeout(this.pendingSequenceTimer);
      }

      this.pendingSequenceTimer = window.setTimeout(() => {
        this.clearPendingSequence();
      }, KEY_SEQUENCE_TIMEOUT_MS);
    }

    clearPendingSequence() {
      this.pendingSequence = "";

      if (this.pendingSequenceTimer) {
        window.clearTimeout(this.pendingSequenceTimer);
        this.pendingSequenceTimer = null;
      }
    }

    markHintLayoutDirty() {
      if (!this.hintMode) {
        return;
      }

      this.hintLayoutDirty = true;
      this.scheduleHintRefresh();
    }

    scheduleHintRefresh() {
      if (!this.hintMode || this.hintRefreshFrame) {
        return;
      }

      this.hintRefreshFrame = window.requestAnimationFrame(() => {
        this.hintRefreshFrame = null;

        if (!this.hintMode) {
          return;
        }

        this.updateHintLayout();
        this.renderHints();
      });
    }

    updateHintLayout() {
      if (!this.hintMode || !this.hintLayoutDirty) {
        return;
      }

      const root = this.hintMode.root;
      if (!(root instanceof HTMLElement)) {
        this.exitHintMode();
        return;
      }

      for (const hint of this.hints) {
        const candidate = pickHintTargetElement(hint.element, hint.root instanceof HTMLElement ? hint.root : root);
        hint.rect = candidate ? candidate.rect : null;
      }

      this.hintLayoutDirty = false;
    }

    exitEditableContext(event) {
      const activeElement = document.activeElement;
      if (!isEditableElement(activeElement)) {
        return false;
      }

      event.preventDefault();
      event.stopPropagation();

      if (typeof activeElement.blur === "function") {
        activeElement.blur();
      }

      if (document.activeElement === activeElement && document.body instanceof HTMLElement) {
        document.body.focus({ preventScroll: true });
      }

      const selection = window.getSelection();
      if (selection && typeof selection.removeAllRanges === "function") {
        selection.removeAllRanges();
      }

      return true;
    }

    handleHintKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.exitHintMode();
        return;
      }

      if (!/^[a-z]$/i.test(event.key)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (!HINT_ALPHABET.includes(key)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      this.hintMode.input += key;
      this.renderHints();

      const matches = this.hints.filter((hint) => hint.code.startsWith(this.hintMode.input));
      if (matches.length === 1 && matches[0].code === this.hintMode.input) {
        this.activateHint(matches[0]);
        return;
      }

      if (matches.length === 0) {
        this.exitHintMode();
      }
    }

    scrollBy(left, top, event) {
      event.preventDefault();
      event.stopPropagation();

      const verticalTarget = top !== 0 ? pickScrollTarget("y", this.pointer) : null;
      const horizontalTarget = left !== 0 ? pickScrollTarget("x", this.pointer) : null;
      const target = verticalTarget || horizontalTarget;

      if (target && typeof target.scrollBy === "function") {
        target.scrollBy({ left, top, behavior: "auto" });
        return;
      }

      window.scrollBy({ left, top, behavior: "auto" });
    }

    scrollToEdge(edge) {
      let target = pickScrollTarget("y", this.pointer);
      const transcript = getActiveTranscript();
      // A resting pointer over an embedded code/card scroller must not turn a
      // conversation-edge command into a jump inside that incidental content.
      // Deliberately focused nested regions and the sidebar retain their context.
      if (transcript instanceof HTMLElement && target !== transcript && transcript.contains(target) &&
          !target.contains(document.activeElement)) target = transcript;
      const inConversation = transcript instanceof HTMLElement && (target === transcript ||
        ((target === document.scrollingElement || target === document.documentElement) && !isScrollable(transcript, "y")));
      if (inConversation) {
        if (edge === "bottom") {
          const button = [...document.querySelectorAll("main button")].find(element =>
            /^(?:scroll|jump) to (?:the )?(?:bottom|latest)$/i.test(element.getAttribute("aria-label") || element.getAttribute("title") || "") && isVisible(element));
          if (button) {
            button.click();
            return;
          }
        } else {
          this.startHistoryJump(transcript);
          return;
        }
      }
      const top = edge === "top" ? 0 : target.scrollHeight;

      if (target && typeof target.scrollTo === "function") {
        target.scrollTo({ top, behavior: "auto" });
        return;
      }

      window.scrollTo({ top, behavior: "auto" });
    }

    cancelHistoryJump() {
      const jump = this.historyJump;
      if (!jump) return;
      this.historyJump = null;
      jump.observer.disconnect();
      jump.resizeObserver?.disconnect();
      window.clearTimeout(jump.timeout);
      if (jump.frame) window.cancelAnimationFrame(jump.frame);
      jump.target.removeEventListener("scroll", jump.scroll);
      for (const type of ["wheel", "touchstart", "pointerdown", "click"]) window.removeEventListener(type, jump.cancel, true);
    }

    startHistoryJump(target) {
      this.cancelHistoryJump();
      // Release the site's sticky-bottom mode once, rather than fighting its
      // later layout updates with repeated top corrections.
      target.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: true }));
      if (!target.isConnected || getActiveTranscript() !== target) return;
      const selector = "[data-chatgpt-search-message-ids], [data-testid^='conversation-turn-'], [data-message-author-role]";
      const units = () => [...target.querySelectorAll(selector)].filter(element => element.getClientRects().length > 0);
      const identify = element => element ? {
        element,
        key: element.getAttribute("data-chatgpt-search-message-ids") || element.getAttribute("data-testid") || element.getAttribute("data-message-id"),
      } : null;
      const head = () => {
        const first = target.querySelector(selector);
        return identify(first?.getClientRects().length ? first : units()[0]);
      };
      const same = (left, right) => Boolean(left && right && (left.key && right.key ? left.key === right.key : left.element === right.element));
      const first = head();
      const jump = { target, url: location.href, frame: null, first, alignedFrames: 0, settleFrames: 1,
        pendingAnchors: [], accountedTop: target.scrollTop,
        seen: new Set(first ? [first.key || first.element] : []) };
      jump.cancel = () => this.cancelHistoryJump();
      const current = () => this.historyJump === jump && target.isConnected && location.href === jump.url && getActiveTranscript() === target;
      const consumeAnchoring = () => {
        const movement = target.scrollTop - jump.accountedTop;
        jump.accountedTop = target.scrollTop;
        let height = 0;
        for (let index = 0; index < jump.pendingAnchors.length; index++) {
          height += jump.pendingAnchors[index];
          if (movement > 1 && Math.abs(movement - height) <= 1) {
            // One write may restore several prepended pages at once. Consume
            // their geometry before correction, never again in the next frame.
            jump.pendingAnchors.splice(0, index + 1);
            return true;
          }
        }
        return false;
      };
      const align = () => {
        jump.frame = null;
        if (this.historyJump !== jump) return;
        if (!current()) { this.cancelHistoryJump(); return; }
        consumeAnchoring();
        // A bounded frame burst settles browser anchoring without restarting a
        // smooth animation or turning every scroll/resize into another command.
        target.scrollTo({ top: 0, behavior: "instant" });
        jump.accountedTop = target.scrollTop;
        const first = head();
        if (first?.element.matches("[data-testid='conversation-turn-0']") && target.scrollTop <= 1) {
          if (++jump.alignedFrames >= 2 && jump.pendingAnchors.length === 0) { this.cancelHistoryJump(); return; }
        } else jump.alignedFrames = 0;
        if (jump.settleFrames > 0) {
          jump.settleFrames--;
          jump.frame = window.requestAnimationFrame(align);
        }
      };
      const queueAlignment = () => {
        jump.alignedFrames = 0;
        jump.settleFrames = 1;
        if (!jump.frame) jump.frame = window.requestAnimationFrame(align);
      };
      jump.queue = () => {
        if (this.historyJump !== jump) return;
        if (!target.isConnected || location.href !== jump.url) { jump.cancel(); return; }
        const next = head();
        if (same(next, jump.first)) { jump.first = next; return; }
        if (!next || jump.seen.has(next.key || next.element)) return;
        if (!jump.first) {
          // The command can arrive before the visible transcript hydrates.
          if (!current()) { jump.cancel(); return; }
          jump.first = next;
          jump.seen.add(next.key || next.element);
          queueAlignment();
          return;
        }
        // Real prepends move the previous oldest message after a new one.
        // Stable keys survive React recreating those rows; node churn alone
        // (or a virtualizer cycling through already seen heads) is not progress.
        const previous = units().find(element => same(identify(element), jump.first)) ||
          (target.contains(jump.first.element) ? jump.first.element : null);
        if (!previous || !(next.element.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
        if (!current()) { jump.cancel(); return; }
        const height = previous.getBoundingClientRect().top - next.element.getBoundingClientRect().top;
        if (height > 1) jump.pendingAnchors.push(height);
        jump.first = next;
        jump.seen.add(next.key || next.element);
        queueAlignment();
      };
      jump.scroll = () => {
        if (this.historyJump !== jump) return;
        if (!current()) { jump.cancel(); return; }
        // Arbitrary reflow/scrolling is not evidence of older-page anchoring.
        if (consumeAnchoring()) queueAlignment();
      };
      jump.observer = new MutationObserver(jump.queue);
      jump.observer.observe(target, { childList: true, subtree: true });
      if (typeof ResizeObserver === "function") {
        jump.resizeObserver = new ResizeObserver(() => { if (this.historyJump === jump && !current()) jump.cancel(); });
        jump.resizeObserver.observe(target);
      }
      target.addEventListener("scroll", jump.scroll, { passive: true });
      for (const type of ["wheel", "touchstart", "pointerdown", "click"]) window.addEventListener(type, jump.cancel, { capture: true, passive: true });
      jump.timeout = window.setTimeout(jump.cancel, HISTORY_JUMP_TIMEOUT_MS);
      this.historyJump = jump;
      align();
    }

    focusPrimaryInput() {
      const activeElement = document.activeElement;
      if (isEditableElement(activeElement)) {
        if (typeof activeElement.focus === "function") {
          activeElement.focus({ preventScroll: false });
        }
        return;
      }

      // Prefer the message composer over other editable fields (a search box in the sidebar
      // would otherwise win by sitting higher on the page).
      for (const composerInput of document.querySelectorAll(PRIMARY_INPUT_SELECTOR)) {
        if (composerInput instanceof HTMLElement && isVisible(composerInput) && typeof composerInput.focus === "function") {
          composerInput.focus({ preventScroll: false });
          return;
        }
      }

      const candidates = Array.from(document.querySelectorAll(EDITABLE_SELECTOR)).filter((element) => isVisible(element));
      const target = candidates.sort((left, right) => {
        const leftRect = getHintRect(left) || left.getBoundingClientRect();
        const rightRect = getHintRect(right) || right.getBoundingClientRect();

        if (leftRect.top !== rightRect.top) {
          return leftRect.top - rightRect.top;
        }

        return leftRect.left - rightRect.left;
      })[0];

      if (!target || typeof target.focus !== "function") {
        return;
      }

      target.focus({ preventScroll: false });
      if (target instanceof HTMLElement && target.isContentEditable) {
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(target);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
    }

    enterHintMode(alternate) {
      // Collected fresh on every entry: a cache would go stale when the sidebar, a menu or the
      // thread changes without a scroll, and it would then label elements that are gone.
      const root = getHintRoot();
      const candidates = getHintCandidates(root);
      if (candidates.length === 0) {
        return;
      }

      this.exitHintMode();
      // The website paints the transcript focus ring on a decorative sibling,
      // not on the focused scroller. Limit suppression to that noninteractive
      // overlay while hints are active; never remove a control's focus indicator.
      for (const ring of document.querySelectorAll('main [data-app-action-timeline-scroll] ~ [class*="peer-focus-visible/transcript:ring"]')) {
        if (!(ring instanceof HTMLElement) || getComputedStyle(ring).pointerEvents !== "none") continue;
        const saved = ["box-shadow", "outline"].map(property => [property, ring.style.getPropertyValue(property), ring.style.getPropertyPriority(property)]);
        this.frameRingStyles.push({ ring, saved });
        for (const [property] of saved) ring.style.setProperty(property, "none", "important");
      }
      this.hintMode = {
        alternate,
        input: "",
        root
      };
      this.hintLayoutDirty = false;
      this.attachHintModeListeners();
      this.overlay = document.createElement("div");
      this.overlay.setAttribute("data-specshell-hints", "true");
      Object.assign(this.overlay.style, {
        position: "fixed",
        inset: "0",
        pointerEvents: "none",
        zIndex: "2147483647",
        fontFamily: "ui-monospace, monospace"
      });
      document.documentElement.appendChild(this.overlay);

      const codes = createHintCodes(candidates.length);
      this.hints = candidates.map((candidate, index) => ({
        code: codes[index],
        element: candidate.element,
        root: candidate.root,
        rect: candidate.rect,
        marker: document.createElement("div")
      }));

      for (const hint of this.hints) {
        hint.marker.textContent = hint.code;
        hint.marker.setAttribute("data-hint-code", hint.code);
        Object.assign(hint.marker.style, {
          position: "fixed",
          padding: "1px 4px",
          border: "1px solid #5a4300",
          borderRadius: "4px",
          background: "#ffe38a",
          color: "#111111",
          fontSize: "12px",
          fontWeight: "700",
          lineHeight: "1.2",
          letterSpacing: "0.04em",
          boxShadow: "0 1px 3px rgba(0, 0, 0, 0.28)",
          textTransform: "uppercase"
        });
        this.overlay.appendChild(hint.marker);
      }

      this.hintLayoutDirty = true;
      this.updateHintLayout();
      this.renderHints();
    }

    renderHints() {
      if (!this.hintMode || !this.overlay) {
        return;
      }

      const prefix = this.hintMode.input;
      const occupiedPositions = [];
      let hasVisibleMatch = false;

      for (const hint of this.hints) {
        const rect = hint.rect;
        const matches = hint.code.startsWith(prefix);

        if (!rect || !matches) {
          hint.marker.style.display = "none";
          continue;
        }

        hasVisibleMatch = true;
        hint.marker.style.display = "block";
        const markerWidth = 80;
        const markerHeight = 24;
        let left = clamp(rect.left + 4, 4, window.innerWidth - markerWidth);
        let top = clamp(rect.top + 4, 4, window.innerHeight - markerHeight);

        for (const position of occupiedPositions) {
          const overlapsHorizontally = Math.abs(position.left - left) < markerWidth - 12;
          const overlapsVertically = Math.abs(position.top - top) < markerHeight - 4;
          if (overlapsHorizontally && overlapsVertically) {
            top = clamp(position.top + markerHeight, 4, window.innerHeight - markerHeight);
          }
        }

        occupiedPositions.push({ left, top });
        hint.marker.style.left = `${left}px`;
        hint.marker.style.top = `${top}px`;
        hint.marker.style.opacity = hint.code === prefix ? "1" : "0.96";
        hint.marker.style.background = hint.code === prefix ? "#ffbf47" : "#ffe38a";
        const text = prefix ? `${prefix}${hint.code.slice(prefix.length)}` : hint.code;
        if (hint.marker.textContent !== text) hint.marker.textContent = text;
      }
      if (!hasVisibleMatch) {
        this.exitHintMode();
      }
    }

    activateHint(hint) {
      this.hintLayoutDirty = true;
      this.updateHintLayout();
      const element = resolveActivatableElement(hint);
      const alternate = this.hintMode && this.hintMode.alternate;
      this.exitHintMode();

      if (!(element instanceof HTMLElement) || !element.isConnected) {
        return;
      }

      activateElement(element, hint, alternate);
    }

    exitHintMode() {
      this.clearPendingSequence();
      this.detachHintModeListeners();
      this.hintMode = null;
      this.hintLayoutDirty = false;
      this.hints = [];
      for (const { ring, saved } of this.frameRingStyles) {
        for (const [property, value, priority] of saved) {
          if (value) ring.style.setProperty(property, value, priority);
          else ring.style.removeProperty(property);
        }
      }
      this.frameRingStyles = [];

      if (this.overlay && this.overlay.isConnected) {
        this.overlay.remove();
      }

      this.overlay = null;
    }
  }

  const controller = new VimiumNavigationController();

  window.__specShellVimiumNavigation = {
    exitHintMode() {
      controller.exitHintMode();
    },
    isEnabled() {
      return controller.enabled;
    },
    setEnabled(enabled) {
      if (enabled) {
        controller.enable();
      } else {
        controller.disable();
      }
    }
  };
})();
