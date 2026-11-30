// ==UserScript==
// @name           Safari Compact for GWfox-T
// @description    Safari-style active-tab address field for GWfox-T
// @include        main
// ==/UserScript==

(() => {
  "use strict";

  if (location.href !== "chrome://browser/content/browser.xhtml") return;
  if (window.__safariCompactCleanup) window.__safariCompactCleanup();

  const tabs = gBrowser.tabContainer;
  const urlbar = document.querySelector("#urlbar");
  const input = urlbar?.querySelector(".urlbar-input");
  const toolbar = document.querySelector("#TabsToolbar");

  if (!tabs || !urlbar || !input || !toolbar) return;

  const shelfPaintHost = document.querySelector("#nav-bar");
  const inputContainer = urlbar.querySelector(".urlbar-input-container");
  const glyphSlot = document.querySelector("#trust-icon-container");
  const glyph = document.querySelector("#trust-icon");

  /*
   * Validate every native prerequisite before taking ownership of DOM.
   * A partial initialization therefore leaves no nodes or cleanup handle.
   */
  if (!shelfPaintHost || !inputContainer || !glyphSlot || !glyph) return;

  const lifecycle = {
    disposed: false,
    generation: 0,
    disposers: []
  };

  function own(disposer) {
    lifecycle.disposers.push(disposer);
    return disposer;
  }

  function ownEvent(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    own(() => target.removeEventListener(type, listener, options));
  }

  function ownObserver(observer) {
    own(() => observer.disconnect());
    return observer;
  }

  function ownNode(node) {
    own(() => node.remove());
    return node;
  }

  function patchMethod(owner, name, replacement) {
    const original = owner?.[name];
    if (typeof original !== "function") return original;

    owner[name] = replacement;
    own(() => {
      if (owner[name] === replacement) owner[name] = original;
    });
    return original;
  }

  const scheduler = (() => {
    const frames = new Map();
    const timers = new Map();
    const oneShotTimers = new Set();

    function cancelFrame(name) {
      const handle = frames.get(name);
      if (handle == null) return;
      cancelAnimationFrame(handle);
      frames.delete(name);
    }

    function scheduleFrame(name, callback) {
      cancelFrame(name);
      const generation = lifecycle.generation;
      const handle = requestAnimationFrame(timestamp => {
        if (frames.get(name) === handle) frames.delete(name);
        if (!lifecycle.disposed && generation === lifecycle.generation) {
          callback(timestamp);
        }
      });
      frames.set(name, handle);
      return handle;
    }

    function cancelTimer(name) {
      const handle = timers.get(name);
      if (handle == null) return;
      clearTimeout(handle);
      timers.delete(name);
    }

    function scheduleTimer(name, callback, delay) {
      cancelTimer(name);
      const generation = lifecycle.generation;
      const handle = setTimeout(() => {
        if (timers.get(name) === handle) timers.delete(name);
        if (!lifecycle.disposed && generation === lifecycle.generation) {
          callback();
        }
      }, delay);
      timers.set(name, handle);
      return handle;
    }

    function scheduleOneShotTimer(callback, delay) {
      const generation = lifecycle.generation;
      const handle = setTimeout(() => {
        oneShotTimers.delete(handle);
        if (!lifecycle.disposed && generation === lifecycle.generation) {
          callback();
        }
      }, delay);
      oneShotTimers.add(handle);
      return handle;
    }

    function scheduleMicrotask(callback) {
      const generation = lifecycle.generation;
      queueMicrotask(() => {
        if (!lifecycle.disposed && generation === lifecycle.generation) {
          callback();
        }
      });
    }

    function invalidate() {
      lifecycle.generation += 1;
      for (const handle of frames.values()) cancelAnimationFrame(handle);
      for (const handle of timers.values()) clearTimeout(handle);
      for (const handle of oneShotTimers) clearTimeout(handle);
      frames.clear();
      timers.clear();
      oneShotTimers.clear();
    }

    return {
      cancelFrame,
      scheduleFrame,
      cancelTimer,
      scheduleTimer,
      scheduleOneShotTimer,
      scheduleMicrotask,
      invalidate
    };
  })();

  const closeButton = ownNode(document.createElement("button"));
  closeButton.id = "safari-v8-exact-close";
  closeButton.type = "button";
  closeButton.tabIndex = -1;

  const reloadButton = ownNode(document.createElement("button"));
  reloadButton.id = "safari-v8-tab-reload";
  reloadButton.type = "button";
  reloadButton.tabIndex = -1;

  const shelfProbe = ownNode(document.createElement("div"));
  shelfProbe.id = "safari-v8-shelf-geometry-probe";
  shelfProbe.setAttribute("aria-hidden", "true");

  document.documentElement.appendChild(closeButton);
  document.documentElement.appendChild(reloadButton);
  /*
 * Keep the shelf below both address and native tab surfaces. TabsToolbar
 * paints above the nav bar, so the shelf belongs inside #nav-bar. Fixed
 * positioning keeps its viewport geometry stable.
 */
  shelfPaintHost.prepend(shelfProbe);

  let visible = false;
  let closeHover = false;
  let reloadHover = false;
  /*
   * Own the complete interactive new-tab transaction. Geometry consumers may
   * read the current snapshot, but identity, cancellation, restoration
   * classification and preload capability remain private to this adapter.
   */
  const newTabAdapter = (() => {
    const state = {
      identity: 0,
      opening: false,
      tab: null,
      geometry: null,
      restorePending: false,
      preloadChecked: false,
      replenishPreload: null
    };

    function markRestoreCommand() {
      state.restorePending = true;
      scheduler.scheduleTimer("restore-tab-command", () => {
        state.restorePending = false;
      }, 1000);
    }

    function consumeRestoreClassification() {
      const restoring = state.restorePending;
      scheduler.cancelTimer("restore-tab-command");
      state.restorePending = false;
      return restoring;
    }

    function begin(tab, geometry = null) {
      scheduler.cancelFrame("opening-geometry");
      state.identity += 1;
      state.opening = true;
      state.tab = tab;
      state.geometry = geometry;
      return state.identity;
    }

    function owns(tab, identity = state.identity) {
      return state.opening &&
        identity === state.identity &&
        tab === state.tab;
    }

    function setGeometry(geometry) {
      state.geometry = geometry;
    }

    function cancel(tab = null) {
      if (tab && tab !== state.tab) return false;
      scheduler.cancelFrame("opening-geometry");
      state.identity += 1;
      state.opening = false;
      state.tab = null;
      state.geometry = null;
      clearOpeningContentOcclusion();
      document.documentElement.classList.remove("safari-v8-opening-clock");
      return true;
    }

    function complete(tab, identity) {
      if (!owns(tab, identity)) return false;
      state.opening = false;
      state.tab = null;
      state.geometry = null;
      clearOpeningContentOcclusion();
      document.documentElement.classList.remove("safari-v8-opening-clock");
      return true;
    }

    function preloadCallable() {
      if (state.preloadChecked) return state.replenishPreload;
      state.preloadChecked = true;
      try {
        const module = ChromeUtils.importESModule(
          "moz-src:///browser/components/tabbrowser/NewTabPagePreloading.sys.mjs"
        );
        const owner = module?.NewTabPagePreloading;
        if (typeof owner?.maybeCreatePreloadedBrowser === "function") {
          state.replenishPreload =
            owner.maybeCreatePreloadedBrowser.bind(owner);
        }
      } catch {
        // Unsupported Firefox versions retain native preload behavior.
      }
      return state.replenishPreload;
    }

    function replenish(tab) {
      if (lifecycle.disposed ||
          !noScrollLayoutEnabled() ||
          !tab?.isConnected ||
          tab.closing ||
          !tab.linkedPanel ||
          gBrowser.preloadedBrowser ||
          window.closed) {
        return;
      }

      try {
        preloadCallable()?.(window);
      } catch {
        // Preserve native behavior without exposing privileged diagnostics.
      }
    }

    function dispose() {
      scheduler.cancelTimer("restore-tab-command");
      state.restorePending = false;
      cancel();
      state.preloadChecked = true;
      state.replenishPreload = null;
    }

    return {
      begin,
      cancel,
      complete,
      consumeRestoreClassification,
      dispose,
      markRestoreCommand,
      owns,
      replenish,
      setGeometry,
      get geometry() {
        return state.geometry;
      },
      get identity() {
        return state.identity;
      },
      get opening() {
        return state.opening;
      },
      get tab() {
        return state.tab;
      }
    };
  })();
  let addressOwner = null;
  let shelfProbeAnimationToken = 0;
  const safetyGap = 10;

  function selectedTab() {
    const tab = gBrowser.selectedTab;
    return tab && !tab.hidden && !tab.closing ? tab : null;
  }

  const BLANK_TAB_SPECS = new Set(["about:newtab", "about:home", "about:blank"]);
  let emptyTabTitle = "";

  function safariDisplayLabel(tab) {
    if (!tab) return "";

    const spec = tab.linkedBrowser?.currentURI?.spec || "";
    if (BLANK_TAB_SPECS.has(spec)) {
      return tab.label || emptyTabTitle;
    }

    try {
      const uri = Services.io.newURI(spec);
      if (uri.host) return uri.host.replace(/^www\./i, "");
    } catch {}

    return tab.label || "";
  }

  function boundedDisplayMetadata(value, limit = 512) {
    const text = typeof value === "string" ? value : "";
    if (text.length <= limit) return text;
    return `${text.slice(0, limit - 1)}…`;
  }

  function compactSafariDisplayLabel(tab, fullLabel) {
    tab.classList.remove("safari-v8-compact-tab");
    return boundedDisplayMetadata(fullLabel);
  }

  function updateSafariDisplayLabel(tab) {
    if (!tab || tab.hidden || tab.closing) return;
    const label = tab.querySelector(".tab-label");
    if (!label) return;

    const empty = isBlankNewTab(tab);
    if (label.hasAttribute("data-safari-empty-tab") !== empty) {
      label.toggleAttribute("data-safari-empty-tab", empty);
    }

    const displayLabel = compactSafariDisplayLabel(
      tab,
      safariDisplayLabel(tab)
    );

    if (
      label.getAttribute("data-safari-display-label") !== displayLabel
    ) {
      label.setAttribute("data-safari-display-label", displayLabel);
    }
  }

  function updateAllSafariDisplayLabels() {
    for (const tab of gBrowser.tabs) updateSafariDisplayLabel(tab);
  }

  function onSafariTabAttrModified(event) {
    if (lifecycle.disposed) return;
    updateSafariDisplayLabel(event.target);
  }

  const addressState = {
    phase: "idle",
    owner: null,
    openingIdentity: null
  };

  function validTabOwner(tab, { selected = false } = {}) {
    return Boolean(
      tab &&
      tab.isConnected &&
      !tab.hidden &&
      !tab.closing &&
      gBrowser.tabs.includes(tab) &&
      (!selected || tab === selectedTab())
    );
  }

  function clearAddressState() {
    tabs.querySelectorAll(".safari-v8-address").forEach(tab => {
      tab.classList.remove("safari-v8-address");
    });
  }

  function commitAddressState(phase, owner = null, openingIdentity = null) {
    if (lifecycle.disposed) return false;
    const active = phase !== "idle" && validTabOwner(owner);

    addressState.phase = active ? phase : "idle";
    addressState.owner = active ? owner : null;
    addressState.openingIdentity = active ? openingIdentity : null;
    visible = active;
    addressOwner = addressState.owner;

    document.documentElement.classList.toggle(
      "safari-v8-address-active", active
    );
    urlbar.classList.toggle("safari-v8-visible", active);
    clearAddressState();

    if (active) {
      owner.classList.add("safari-v8-address");
    } else {
      urlbar.classList.remove(
        "safari-v8-newtab-enter",
        "safari-v8-focus-ring-settled"
      );
    }

    syncAddressAudioReservation();
    if (noScrollLayoutEnabled()) updateNoScrollLayout();
    return active;
  }

  function beginAddress(tab, reason = "editing", openingIdentity = null) {
    return commitAddressState(
      reason === "opening" ? "opening" : "editing",
      tab,
      openingIdentity
    );
  }

  function focusAddress(tab) {
    if (!validTabOwner(tab, { selected: true })) return false;
    if (addressState.owner !== tab || addressState.phase === "idle") {
      if (!beginAddress(tab, "editing")) return false;
    } else {
      addressState.phase = "editing";
      addressState.openingIdentity = null;
    }
    return true;
  }

  function retireAddress() {
    if (addressState.phase !== "idle") addressState.phase = "retiring";
    commitAddressState("idle");
  }

  function reconcileAddressWithSelection() {
    if (addressState.phase === "idle") return false;
    if (!validTabOwner(addressState.owner, { selected: true })) {
      retireAddress();
      return false;
    }
    return true;
  }

  const controlState = {
    owner: null,
    surface: "none",
    closeVisible: false,
    reloadVisible: false
  };

  function setControlOwner(tab, surface) {
    if (!validTabOwner(tab)) {
      controlState.owner = null;
      controlState.surface = "none";
      return false;
    }
    controlState.owner = tab;
    controlState.surface = surface;
    return true;
  }

  function clearControlOwner() {
    controlState.owner = null;
    controlState.surface = "none";
    controlState.closeVisible = false;
    controlState.reloadVisible = false;
  }

  let tabCloseTarget = null;
  let selectedTabClickCandidate = null;

  function setTabCloseTarget(tab) {
    if (tabCloseTarget === tab) {
      return;
    }
    tabCloseTarget?.classList.remove(
      "safari-v8-close-over-icon",
      "safari-v8-close-owner"
    );
    tabCloseTarget = tab;
  }

  /*
   * Firefox shifts the complete tab strip by about 52 px when the selected
   * tab changes between having and not having navigation history.
   * Capture the pre-change geometry and visually bridge that reflow.
   */

  function hideClose() {
    closeHover = false;
    controlState.closeVisible = false;
    closeButton.classList.remove("visible");
    urlbar.classList.remove("safari-v8-exact-close-hover");
    glyphSlot.classList.remove("safari-v8-close-mask");
    tabCloseTarget?.classList.remove(
      "safari-v8-close-over-icon",
      "safari-v8-close-owner"
    );

    /*
     * The clean glyph is a separate root-level copy. Restore it only after
     * the close-hover state and its mask have been removed.
     */
    if (visible) {
      updateGlyph();
    }
  }

  function hideReload() {
    reloadHover = false;
    reloadActiveInset = null;
    clearReloadStopSync();
    controlState.reloadVisible = false;
    reloadButton.classList.remove("visible");
    setReloadReservedTab(null);
  }

  function setVisible(
    state,
    owner = selectedTab(),
    reason = "editing",
    openingIdentity = null
  ) {
    if (lifecycle.disposed) return false;
    if (state) {
      return beginAddress(owner, reason, openingIdentity);
    }
    retireAddress();
    hideClose();
    return true;
  }

  let contentHandoffAnimations = [];

  function cancelContentHandoff() {
    for (const animation of contentHandoffAnimations) animation.cancel();
    contentHandoffAnimations = [];
  }

  function animateContentHandoff(element, deltaX, timing = {
    duration: 125, easing: "cubic-bezier(.2, .8, .2, 1)"
  }) {
    if (!element || !Number.isFinite(deltaX) ||
        Math.abs(deltaX) < 0.5 ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const animation = element.animate(
      [
        { translate: `${deltaX}px 0px` },
        { translate: "0px 0px" }
      ],
      timing
    );
    contentHandoffAnimations.push(animation);
    animation.finished.catch(() => null).then(() => {
      if (lifecycle.disposed) return;
      contentHandoffAnimations =
        contentHandoffAnimations.filter(item => item !== animation);
    });
  }

  function noScrollLayoutEnabled() {
    return document.documentElement.classList.contains(
      "safari-v8-no-scroll"
    );
  }

  function pixels(value) {
    return Number.parseFloat(value) || 0;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function setStyleProperty(element, name, value, priority = "") {
    if (!element) return;
    if (element.style.getPropertyValue(name) === value &&
        element.style.getPropertyPriority(name) === priority) return;
    element.style.setProperty(name, value, priority);
  }

  function setPixelProperty(element, name, value, priority = "") {
    setStyleProperty(element, name, `${value.toFixed(3)}px`, priority);
  }

  function setClassState(element, name, enabled) {
    if (!element || element.classList.contains(name) === enabled) return;
    element.classList.toggle(name, enabled);
  }

  function tabPaintRect(tab) {
    return tab?.querySelector(".tab-background")?.getBoundingClientRect() ||
      tab?.getBoundingClientRect() || null;
  }

  function eligibleTabs() {
    return [...gBrowser.tabs].filter(
      tab => !tab.hidden && !tab.closing && !tab.pinned
    );
  }

  /*
   * Shared shelf capture authority. Every field below is a browser-state or
   * DOM read. Callers derive presentation from this immutable transaction
   * snapshot rather than independently measuring the same shelf.
   */
  function captureShelfMetrics({includeTabs = false} = {}) {
    const ordinaryTabs = eligibleTabs();
    const active = selectedTab();
    const containerRect = tabs.getBoundingClientRect();
    const containerStyle = getComputedStyle(tabs);
    const paddingLeft = pixels(containerStyle.paddingLeft);
    const paddingRight = pixels(containerStyle.paddingRight);
    const pinnedRect = document.querySelector("#pinned-tabs-container")
      ?.getBoundingClientRect() || null;
    const arrow = document.querySelector("#tabbrowser-arrowscrollbox");
    const arrowRect = arrow?.getBoundingClientRect() || null;
    const opening = newTabAdapter.geometry;
    const presentationOpening = newTabAdapter.opening && opening;
    const closing = !newTabAdapter.opening && [...gBrowser.tabs].some(tab =>
      tab.closing || tab.classList.contains("safari-v8-retiring")
    );
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const tabMetrics = includeTabs
      ? ordinaryTabs.map(tab => {
          const rect = tab.getBoundingClientRect();
          const content = tab.querySelector(".tab-content");
          const icon = tab.querySelector(".tab-icon-stack");
          const label = tab.querySelector(".tab-label");
          const labelContainer = tab.querySelector(".tab-label-container");
          const contentRect = content?.getBoundingClientRect() || null;
          const iconRect = icon?.getBoundingClientRect() || null;
          const contentStyle = content ? getComputedStyle(content) : null;
          const fontStyle = label ? getComputedStyle(label, "::after") : null;
          return {
            tab,
            rect,
            content,
            icon,
            labelContainer,
            contentRect,
            iconRect,
            contentStyle,
            fontSize: pixels(fontStyle?.fontSize),
            currentIconOnly:
              tab.classList.contains("safari-v8-icon-only")
          };
        })
      : [];

    return {
      ordinaryTabs,
      active,
      activeIncluded: ordinaryTabs.includes(active),
      containerRect,
      paddingLeft,
      paddingRight,
      pinnedWidth: pinnedRect?.width || 0,
      arrow,
      arrowRect,
      opening,
      presentationOpening,
      closing,
      reduceMotion,
      newTabOpening: newTabAdapter.opening,
      draggedControlTab: dragAdapter.owner,
      viewportWidth: window.innerWidth,
      tabMetrics
    };
  }

  /*
   * Pure no-scroll derivation. It receives all browser and DOM measurements
   * through the capture snapshot and performs no reads or writes itself.
   */
  function deriveNoScrollGeometry(snapshot) {
    const count = snapshot.ordinaryTabs.length;
    const available = Math.max(
      0,
      snapshot.containerRect.width -
        snapshot.paddingLeft -
        snapshot.paddingRight -
        snapshot.pinnedWidth
    );
    if (!count || available <= 0) return null;

    const rowWidth = Math.min(
      available,
      snapshot.viewportWidth * count / 4
    );
    const allocation = noScrollTabAllocation(
      rowWidth,
      count,
      snapshot.activeIncluded
    );
    const start = snapshot.containerRect.left +
      snapshot.paddingLeft + snapshot.pinnedWidth;
    const targetOffset = clamp(
      (snapshot.viewportWidth - rowWidth) / 2 - start,
      0,
      available - rowWidth
    );
    const opening = snapshot.opening;
    const progress = opening?.progress ?? 1;
    const paintedRowWidth = opening && !opening.fullShelf
      ? opening.width + (rowWidth - opening.width) * progress
      : rowWidth;
    const rowOffset = opening && !opening.fullShelf
      ? opening.left - start +
        (targetOffset - (opening.left - start)) * progress
      : targetOffset;
    const stationaryRight = opening &&
      count > 4 &&
      snapshot.ordinaryTabs.at(-1) === opening.tab &&
      opening.fullShelf
      ? start + targetOffset + rowWidth
      : null;

    const tabGeometry = snapshot.tabMetrics.map((metric, index) => {
      const active = metric.tab === snapshot.active;
      const width = active ? allocation.selected : allocation.ordinary;
      let iconOnly = false;

      if (!active && metric.contentRect && metric.iconRect &&
          metric.contentStyle) {
        const style = metric.contentStyle;
        const gap = Math.max(5.5, pixels(style.columnGap));
        const audioTrailing =
          metric.tab.classList.contains("safari-v8-audio-tab") ? 35 : 8;
        const textBudget = metric.contentRect.width -
          pixels(style.borderLeftWidth) -
          pixels(style.borderRightWidth) -
          Math.max(30, pixels(style.paddingLeft)) -
          Math.max(audioTrailing, pixels(style.paddingRight)) -
          metric.iconRect.width - gap;
        const minimumTextBudget = 2.75 * (metric.fontSize || 13);
        const releasedWidth = snapshot.closing
          ? Math.max(0, width - metric.rect.width)
          : 0;
        const openingWidthDelta = snapshot.presentationOpening
          ? width - metric.rect.width
          : 0;
        iconOnly = textBudget + releasedWidth + openingWidthDelta <
          minimumTextBudget;
      }

      return {
        ...metric,
        active,
        width,
        grow: active ? allocation.selectedGrow : 1,
        startInset: index === 0 ? 2 : 0,
        endInset: index === count - 1 ? 3 : 0,
        iconOnly
      };
    });

    return {
      available,
      paintedRowWidth,
      editWidth: allocation.selected,
      rowOffset,
      stationaryRight,
      dense: count >= 9,
      tabGeometry
    };
  }

  // Mask text/icons behind the moving capsule without changing glass paint,
  // native tab allocation, or pointer targets.
  const openingContentMasks = new Set();

  // Content-only FLIP driven by the existing native opening clock.
  const openingContentSlides = new Map();

  function clearOpeningContentSlide() {
    for (const [element, state] of openingContentSlides) {
      if (state.value) {
        element.style.setProperty("translate", state.value, state.priority);
      } else {
        element.style.removeProperty("translate");
      }
    }
    openingContentSlides.clear();
  }

  function updateOpeningContentSlide() {
    const opening = newTabAdapter.geometry;
    if (!visible || opening?.tab !== selectedTab() ||
        opening.stationaryRight == null ||
        !opening.contentOrigins ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      clearOpeningContentSlide();
      return;
    }
    const progress = Math.max(0, Math.min(1, opening.progress));
    for (const origin of opening.contentOrigins) {
      const element = origin.element;
      let state = openingContentSlides.get(element);
      if (!state) {
        state = {
          value: element.style.getPropertyValue("translate"),
          priority: element.style.getPropertyPriority("translate"),
          offset: 0,
          delta: null
        };
        // Do not take ownership from an existing content transform.
        const translate = getComputedStyle(element).translate;
        if (translate && translate !== "none" &&
            translate !== "0px" && translate !== "0px 0px") continue;
        openingContentSlides.set(element, state);
      }
      const destination = element.getBoundingClientRect();
      if (state.delta === null) {
        state.delta = origin.left - destination.left;
      }
      state.offset = state.delta * (1 - progress);
      element.style.setProperty(
        "translate", `${state.offset.toFixed(3)}px 0px`, "important"
      );
    }
  }

  function clearOpeningContentOcclusion() {
    clearOpeningContentSlide();
    newTabAdapter.geometry?.tab.classList.remove("safari-v8-opening-tab");
    for (const content of openingContentMasks) {
      content.classList.remove("safari-v8-opening-occluded");
      content.style.removeProperty("--safari-v8-occlusion-start");
      content.style.removeProperty("--safari-v8-occlusion-end");
    }
    openingContentMasks.clear();
  }

  function updateOpeningContentOcclusion(left, right) {
    const retained = new Set();
    if (visible && newTabAdapter.geometry?.tab === selectedTab()) {
      for (const tab of gBrowser.tabs) {
        if (tab === newTabAdapter.geometry.tab ||
            tab.hidden || tab.closing || tab.pinned) continue;
        const content = tab.querySelector(".tab-content");
        if (!content) continue;
        const rect = content.getBoundingClientRect();
        const start = Math.max(0, left - rect.left);
        const end = Math.min(rect.width, right - rect.left);
        if (rect.width <= 0 || end <= start) continue;
        retained.add(content);
        content.classList.add("safari-v8-opening-occluded");
        for (const [name, value] of [
          ["--safari-v8-occlusion-start", start],
          ["--safari-v8-occlusion-end", end]
        ]) {
          const next = `${value.toFixed(3)}px`;
          if (content.style.getPropertyValue(name) !== next) {
            content.style.setProperty(name, next);
          }
        }
      }
    }
    for (const content of openingContentMasks) {
      if (retained.has(content)) continue;
      content.classList.remove("safari-v8-opening-occluded");
      content.style.removeProperty("--safari-v8-occlusion-start");
      content.style.removeProperty("--safari-v8-occlusion-end");
    }
    openingContentMasks.clear();
    for (const content of retained) openingContentMasks.add(content);
  }

  function syncHighlightedColorState(tab = selectedTab()) {
    if (!tab) return;
    const sourceContent = tab.querySelector(".tab-content") || tab;
    setStyleProperty(
      urlbar,
      "--safari-v8-source-scheme",
      getComputedStyle(sourceContent).colorScheme
    );
    updateControlColor(tab);
  }

  function positionNoScrollAddress(geometry = null) {
    geometry ||= updateNoScrollLayout();
    const tab = selectedTab();
    if (!tab) return;

    const metric = geometry?.tabGeometry.find(item => item.tab === tab);
    const rect = metric?.rect || tab.getBoundingClientRect();
    syncHighlightedColorState(tab);

    for (const name of ["--safari-v8-pill-start", "--safari-v8-pill-end"]) {
      setStyleProperty(urlbar, name, tab.style.getPropertyValue(name));
    }

    const opening = newTabAdapter.geometry;
    const targetWidth = opening?.tab === tab
      ? geometry?.editWidth
      : rect.width;
    const width = Math.max(1, targetWidth || rect.width);
    const left = opening?.tab === tab
      ? (opening.stationaryRight ?? rect.right) - width
      : rect.left;

    setPixelProperty(urlbar, "--safari-v8-left", left);
    setPixelProperty(urlbar, "--safari-v8-top", rect.top + 4);
    setPixelProperty(urlbar, "--safari-v8-width", width);
    setPixelProperty(
      urlbar,
      "--safari-v8-height",
      Math.max(1, rect.height - 8)
    );
    updateOpeningContentOcclusion(left, left + width);
    updateOpeningContentSlide();
  }

  // XUL's native [flex="1"] !important overrides userChrome flex rules.
  // Remove only the conflicting presentation attributes, restoring on cleanup.
  const noScrollFlexAttributes = new Map();
  let noScrollShadowStyle = null;

  function releaseNativeFlex(element) {
    if (!element || !element.hasAttribute("flex")) return;
    if (!noScrollFlexAttributes.has(element)) {
      noScrollFlexAttributes.set(element, element.getAttribute("flex"));
    }
    element.removeAttribute("flex");
  }

  let previousNavigationState = null;

  // Keep ordinary shares unchanged until compression requires a readable
  // selected tab.
  function noScrollTabAllocation(rowWidth, count, hasActive) {
    const equal = rowWidth / count;
    // Preserve counts 1-4, then shrink monotonically to the dense target.
    // A narrow row must not grow the selected tab between counts 4 and 5.
    const selected = hasActive && count > 4
      ? Math.max(equal, Math.min(240, rowWidth / 4))
      : equal;
    const ordinary = hasActive && count > 1
      ? (rowWidth - selected) / (count - 1) : equal;
    return {
      selected, ordinary,
      selectedGrow: ordinary > 0 ? selected / ordinary : 1
    };
  }

  // Presentation only: native tab allocation remains the geometry owner.
  const iconLabelReveals = new Map();

  function cancelIconLabelReveal(tab) {
    const animations = iconLabelReveals.get(tab);
    if (!animations) return;
    iconLabelReveals.delete(tab);
    for (const animation of animations) animation.cancel();
  }

  function clearIconLabelReveals() {
    for (const tab of [...iconLabelReveals.keys()]) {
      cancelIconLabelReveal(tab);
    }
  }

  function animateIconLabelReveals(origins) {
    // Read all destinations before starting any paint-only animation.
    const destinations = origins.map(({tab, icon, label, localLeft}) => ({
      tab, icon, label,
      opacity: Number.parseFloat(getComputedStyle(label).opacity),
      delta: localLeft - (icon.getBoundingClientRect().left -
        tab.getBoundingClientRect().left)
    }));
    for (const {tab, icon, label, delta, opacity} of destinations) {
      if (!Number.isFinite(delta)) continue;
      const baseOpacity = Number.isFinite(opacity) ? opacity : 1;

      const timing = {
        duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)"
      };
      const animations = [
        icon.animate([
          {translate: `${delta}px 0px`},
          {translate: "0px 0px"}
        ], timing),
        label.animate([
          {opacity: 0, translate: `${delta}px 0px`},
          {opacity: baseOpacity, translate: "0px 0px"}
        ], timing)
      ];
      iconLabelReveals.set(tab, animations);
      Promise.allSettled(animations.map(animation => animation.finished))
        .then(() => {
          if (lifecycle.disposed) return;
          // A superseded animation must not remove its replacement.
          if (iconLabelReveals.get(tab) === animations) {
            iconLabelReveals.delete(tab);
          }
        });
    }
  }

  function computeTabCenterCorrection(
    tab, content, icon, labelContainer, iconOnly, startInset, endInset
  ) {
    const isAudioIconOnly = iconOnly &&
      tab.classList.contains("safari-v8-audio-tab");
    if (!content || !icon ||
        (!isAudioIconOnly && (iconOnly || !labelContainer))) {
      return 0;
    }
    const style = getComputedStyle(content);
    const leading = pixels(style.paddingLeft);
    const trailing = pixels(style.paddingRight);
    const groupWidth = isAudioIconOnly
      ? icon.offsetWidth
      : icon.offsetWidth + labelContainer.offsetWidth + pixels(style.columnGap);
    const freeSpace = Math.max(
      0,
      content.clientWidth - leading - trailing - groupWidth
    );
    const desired = (startInset - endInset - (leading - trailing)) / 2;
    const maxShift = freeSpace / 2;
    return Math.max(-maxShift, Math.min(maxShift, desired));
  }

  function centerInactiveTabContent(tabGeometry, active) {
    /*
     * The icon-only class commit changes intrinsic content widths. This is a
     * documented endpoint flush: read every correction first, then publish.
     */
    const updates = tabGeometry.map(metric => ({
      tab: metric.tab,
      correction: computeTabCenterCorrection(
        metric.tab,
        metric.content,
        metric.icon,
        metric.labelContainer,
        metric.iconOnly,
        metric.startInset,
        metric.endInset
      )
    }));

    for (const update of updates) {
      setPixelProperty(
        update.tab,
        "--safari-v8-content-center",
        update.correction
      );
    }
  }

  function centerSingleTabContent(tab) {
    if (!tab?.isConnected || !noScrollLayoutEnabled() ||
        tab.pinned || tab.classList.contains("safari-v8-address")) return;
    const correction = computeTabCenterCorrection(
      tab,
      tab.querySelector(".tab-content"),
      tab.querySelector(".tab-icon-stack"),
      tab.querySelector(".tab-label-container"),
      tab.classList.contains("safari-v8-icon-only"),
      pixels(tab.style.getPropertyValue("--safari-v8-pill-start")),
      pixels(tab.style.getPropertyValue("--safari-v8-pill-end"))
    );
    setPixelProperty(tab, "--safari-v8-content-center", correction);
  }

  let reloadReservedTab = null;

  function setReloadReservedTab(tab) {
    const next = tab?.isConnected && !tab.pinned && !tab.closing ? tab : null;
    if (reloadReservedTab === next) return;
    const prev = reloadReservedTab;
    reloadReservedTab = next;
    if (prev?.isConnected) {
      prev.classList.remove("safari-v8-reload-visible");
      centerSingleTabContent(prev);
    }
    if (next) {
      next.classList.add("safari-v8-reload-visible");
      centerSingleTabContent(next);
    }
  }

  const AUDIO_STATE_ATTRIBUTES = ["soundplaying", "muted"];
  const AUDIO_OWNER_EVENTS = ["pointerdown", "mousedown", "dblclick", "dragstart"];
  const AUDIO_HINT_DELAY_MS = 220;
  const AUDIO_HINT_EXIT_MS = 65;
  const audioBoundOwners = new Set();
  const audioTimers = new Map();
  const audioHints = { mute: "", unmute: "" };
  const reloadLabels = {
    reload: document.getElementById("reload-button")?.getAttribute("label") || "",
    stop: document.getElementById("stop-button")?.getAttribute("label") || ""
  };
  let previousSelectedAudioTab = selectedTab();
  let audioHoverTab = null;
  let audioHintExitingTab = null;
  let lastPointer = null;
  let reloadActiveInset = null;
  let reloadPendingStop = false;

  function isPointerOver(element) {
    if (!element?.isConnected) return false;
    if (element.matches(":hover")) return true;
    if (!lastPointer) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      lastPointer.x >= rect.left && lastPointer.x <= rect.right &&
      lastPointer.y >= rect.top && lastPointer.y <= rect.bottom;
  }

  // Pull localized labels from Firefox's own Fluent bundles so tooltips,
  // empty-tab fallbacks, and inline audio prompts work in every language.
  document.l10n?.formatMessages([
    { id: "tabbrowser-mute-tab-audio-aria-label" },
    { id: "tabbrowser-unmute-tab-audio-aria-label" },
    { id: "toolbar-button-reload-2" },
    { id: "toolbar-button-stop-2" },
    { id: "tabbrowser-close-tabs-button", args: { tabCount: 1 } },
    { id: "tabbrowser-empty-tab-title" }
  ]).then(([mute, unmute, reload, stop, close, emptyTab]) => {
    if (lifecycle.disposed) return;
    const attrValue = (msg, name) =>
      msg?.attributes?.find(attr => attr.name === name)?.value || "";
    audioHints.mute = attrValue(mute, "aria-label");
    audioHints.unmute = attrValue(unmute, "aria-label");
    reloadLabels.reload = attrValue(reload, "label") || reloadLabels.reload;
    reloadLabels.stop = attrValue(stop, "label") || reloadLabels.stop;
    const closeLabel = attrValue(close, "tooltiptext");
    if (closeLabel) {
      closeButton.title = closeLabel;
      closeButton.setAttribute("aria-label", closeLabel);
    }
    if (emptyTab?.value) {
      emptyTabTitle = emptyTab.value;
      updateAllSafariDisplayLabels();
    }
    syncReloadButtonMode();
    for (const tab of gBrowser.tabs) {
      if (tab.classList.contains("safari-v8-audio-tab")) syncAudioHint(tab);
    }
  }).catch(() => {});

  function syncAudioHint(tab, owner = tab.querySelector(".tab-audio-button")) {
    const content = tab.querySelector(".tab-content");
    if (!content) return;
    const muted = tab.getAttribute("data-safari-v8-audio") === "muted";
    const hint = (muted ? audioHints.unmute : audioHints.mute) ||
      owner?.getAttribute("aria-label") || "";
    if (hint) {
      if (content.getAttribute("data-safari-v8-audio-hint") !== hint) {
        content.setAttribute("data-safari-v8-audio-hint", hint);
      }
    } else {
      content.removeAttribute("data-safari-v8-audio-hint");
    }
  }

  // Keep Firefox's native .tab-audio-button as the click and a11y target while
  // CSS paints the Safari speaker outside its shadow tree.
  function findAudioButton(tab) {
    if (!tab || tab.pinned || tab.closing ||
        tab.hasAttribute("activemedia-blocked")) return null;
    const button = tab.querySelector(".tab-audio-button");
    return button?.isConnected && !button.hidden && !button.disabled &&
      button.getAttribute("aria-hidden") !== "true"
      ? button : null;
  }

  function isTabLoading(tab) {
    return Boolean(
      tab?.isConnected &&
      (tab.hasAttribute("busy") ||
        tab.linkedBrowser?.webProgress?.isLoadingDocument)
    );
  }

  const tabLoadStates = new Map();

  function isCurrentLoad(tab, state, phase = null) {
    return !lifecycle.disposed && tab?.isConnected &&
      tabLoadStates.get(tab) === state && (!phase || state.phase === phase);
  }

  function clearTabLoad(tab) {
    const state = tabLoadStates.get(tab);
    if (state) {
      state.cancel?.();
      tabLoadStates.delete(tab);
    }
    tab?.removeAttribute?.("data-safari-v8-load");
    tab?.style?.removeProperty("--safari-v8-load-progress");
  }

  function publishTabLoad(tab, phase, progress) {
    if (!tab?.isConnected) return;
    tab.setAttribute("data-safari-v8-load", phase);
    setStyleProperty(tab, "--safari-v8-load-progress", progress.toFixed(4));
  }

  function startTabLoad(tab) {
    if (lifecycle.disposed || !tab?.isConnected || tab.pinned || tab.closing) return;
    tabLoadStates.get(tab)?.cancel?.();

    // Start wide enough to peek past the 15px bottom-left pill corner immediately.
    const initial = clamp(24 / (tab.getBoundingClientRect().width || 240), 0.10, 0.20);
    const state = { phase: "starting", initial, progress: 0, cancel: null };
    tabLoadStates.set(tab, state);
    publishTabLoad(tab, "starting", 0);

    const frame = requestAnimationFrame(() => {
      if (!isCurrentLoad(tab, state, "starting")) return;
      state.phase = "loading";
      state.progress = Math.max(state.progress, state.initial);
      publishTabLoad(tab, "loading", state.progress);
      // Streaming responses often omit maxTotal; nudge asymptotically toward
      // 85% so the bar stays alive while waiting for the server.
      const interval = setInterval(() => {
        if (!isCurrentLoad(tab, state, "loading")) {
          clearInterval(interval);
          return;
        }
        state.progress += (0.85 - state.progress) * 0.12;
        publishTabLoad(tab, "loading", state.progress);
      }, 350);
      state.cancel = () => clearInterval(interval);
    });
    state.cancel = () => cancelAnimationFrame(frame);
  }

  function updateTabLoadProgress(tab, ratio) {
    const state = tabLoadStates.get(tab);
    if (!state || state.phase === "finishing" || state.phase === "cancelling") return;
    const target = state.initial + clamp(ratio, 0, 1) * (0.92 - state.initial);
    if (target <= state.progress) return;
    state.progress = target;
    if (state.phase === "loading") publishTabLoad(tab, "loading", state.progress);
  }

  function finishTabLoad(tab, { cancelled = false } = {}) {
    const state = tabLoadStates.get(tab);
    if (!state || state.phase === "finishing" || state.phase === "cancelling") return;
    state.cancel?.();
    state.cancel = null;

    if (state.phase === "starting") {
      if (cancelled) {
        clearTabLoad(tab);
        return;
      }
      // Cached/fast loads can finish before the first paint; step one frame so
      // the bar still sweeps smoothly to 100% before fading out.
      state.phase = "loading";
      publishTabLoad(tab, "loading", state.initial);
      const frame = requestAnimationFrame(() => {
        if (isCurrentLoad(tab, state, "loading")) finishTabLoad(tab);
      });
      state.cancel = () => cancelAnimationFrame(frame);
      return;
    }

    state.phase = cancelled ? "cancelling" : "finishing";
    publishTabLoad(tab, state.phase, cancelled ? state.progress : 1);
    const timer = setTimeout(() => {
      if (tabLoadStates.get(tab) === state) clearTabLoad(tab);
    }, cancelled ? 170 : 360);
    state.cancel = () => clearTimeout(timer);
  }

  const loadProgressListener = {
    onStateChange(browser, webProgress, request, stateFlags, status) {
      if (lifecycle.disposed || !webProgress?.isTopLevel) return;
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab || tab.pinned || tab.closing) return;

      const {
        STATE_START, STATE_STOP, STATE_IS_NETWORK, STATE_IS_DOCUMENT
      } = Ci.nsIWebProgressListener;

      if ((stateFlags & STATE_START) &&
          (stateFlags & (STATE_IS_NETWORK | STATE_IS_DOCUMENT))) {
        if (BLANK_TAB_SPECS.has(request?.URI?.spec || "")) return;
        const phase = tabLoadStates.get(tab)?.phase;
        if (phase !== "starting" && phase !== "loading") startTabLoad(tab);
      } else if ((stateFlags & STATE_STOP) && (stateFlags & STATE_IS_NETWORK)) {
        finishTabLoad(tab, { cancelled: status === Cr.NS_BINDING_ABORTED });
      }
    },

    onProgressChange(browser, webProgress, request, curSelf, maxSelf, curTotal, maxTotal) {
      if (lifecycle.disposed || !webProgress?.isTopLevel) return;
      const tab = gBrowser.getTabForBrowser(browser);
      if (!tab || !tabLoadStates.has(tab)) return;
      const ratio = maxTotal > 0
        ? curTotal / maxTotal
        : (maxSelf > 0 ? curSelf / maxSelf : -1);
      if (ratio >= 0) updateTabLoadProgress(tab, ratio);
    }
  };

  function setReloadStopState(stopping) {
    const label = stopping ? reloadLabels.stop : reloadLabels.reload;
    setClassState(reloadButton, "safari-v8-stop", stopping);
    if (reloadButton.title !== label) {
      reloadButton.title = label;
      reloadButton.setAttribute("aria-label", label);
    }
  }

  function clearReloadStopSync() {
    reloadPendingStop = false;
    scheduler.cancelTimer("reload-stop-sync");
  }

  function syncReloadButtonMode(tab = controlTargetTab() || selectedTab()) {
    setReloadStopState(
      isTabLoading(tab) || (reloadPendingStop && tab === selectedTab())
    );
  }

  function canReloadTabPage(tab) {
    return Boolean(tab) &&
      !(visible && tab === addressOwner && urlbar.hasAttribute("usertyping")) &&
      (!isBlankNewTab(tab) || isTabLoading(tab));
  }

  function reloadTrailingCenterInset(tab) {
    return tab?.classList.contains("safari-v8-audio-tab") ? 41 : 18;
  }

  function syncAddressAudioReservation() {
    const owner = visible ? addressState.owner : null;
    urlbar.classList.toggle(
      "safari-v8-address-audio",
      Boolean(owner?.isConnected && owner.classList.contains("safari-v8-audio-tab"))
    );
  }

  let hintMeasureCtx = null;

  function measureHintWidth(text, content) {
    if (!hintMeasureCtx) {
      hintMeasureCtx = document.createElement("canvas").getContext("2d");
    }
    if (!hintMeasureCtx) return text.length * 7;
    const font = getComputedStyle(content, "::before").font ||
      getComputedStyle(content).font;
    if (font) hintMeasureCtx.font = font;
    return Math.ceil(hintMeasureCtx.measureText(text).width);
  }

  function updateAudioHintGeometry(tab) {
    if (!tab?.isConnected ||
        tab !== selectedTab() ||
        !tab.classList.contains("safari-v8-audio-tab") ||
        tab.classList.contains("safari-v8-icon-only") ||
        tab.classList.contains("safari-v8-address")) return false;
    const content = tab.querySelector(".tab-content");
    const hint = content?.getAttribute("data-safari-v8-audio-hint");
    if (!hint) return false;

    const startInset = pixels(tab.style.getPropertyValue("--safari-v8-pill-start"));
    const endInset = pixels(tab.style.getPropertyValue("--safari-v8-pill-end"));
    const reservedEnd = endInset +
      (tab.classList.contains("safari-v8-reload-visible") ? 57 : 35);
    const minHintWidth = measureHintWidth(hint, content) + 8;
    if (content.clientWidth - reservedEnd - 14 < minHintWidth) return false;

    // Mirror the trailing reservation on the leading side so the hover text
    // aligns with the pill center, falling back only when the text needs more room.
    const symmetricStart = reservedEnd + startInset - endInset;
    const hintStart =
      content.clientWidth - symmetricStart - reservedEnd >= minHintWidth
        ? symmetricStart
        : Math.max(14, content.clientWidth - reservedEnd - minHintWidth);

    setPixelProperty(tab, "--safari-v8-audio-hint-start", hintStart);
    setPixelProperty(tab, "--safari-v8-audio-hint-end", reservedEnd);
    return true;
  }

  function clearAudioHintExit() {
    scheduler.cancelTimer("audio-hint-close-restore");
    audioHintExitingTab = null;
  }

  function showCloseForTab(tab, { force = false } = {}) {
    if (audioHintExitingTab && tab !== audioHintExitingTab) {
      clearAudioHintExit();
    }
    if (force || tab !== audioHintExitingTab) {
      showClose(tab);
    }
  }

  function setAudioHoverTab(tab) {
    const next = tab?.isConnected && tab.classList.contains("safari-v8-audio-tab")
      ? tab : null;
    if (audioHoverTab === next) {
      if (!next) return false;
      syncAudioHint(next);
      if (next.classList.contains("safari-v8-audio-hint-active")) {
        const fits = updateAudioHintGeometry(next);
        next.classList.toggle("safari-v8-audio-hint-active", fits);
        return fits;
      }
      return false;
    }

    scheduler.cancelTimer("audio-hint-enter");
    if (audioHoverTab) {
      const prev = audioHoverTab;
      const wasHintActive = prev.classList.contains("safari-v8-audio-hint-active");
      // Keep the hint inset properties intact while ::before fades out so the
      // label stays centered instead of snapping left mid-transition.
      prev.classList.remove("safari-v8-audio-hover", "safari-v8-audio-hint-active");
      if (wasHintActive) {
        audioHintExitingTab = prev;
        scheduler.scheduleTimer("audio-hint-close-restore", () => {
          const restoreTab = audioHintExitingTab;
          audioHintExitingTab = null;
          if (!audioHoverTab && restoreTab && tabCloseTarget === restoreTab &&
              validTabOwner(restoreTab) &&
              (!visible || restoreTab !== addressOwner)) {
            showClose(restoreTab);
          }
        }, AUDIO_HINT_EXIT_MS);
      }
    }

    audioHoverTab = next;
    if (!next) return false;

    clearAudioHintExit();
    syncAudioHint(next);
    next.classList.add("safari-v8-audio-hover");
    if (next === selectedTab()) {
      scheduler.scheduleTimer("audio-hint-enter", () => {
        if (audioHoverTab !== next || next !== selectedTab() || !next.isConnected) return;
        syncAudioHint(next);
        if (!updateAudioHintGeometry(next)) return;
        next.classList.add("safari-v8-audio-hint-active");
        hideClose();
      }, AUDIO_HINT_DELAY_MS);
    }
    return false;
  }

  function clearAudioTimer(tab) {
    const timer = audioTimers.get(tab);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      audioTimers.delete(tab);
    }
    tab?.classList?.remove("safari-v8-audio-exiting");
  }

  function scheduleAudioTimer(tab, delay, callback) {
    clearAudioTimer(tab);
    audioTimers.set(tab, window.setTimeout(() => {
      audioTimers.delete(tab);
      if (lifecycle.disposed || !tab.isConnected) return;
      callback();
    }, delay));
  }

  // Stop primary-button events from selecting the tab, opening the URL bar, or
  // starting a drag while letting Firefox's native click mute handler run.
  function onAudioOwnerEvent(event) {
    if (!event.isTrusted || event.button !== 0) return;
    selectedTabClickCandidate = null;
    event.stopPropagation();
    if (event.type === "dblclick" || event.type === "dragstart") {
      event.preventDefault();
    }
  }

  function bindAudioOwner(owner, bound) {
    if (bound === audioBoundOwners.has(owner)) return;
    for (const type of AUDIO_OWNER_EVENTS) {
      owner[bound ? "addEventListener" : "removeEventListener"](
        type, onAudioOwnerEvent, true
      );
    }
    audioBoundOwners[bound ? "add" : "delete"](owner);
  }

  function clearAudioPolicy(tab, { immediate = false } = {}) {
    const wasAudio = tab.classList.contains("safari-v8-audio-tab");
    clearAudioTimer(tab);
    if (audioHoverTab === tab) setAudioHoverTab(null);
    if (audioHintExitingTab === tab) clearAudioHintExit();

    tab.classList.remove(
      "safari-v8-audio-tab", "safari-v8-audio-hover", "safari-v8-audio-hint-active"
    );
    tab.style.removeProperty("--safari-v8-audio-hint-start");
    tab.style.removeProperty("--safari-v8-audio-hint-end");
    tab.querySelector(".tab-content")?.removeAttribute("data-safari-v8-audio-hint");

    for (const node of tab.querySelectorAll(".tab-audio-button")) {
      bindAudioOwner(node, false);
      node.classList.remove("safari-v8-audio-owner");
    }

    const fadeOut = !immediate && wasAudio && !tab.closing && !tab.pinned &&
      tab.hasAttribute("data-safari-v8-audio") &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (fadeOut) {
      scheduleAudioTimer(tab, 165, () => {
        tab.classList.remove("safari-v8-audio-exiting");
        tab.removeAttribute("data-safari-v8-audio");
      });
      tab.classList.add("safari-v8-audio-exiting");
    } else {
      tab.removeAttribute("data-safari-v8-audio");
    }
  }

  function reconcileAudioControl(tab) {
    if (!tab?.isConnected || !tab.matches?.(".tabbrowser-tab")) return false;

    const wasAudio = tab.classList.contains("safari-v8-audio-tab");
    const hasAudio = AUDIO_STATE_ATTRIBUTES.some(name => tab.hasAttribute(name));
    const blockedOrGone = tab.pinned || tab.closing ||
      tab.hasAttribute("activemedia-blocked");

    if (hasAudio) {
      clearAudioTimer(tab);
    } else if (wasAudio && !blockedOrGone) {
      // Unmuting clears [muted] before [soundplaying] arrives from Firefox's
      // audio pipeline. While MediaController reports active playback, keep
      // the playing state instead of blinking back to the URL.
      if (audioTimers.has(tab)) return false;
      const playing = tab.linkedBrowser?.browsingContext?.mediaController?.isPlaying;
      if (tab.getAttribute("data-safari-v8-audio") === "muted" && playing) {
        tab.setAttribute("data-safari-v8-audio", "playing");
        syncAudioHint(tab);
        const btn = tab.querySelector(".tab-audio-button");
        if (audioHoverTab === tab || isPointerOver(btn)) setAudioHoverTab(tab);
        scheduleAudioTimer(tab, 650, () => {
          if (AUDIO_STATE_ATTRIBUTES.some(name => tab.hasAttribute(name))) return;
          clearAudioPolicy(tab);
          syncAddressAudioReservation();
          if (noScrollLayoutEnabled()) updateNoScrollLayout();
        });
        return false;
      }
    }

    const owner = hasAudio ? findAudioButton(tab) : null;

    if (!owner) {
      if (wasAudio || tab.querySelector(".safari-v8-audio-owner")) {
        clearAudioPolicy(tab, { immediate: blockedOrGone });
        syncAddressAudioReservation();
        return true;
      }
      if (tab === addressState.owner) syncAddressAudioReservation();
      return false;
    }

    owner.classList.add("safari-v8-audio-owner");
    bindAudioOwner(owner, true);

    tab.classList.add("safari-v8-audio-tab");
    tab.setAttribute("data-safari-v8-audio", tab.hasAttribute("muted") ? "muted" : "playing");
    syncAudioHint(tab, owner);
    if (audioHoverTab === tab || isPointerOver(owner)) setAudioHoverTab(tab);
    syncAddressAudioReservation();

    return !wasAudio;
  }

  function reconcileAudioControls() {
    if (lifecycle.disposed) return;
    for (const tab of gBrowser.tabs) reconcileAudioControl(tab);
  }

  function isEmbeddedControlTarget(target) {
    return Boolean(target?.closest?.(
      ".tab-close-button, .safari-v8-audio-owner, " +
      "#safari-v8-exact-close, #safari-v8-tab-reload"
    ));
  }

  function updateNoScrollLayout() {
    if (lifecycle.disposed) return null;

    const back = document.querySelector("#back-button");
    const forward = document.querySelector("#forward-button");
    const navigationState = [back, forward].map(button =>
      button ? `${button.hasAttribute("disabled")}:${button.hidden}` : "absent"
    ).join("|");
    const navigationStateChanged = previousNavigationState !== null &&
      previousNavigationState !== navigationState;
    previousNavigationState = navigationState;
    const navigationWidthMoving = !newTabAdapter.opening &&
      ![...gBrowser.tabs].some(tab => tab.closing ||
        tab.classList.contains("safari-v8-retiring")) &&
      (navigationStateChanged || !!back?.getAnimations().some(animation =>
        ["width", "min-width", "max-width"].includes(
          animation.transitionProperty
        ) &&
        (animation.playState === "running" ||
          animation.playState === "pending")
      ));

    const arrow = document.querySelector("#tabbrowser-arrowscrollbox");
    /*
     * Native flex removal changes the geometry being captured. This is the
     * sole preparatory write. The following rect read is an intentional layout
     * flush before the capture/derive/commit transaction begins.
     */
    const hadNativeFlex = arrow?.hasAttribute("flex");
    releaseNativeFlex(arrow);
    if (hadNativeFlex) void arrow.getBoundingClientRect();

    if (arrow?.shadowRoot && !noScrollShadowStyle) {
      noScrollShadowStyle = document.createElementNS(
        "http://www.w3.org/1999/xhtml", "style"
      );
      noScrollShadowStyle.textContent = `
        [part="scrollbutton-up"], [part="scrollbutton-down"],
        [part="overflow-start-indicator"], [part="overflow-end-indicator"] {
          display: none !important;
        }
        [part="scrollbox"], [part="items-wrapper"] {
          min-width: 0 !important;
        }
      `;
      own(() => {
        noScrollShadowStyle?.remove();
        noScrollShadowStyle = null;
      });
      arrow.shadowRoot.appendChild(noScrollShadowStyle);
      // The shadow rule changes the shelf measurement. Flush it once before
      // capturing the transaction snapshot.
      void arrow.getBoundingClientRect();
    }

    const snapshot = captureShelfMetrics({includeTabs: true});
    const geometry = deriveNoScrollGeometry(snapshot);
    if (!geometry) return null;
    geometry.snapshot = snapshot;

    /*
     * Commit phase. Measurements above are complete; publish only changed CSS
     * properties and state classes until the documented endpoint flush below.
     */
    setClassState(
      document.documentElement,
      "safari-v8-navigation-layout-follow",
      navigationWidthMoving
    );
    setPixelProperty(
      tabs,
      "--safari-v8-row-width",
      geometry.paintedRowWidth
    );
    setPixelProperty(tabs, "--safari-v8-edit-width", geometry.editWidth);
    setPixelProperty(tabs, "--safari-v8-row-offset", geometry.rowOffset);

    if (snapshot.opening) {
      snapshot.opening.stationaryRight = geometry.stationaryRight;
    }

    for (const metric of geometry.tabGeometry) {
      setPixelProperty(metric.tab, "--safari-v8-tab-width", metric.width);
      setStyleProperty(
        metric.tab,
        "--safari-v8-tab-grow",
        String(metric.grow)
      );
      setPixelProperty(
        metric.tab,
        "--safari-v8-pill-start",
        metric.startInset
      );
      setPixelProperty(
        metric.tab,
        "--safari-v8-pill-end",
        metric.endInset
      );
      releaseNativeFlex(metric.labelContainer);
      setClassState(
        metric.tab,
        "safari-v8-address",
        visible && metric.tab === snapshot.active
      );
    }

    if (snapshot.presentationOpening &&
        snapshot.presentationOpening.tab !== snapshot.active) {
      return geometry;
    }

    for (const tab of [...iconLabelReveals.keys()]) {
      if (!snapshot.ordinaryTabs.includes(tab) ||
          tab === snapshot.active ||
          snapshot.newTabOpening ||
          snapshot.draggedControlTab ||
          snapshot.reduceMotion) {
        cancelIconLabelReveal(tab);
      }
    }

    const revealCandidates = [];
    for (const metric of geometry.tabGeometry) {
      if (metric.currentIconOnly === metric.iconOnly) continue;
      cancelIconLabelReveal(metric.tab);
      if (metric.currentIconOnly && !metric.iconOnly &&
          metric.tab !== snapshot.active &&
          !snapshot.newTabOpening &&
          !snapshot.draggedControlTab &&
          !snapshot.reduceMotion &&
          metric.icon && metric.labelContainer &&
          metric.iconRect?.width > 0) {
        revealCandidates.push({
          tab: metric.tab,
          icon: metric.icon,
          label: metric.labelContainer,
          localLeft: metric.iconRect.left - metric.rect.left
        });
      }
      setClassState(
        metric.tab,
        "safari-v8-icon-only",
        metric.iconOnly
      );
    }

    centerInactiveTabContent(geometry.tabGeometry, snapshot.active);
    animateIconLabelReveals(revealCandidates);
    return geometry;
  }

  function positionUrlbar(geometry = null) {
    if (lifecycle.disposed) return;
    if (noScrollLayoutEnabled()) {
      positionNoScrollAddress(geometry);
      return;
    }
    const tab = selectedTab();
    if (!tab) return;

    const rect = tab.getBoundingClientRect();
    const xGap = 0;
    const yGap = 4;
    setPixelProperty(urlbar, "--safari-v8-left", rect.left + xGap);
    setPixelProperty(urlbar, "--safari-v8-top", rect.top + yGap);
    setPixelProperty(
      urlbar,
      "--safari-v8-width",
      Math.max(1, rect.width - xGap * 2)
    );
    setPixelProperty(
      urlbar,
      "--safari-v8-height",
      Math.max(1, rect.height - yGap * 2)
    );

    if (visible) {
      clearAddressState();
      tab.classList.add("safari-v8-address");
    }
  }

  function updatePlusPlacement() {
    if (lifecycle.disposed) return null;
    return updateNoScrollLayout();
  }


  const searchGlyph =
    "chrome://global/skin/icons/search-glass.svg";

  function isBlankNewTab(tab = selectedTab()) {
    return BLANK_TAB_SPECS.has(tab?.linkedBrowser?.currentURI?.spec || "");
  }

  const allowedGlyphSchemes = new Set([
    "page-icon", "chrome", "resource", "moz-extension",
    "data", "blob", "http", "https"
  ]);

  function validatedGlyphSource(candidate) {
    if (typeof candidate !== "string" ||
        candidate.length === 0 ||
        candidate.length > 16384 ||
        /[\u0000-\u001f\u007f]/.test(candidate)) {
      return "";
    }

    try {
      const uri = Services.io.newURI(candidate);
      return allowedGlyphSchemes.has(uri.scheme) ? uri.spec : "";
    } catch {
      return "";
    }
  }

  function selectedSuggestionGlyph() {
    if (isBlankNewTab() && input.value.length === 0) return "";

    const row =
      document.querySelector(".urlbarView-row[selected]") ||
      document.querySelector(".urlbarView-row[aria-selected='true']");

    return validatedGlyphSource(
      row?.querySelector(".urlbarView-favicon")?.getAttribute("src") || ""
    );
  }

  function selectedTabGlyph() {
    const tab = selectedTab();
    if (!validTabOwner(tab, { selected: true })) return "";

    const candidate =
      (typeof gBrowser.getIcon === "function"
        ? gBrowser.getIcon(tab)
        : "") ||
      tab.image ||
      tab.getAttribute("image") ||
      tab.querySelector(".tab-icon-image")?.getAttribute("src") ||
      "";

    return validatedGlyphSource(candidate);
  }

  function serializeGlyphURL(source) {
    return `url("${source
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')}")`;
  }

  function applyGlyph(source) {
    const masked = glyphSlot.classList.contains("safari-v8-close-mask");
    const resolvedSource = source === searchGlyph
      ? searchGlyph
      : validatedGlyphSource(source) || searchGlyph;

    glyph.classList.toggle(
      "safari-v8-search-glyph",
      resolvedSource === searchGlyph
    );
    glyph.style.setProperty(
      "list-style-image",
      masked ? "none" : serializeGlyphURL(resolvedSource),
      "important"
    );
  }

  function resolveGlyph() {
    if (isBlankNewTab() && input.value.length === 0) return searchGlyph;

    /*
     * Firefox restores the current URL and valid page-proxy state on the first
     * Escape before it necessarily clears the selected suggestion row. Once
     * the page state is valid, the current tab favicon must therefore outrank
     * any stale prediction favicon still present in the view.
     */
    const pageState = inputContainer.getAttribute("pageproxystate") || "";
    if (pageState === "valid") {
      return selectedTabGlyph() || searchGlyph;
    }

    const suggestion = selectedSuggestionGlyph();
    if (suggestion) return suggestion;

    const wholeValueSelected =
      input.value.length > 0 &&
      input.selectionStart === 0 &&
      input.selectionEnd === input.value.length;

    if (wholeValueSelected) {
      return selectedTabGlyph() || searchGlyph;
    }

    return searchGlyph;
  }

  function hideCleanGlyph() {
    glyph.style.removeProperty("opacity");
  }


  function updateCleanGlyph() {
    if (lifecycle.disposed) return;
    glyph.style.removeProperty("opacity");
  }

  function refreshAddressControls() {
    if (!visible || newTabAdapter.opening) return;
    if (closeHover) positionCloseButton();
    if (reloadHover) positionReloadButton();
  }

  function onAddressInput() {
    if (lifecycle.disposed) return;
    // Input may precede Firefox's usertyping attribute update.
    hideReload();
    updateGlyph();
  }

  function updateGlyph() {
    if (lifecycle.disposed) return;
    scheduler.cancelFrame("glyph");
    if (!visible || !urlbar.classList.contains("safari-v8-visible")) return;

    applyGlyph(resolveGlyph());

    scheduler.scheduleMicrotask(() => {
      if (!visible) return;
      applyGlyph(resolveGlyph());
      updateCleanGlyph();
    });

    scheduler.scheduleFrame("glyph", () => {
      if (!visible) return;
      applyGlyph(resolveGlyph());
      updateCleanGlyph();
      refreshAddressControls();
    });
  }


  function positionShelfGeometryProbe(snapshot = null) {
    if (lifecycle.disposed) return;
    const captured = snapshot || captureShelfMetrics();
    const rect = captured.arrowRect;
    const tabRect = captured.active?.getBoundingClientRect();

    if (!rect || !tabRect || rect.width <= 0) {
      setClassState(shelfProbe, "visible", false);
      return;
    }

    setPixelProperty(shelfProbe, "--probe-left", rect.left);
    setPixelProperty(shelfProbe, "--probe-top", tabRect.top + 4);
    setPixelProperty(shelfProbe, "--probe-width", rect.width);
    setPixelProperty(
      shelfProbe,
      "--probe-height",
      Math.max(1, tabRect.height - 8)
    );
    shelfProbe.classList.remove("continues-before", "continues-after");
    setClassState(shelfProbe, "address-mode", visible);
    setClassState(shelfProbe, "visible", true);
  }

  function followShelfGeometryAnimation(duration = 210) {
    if (lifecycle.disposed) return;
    const token = ++shelfProbeAnimationToken;
    const started = performance.now();
    scheduler.cancelFrame("shelf-follow");

    const tick = now => {
      if (token !== shelfProbeAnimationToken) return;
      const geometry = noScrollLayoutEnabled()
        ? updateNoScrollLayout()
        : null;
      if (geometry) positionUrlbar(geometry);
      positionShelfGeometryProbe(geometry?.snapshot);

      if (now - started < duration) {
        scheduler.scheduleFrame("shelf-follow", tick);
      } else {
        positionShelfGeometryProbe();
      }
    };

    scheduler.scheduleFrame("shelf-follow", tick);
  }

  function render() {
    if (lifecycle.disposed) return;
    scheduler.scheduleFrame("render", () => {
      /*
       * Firefox owns the complete native new-tab flex animation. Ignore
       * ResizeObserver and focus rendering during it to keep the plus button stable.
       */
      if (newTabAdapter.opening) return;

      updateAllSafariDisplayLabels();
      const geometry = updatePlusPlacement();
      positionUrlbar(geometry);
      updateGlyph();

      /*
       * Fixed visual layers receive their own exact FLIP animation.
       * Address and shelf publication share the same captured transaction;
       * do not recapture geometry between their commits.
       */
      positionShelfGeometryProbe(geometry?.snapshot);
      followShelfGeometryAnimation();
      updateCleanGlyph();

      if (closeHover) {
        positionCloseButton();
      }

      if (reloadHover) {
        positionReloadButton();
      }
    });
  }

  function settle() {
    if (lifecycle.disposed) return;
    scheduler.cancelTimer("settle");
    render();
    scheduler.scheduleTimer("settle", render, 120);
  }

  function revealSelectedAddressFromStart() {
    if (lifecycle.disposed) return;
    input.scrollLeft = 0;

    scheduler.scheduleFrame("reveal-address", () => {
      input.scrollLeft = 0;
      scheduler.scheduleTimer("reveal-address-timeout", () => {
        input.scrollLeft = 0;
      }, 0);
    });
  }

  function openUrlbar({ preserveClose = false } = {}) {
    if (lifecycle.disposed) return;
    const tab = selectedTab();
    if (!validTabOwner(tab, { selected: true })) return;

    /*
     * Cmd+L on an address surface already owned by this tab is focus-only.
     * Reuse its current geometry so the source width and plus position stay stable.
     */
    if (addressState.phase !== "idle" && addressState.owner === tab) {
      // An already focused, fully selected address needs no second transaction.
      if (document.activeElement === input &&
          input.selectionStart === 0 &&
          input.selectionEnd === input.value.length) {
        return;
      }
      if (!focusAddress(tab)) return;
      gURLBar.focus();
      gURLBar.select();
      revealSelectedAddressFromStart();
      updateGlyph();
      return;
    }


    /*
     * Establish expansion from one stable compact width, then scroll the
     * measured expanded rectangle into view before the next painted frame.
     */
    const contentOrigin = noScrollLayoutEnabled()
      ? tab.querySelector(".tab-icon-stack")?.getBoundingClientRect()
      : null;
    if (noScrollLayoutEnabled()) cancelContentHandoff();
    if (!beginAddress(tab, "editing")) return;
    positionUrlbar();
    updateNoScrollLayout();
    positionUrlbar();
    updateGlyph();
    if (preserveClose) showClose();

    if (noScrollLayoutEnabled() && contentOrigin?.width > 0) {
      const destination = glyph.getBoundingClientRect();
      const delta = contentOrigin.left + contentOrigin.width / 2 -
        destination.left - destination.width / 2;
      // Extend the focus handoff's braking without changing tab opening.
      const timing = {
        duration: 320, easing: "cubic-bezier(.16, 1, .3, 1)"
      };
      animateContentHandoff(glyphSlot, delta, timing);
      animateContentHandoff(
        urlbar.querySelector(".urlbar-input-box") || input, delta, timing
      );
    }

    scheduler.scheduleFrame("address-focus", () => {
      if (noScrollLayoutEnabled() && (
        !visible || addressState.owner !== tab ||
        selectedTab() !== tab || tab.closing || tab.hidden
      )) return;
      if (!focusAddress(tab)) return;
      gURLBar.focus();
      gURLBar.select();
      revealSelectedAddressFromStart();
      updateGlyph();
      if (preserveClose) showClose();
    });
  }

  function retireAddressPresentation() {
    retireAddress();
    urlbar.classList.remove(
      "safari-v8-newtab-enter", "safari-v8-exact-close-hover"
    );
    glyphSlot.classList.remove("safari-v8-close-mask");
  }

  function closeUrlbar() {
    if (lifecycle.disposed) return;
    const tab = selectedTab();
    const wasVisible = visible;
    const previousAddressOwner = addressOwner;
    const contentOrigin = noScrollLayoutEnabled() && wasVisible
      ? glyph.getBoundingClientRect() : null;
    if (noScrollLayoutEnabled()) cancelContentHandoff();
    hideCleanGlyph();
    setVisible(false);
    positionShelfGeometryProbe();
    followShelfGeometryAnimation();

    if (noScrollLayoutEnabled() && wasVisible && tab) {
      // Address motion belongs only to its owning tab.
      if (previousAddressOwner !== tab || tab.closing || tab.hidden) {
        return;
      }
      const icon = tab.querySelector(".tab-icon-stack");
      const destination = icon?.getBoundingClientRect();
      if (contentOrigin?.width > 0 && destination?.width > 0) {
        animateContentHandoff(
          tab.querySelector(".tab-content"),
          contentOrigin.left + contentOrigin.width / 2 -
            destination.left - destination.width / 2
        );
      }
      return;
    }

    if (wasVisible && tab && !newTabAdapter.opening) {
      tab.classList.remove("safari-v8-content-return");
      void tab.getBoundingClientRect();
      tab.classList.add("safari-v8-content-return");
      scheduler.scheduleOneShotTimer(
        () => tab.classList.remove("safari-v8-content-return"),
        140
      );
    }
  }

  /*
   * Fixed controls are paint-time overlays, not owners of tab allocation.
   * They intentionally sample the current transformed paint rect on demand so
   * native drag and close animations remain Firefox-owned.
   */
  function controlTargetRect() {
    const tab = controlState.owner;
    if (!validTabOwner(tab)) return null;
    if (controlState.surface === "address") {
      return visible && addressState.owner === tab
        ? urlbar.getBoundingClientRect()
        : null;
    }
    return tabPaintRect(tab);
  }

  function updateControlColor(tab = controlTargetTab()) {
    const label = tab?.querySelector(".tab-label");
    const color = label
      ? getComputedStyle(label).color
      : getComputedStyle(input).color;

    if (!color) return;

    closeButton.style.setProperty("--safari-v8-control-color", color);
    reloadButton.style.setProperty("--safari-v8-control-color", color);
  }

  function positionCloseButton() {
    const rect = controlTargetRect();
    if (!rect) return;

    updateControlColor();

    const size = 18;
    const target = controlTargetTab();
    const addressTarget = !dragAdapter.owner &&
      visible && target === addressOwner;
    // Ordinary hover belongs to the leading edge, not the centered favicon.
    // Only address hover replaces the actual address glyph.
    // Use the stationary slot, not the animated glyph's viewport rect.
    const surface = addressTarget
      ? inputContainer.getBoundingClientRect() : null;
    const iconRect = noScrollLayoutEnabled() && surface
      ? {
          left: surface.left +
            (parseFloat(getComputedStyle(inputContainer).paddingLeft) || 0),
          top: surface.top,
          width: 28,
          height: surface.height
        }
      : null;
    // Refresh ownership and masking even without a pointermove event.
    if (closeHover) {
      urlbar.classList.toggle("safari-v8-exact-close-hover", addressTarget);
      glyphSlot.classList.toggle("safari-v8-close-mask", addressTarget);
      applyGlyph(resolveGlyph());
    }
    let centerX = iconRect?.width > 0
      ? iconRect.left + iconRect.width / 2
      : rect.left + (addressTarget ? 20 : 18);
    if (noScrollLayoutEnabled() && !addressTarget &&
        target?.classList.contains("safari-v8-icon-only")) {
      const favicon = target.querySelector(".tab-icon-stack")
        ?.getBoundingClientRect();
      if (favicon?.width > 0) {
        // Preserve a 3px gap between the 18px close target and favicon.
        // A tab narrower than both controls physically cannot fit both.
        centerX = Math.max(rect.left + size / 2,
          Math.min(centerX, favicon.left - size / 2 - 3));
      }
    }
    const centerY = iconRect?.height > 0
      ? iconRect.top + iconRect.height / 2
      : rect.top + rect.height / 2;

    setPixelProperty(closeButton, "--close-left", centerX - size / 2);
    setPixelProperty(closeButton, "--close-top", centerY - size / 2);

    if (!visible && tabCloseTarget) {
      /*
       * The compact grid permanently reserves a leading control slot.
       * Favicon and label must remain unchanged when the close control appears.
       */
      tabCloseTarget.classList.remove("safari-v8-close-over-icon");
    }
    if (noScrollLayoutEnabled() && target) {
      // The centered favicon remains visible during ordinary leading-edge hover.
      target.classList.remove("safari-v8-close-over-icon");
    }
  }

  function showClose(tab = null) {
    const owner = tab || (visible ? addressState.owner : null);
    const surface = tab
      ? (dragAdapter.owner ? "drag" : "tab")
      : "address";

    if (!setControlOwner(owner, surface)) {
      hideClose();
      return;
    }

    setTabCloseTarget(tab);
    tabCloseTarget?.classList.add("safari-v8-close-owner");
    closeHover = true;
    controlState.closeVisible = true;
    positionCloseButton();
    const addressTarget = visible &&
      (!noScrollLayoutEnabled() || controlTargetTab() === addressOwner);
    urlbar.classList.toggle("safari-v8-exact-close-hover", addressTarget);
    glyphSlot.classList.toggle("safari-v8-close-mask", addressTarget);
    // Apply the source mask synchronously, before the close button paints.
    applyGlyph(resolveGlyph());

    if (addressTarget) {

      /*
       * The clean glyph is painted above the compositing surface and would
       * otherwise cover the fixed close control. Hide it synchronously when
       * close hover begins.
       */
      hideCleanGlyph();
    }

    closeButton.classList.add("visible");
  }

  /*
   * Localize Firefox-private drag capabilities and method patches. Missing
   * capabilities disable only the corresponding custom enhancement, leaving
   * Firefox's native drag behavior in authority.
   */
  const dragAdapter = (() => {
    const state = {
      owner: null,
      ending: false,
      deadline: 0,
      installed: false
    };
    const native = tabs.tabDragAndDrop;
    const capabilities = {
      start: typeof native?.startTabDrag === "function",
      pinnedBounds:
        typeof native?._checkWithinPinnedContainerBounds === "function",
      shelfForwarding:
        typeof native?.getDropEffectForTabDrag === "function" &&
        typeof native?.handle_dragover === "function" &&
        typeof native?.handle_drop === "function"
    };
    const originalStart = capabilities.start ? native.startTabDrag : null;
    const originalPinnedBounds = capabilities.pinnedBounds
      ? native._checkWithinPinnedContainerBounds
      : null;

    function stop() {
      scheduler.cancelFrame("drag-follow");
      if (controlState.surface === "drag") clearControlOwner();
      state.owner = null;
      state.ending = false;
      state.deadline = 0;
      document.querySelector("#tabbrowser-arrowscrollbox")
        ?.classList.remove("safari-v8-drag-shelf-clip");
      for (const control of [closeButton, reloadButton]) {
        control.classList.remove("safari-v8-drag-control-clip");
        control.style.removeProperty("--safari-v8-drag-clip-left");
        control.style.removeProperty("--safari-v8-drag-clip-right");
      }
    }

    function checkPinnedBoundsWithoutCompactCue(...args) {
      if (noScrollLayoutEnabled() && !tabs.verticalMode) {
        const indicator = this._pinnedDropIndicator;
        indicator?.removeAttribute("visible");
        indicator?.removeAttribute("interactive");
        return;
      }
      return originalPinnedBounds.apply(this, args);
    }

    function startTabDragWithLoneTabImage(event, tab, options = {}) {
      if (!noScrollLayoutEnabled() ||
          tabs.verticalMode ||
          tabs._isCustomizing ||
          options.fromTabList ||
          !tab?.matches?.(".tabbrowser-tab") ||
          tab.pinned ||
          tab.hidden ||
          tab.closing ||
          tab.splitview ||
          !tab.isConnected ||
          !event.dataTransfer ||
          [...gBrowser.tabs].filter(item => !item.hidden && !item.closing)
            .length !== 1) {
        return originalStart.call(this, event, tab, options);
      }

      const rect = tab.getBoundingClientRect();
      const offsetX = Math.round(Math.max(
        0,
        Math.min(rect.width, event.clientX - rect.left)
      ));
      const offsetY = Math.round(Math.max(
        0,
        Math.min(rect.height, event.clientY - rect.top)
      ));
      const transfer = new Proxy(event.dataTransfer, {
        get(target, key) {
          if (key === "setDragImage" || key === "updateDragImage") {
            return (image, x, y) => {
              const method = target[key];
              if (typeof method !== "function") return undefined;
              if (tab.isConnected && !tab.closing) {
                return method.call(target, tab, offsetX, offsetY);
              }
              return method.call(target, image, x, y);
            };
          }
          const value = Reflect.get(target, key, target);
          return typeof value === "function"
            ? value.bind(target)
            : value;
        },
        set(target, key, value) {
          return Reflect.set(target, key, value, target);
        }
      });
      const projected = new Proxy(event, {
        get(target, key) {
          if (key === "dataTransfer") return transfer;
          const value = Reflect.get(target, key, target);
          return typeof value === "function"
            ? value.bind(target)
            : value;
        }
      });

      return originalStart.call(this, projected, tab, {
        ...options,
        fromTabList: true
      });
    }

    function start(event) {
      if (lifecycle.disposed || !event.isTrusted) return;
      const tab = event.target.closest?.(".tabbrowser-tab");
      if (!noScrollLayoutEnabled() ||
          !tab ||
          tab.hidden ||
          tab.closing ||
          !tab.isConnected ||
          !gBrowser.tabs.includes(tab)) {
        return;
      }

      stop();
      state.owner = tab;
      setTabCloseTarget(tab);
      setControlOwner(tab, "drag");

      const row = document.querySelector("#tabbrowser-arrowscrollbox");
      row?.classList.add("safari-v8-drag-shelf-clip");

      const follow = () => {
        const owner = state.owner;
        if (!owner ||
            !owner.isConnected ||
            owner.closing ||
            owner.hidden ||
            !gBrowser.tabs.includes(owner) ||
            (state.ending && performance.now() >= state.deadline)) {
          stop();
          return;
        }

        const rect = tabPaintRect(owner);
        const shelf = row?.getBoundingClientRect();
        const clipControl = (control, left) => {
          const clipStart = shelf
            ? Math.min(18, Math.max(0, shelf.left - left))
            : 18;
          const clipEnd = shelf
            ? Math.min(18, Math.max(0, left + 18 - shelf.right))
            : 0;

          for (const [name, value] of [
            ["--safari-v8-drag-clip-left", clipStart],
            ["--safari-v8-drag-clip-right", clipEnd]
          ]) {
            const next = `${value.toFixed(3)}px`;
            if (control.style.getPropertyValue(name) !== next) {
              control.style.setProperty(name, next);
            }
          }
          control.classList.add("safari-v8-drag-control-clip");
        };

        clipControl(closeButton, rect.left + 9);
        const reloadInset = reloadTrailingCenterInset(owner);
        const reloadLeft = getComputedStyle(owner).direction === "rtl"
          ? rect.left + reloadInset - 9
          : rect.right - reloadInset - 9;
        clipControl(reloadButton, reloadLeft);

        const setCoordinate = (element, name, value) => {
          const next = `${value}px`;
          if (element.style.getPropertyValue(name) !== next) {
            element.style.setProperty(name, next);
          }
        };

        if (closeHover) {
          setCoordinate(closeButton, "--close-left", rect.left + 9);
          setCoordinate(
            closeButton,
            "--close-top",
            rect.top + rect.height / 2 - 9
          );
        }
        if (reloadHover) {
          if (owner === selectedTab()) {
            setCoordinate(reloadButton, "--reload-left", reloadLeft);
            setCoordinate(
              reloadButton,
              "--reload-top",
              rect.top + rect.height / 2 - 9
            );
          } else {
            hideReload();
          }
        }

        scheduler.scheduleFrame("drag-follow", follow);
      };

      scheduler.scheduleFrame("drag-follow", follow);
    }

    function validTransfer(event, owner) {
      if (!capabilities.shelfForwarding || !event.isTrusted) return false;
      try {
        return event.dataTransfer?.mozGetDataAt(
          "application/x-moz-tabbrowser-tab",
          0
        ) === owner &&
          native.getDropEffectForTabDrag(event) === "move";
      } catch {
        return false;
      }
    }

    function forward(event) {
      const owner = state.owner;
      if (lifecycle.disposed ||
          !owner ||
          state.ending ||
          !noScrollLayoutEnabled() ||
          tabs.verticalMode ||
          tabs._isCustomizing ||
          owner.pinned ||
          owner.hidden ||
          owner.closing ||
          !owner.isConnected ||
          !gBrowser.tabs.includes(owner) ||
          tabs.contains(event.target)) {
        return;
      }

      const data = owner._dragData;
      const row = document.querySelector("#tabbrowser-arrowscrollbox");
      if (!data ||
          data.fromTabList ||
          !row ||
          !validTransfer(event, owner)) {
        return;
      }

      const rect = row.getBoundingClientRect();
      const tolerance = rect.height / 2;
      if (rect.width <= 0 ||
          rect.height <= 0 ||
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top - tolerance ||
          event.clientY > rect.bottom + rect.height * 3) {
        return;
      }

      const projected = new Proxy(event, {
        get(target, key) {
          if (key === "target" || key === "originalTarget") return row;
          if (key === "screenY") return data.screenY;
          if (key === "clientY") return rect.top + rect.height / 2;
          const value = Reflect.get(target, key, target);
          return typeof value === "function"
            ? value.bind(target)
            : value;
        }
      });

      if (event.type === "dragover") {
        event.dataTransfer.dropEffect = "move";
        native.handle_dragover(projected);
      } else if (event.type === "drop") {
        event.preventDefault();
        native.handle_drop(projected);
      }
    }

    function finish(event) {
      if (!event.isTrusted || !state.owner) return;
      state.ending = true;
      state.deadline = performance.now() + 340;
    }

    function install() {
      if (state.installed) return;
      state.installed = true;

      if (capabilities.start) {
        patchMethod(native, "startTabDrag", startTabDragWithLoneTabImage);
      }
      if (capabilities.pinnedBounds) {
        patchMethod(
          native,
          "_checkWithinPinnedContainerBounds",
          checkPinnedBoundsWithoutCompactCue
        );
      }

      ownEvent(tabs, "dragstart", start, true);
      if (capabilities.shelfForwarding) {
        ownEvent(window, "dragover", forward, true);
        ownEvent(window, "drop", forward, true);
      }
      ownEvent(window, "dragend", finish, true);
      ownEvent(window, "drop", finish, true);
    }

    return {
      install,
      stop,
      get owner() {
        return state.owner;
      }
    };
  })();

  function controlTargetTab() {
    return validTabOwner(controlState.owner) ? controlState.owner : null;
  }

  /*
   * Reload is the trailing paint-time overlay counterpart to close. Its direct
   * rect sample follows native transforms and never publishes shelf geometry.
   */
  function reloadTargetRect() {
    return controlTargetRect();
  }

  function canReloadSelectedTab() {
    const tab = controlTargetTab();
    const hovered = Boolean(tab?.matches(":hover")) ||
      (visible && tab === addressOwner && urlbar.matches(":hover")) ||
      (closeHover && closeButton.matches(":hover")) ||
      (reloadHover && reloadButton.matches(":hover"));
    return Boolean(tab) && tab === selectedTab() && hovered &&
      canReloadTabPage(tab);
  }

  function positionReloadButton() {
    if (!canReloadSelectedTab()) {
      hideReload();
      return;
    }
    const rect = reloadTargetRect();
    if (!rect) {
      hideReload();
      return;
    }

    updateControlColor();
    const size = 18;
    const targetTab = controlTargetTab();
    syncReloadButtonMode(targetTab);
    const naturalInset = reloadTrailingCenterInset(targetTab);
    // Keep reload anchored under the pointer if audio stops while hovering it;
    // once the pointer leaves, the next hover returns to the normal slot.
    const inset =
      reloadActiveInset === 41 && naturalInset === 18 && isPointerOver(reloadButton)
        ? 41
        : naturalInset;
    reloadActiveInset = inset;
    const rtl = getComputedStyle(targetTab).direction === "rtl";
    const centerX = rtl ? rect.left + inset : rect.right - inset;
    const centerY = rect.top + rect.height / 2;
    setPixelProperty(
      reloadButton,
      "--reload-left",
      centerX - size / 2
    );
    setPixelProperty(
      reloadButton,
      "--reload-top",
      centerY - size / 2
    );
  }

  function showReload() {
    const owner = visible && addressState.owner === selectedTab() &&
      !tabCloseTarget ? addressState.owner : tabCloseTarget;
    const surface = !tabCloseTarget && visible
      ? "address"
      : (dragAdapter.owner ? "drag" : "tab");

    if (!setControlOwner(owner, surface) ||
        controlTargetTab() !== selectedTab() ||
        !canReloadSelectedTab()) {
      hideReload();
      return;
    }

    reloadHover = true;
    controlState.reloadVisible = true;
    positionReloadButton();
    if (reloadHover) {
      reloadButton.classList.add("visible");
      setReloadReservedTab(controlTargetTab());
    }
  }

  let windowActive = document.hasFocus();

  function clearPointerControls() {
    lastPointer = null;
    setAudioHoverTab(null);
    clearAudioHintExit();
    hideClose();
    hideReload();
    setTabCloseTarget(null);
    clearControlOwner();
  }

  function onWindowDeactivate(event) {
    windowActive = false;
    clearPointerControls();
    if (visible && (event?.type === "deactivate" || event?.target === window)) {
      urlbar.classList.add("safari-v8-focus-ring-settled");
    }
  }

  function onWindowActivate() {
    windowActive = true;
  }

  function onPointerMove(event) {
    if (lifecycle.disposed || !windowActive || !event.isTrusted ||
        event.type !== "pointermove") return;
    lastPointer = { x: event.clientX, y: event.clientY };
    // Drag ownership must not follow tabs crossed by the pointer.
    if (dragAdapter.owner) return;
    const onClose =
      event.target === closeButton || closeButton.contains(event.target);
    const onReload =
      event.target === reloadButton || reloadButton.contains(event.target);
    const audioOwner = event.target.closest?.(".safari-v8-audio-owner");

    const hoveredTab =
      event.target.closest?.(".tabbrowser-tab:not([pinned])");

    const validTab = Boolean(
      hoveredTab && !hoveredTab.hidden && !hoveredTab.closing
    );

    if (audioOwner && validTab) {
      const showingHint = setAudioHoverTab(hoveredTab);
      if (visible && hoveredTab === addressOwner) {
        // The clipped address-mode speaker sits above #urlbar; keep address
        // editing untouched and never show reload over the URL input.
        setTabCloseTarget(null);
        hideClose();
        hideReload();
        return;
      }
      if (hoveredTab !== tabCloseTarget) {
        tabCloseTarget?.classList.remove("safari-v8-close-over-icon");
        setTabCloseTarget(hoveredTab);
      }
      if (showingHint) {
        // Match Safari: hide the leading close disc while the inline mute
        // prompt is shown, but keep reload visible beside the speaker.
        hideClose();
      } else {
        showClose(tabCloseTarget);
      }
      showReload();
      return;
    }

    setAudioHoverTab(null);

    if (visible) {
      const rect = urlbar.getBoundingClientRect();
      const insideUrlbar =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;

      /*
       * A real tab under the pointer takes precedence over address controls.
       * This keeps all other tabs interactive while address editing remains
       * active.
       */
      if (validTab) {
        if (hoveredTab !== tabCloseTarget) {
          tabCloseTarget?.classList.remove(
            "safari-v8-close-over-icon"
          );
          setTabCloseTarget(hoveredTab);
        }

        showCloseForTab(tabCloseTarget);
        showReload();
        return;
      }

      /*
       * Fixed controls remain associated with their current target while the
       * pointer moves from the target surface onto the control itself.
       */
      if ((onClose || onReload) && tabCloseTarget) {
        if (onClose) {
          showClose(tabCloseTarget);
          hideReload();
        } else {
          hideClose();
          showReload();
        }
        return;
      }

      /*
       * Inside the address surface, controls target the selected tab.
       */
      if (insideUrlbar) {
        setTabCloseTarget(null);
        const leading = event.clientX <= rect.left + 40;

        if (noScrollLayoutEnabled() || leading) {
          showClose();
          hideReload();
        } else {
          hideClose();
          showReload();
        }
        return;
      }

      hideClose();
      hideReload();
      tabCloseTarget?.classList.remove("safari-v8-close-over-icon");
      setTabCloseTarget(null);
      clearControlOwner();
      return;
    }

    if (validTab && hoveredTab !== tabCloseTarget) {
      tabCloseTarget?.classList.remove("safari-v8-close-over-icon");
      setTabCloseTarget(hoveredTab);
    }

    const keep = Boolean(
      validTab || ((onClose || onReload) && tabCloseTarget)
    );

    if (keep) {
      showCloseForTab(tabCloseTarget, { force: onClose });
      showReload();
      return;
    }

    clearAudioHintExit();
    hideClose();
    hideReload();
    tabCloseTarget?.classList.remove("safari-v8-close-over-icon");
    setTabCloseTarget(null);
    clearControlOwner();
  }

  function trustedControlEvent(event, control, expectedType) {
    return Boolean(
      event.isTrusted &&
      event.type === expectedType &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      (event.target === control || control.contains(event.target))
    );
  }

  function blockControlPress(event, control, expectedType) {
    if (!trustedControlEvent(event, control, expectedType)) return false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    return true;
  }

  function blockClosePress(event) {
    blockControlPress(event, closeButton, event.type);
  }

  function closeSelectedTab(event) {
    if (!blockControlPress(event, closeButton, "click")) return;
    const tab = controlTargetTab();
    if (!validTabOwner(tab) ||
        !controlState.closeVisible ||
        !closeButton.classList.contains("visible")) return;

    hideClose();
    setTabCloseTarget(null);
    clearControlOwner();
    gBrowser.removeTab(tab, { animate: true, byMouse: true });
  }

  function blockReloadPress(event) {
    blockControlPress(event, reloadButton, event.type);
  }

  function reloadSelectedTab(event) {
    if (!blockControlPress(event, reloadButton, "click")) return;
    const tab = controlTargetTab();
    if (!validTabOwner(tab, { selected: true }) ||
        !controlState.reloadVisible ||
        !reloadButton.classList.contains("visible") ||
        !canReloadSelectedTab()) return;

    if (reloadButton.classList.contains("safari-v8-stop") || isTabLoading(tab)) {
      clearReloadStopSync();
      setReloadStopState(false);
      finishTabLoad(tab, { cancelled: true });
      if (typeof tab.linkedBrowser?.stop === "function") {
        tab.linkedBrowser.stop();
      } else {
        tab.linkedBrowser?.webNavigation?.stop(Ci.nsIWebNavigation.STOP_ALL);
      }
      return;
    }

    // Switch to the stop cross synchronously on click instead of waiting for
    // Firefox's async [busy] IPC round-trip; reconcile shortly after if the
    // reload aborts or completes before [busy] toggles.
    reloadPendingStop = true;
    setReloadStopState(true);
    startTabLoad(tab);
    if (typeof gBrowser.reloadTab === "function") {
      gBrowser.reloadTab(tab);
    } else {
      tab.linkedBrowser.reload();
    }
    scheduler.scheduleTimer("reload-stop-sync", () => {
      reloadPendingStop = false;
      syncReloadButtonMode(tab);
      if (!isTabLoading(tab)) finishTabLoad(tab, { cancelled: true });
      if (reloadHover) positionReloadButton();
    }, 250);
  }

  function onTabPointerDown(event) {
    selectedTabClickCandidate = null;

    if (
      !event.isTrusted ||
      event.type !== "pointerdown" ||
      event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      isEmbeddedControlTarget(event.target)
    ) {
      return;
    }

    const tab = event.target.closest?.(".tabbrowser-tab");
    if (tab && tab === gBrowser.selectedTab) {
      selectedTabClickCandidate = tab;
    }
  }

  function onTabClick(event) {
    const tab = event.target.closest?.(".tabbrowser-tab");
    const wasAlreadySelected =
      tab &&
      tab === selectedTabClickCandidate &&
      tab === gBrowser.selectedTab;

    selectedTabClickCandidate = null;

    if (
      !event.isTrusted ||
      event.type !== "click" ||
      event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      isEmbeddedControlTarget(event.target)
    ) {
      return;
    }

    if (wasAlreadySelected && !visible) {
      openUrlbar({ preserveClose: closeHover });
    }
  }

  function onTabSelect() {
    if (lifecycle.disposed) return;
    const nextSelectedAudioTab = selectedTab();
    if (previousSelectedAudioTab &&
        previousSelectedAudioTab !== nextSelectedAudioTab) {
      reconcileAudioControl(previousSelectedAudioTab);
    }
    if (nextSelectedAudioTab) {
      reconcileAudioControl(nextSelectedAudioTab);
    }
    previousSelectedAudioTab = nextSelectedAudioTab;
    if (audioHoverTab && audioHoverTab !== nextSelectedAudioTab) {
      scheduler.cancelTimer("audio-hint-enter");
      audioHoverTab.classList.remove("safari-v8-audio-hint-active");
    }
    clearReloadStopSync();
    syncReloadButtonMode(nextSelectedAudioTab);

    if (noScrollLayoutEnabled()) {
      cancelContentHandoff();
      const opening = newTabAdapter.geometry;
      if (newTabAdapter.opening && opening) {
        if (newTabAdapter.owns(opening.tab) &&
            opening.tab === selectedTab()) {
          // TabOpen can paint before Firefox commits selection. Transfer ownership
          // at selection rather than at animation completion.
          if (visible && addressOwner !== opening.tab) {
            setVisible(
              true,
              opening.tab,
              "opening",
              newTabAdapter.identity
            );
          }
        } else {
          // A real selection away retires the transaction synchronously.
          // Its queued focus and geometry callbacks must not reclaim paint.
          newTabAdapter.cancel(opening.tab);
        }
      }
      // Retire the old overlay before another tab can paint beneath it.
      if (!newTabAdapter.opening && !reconcileAddressWithSelection()) {
        hideCleanGlyph();
      }
      updateNoScrollLayout();
      positionUrlbar();
      positionShelfGeometryProbe();
      followShelfGeometryAnimation();
    }
    updateSafariDisplayLabel(selectedTab());

    /*
     * TabSelect fires after Firefox has committed the new navigation-button
     * geometry. Measure synchronously before the browser paints the reflow.
     */

    scheduler.scheduleMicrotask(() => {
      if (newTabAdapter.opening) return;
      // TabSelect may finish after TabOpen's address ownership transaction.
      // Do not retire the new tab's already focused address surface.
      const focused = document.activeElement;
      if (visible && addressOwner === selectedTab() &&
          (focused === input || urlbar.contains(focused))) {
        settle();
        return;
      }
      closeUrlbar();
      settle();
    });
  }

  function onFocusIn(event) {
    if (lifecycle.disposed || !event.isTrusted) return;
    if (
      newTabAdapter.opening ||
      (event.target !== input && !urlbar.contains(event.target))
    ) {
      return;
    }

    if (noScrollLayoutEnabled() && visible &&
        addressOwner !== selectedTab()) return;
    if (!focusAddress(selectedTab())) return;
    render();
  }

  function onFocusOut() {
    if (lifecycle.disposed) return;
    scheduler.scheduleFrame("focus-out", () => {
      if (newTabAdapter.opening) return;

      const focused = document.activeElement;
      if (focused !== input && !urlbar.contains(focused)) {
        closeUrlbar();
      }
    });
  }

  function onKeyDown(event) {
    if (!event.isTrusted || event.type !== "keydown") return;
    if (
      event.metaKey &&
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      event.key.toLowerCase() === "t"
    ) {
      newTabAdapter.markRestoreCommand();
      return;
    }

    if (event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "l") {
      event.preventDefault();
      event.stopImmediatePropagation();
      openUrlbar();
    }
  }

  function finishStableNewTab(openedTab, token) {
    if (lifecycle.disposed) return;
    if (
      !newTabAdapter.owns(openedTab, token) ||
      openedTab !== gBrowser.selectedTab ||
      openedTab.closing ||
      openedTab.hidden
    ) {
      return;
    }

    /*
     * Commit the final expansion once Firefox's native tab width has stabilized.
     * Use the established expansion, plus placement, shelf, and ownership logic.
     */
    if (!newTabAdapter.complete(openedTab, token)) return;
    // TabOpen can precede native selection: its initial address owner may
    // still be the previous tab. Commit ownership to the validated new tab
    // before finishing geometry, so Cmd+L cannot reopen the same surface.
    if (visible && addressOwner !== openedTab) {
      setVisible(true, openedTab, "editing");
    } else if (visible) {
      focusAddress(openedTab);
    }
    updatePlusPlacement(true);
    positionUrlbar();
    urlbar.classList.add("safari-v8-newtab-enter");
    void urlbar.getBoundingClientRect();
    positionUrlbar();
    positionShelfGeometryProbe();
    /*
     * Follow the same painted address/plus bounds throughout Safe Push.
     * A separate shelf FLIP would animate an already-moving target twice.
     */
    followShelfGeometryAnimation();
    applyGlyph(searchGlyph);
    updateGlyph();

    // Opening motion belongs to shared geometry, not a trailing
    // decorative content animation.
  }

  function waitForStableNewTabGeometry(openedTab, token) {
    if (lifecycle.disposed) return;
    scheduler.cancelFrame("opening-geometry");
    if (noScrollLayoutEnabled()) {
      const sample = () => {
        if (!newTabAdapter.owns(openedTab, token)) return;
        if (openedTab !== selectedTab() || openedTab.pinned) {
          newTabAdapter.cancel(openedTab);
          render();
          return;
        }

        // Flush native style before reading its transition. Never write fadein
        // or call Firefox's private completion methods.
        void openedTab.getBoundingClientRect();
        const animation = openedTab.getAnimations().find(
          item => item.transitionProperty === "flex-grow"
        );
        const progress = animation?.effect?.getComputedTiming().progress;
        const fadedIn = openedTab.hasAttribute("fadein");
        const reduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)"
        ).matches;
        const opening = newTabAdapter.geometry;
        if (opening) {
          opening.progress = reduced ? 1 :
            typeof progress === "number" ? progress : fadedIn ? 1 : 0;
        }

        positionUrlbar();
        positionShelfGeometryProbe();
        if (fadedIn && (!animation || reduced ||
            animation.playState === "finished")) {
          finishStableNewTab(openedTab, token);
          return;
        }
        scheduler.scheduleFrame("opening-geometry", sample);
      };
      scheduler.scheduleFrame("opening-geometry", sample);
      return;
    }

  }


  // Native preload replenishment is lazy, cached and capability-checked
  // by the adapter. Failure leaves Firefox's native policy untouched.

  function reconcileOpenedTab(openedTab) {
    if (!validTabOwner(openedTab)) return;
    reconcileAudioControl(openedTab);
    updateNoScrollLayout();
    updateSafariDisplayLabel(openedTab);
    updateAllSafariDisplayLabels();
    settle();
  }

  function onTabOpen(event) {
    if (lifecycle.disposed) return;

    const openedTab = event.target;
    const restoringClosedTab =
      newTabAdapter.consumeRestoreClassification();

    /*
     * Startup tabs and tabs restored by Cmd+Shift+T are state reconciliation,
     * not interactive new-tab transactions. Firefox commits restored identity
     * state after TabOpen, so address ownership and glyph seeding must not start.
     */
    if (!gBrowserInit.delayedStartupFinished || restoringClosedTab) {
      retireAddressPresentation();
      scheduler.scheduleMicrotask(() => reconcileOpenedTab(openedTab));
      return;
    }

    /*
     * Firefox commits foreground selection after dispatching TabOpen. Classify
     * the opening later in the same event turn, before the next paint.
     */
    scheduler.scheduleMicrotask(() => {
      if (!validTabOwner(openedTab)) return;
      if (openedTab !== selectedTab()) {
        reconcileOpenedTab(openedTab);
        return;
      }
      startForegroundTabOpen(openedTab);
    });
  }

  function startForegroundTabOpen(openedTab) {
    clearIconLabelReveals();
    // Capture painted content before retiring a superseded opening.
    const openingCount = [...gBrowser.tabs].filter(
      tab => !tab.hidden && !tab.closing && !tab.pinned
    ).length;
    const contentOrigins = noScrollLayoutEnabled() &&
      openingCount >= 6 && visible && addressOwner === selectedTab()
      ? [glyphSlot, urlbar.querySelector(".urlbar-input-box") || input]
        .filter(Boolean)
        .map(element => ({
          element, left: element.getBoundingClientRect().left
        }))
      : null;
    // Hover ownership and fixed control coordinates cannot cross a TabOpen
    // transaction while geometry is changing.
    hideClose();
    hideReload();
    setTabCloseTarget(null);
    cancelContentHandoff();
    scheduler.cancelFrame("opening-geometry");

    // Replenish preload only after Firefox finishes the opening transaction.
    scheduler.scheduleMicrotask(() => newTabAdapter.replenish(openedTab));
    newTabAdapter.cancel();
    let openingGeometryState = null;
    if (noScrollLayoutEnabled() && !openedTab.pinned) {
      const shelf = captureShelfMetrics();
      const rect = shelf.arrowRect;
      const available = Math.max(
        0,
        shelf.containerRect.width -
          shelf.paddingLeft -
          shelf.paddingRight -
          shelf.pinnedWidth
      );
      if (rect && rect.width > 0) {
        openingGeometryState = {
          tab: openedTab, left: rect.left, width: rect.width, progress: 0,
          fullShelf: openingCount > 4 && available > 0 &&
            Math.abs(rect.width - available) <= 1,
          contentOrigins
        };
        openedTab.classList.add("safari-v8-opening-tab");
        document.documentElement.classList.add("safari-v8-opening-clock");
      }
    }
    const token =
      newTabAdapter.begin(openedTab, openingGeometryState);
    /*
     * Replace Firefox's native new-tab face inside TabOpen, before the next
     * painted frame. The real URL field follows the native opening width with
     * zero extension; the recovered expansion and plus-button geometry are
     * committed only when the row is stable.
     */
    hideCleanGlyph();
    urlbar.classList.remove("safari-v8-newtab-enter");
    // Reserve and anchor the plus before native opening starts painting so its
    // position is applied once.
    updatePlusPlacement();
    updateSafariDisplayLabel(openedTab);
    setVisible(true, openedTab, "opening", token);

    const openingGeometry = updateNoScrollLayout();
    positionUrlbar(openingGeometry);
    positionShelfGeometryProbe(openingGeometry?.snapshot);
    applyGlyph(searchGlyph);

    // Focus only while this remains the selected opening transaction.
    scheduler.scheduleMicrotask(() => {
      if (
        !newTabAdapter.owns(openedTab, token) ||
        openedTab !== selectedTab()
      ) return;
      gURLBar.focus();
      gURLBar.select();
      revealSelectedAddressFromStart();
    });

    waitForStableNewTabGeometry(openedTab, token);
  }

  function onTabClose(event) {
    if (lifecycle.disposed) return;
    clearTabLoad(event.target);
    clearAudioPolicy(event.target, { immediate: true });
    cancelIconLabelReveal(event.target);
    // Retire the opening transaction before close callbacks can reuse its
    // partial row allocation. A stale RAF must not finish a closing tab.
    if (newTabAdapter.tab === event.target) {
      newTabAdapter.cancel(event.target);
    }
    // TabClose can precede Firefox's native closing attribute.
    // Retire every painted descendant before clearing address ownership.
    event.target.classList.add("safari-v8-retiring");
    cancelContentHandoff();
    hideClose();
    hideReload();
    if (event.target === addressOwner) {
      hideCleanGlyph();
      setVisible(false);
    }
    syncAddressAudioReservation();
    // TabClose precedes the native closing flag on some Firefox versions.
    // Defer allocation to the event's completed native state, not a timer.
    scheduler.scheduleMicrotask(() => {
      updateNoScrollLayout();
      positionUrlbar();
      positionShelfGeometryProbe();
      // Follow the complete 300ms close transition, including its tail.
      followShelfGeometryAnimation(340);
    });
  }

  const layoutEvents = ["TabClose", "TabMove"];
  const audioStructureEvents = ["TabPinned", "TabUnpinned"];

  urlbar.classList.add("safari-v8-moving");
  ownEvent(tabs, "pointerdown", onTabPointerDown, true);
  dragAdapter.install();
  ownEvent(tabs, "click", onTabClick);
  ownEvent(tabs, "TabSelect", onTabSelect);
  ownEvent(tabs, "TabOpen", onTabOpen);
  ownEvent(tabs, "TabClose", onTabClose);
  layoutEvents.forEach(name => ownEvent(tabs, name, settle));
  audioStructureEvents.forEach(name =>
    ownEvent(tabs, name, onAudioStructureChanged)
  );
  ownEvent(document, "focusin", onFocusIn, true);
  ownEvent(document, "focusout", onFocusOut, true);
  ownEvent(window, "blur", onWindowDeactivate, true);
  ownEvent(window, "focus", onWindowActivate, true);
  ownEvent(window, "deactivate", onWindowDeactivate, true);
  ownEvent(window, "activate", onWindowActivate, true);
  ownEvent(document, "pointermove", onPointerMove, true);
  ownEvent(document.documentElement, "mouseleave", () => {
    lastPointer = null;
    if (audioHoverTab) setAudioHoverTab(null);
  });
  ownEvent(window, "keydown", onKeyDown, true);
  ownEvent(window, "resize", settle);
  ownEvent(closeButton, "pointerdown", blockClosePress, true);
  ownEvent(closeButton, "mousedown", blockClosePress, true);
  ownEvent(closeButton, "click", closeSelectedTab, true);
  ownEvent(reloadButton, "pointerdown", blockReloadPress, true);
  ownEvent(reloadButton, "mousedown", blockReloadPress, true);
  ownEvent(reloadButton, "click", reloadSelectedTab, true);

  const glyphObserver = ownObserver(new MutationObserver(() => {
    if (!visible) return;
    scheduler.scheduleFrame("glyph", updateGlyph);
  }));

  const urlbarView = document.querySelector(".urlbarView");
  if (urlbarView) {
    glyphObserver.observe(urlbarView, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["selected", "aria-selected", "src"]
    });
  }

  ownEvent(input, "input", onAddressInput, true);
  ownEvent(input, "select", updateGlyph, true);
  ownEvent(input, "focus", updateGlyph, true);

  function onAudioStateModified(event) {
    const tab = event.target;
    if (!tab?.matches?.(".tabbrowser-tab")) return;

    const changed = event.detail?.changed;
    const busyChanged = !Array.isArray(changed) || changed.includes("busy");
    if (busyChanged) {
      if (!isTabLoading(tab) && tabLoadStates.get(tab)?.phase === "loading") {
        finishTabLoad(tab);
      }
      if (tab === selectedTab()) {
        clearReloadStopSync();
        syncReloadButtonMode(tab);
        if (reloadHover) positionReloadButton();
      }
    }

    if (Array.isArray(changed) &&
        !changed.some(name => AUDIO_STATE_ATTRIBUTES.includes(name) ||
          name === "activemedia-blocked" ||
          (name === "busy" && tab.classList.contains("safari-v8-audio-tab")))) {
      return;
    }

    const layoutChanged = reconcileAudioControl(tab);
    if (layoutChanged && noScrollLayoutEnabled()) {
      updateNoScrollLayout();
    }
    if (audioHoverTab === tab &&
        tab.classList.contains("safari-v8-audio-hint-active")) {
      hideClose();
    } else if (closeHover) {
      positionCloseButton();
    }
    if (reloadHover) positionReloadButton();
  }

  function onAudioStructureChanged(event) {
    reconcileAudioControl(event.target);
    settle();
  }

  ownEvent(tabs, "TabAttrModified", updateGlyph);
  ownEvent(tabs, "TabAttrModified", onSafariTabAttrModified);
  ownEvent(tabs, "TabAttrModified", onAudioStateModified);
  gBrowser.addTabsProgressListener(loadProgressListener);
  own(() => gBrowser.removeTabsProgressListener(loadProgressListener));

  /*
   * ATBC publishes effective browser-chrome colours on Firefox's window/theme
   * owners. Refresh the copied source scheme in the same mutation checkpoint;
   * this changes paint only and never touches focus, selection, or URL state.
   */
  const themeColorObserver = ownObserver(new MutationObserver(() => {
    if (lifecycle.disposed) return;
    syncHighlightedColorState();
  }));
  const themeColorOwners = [
    document.documentElement,
    document.querySelector("#navigator-toolbox")
  ].filter(Boolean);
  for (const owner of themeColorOwners) {
    themeColorObserver.observe(owner, {
      attributes: true,
      attributeFilter: [
        "style", "class", "lwtheme", "lwthemetextcolor", "brighttext"
      ]
    });
  }

  const resizeObserver = ownObserver(new ResizeObserver(render));
  resizeObserver.observe(toolbar);

  const cleanup = () => {
    if (lifecycle.disposed) return;

    /*
     * Invalidate asynchronous work before releasing resources. A callback
     * queued by this instance can never act on a replacement instance.
     */
    lifecycle.disposed = true;
    scheduler.invalidate();
    shelfProbeAnimationToken += 1;
    newTabAdapter.dispose();

    clearIconLabelReveals();
    dragAdapter.stop();
    for (const [element, value] of noScrollFlexAttributes) {
      if (!element.hasAttribute("flex")) element.setAttribute("flex", value);
    }
    noScrollFlexAttributes.clear();
    cancelContentHandoff();
    document.documentElement.classList.remove(
      "safari-v8-no-scroll", "safari-v8-navigation-layout-follow"
    );
    tabs.style.removeProperty("--safari-v8-row-width");
    tabs.style.removeProperty("--safari-v8-edit-width");
    tabs.style.removeProperty("--safari-v8-row-offset");
    for (const tab of gBrowser.tabs) {
      tab.classList.remove("safari-v8-icon-only", "safari-v8-reload-visible");
      tab.querySelector(".tab-label")?.removeAttribute("data-safari-empty-tab");
      clearAudioPolicy(tab, { immediate: true });
      tab.style.removeProperty("--safari-v8-pill-start");
      tab.style.removeProperty("--safari-v8-pill-end");
      tab.style.removeProperty("--safari-v8-tab-width");
      tab.style.removeProperty("--safari-v8-tab-grow");
      tab.style.removeProperty("--safari-v8-content-center");
    }
    for (const tab of [...tabLoadStates.keys()]) clearTabLoad(tab);
    for (const tab of [...audioTimers.keys()]) clearAudioTimer(tab);
    for (const owner of [...audioBoundOwners]) bindAudioOwner(owner, false);
    setAudioHoverTab(null);
    clearAudioHintExit();
    hideCleanGlyph();
    retireAddressPresentation();
    clearControlOwner();
    clearAddressState();
    tabs.querySelectorAll(".safari-v8-compact-tab").forEach(tab => {
      tab.classList.remove("safari-v8-compact-tab");
    });
    document.documentElement.classList.remove("safari-v8-address-active");
    urlbar.classList.remove(
      "safari-v8-moving", "safari-v8-visible",
      "safari-v8-exact-close-hover", "safari-v8-newtab-enter",
      "safari-v8-focus-ring-settled", "safari-v8-address-audio"
    );
    [
      "--safari-v8-left",
      "--safari-v8-top",
      "--safari-v8-width",
      "--safari-v8-height"
    ].forEach(property => urlbar.style.removeProperty(property));
    urlbar.style.removeProperty("--safari-v8-source-scheme");
    urlbar.style.removeProperty("--safari-v8-pill-start");
    urlbar.style.removeProperty("--safari-v8-pill-end");
    glyph.style.removeProperty("list-style-image");
    glyph.classList.remove("safari-v8-search-glyph");
    glyphSlot.classList.remove("safari-v8-close-mask");

    while (lifecycle.disposers.length) {
      try {
        lifecycle.disposers.pop()();
      } catch {
        console.error("Safari Compact: resource cleanup failed");
      }
    }
    if (window.__safariCompactCleanup === cleanup) {
      delete window.__safariCompactCleanup;
    }
  };
  window.__safariCompactCleanup = cleanup;

  /*
   * The initial tab already exists when this script takes over its layout.
   * Apply the first no-scroll allocation with transitions suppressed, flush
   * that final geometry, then restore normal transitions for later TabOpen.
   */
  document.documentElement.classList.add(
    "safari-v8-no-scroll", "safari-v8-initial-layout"
  );
  reconcileAudioControls();
  for (const tab of gBrowser.tabs) {
    if (isTabLoading(tab) && !isBlankNewTab(tab)) startTabLoad(tab);
  }
  updateNoScrollLayout();
  updateAllSafariDisplayLabels();
  void tabs.getBoundingClientRect();
  document.documentElement.classList.remove("safari-v8-initial-layout");
  settle();
})();
