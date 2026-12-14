/**
 * Liquid Glass SVG Refraction Engine (pure SVG <feDisplacementMap> + 2D Canvas, NO WebGL).
 *
 * Ported from `.agents/skills/apple-liquid-glass/assets/refraction.js` for React + Tauri WebView2.
 * Automatically tracks dynamically mounted `[data-refract]` elements (modals, drawers, toasts,
 * active tabs, floating bars) via debounced ResizeObserver + filtered MutationObserver, caps
 * displacement map rasterization to 256px max dimension, allocates fresh filter IDs on rebuild
 * for reliable Chromium/WebView2 invalidation, and cleans up SVG <filter> nodes on unmount.
 */

type RefractMode = "backdrop" | "mirror";

interface MirrorState {
  box: HTMLDivElement;
  bend: HTMLDivElement;
  copy: HTMLElement;
  tint: HTMLDivElement;
  src: Element;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ElementRefractState {
  key: string;
  id: string;
  mode: RefractMode;
  mirror?: MirrorState;
}

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    brands?: Array<{ brand: string; version: string }>;
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";
const SVG_HOST_ID = "lg-refract-svg-defs";
const MAX_MAP_DIM = 256;
const RESIZE_DEBOUNCE_MS = 110;

let filterCounter = 0;
let defsEl: SVGDefsElement | null = null;
const observed = new WeakMap<Element, ElementRefractState>();
const activeElements = new Set<HTMLElement>();
const mirrors = new Set<HTMLElement>();
const dirtyResizeEls = new Set<HTMLElement>();
let syncing = false;

let resizeObserver: ResizeObserver | null = null;
let mutationObserver: MutationObserver | null = null;
let pendingRaf: number | null = null;
let resizeTimer: number | null = null;
let initializedCount = 0;
let mediaQuery: MediaQueryList | null = null;

function isChromium(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as NavigatorWithUAData;
  const brands = nav.userAgentData?.brands;
  if (brands && brands.some((b) => /Chromium|Edge|Chrome/i.test(b.brand))) {
    return true;
  }
  const ua = navigator.userAgent;
  return /Chrome\/\d+/.test(ua) && !/Firefox|FxiOS|EdgiOS|CriOS/.test(ua);
}

function reducedTransparency(): boolean {
  if (typeof window === "undefined") return true;
  return (
    window.matchMedia("(prefers-reduced-transparency: reduce)").matches ||
    document.documentElement.hasAttribute("data-rt")
  );
}

export function isRefractionSupported(): boolean {
  if (typeof window === "undefined") return false;
  if (!isChromium()) return false;
  if (!window.CSS || !CSS.supports("backdrop-filter", "url(#a)")) return false;
  return !reducedTransparency();
}

function sourceOf(el: Element): Element | null {
  const sel = el.getAttribute("data-refract-source");
  if (!sel) return null;
  try {
    return document.querySelector(sel);
  } catch {
    return null;
  }
}

function ensureDefs(): SVGDefsElement {
  if (defsEl && defsEl.isConnected) return defsEl;
  const existing = document.getElementById(SVG_HOST_ID);
  if (existing) existing.remove();

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.id = SVG_HOST_ID;
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText =
    "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  const defs = document.createElementNS(SVG_NS, "defs");
  svg.appendChild(defs);
  document.body.appendChild(svg);
  defsEl = defs;
  return defs;
}

/** Signed distance + outward unit normal for a rounded rectangle centered at (0, 0). */
function roundedRectField(
  x: number,
  y: number,
  hw: number,
  hh: number,
  r: number,
): { d: number; nx: number; ny: number } {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const qx = ax - (hw - r);
  const qy = ay - (hh - r);
  const sx = x < 0 ? -1 : 1;
  const sy = y < 0 ? -1 : 1;

  let dist: number;
  let nx: number;
  let ny: number;

  if (qx > 0 && qy > 0) {
    const len = Math.sqrt(qx * qx + qy * qy) || 1;
    dist = len - r;
    nx = (qx / len) * sx;
    ny = (qy / len) * sy;
  } else if (qx > qy) {
    dist = qx - r;
    nx = sx;
    ny = 0;
  } else {
    dist = qy - r;
    nx = 0;
    ny = sy;
  }

  return { d: dist, nx, ny };
}

/**
 * Builds a 2D canvas displacement normal map (R = x shift, G = y shift, 128 = neutral).
 * Capped at `MAX_MAP_DIM` on the longest side to keep large drawers fast on the main thread;
 * `<feImage preserveAspectRatio="none">` stretches the map smoothly over the element bounds.
 */
function buildMap(
  w: number,
  h: number,
  radius: number,
  bezel: number,
  magnify: number,
): string {
  const maxDim = Math.max(w, h);
  const mapScale = maxDim > MAX_MAP_DIM ? MAX_MAP_DIM / maxDim : 1;
  const mw = Math.max(8, Math.round(w * mapScale));
  const mh = Math.max(8, Math.round(h * mapScale));
  const mRadius = Math.min(radius * mapScale, mw / 2, mh / 2);
  const mBezel = Math.max(1, bezel * mapScale);

  const canvas = document.createElement("canvas");
  canvas.width = mw;
  canvas.height = mh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const img = ctx.createImageData(mw, mh);
  const data = img.data;
  const hw = mw / 2;
  const hh = mh / 2;

  for (let py = 0; py < mh; py++) {
    for (let px = 0; px < mw; px++) {
      const x = px + 0.5 - hw;
      const y = py + 0.5 - hh;
      const f = roundedRectField(x, y, hw, hh, mRadius);
      const inside = -f.d;
      let vx = 0;
      let vy = 0;

      if (inside < mBezel && inside > -1) {
        const t = 1 - Math.max(0, inside) / mBezel;
        let m = t * t * (3 - 2 * t); // smoothstep
        m = Math.pow(m, 1.6);
        vx = -f.nx * m;
        vy = -f.ny * m;
      }

      if (magnify > 0) {
        vx -= (x / hw) * magnify * 0.25;
        vy -= (y / hh) * magnify * 0.25;
      }

      const i = (py * mw + px) * 4;
      data[i] = Math.round(128 + Math.max(-1, Math.min(1, vx)) * 127);
      data[i + 1] = Math.round(128 + Math.max(-1, Math.min(1, vy)) * 127);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

function readNumber(el: Element, name: string, fallback: number): number {
  const raw = el.getAttribute(name);
  if (raw === null || raw === "") return fallback;
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : fallback;
}

function readUntransformedSize(el: HTMLElement): { w: number; h: number } {
  let w = Math.round(el.offsetWidth);
  let h = Math.round(el.offsetHeight);
  if (w === 0 || h === 0) {
    const rect = el.getBoundingClientRect();
    w = Math.round(rect.width);
    h = Math.round(rect.height);
  }
  return { w, h };
}

function syncMirror(el: HTMLElement, m: MirrorState): void {
  const a = el.getBoundingClientRect();
  const b = m.src.getBoundingClientRect();
  const x = b.left - a.left - el.clientLeft;
  const y = b.top - a.top - el.clientTop;

  if (x !== m.x || y !== m.y) {
    m.copy.style.transform = `translate(${x}px,${y}px)`;
    m.x = x;
    m.y = y;
  }

  if (b.width !== m.w || b.height !== m.h) {
    m.copy.style.left = "0";
    m.copy.style.top = "0";
    m.copy.style.width = `${b.width}px`;
    m.copy.style.height = `${b.height}px`;
    m.w = b.width;
    m.h = b.height;
  }
}

function startSync(): void {
  if (syncing) return;
  syncing = true;
  const frame = () => {
    if (mirrors.size === 0) {
      syncing = false;
      return;
    }
    mirrors.forEach((el) => {
      if (!el.isConnected) {
        removeRefraction(el);
        return;
      }
      const st = observed.get(el);
      if (st?.mirror) syncMirror(el, st.mirror);
    });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function buildMirror(el: HTMLElement): MirrorState | undefined {
  const src = sourceOf(el);
  if (!src) return undefined;

  const box = document.createElement("div");
  box.className = "lg-refract-mirror";
  box.setAttribute("aria-hidden", "true");

  const bend = document.createElement("div");
  bend.className = "lg-refract-bend";
  box.appendChild(bend);

  const copy = src.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
  copy.querySelectorAll("[data-refract]").forEach((n) => n.remove());
  copy
    .querySelectorAll("a, button, input, select, textarea, [tabindex]")
    .forEach((n) => n.setAttribute("tabindex", "-1"));
  copy.setAttribute("inert", "");

  const cs = getComputedStyle(src);
  copy.style.position = "absolute";
  copy.style.margin = "0";
  copy.style.boxSizing = "border-box";
  copy.style.color = cs.color;
  copy.style.font = cs.font;
  bend.appendChild(copy);

  const tint = document.createElement("div");
  tint.className = "lg-refract-tint";
  tint.setAttribute("aria-hidden", "true");

  el.insertBefore(tint, el.firstChild);
  el.insertBefore(box, el.firstChild);

  el.style.setProperty("background-color", "transparent");
  el.style.setProperty("background-image", "none");
  el.style.setProperty("backdrop-filter", "none");
  el.style.setProperty("-webkit-backdrop-filter", "none");

  const mirrorState: MirrorState = {
    box,
    bend,
    copy,
    tint,
    src,
    x: Number.NaN,
    y: Number.NaN,
    w: Number.NaN,
    h: Number.NaN,
  };
  syncMirror(el, mirrorState);
  return mirrorState;
}

function removeRefraction(el: HTMLElement): void {
  const state = observed.get(el);
  if (!state) return;

  const filterEl = document.getElementById(state.id);
  if (filterEl) filterEl.remove();

  if (state.mirror) {
    state.mirror.box.remove();
    state.mirror.tint.remove();
    el.style.removeProperty("background-color");
    el.style.removeProperty("background-image");
    mirrors.delete(el);
  }

  el.style.removeProperty("backdrop-filter");
  el.style.removeProperty("-webkit-backdrop-filter");
  el.classList.remove("is-refracting");
  observed.delete(el);
  activeElements.delete(el);
  dirtyResizeEls.delete(el);
}

function modeFor(el: Element): RefractMode | null {
  if (reducedTransparency()) return null;
  if (isRefractionSupported()) return "backdrop";
  if (sourceOf(el)) return "mirror";
  return null;
}

function applyRefraction(el: HTMLElement, mode: RefractMode): void {
  const { w, h } = readUntransformedSize(el);
  if (w < 8 || h < 8) return;

  const cs = getComputedStyle(el);
  let radius = parseFloat(cs.borderTopLeftRadius) || 0;
  radius = Math.min(radius, w / 2, h / 2);

  const strength = Math.max(
    0,
    Math.min(2, readNumber(el, "data-refract", 1) || 1),
  );
  let bezel = readNumber(
    el,
    "data-refract-bezel",
    Math.max(8, Math.min(20, radius * 0.5 || 12)),
  );
  bezel = Math.min(bezel, Math.min(w, h) * 0.32);

  const isClear =
    el.classList.contains("glass-clear") ||
    el.classList.contains("lg-glass-clear");
  const blur = readNumber(el, "data-refract-blur", isClear ? 0.5 : 8);
  // Default to 0 dispersion on PadForge's monochrome dark surfaces (opt-in via data-refract-dispersion)
  const dispersion = Math.max(
    0,
    Math.min(0.2, readNumber(el, "data-refract-dispersion", 0)),
  );
  const magnify = Math.max(0, readNumber(el, "data-refract-magnify", 0));
  const scale = Math.round(bezel * 1.2 * strength);

  const key = [
    mode,
    w,
    h,
    radius.toFixed(1),
    bezel.toFixed(1),
    scale,
    blur,
    magnify,
    dispersion,
  ].join("|");

  let state = observed.get(el);
  if (state && state.key === key) return;
  if (state && state.mode !== mode) {
    removeRefraction(el);
    state = undefined;
  }

  // Always allocate a fresh unique filter ID so Chromium/WebView2 invalidates the backdrop-filter cache
  const prevFilterId = state?.id ?? null;
  const id = `lg-refract-${++filterCounter}`;

  const filter = document.createElementNS(SVG_NS, "filter");
  filter.setAttribute("id", id);
  filter.setAttribute("x", "0");
  filter.setAttribute("y", "0");
  filter.setAttribute("width", String(w));
  filter.setAttribute("height", String(h));
  filter.setAttribute("filterUnits", "userSpaceOnUse");
  filter.setAttribute("color-interpolation-filters", "sRGB");

  const addNode = (tag: string, attrs: Record<string, string | number>) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    filter.appendChild(node);
    return node;
  };

  addNode("feImage", {
    href: buildMap(w, h, radius, bezel, magnify),
    x: 0,
    y: 0,
    width: w,
    height: h,
    preserveAspectRatio: "none",
    result: "raw",
  });

  addNode("feGaussianBlur", {
    in: "raw",
    stdDeviation: Math.max(1.5, bezel * 0.25).toFixed(1),
    edgeMode: "duplicate",
    result: "map",
  });

  if (dispersion > 0) {
    // Use feBlend mode="lighten" so R, G, and B channels combine cleanly without
    // alpha tripling or premultiplied channel loss.
    const channels = [
      {
        c: "r",
        s: scale,
        m: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
      },
      {
        c: "g",
        s: scale * (1 - dispersion),
        m: "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
      },
      {
        c: "b",
        s: scale * (1 - 2 * dispersion),
        m: "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
      },
    ];
    for (const ch of channels) {
      addNode("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "map",
        scale: ch.s.toFixed(2),
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `d${ch.c}`,
      });
      addNode("feColorMatrix", {
        in: `d${ch.c}`,
        type: "matrix",
        values: ch.m,
        result: ch.c,
      });
    }
    addNode("feBlend", {
      in: "r",
      in2: "g",
      mode: "lighten",
      result: "rg",
    });
    addNode("feBlend", {
      in: "rg",
      in2: "b",
      mode: "lighten",
    });
  } else {
    addNode("feDisplacementMap", {
      in: "SourceGraphic",
      in2: "map",
      scale,
      xChannelSelector: "R",
      yChannelSelector: "G",
    });
  }

  ensureDefs().appendChild(filter);

  const filterValue = `url(#${id}) blur(${blur}px) saturate(170%)`;
  const next: ElementRefractState = { key, id, mode };

  if (mode === "backdrop") {
    el.style.setProperty("backdrop-filter", filterValue);
    el.style.setProperty("-webkit-backdrop-filter", filterValue);
  } else {
    const mirror = state?.mirror ?? buildMirror(el);
    if (!mirror) {
      filter.remove();
      return;
    }
    next.mirror = mirror;
    mirror.bend.style.filter = filterValue;
  }

  if (prevFilterId) {
    const oldFilter = document.getElementById(prevFilterId);
    if (oldFilter) oldFilter.remove();
  }

  el.classList.add("is-refracting");
  observed.set(el, next);
  activeElements.add(el);

  if (mode === "mirror") {
    mirrors.add(el);
    startSync();
  }
}

export function refreshLiquidGlassRefraction(): void {
  if (typeof document === "undefined") return;

  // Prune detached or un-marked elements so SVG <filter> nodes never leak
  activeElements.forEach((el) => {
    if (!el.isConnected || !el.hasAttribute("data-refract")) {
      removeRefraction(el);
      resizeObserver?.unobserve(el);
    }
  });

  const nodes = document.querySelectorAll<HTMLElement>("[data-refract]");
  let anyActive = false;

  nodes.forEach((el) => {
    const mode = modeFor(el);
    if (mode) {
      applyRefraction(el, mode);
      anyActive = true;
      resizeObserver?.observe(el);
    } else {
      removeRefraction(el);
      resizeObserver?.unobserve(el);
    }
  });

  document.documentElement.classList.toggle("refraction-on", anyActive);
}

function scheduleRefresh(): void {
  if (pendingRaf !== null) return;
  pendingRaf = requestAnimationFrame(() => {
    pendingRaf = null;
    refreshLiquidGlassRefraction();
  });
}

function scheduleResizeFlush(): void {
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer);
  }
  resizeTimer = window.setTimeout(() => {
    resizeTimer = null;
    dirtyResizeEls.forEach((el) => {
      if (!el.isConnected || !el.hasAttribute("data-refract")) {
        removeRefraction(el);
        resizeObserver?.unobserve(el);
        return;
      }
      const mode = modeFor(el);
      if (mode) applyRefraction(el, mode);
    });
    dirtyResizeEls.clear();
  }, RESIZE_DEBOUNCE_MS);
}

function nodeHasRefract(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.hasAttribute("data-refract")) return true;
  return node.querySelector("[data-refract]") !== null;
}

function isInternalMutation(m: MutationRecord): boolean {
  const target = m.target;
  if (target instanceof Element) {
    if (
      target.id === SVG_HOST_ID ||
      target.closest(`#${SVG_HOST_ID}`) ||
      target.classList.contains("lg-refract-mirror") ||
      target.classList.contains("lg-refract-tint")
    ) {
      return true;
    }
  }
  return false;
}

function mutationAffectsRefract(m: MutationRecord): boolean {
  if (isInternalMutation(m)) return false;
  if (m.type === "attributes") return true;
  if (m.type === "childList") {
    for (let i = 0; i < m.addedNodes.length; i++) {
      if (nodeHasRefract(m.addedNodes[i])) return true;
    }
    for (let i = 0; i < m.removedNodes.length; i++) {
      if (nodeHasRefract(m.removedNodes[i])) return true;
    }
  }
  return false;
}

export function initLiquidGlassRefraction(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  initializedCount += 1;

  if (initializedCount === 1) {
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver((entries) => {
        let queued = false;
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          if (!observed.has(target)) {
            const mode = modeFor(target);
            if (mode) applyRefraction(target, mode);
          } else {
            dirtyResizeEls.add(target);
            queued = true;
          }
        }
        if (queued) scheduleResizeFlush();
      });
    }

