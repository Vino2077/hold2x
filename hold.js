(() => {
  'use strict';
  const options = { ...holdDefaults };
  let gesture = null;
  let suppress = null;
  let lastVideo = null;
  let cursor = null;
  let hovering = null;

  chrome.storage.local.get(holdDefaults).then(data => Object.assign(options, data));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(holdDefaults)) {
      if (changes[key]) options[key] = changes[key].newValue ?? holdDefaults[key];
    }
    if (gesture && !options[gesture.kind]) finish();
  });

  const interactive = [
    'input', 'textarea', 'select', 'option', 'button', 'a[href]', 'label', 'summary',
    '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]', '[role="slider"]',
    '[role="switch"]', '[role="checkbox"]', '[role="menuitem"]', '[role="tab"]',
    '[role="spinbutton"]', '[role="radio"]', '[role="listbox"]', '[role="tree"]',
    '[role="grid"]', '[contenteditable]:not([contenteditable="false"])'
  ].join(',');
  const isVideo = el => el instanceof HTMLVideoElement;
  const running = v => !v.paused && !v.ended && v.readyState >= 1;
  const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const parentOf = el => el.parentElement || el.getRootNode().host;
  const contains = (container, el) => {
    while (el) {
      if (container === el || container.contains(el)) return true;
      el = el.getRootNode().host;
    }
    return false;
  };
  function blocked(path, mouse) {
    return document.designMode === 'on' || path.some(el => el instanceof Element &&
      (el.isContentEditable || el.matches(interactive) || (!mouse && el.matches('[role="button"]'))));
  }

  // Mouse events already identify the player subtree. A full search through
  // web components is only needed for a keyboard shortcut with no visible video.
  function videos(path, keyboard = false) {
    const found = new Set(document.querySelectorAll('video'));
    if (lastVideo?.isConnected) found.add(lastVideo);
    else lastVideo = null;
    const roots = new Set();
    function inspect(el) {
      if (!(el instanceof HTMLElement) || isVideo(el)) return;
      const shadow = el.shadowRoot || (el.localName.includes('-') || el.localName === 'div' || el.localName === 'span'
        ? chrome.dom?.openOrClosedShadowRoot?.(el) : null);
      if (!shadow || roots.has(shadow)) return;
      roots.add(shadow);
      for (const v of shadow.querySelectorAll('video')) found.add(v);
    }
    for (const el of path) inspect(el);
    if (keyboard) {
      inspect(hovering);
      if (!found.size) roots.add(document);
    }
    for (const root of roots) {
      for (const el of root.querySelectorAll('*')) inspect(el);
    }
    return found;
  }

  function area(v, r) {
    if (!v.isConnected || r.width < 48 || r.height < 32) return 0;
    if (document.fullscreenElement && !contains(document.fullscreenElement, v)) return 0;
    if (v.checkVisibility && !v.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return 0;
    const w = Math.min(innerWidth, r.right) - Math.max(0, r.left);
    const h = Math.min(innerHeight, r.bottom) - Math.max(0, r.top);
    return Math.max(w, 0) * Math.max(h, 0);
  }

  // Accept transparent player surfaces and captions, but ignore unrelated popups.
  function sharesPlayer(v, target) {
    if (!target || target === v || contains(target, v)) return true;
    const r = v.getBoundingClientRect();
    for (let box = parentOf(v); box && box !== document.body && box !== document.documentElement; box = parentOf(box)) {
      if (!contains(box, target)) continue;
      const b = box.getBoundingClientRect();
      return box === document.fullscreenElement ||
        (b.width <= r.width * 1.65 && b.height <= r.height * 1.8);
    }
    return false;
  }
  function mouseVideo(path, x, y) {
    const direct = path.find(isVideo);
    if (direct) return direct;
    if (path[0] === document.body || path[0] === document.documentElement) return;
    let best, score = 0;
    for (const v of videos(path)) {
      if (!running(v)) continue;
      const r = v.getBoundingClientRect();
      if (!inside(r, x, y) || !sharesPlayer(v, path[0])) continue;
      const size = area(v, r);
      if (size > score) { best = v; score = size; }
    }
    return best;
  }
  function keyVideo(path) {
    const focused = path.find(isVideo);
    if (focused) return focused;
    const target = document.activeElement;
    const global = !target || target === document.body || target === document.documentElement;
    let best, score = 0;
    for (const v of videos(path, true)) {
      const r = v.getBoundingClientRect();
      const size = area(v, r);
      if (!size) continue;
      const nearby = !global && sharesPlayer(v, target);
      if (!global && !nearby) continue;
      const over = cursor && inside(r, cursor.x, cursor.y) && sharesPlayer(v, hovering);
      if (!running(v) && !(v === lastVideo || over || nearby || document.fullscreenElement)) continue;
      if (!nearby && !over && !document.fullscreenElement && size < Math.min(80000, innerWidth * innerHeight * 0.18)) continue;
      const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
      const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
      if (!sharesPlayer(v, document.elementFromPoint(x, y)) && !over) continue;
      const weight = size / (innerWidth * innerHeight) + (over ? 8 : 0) +
        (running(v) ? 4 : 0) + (v === lastVideo ? 1 : 0) + (v.muted ? 0 : 0.5);
      if (weight > score) { best = v; score = weight; }
    }
    return best;
  }

  function showIndicator(g) {
    const r = g.video.getBoundingClientRect();
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    const shadow = host.attachShadow({ mode: 'closed' });
    const badge = document.createElement('span');
    badge.textContent = '▶▶  ' + g.speed.toLocaleString('ru-RU') + '×';
    badge.style.cssText = 'background:rgba(13,25,26,.88);color:#e0ffd8;font:600 15px/20px system-ui,sans-serif;white-space:pre;display:block;padding:7px 15px;border-radius:22px;box-shadow:0 2px 9px #0003;';
    shadow.append(badge);
    const css = {
      all: 'initial', position: 'fixed', inset: 'auto', display: 'block',
      left: Math.max(54, Math.min(innerWidth - 54, r.left + r.width / 2)) + 'px',
      top: Math.max(6, Math.min(innerHeight - 42, r.top + Math.min(28, r.height * .08))) + 'px',
      transform: 'translateX(-50%)', 'pointer-events': 'none', 'z-index': '2147483647',
      width: 'max-content', height: 'max-content', margin: '0', padding: '0', border: '0', background: 'transparent'
    };
    for (const [k, value] of Object.entries(css)) host.style.setProperty(k, value, 'important');
    const fs = document.fullscreenElement;
    (fs && !isVideo(fs) ? fs : document.documentElement).append(host);
    g.indicator = host;
    if (fs && host.showPopover) {
      host.popover = 'manual';
      try { host.showPopover(); } catch { /* The video can leave fullscreen mid-gesture. */ }
    }
  }

  function finish() {
    const g = gesture;
    if (!g) return;
    gesture = null;
    clearTimeout(g.timer);
    clearInterval(g.watch);
    g.events.abort();
    g.indicator?.remove();
    if (g.active) {
      try { g.video.playbackRate = g.original; } catch { /* Source removed. */ }
    }
  }
  function begin(video, kind, event) {
    const g = gesture = {
      kind, video, original: video.playbackRate, speed: options.speed, active: false,
      pointer: event.pointerId, x: event.clientX, y: event.clientY, events: new AbortController()
    };
    lastVideo = video;
    for (const type of ['pause', 'ended', 'emptied', 'error', 'abort']) {
      video.addEventListener(type, finish, { signal: g.events.signal });
    }
    g.timer = setTimeout(() => {
      if (gesture !== g || !video.isConnected || !running(video)) return;
      try {
        video.playbackRate = g.speed;
        g.active = true;
      } catch { return; }
      if (options.indicator) showIndicator(g);
      // A detached element may never emit pause, e.g. in a short-video feed.
      g.watch = setInterval(() => {
        if (!video.isConnected || !running(video) || !chrome.runtime?.id) finish();
      }, 250);
    }, options.delay);
  }
  function stop(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function listen(type, fn) {
    window.addEventListener(type, fn, true);
  }
  listen('pointerdown', e => {
    if (!e.isTrusted || e.pointerType !== 'mouse' || e.button !== 0) return;
    suppress = null;
    if (gesture?.kind === 'mouse') finish();
    if (gesture || !options.mouse || !chrome.runtime?.id || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const path = e.composedPath();
    if (blocked(path, true)) return;
    const v = mouseVideo(path, e.clientX, e.clientY);
    if (!v || !running(v)) return;
    const r = v.getBoundingClientRect();
    if (v.controls && e.clientY > r.bottom - Math.min(58, r.height * .3)) return;
    if (path.some(el => el instanceof Element && el.matches('[role="button"]') &&
      el.getBoundingClientRect().width < r.width * .65)) return;
    begin(v, 'mouse', e);
  });
  listen('pointermove', e => {
    if (e.pointerType !== 'mouse' || !e.isTrusted) return;
    cursor = { x: e.clientX, y: e.clientY };
    hovering = e.target;
    const g = gesture;
    if (g?.kind !== 'mouse' || e.pointerId !== g.pointer) return;
    if (!(e.buttons & 1) || (!g.active && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 12)) finish();
  });
  listen('pointerup', e => {
    const g = gesture;
    if (!e.isTrusted || g?.kind !== 'mouse' || e.pointerId !== g.pointer) return;
    if (g.active) suppress = { until: performance.now() + 450, x: e.clientX, y: e.clientY };
    finish();
    // Some built-in hold gestures cache our accelerated rate and reapply it
    // in mouseup. Check once after their handlers, without locking the rate.
    if (g.active && g.original !== g.speed) {
      const source = g.video.currentSrc;
      requestAnimationFrame(() => {
        if (!gesture && g.video.isConnected && g.video.currentSrc === source &&
            g.video.playbackRate === g.speed) g.video.playbackRate = g.original;
      });
    }
  });
  listen('click', e => {
    if (!e.isTrusted || !suppress || e.button !== 0 || !e.detail) return;
    const s = suppress;
    suppress = null;
    if (performance.now() <= s.until && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) stop(e);
  });
  listen('pointercancel', e => {
    if (gesture?.kind === 'mouse' && gesture.pointer === e.pointerId) finish();
  });
  listen('pointerout', e => {
    if (!e.relatedTarget) {
      cursor = hovering = null;
      if (gesture?.kind === 'mouse') finish();
    }
  });
  listen('keydown', e => {
    if (!e.isTrusted || e.code !== 'Space' || !options.space || !chrome.runtime?.id) return;
    if (gesture?.kind === 'space') { stop(e); return; }
    if (gesture || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat || e.isComposing) return;
    const path = e.composedPath();
    if (blocked(path, false)) return;
    const v = keyVideo(path);
    if (!v || v.error || !v.readyState) return;
    stop(e);
    begin(v, 'space', e);
  });
  listen('keyup', e => {
    const g = gesture;
    if (!e.isTrusted || e.code !== 'Space' || g?.kind !== 'space') return;
    stop(e);
    finish();
    if (!g.active && g.video.isConnected) {
      if (g.video.paused) g.video.play().catch(() => {});
      else g.video.pause();
    }
  });
  listen('blur', e => { if (e.target === window) finish(); });
  listen('pagehide', finish);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
})();