    if (typeof MutationObserver === "function") {
      mutationObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (mutationAffectsRefract(m)) {
            scheduleRefresh();
            break;
          }
        }
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-refract",
          "data-refract-bezel",
          "data-refract-blur",
          "data-refract-dispersion",
          "data-refract-magnify",
          "data-refract-source",
        ],
      });
    }

    mediaQuery = window.matchMedia("(prefers-reduced-transparency: reduce)");
    mediaQuery.addEventListener?.("change", scheduleRefresh);

    if (document.fonts?.ready) {
      void document.fonts.ready.then(scheduleRefresh);
    }

    scheduleRefresh();
  } else {
    scheduleRefresh();
  }

  return () => {
    initializedCount = Math.max(0, initializedCount - 1);
    if (initializedCount > 0) return;

    if (pendingRaf !== null) {
      cancelAnimationFrame(pendingRaf);
      pendingRaf = null;
    }

    if (resizeTimer !== null) {
      window.clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    dirtyResizeEls.clear();

    mutationObserver?.disconnect();
    mutationObserver = null;

    resizeObserver?.disconnect();
    resizeObserver = null;

    mediaQuery?.removeEventListener?.("change", scheduleRefresh);
    mediaQuery = null;

    activeElements.forEach((el) => removeRefraction(el));
    const host = document.getElementById(SVG_HOST_ID);
    if (host) host.remove();
    defsEl = null;
  };
}
