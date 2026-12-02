import type { ViewStyle } from "react-native";
import { formulaImageUri } from "../shared/contracts";
import { formulaTitlePattern, formulaTitlePrefix } from "../shared/markdown-math";
import { inlineMathReferenceFontSize, type InlineMath } from "../shared/reading-blocks";
import { editableFindShortcut, matchesModifier, matchesShortcut, shortcutModifier,
  type KeyboardShortcut, type ReaderShortcuts } from "../shared/reader-shortcuts";
import type { Theme } from "./controls";
import type { Contact, Point } from "./viewport-geometry";

export const webReadingWidth = { maxWidth: "var(--content-max-width, 820px)" } as unknown as ViewStyle;

export const webTableStyles = {
  table: { display: "table", width: "max-content", borderSpacing: 0 },
  row: { display: "table-row" },
  cell: { display: "table-cell", verticalAlign: "middle", overflowWrap: "anywhere" },
} as unknown as Record<"table" | "row" | "cell", ViewStyle>;

type DesktopBridge = { invoke(command: "desktop_daemon_status"): Promise<unknown> };

export function getDesktopBridge() {
  if (typeof window !== "undefined") return (window as Window & { paseoDesktop?: DesktopBridge }).paseoDesktop;
}

export function downloadLocalFile(url: string, name: string) {
  if (!url.startsWith("blob:")) throw new Error("Unsupported file URL.");
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function setWebTitle(node: unknown, title: string) {
  if (!(node instanceof HTMLElement)) return;
  node.title = title;
  return () => node.removeAttribute("title");
}

export function bindMarkdownAnchors(node: unknown, onAnchor: (href: string) => boolean) {
  if (!(node instanceof HTMLElement)) return;
  const intercept = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const href = event.target.closest("a")?.getAttribute("href");
    if (!href?.startsWith("#") || !onAnchor(href)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  node.addEventListener("click", intercept, true);
  return () => node.removeEventListener("click", intercept, true);
}

const editable = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]";
const interactive = `${editable}, button, [role=button], [role=slider], a[href], [role=menu]`;

export function bindReaderFind(node: unknown, testID: string, shortcuts: () => ReaderShortcuts, actions: {
  open: () => void; close: () => void; move: (step: number) => void; isOpen: () => boolean;
  focusReader?: () => void;
}) {
  if (!(node instanceof HTMLElement)) return;
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const focus = document.activeElement;
    const inReader = node.contains(focus);
    const inFind = !!focus?.closest(`[data-testid="${testID}"]`) && inReader;
    const editing = !!focus?.closest(editable);
    const keys = shortcuts();
    const dialog = focus?.closest('[role="dialog"][aria-modal="true"]');
    if (focus?.closest('[role="menu"]') || dialog && !dialog.contains(node)) return;
    if (inFind && focus instanceof HTMLInputElement && editableFindShortcut(event) &&
      (matchesShortcut(event, keys, "nextMatch") || matchesShortcut(event, keys, "previousMatch"))) {
      actions.move(matchesShortcut(event, keys, "previousMatch") ? -1 : 1);
    } else if (inReader && actions.isOpen() && (!editing || inFind && editableFindShortcut(event)) &&
      matchesShortcut(event, keys, "closeFind")) {
      actions.close();
      if (actions.focusReader) actions.focusReader();
      else node.focus({ preventScroll: true });
    } else if ((inReader || node.matches(":hover")) && (!editing || inFind && editableFindShortcut(event)) &&
      (!(event.key === " " || event.key === "Enter") || !focus?.closest(interactive)) &&
      matchesShortcut(event, keys, "find")) actions.open();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("keydown", keydown, true);
  return () => window.removeEventListener("keydown", keydown, true);
}

export function focusReaderFind(node: unknown, testID: string) {
  if (node instanceof HTMLElement) {
    const input = node.querySelector<HTMLInputElement>(`[data-testid="${testID}"] input`);
    input?.focus();
    input?.select();
  }
}

export function readerSelection(node: unknown) {
  if (!(node instanceof HTMLElement)) return "";
  const selection = window.getSelection();
  return selection && node.contains(selection.anchorNode) && node.contains(selection.focusNode)
    ? selection.toString() : "";
}

export function bindReaderCopy(node: unknown, copied: () => void) {
  if (!(node instanceof HTMLElement)) return;
  const onCopy = (event: ClipboardEvent) => {
    if (event.defaultPrevented || (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
    if (readerSelection(node)) copied();
  };
  node.addEventListener("copy", onCopy);
  return () => node.removeEventListener("copy", onCopy);
}

export function focusWebReader(node: unknown) {
  if (node instanceof HTMLElement) node.focus({ preventScroll: true });
}

type WebZoomActions = { zoom: (factor: number, anchor?: Point) => void; fit: () => void };

function viewportPoint(node: HTMLElement, event: { clientX: number; clientY: number }): Point {
  const { left, top } = node.getBoundingClientRect();
  return { x: event.clientX - left, y: event.clientY - top };
}

function zoomFromWheel(node: HTMLElement, event: WheelEvent, zoom: WebZoomActions["zoom"], shortcuts: ReaderShortcuts) {
  if (!matchesModifier(event, shortcuts, "wheelZoom")) return false;
  event.preventDefault();
  event.stopPropagation();
  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
  const delta = Math.max(-160, Math.min(160, event.deltaY * units));
  if (delta) zoom(Math.exp(-delta / 500), viewportPoint(node, event));
  return true;
}

function bindReaderZoomKeys(node: HTMLElement, actions: WebZoomActions, shortcuts: () => ReaderShortcuts, signal: AbortSignal) {
  node.ownerDocument.defaultView?.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    const target = event.target;
    if (target instanceof Element) {
      const dialog = target.closest('[role=dialog][aria-modal=true]');
      if (target.closest(`${editable}, [role=slider], [role=menu]`) || dialog && !dialog.contains(node)) return;
    }
    if (target !== node && !(modified && (node.contains(node.ownerDocument.activeElement) || node.matches(":hover")))) return;
    const keys = shortcuts();
    if (matchesShortcut(event, keys, "zoomIn")) actions.zoom(1.25);
    else if (matchesShortcut(event, keys, "zoomOut")) actions.zoom(1 / 1.25);
    else if (matchesShortcut(event, keys, "resetZoom")) actions.fit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });
}

const scrollKeys = { panLeft: { x: -48, y: 0 }, panRight: { x: 48, y: 0 },
  panUp: { x: 0, y: -48 }, panDown: { x: 0, y: 48 } };

function bindReaderScrollKeys(node: HTMLElement, scroll: (delta: Point) => void, shortcuts: () => ReaderShortcuts, signal: AbortSignal) {
  node.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.target !== node) return;
    const keys = shortcuts();
    const deltas = { ...scrollKeys, scrollPageUp: { x: 0, y: -node.clientHeight * 0.9 },
      scrollPageDown: { x: 0, y: node.clientHeight * 0.9 } };
    const action = (Object.keys(deltas) as (keyof typeof deltas)[]).find((key) => matchesShortcut(event, keys, key));
    if (!action) return;
    scroll(deltas[action]);
    event.preventDefault();
    event.stopPropagation();
  }, { signal });
}

function bindForcePan(node: HTMLElement, shortcuts: () => ReaderShortcuts, signal: AbortSignal,
  cursor: (forced: boolean, pointer?: PointerEvent) => void) {
  let spaceHeld = false;
  let pointer: PointerEvent | undefined;
  const active = (event: PointerEvent | KeyboardEvent) => matchesModifier(event, shortcuts(), "forcePan", spaceHeld);
  const key = (event: KeyboardEvent) => {
    if (event.key === " ") {
      if (event.type === "keyup") spaceHeld = false;
      else if (!event.defaultPrevented && !event.isComposing && shortcutModifier(shortcuts(), "forcePan") === "Space" &&
        !(event.target instanceof Element && event.target.closest(interactive)) &&
        (event.target === node || !!pointer && node.matches(":hover")) &&
        matchesModifier(event, shortcuts(), "forcePan", true)) {
        spaceHeld = true;
        event.preventDefault();
        event.stopPropagation();
      }
    }
    if (pointer) cursor(active(event), pointer);
  };
  const options = { capture: true, signal };
  node.ownerDocument.defaultView?.addEventListener("keydown", key, options);
  node.ownerDocument.defaultView?.addEventListener("keyup", key, options);
  node.ownerDocument.defaultView?.addEventListener("blur", () => {
    spaceHeld = false;
    pointer = undefined;
    cursor(false);
  }, { signal });
  node.addEventListener("pointerleave", () => {
    pointer = undefined;
    cursor(false);
  }, { signal });
  return (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return false;
    pointer = event;
    return active(event);
  };
}

export function bindWorksheetGrid(node: unknown, actions: {
  open: (point: Point) => boolean;
  dragMode: () => boolean;
  zoom: (factor: number | undefined, anchor: Point, scroll: Point) => void;
  shortcuts: () => ReaderShortcuts;
}) {
  if (!(node instanceof HTMLElement)) return;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const horizontal = node.querySelector<HTMLElement>('[data-testid="omni-worksheet-horizontal"]');
  const vertical = node.querySelector<HTMLElement>('[data-testid="omni-worksheet-vertical"]');
  if (!horizontal || !vertical) return;
  const changeZoom = (factor: number | undefined, anchor = { x: node.clientWidth / 2, y: node.clientHeight / 2 }) =>
    actions.zoom(factor, anchor, { x: horizontal.scrollLeft, y: vertical.scrollTop });
  let drag: { id: number; origin: Point; scroll: Point } | undefined;
  const updateCursor = (forced: boolean) => {
    node.style.cursor = drag ? "grabbing" : forced || actions.dragMode() ? "grab" : "";
  };
  const forcePan = bindForcePan(node, actions.shortcuts, listeners.signal, updateCursor);
  const endDrag = (event?: PointerEvent) => {
    if (!drag || event && event.pointerId !== drag.id) return;
    const { id } = drag;
    drag = undefined;
    updateCursor(event ? forcePan(event) : false);
    if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
  };
  const contextMenu = (event: MouseEvent) => {
    if (drag && event.button !== 2) {
      event.preventDefault();
      return;
    }
    if (!actions.open(viewportPoint(node, event))) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const wheel = (event: WheelEvent) => {
    if (zoomFromWheel(node, event, changeZoom, actions.shortcuts()) || event.ctrlKey || event.metaKey || !(event.target instanceof Element) ||
      !event.target.closest('[data-testid^="omni-worksheet-frozen-"]')) return;
    const before = { x: horizontal.scrollLeft, y: vertical.scrollTop };
    const shift = event.shiftKey && !event.deltaX;
    const stepX = event.deltaMode === 2 ? horizontal.clientWidth : event.deltaMode === 1 ? 16 : 1;
    const stepY = event.deltaMode === 2 ? vertical.clientHeight : event.deltaMode === 1 ? 16 : 1;
    horizontal.scrollLeft += (shift ? event.deltaY : event.deltaX) * stepX;
    if (!shift) vertical.scrollTop += event.deltaY * stepY;
    if (horizontal.scrollLeft !== before.x || vertical.scrollTop !== before.y) event.preventDefault();
  };
  node.addEventListener("contextmenu", contextMenu, { ...options, capture: true });
  node.addEventListener("wheel", wheel, { ...options, passive: false });
  node.addEventListener("pointerdown", (event) => {
    if (drag || event.pointerType !== "mouse" || !(event.target instanceof Element) || event.target.closest(interactive)) return;
    const text = event.target.closest("[data-worksheet-cell-text]");
    const forced = forcePan(event);
    if (event.button !== 1 && (event.button !== 0 || event.ctrlKey && !forced)) return;
    node.focus({ preventScroll: true });
    if (event.button === 0 && text && !actions.dragMode() && !forced) return;
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, origin: { x: event.clientX, y: event.clientY },
      scroll: { x: horizontal.scrollLeft, y: vertical.scrollTop } };
    updateCursor(forced);
  }, options);
  node.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") updateCursor(forcePan(event));
    if (!drag || drag.id !== event.pointerId) return;
    horizontal.scrollLeft = drag.scroll.x + drag.origin.x - event.clientX;
    vertical.scrollTop = drag.scroll.y + drag.origin.y - event.clientY;
  }, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    node.addEventListener(name, endDrag, options);
  }
  bindReaderZoomKeys(node, { zoom: changeZoom, fit: () => changeZoom(undefined) }, actions.shortcuts, listeners.signal);
  bindReaderScrollKeys(node, (delta) => {
    horizontal.scrollLeft += delta.x;
    vertical.scrollTop += delta.y;
  }, actions.shortcuts, listeners.signal);
  updateCursor(false);
  return () => {
    endDrag();
    listeners.abort();
    node.style.cursor = "";
  };
}

export function bindWorksheetMenuDismiss(node: unknown, close: () => void, shortcuts: () => ReaderShortcuts) {
  if (!(node instanceof HTMLElement)) return;
  node.focus({ preventScroll: true });
  const outside = (event: Event) => {
    if (event.target instanceof Node && !node.contains(event.target)) close();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.isComposing || !matchesShortcut(event, shortcuts(), "closeCellMenu")) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("wheel", outside, { capture: true, passive: true });
  node.addEventListener("keydown", escape);
  return () => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("wheel", outside, true);
    node.removeEventListener("keydown", escape);
  };
}

export function observeCodeFont(node: unknown, update: (size: number, family: string, digitWidth: number) => void) {
  if (!(node instanceof HTMLElement)) return;
  const canvas = node.ownerDocument.createElement("canvas").getContext("2d");
  let observedCode: Element | null = null;
  const measure = () => {
    const code = node.querySelector('[data-paseo-md-copy="code"]')
      ?? node.querySelector("pre code, pre, code, [data-pmono] [dir]");
    if (!code) return;
    if (code !== observedCode) {
      if (observedCode) observer.unobserve(observedCode);
      observedCode = code;
      observer.observe(code);
    }
    const style = getComputedStyle(code);
    const fontSize = style.fontSize;
    const family = style.getPropertyValue("--fontFamily-mono").trim() || style.fontFamily;
    const size = Number.parseFloat(fontSize);
    if (!(size > 0)) return;
    if (canvas) canvas.font = `${fontSize} ${family}`;
    update(size, family, canvas?.measureText("0").width ?? size * 0.62);
  };
  const observer = new ResizeObserver(measure);
  const appearance = new MutationObserver(measure);
  observer.observe(node);
  appearance.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
  node.ownerDocument.fonts?.addEventListener("loadingdone", measure);
  measure();
  return () => {
    observer.disconnect();
    appearance.disconnect();
    node.ownerDocument.fonts?.removeEventListener("loadingdone", measure);
  };
}

export function revealMarkdownMatch(node: unknown) {
  if (!(node instanceof HTMLElement)) return;
  const match = node.querySelector('[data-active-match="true"]');
  if (!match) return;
  for (let scroller = match.parentElement; scroller && node.contains(scroller); scroller = scroller.parentElement) {
    if (scroller.scrollWidth <= scroller.clientWidth || !["auto", "scroll"].includes(getComputedStyle(scroller).overflowX)) continue;
    const viewport = scroller.getBoundingClientRect();
    const marker = match.getBoundingClientRect();
    const gutter = match.closest('[data-source-row="true"]')?.querySelector('[data-source-gutter="true"]')?.getBoundingClientRect();
    const left = Math.max(viewport.left, gutter?.right ?? viewport.left);
    if (marker.left < left || marker.right > viewport.right) scroller.scrollLeft += marker.left - left - 12;
    return;
  }
}

export function bindWebSliderKeys(node: unknown, change: (value: number) => void) {
  if (!(node instanceof HTMLElement)) return;
  const keydown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const value = Number(node.getAttribute("aria-valuenow"));
    switch (event.key) {
      case "ArrowDown": case "ArrowLeft": change(value - 5); break;
      case "ArrowUp": case "ArrowRight": change(value + 5); break;
      case "Home": change(Number(node.getAttribute("aria-valuemin"))); break;
      case "End": change(Number(node.getAttribute("aria-valuemax"))); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  node.addEventListener("keydown", keydown);
  return () => node.removeEventListener("keydown", keydown);
}

export function bindWebFormulas(node: unknown, actions: {
  preview: (formula: InlineMath) => void;
  colors: () => Pick<Theme["colors"], "foreground" | "surface2" | "border">;
  isPreviewOpen: () => boolean;
}) {
  if (!(node instanceof HTMLElement)) return;
  const scope = node;
  const formulas = new WeakMap<HTMLImageElement, {
    title: string; tex: string; width: number; height: number; depth: number; appliedStyle?: string;
  }>();
  const update = (image: HTMLImageElement) => {
    let formula = formulas.get(image);
    const title = image.title || image.dataset.omniFormula;
    if (!title?.startsWith(formulaTitlePrefix) || !formulaImageUri.test(image.getAttribute("src") ?? "")) {
      formulas.delete(image);
      delete image.dataset.omniFormula;
      return;
    }
    if (!formula || formula.title !== title) {
      const metadata = formulaTitlePattern.exec(title);
      if (!metadata) return;
      const [, width, height, depth, encodedTex] = metadata;
      let tex: string;
      try {
        tex = decodeURIComponent(encodedTex);
      } catch {
        return;
      }
      formula = { title, tex, width: Number(width), height: Number(height), depth: Number(depth) };
      formulas.set(image, formula);
    }
    if (image.title) {
      image.dataset.omniFormula = title;
      image.removeAttribute("title");
    }
    if (!image.closest("a")) {
      image.setAttribute("role", "button");
      image.tabIndex = 0;
    }
    if (formula.appliedStyle === image.style.cssText) return;
    image.style.cursor = "pointer";
    image.style.width = `${formula.width / inlineMathReferenceFontSize}em`;
    image.style.height = "auto";
    image.style.maxHeight = "none";
    image.style.aspectRatio = `${formula.width} / ${formula.height}`;
    image.style.verticalAlign = `${-formula.depth / inlineMathReferenceFontSize}em`;
    formula.appliedStyle = image.style.cssText;
  };
  const updateTree = (element: Node) => {
    if (element instanceof HTMLImageElement) update(element);
    else if (element instanceof HTMLElement) {
      element.querySelectorAll<HTMLImageElement>("img[title], img[data-omni-formula]").forEach(update);
    }
  };
  const activate = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || target.closest("a")) return;
    const formula = formulas.get(target);
    const uri = target.getAttribute("src");
    if (!formula || !uri || !formulaImageUri.test(uri)) return;
    event.preventDefault();
    event.stopPropagation();
    hovered = null;
    focused = null;
    hideTooltip();
    actions.preview({ tex: formula.tex, image: { width: formula.width, height: formula.height, uris: [uri] } });
  };
  const keydown = (event: KeyboardEvent) => {
    if (!event.repeat && (event.key === "Enter" || event.key === " ")) activate(event);
  };
  const targetFormula = (target: EventTarget | null) => {
    if (!(target instanceof Element) || !scope.contains(target)) return null;
    if (target instanceof HTMLImageElement && formulas.has(target)) return target;
    return target.closest<HTMLElement>('[data-testid="omni-display-formula"]');
  };
  let hovered: HTMLElement | null = null;
  let focused: HTMLElement | null = null;
  let tooltip: HTMLDivElement | null = null;

  function hideTooltip() {
    if (!tooltip) return;
    tooltip.remove();
    tooltip = null;
    window.removeEventListener("scroll", placeTooltip, true);
    window.removeEventListener("resize", placeTooltip);
  }

  function placeTooltip() {
    const anchor = hovered ?? focused;
    if (!scope.contains(anchor)) return hideTooltip();
    if (!anchor || !tooltip) return;
    const bounds = anchor.getBoundingClientRect();
    if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) return hideTooltip();
    const margin = 8;
    tooltip.style.maxWidth = `${Math.min(scope.getBoundingClientRect().width, window.innerWidth - margin * 2)}px`;
    const { width, height } = tooltip.getBoundingClientRect();
    const left = (bounds.left + bounds.right - width) / 2;
    const top = bounds.bottom + height > window.innerHeight - margin ? bounds.top - height : bounds.bottom;
    tooltip.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
    tooltip.style.top = `${Math.max(margin, top)}px`;
  }

  function showTooltip() {
    if (actions.isPreviewOpen()) return hideTooltip();
    const anchor = hovered ?? focused;
    const tex = anchor instanceof HTMLImageElement ? formulas.get(anchor)?.tex : anchor?.getAttribute("aria-label");
    if (!tex) return hideTooltip();
    const { foreground, surface2, border } = actions.colors();
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.dataset.testid = "omni-formula-tooltip";
      tooltip.setAttribute("aria-hidden", "true");
      Object.assign(tooltip.style, {
        position: "fixed", zIndex: "1000", pointerEvents: "none", boxSizing: "border-box", width: "max-content",
        padding: "8px", borderRadius: "6px", fontFamily: "monospace", fontSize: "13px",
        lineHeight: "normal", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
      });
      document.body.append(tooltip);
      window.addEventListener("scroll", placeTooltip, true);
      window.addEventListener("resize", placeTooltip);
    }
    tooltip.style.color = foreground;
    tooltip.style.backgroundColor = surface2;
    tooltip.style.border = `1px solid ${border}`;
    tooltip.textContent = tex;
    placeTooltip();
  }
  const over = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const target = targetFormula(event.target);
    if (target === targetFormula(event.relatedTarget)) return;
    hovered = target;
    showTooltip();
  };
  const out = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const target = targetFormula(event.relatedTarget);
    if (target === targetFormula(event.target)) return;
    hovered = target;
    showTooltip();
  };
  const keyboardFormula = (target: EventTarget | null) =>
    target instanceof Element && target.matches(":focus-visible") ? targetFormula(target) : null;
  const focusIn = (event: FocusEvent) => {
    focused = keyboardFormula(event.target);
    showTooltip();
  };
  const focusOut = (event: FocusEvent) => {
    focused = keyboardFormula(event.relatedTarget);
    showTooltip();
  };
  const click = (event: MouseEvent) => {
    if (event.detail > 0 && targetFormula(event.target)) {
      hovered = null;
      focused = null;
      hideTooltip();
    }
    activate(event);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList") record.addedNodes.forEach(updateTree);
      else if (record.target instanceof HTMLImageElement) update(record.target);
    }
    if (hovered && !scope.contains(hovered)) hovered = null;
    if (focused && !scope.contains(focused)) focused = null;
    if (tooltip) placeTooltip();
  });
  observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["title", "style", "src"] });
  updateTree(node);
  node.addEventListener("click", click, true);
  node.addEventListener("keydown", keydown, true);
  node.addEventListener("pointerover", over);
  node.addEventListener("pointerout", out);
  node.addEventListener("focusin", focusIn);
  node.addEventListener("focusout", focusOut);
  return () => {
    observer.disconnect();
    hideTooltip();
    node.removeEventListener("click", click, true);
    node.removeEventListener("keydown", keydown, true);
    node.removeEventListener("pointerover", over);
    node.removeEventListener("pointerout", out);
    node.removeEventListener("focusin", focusIn);
    node.removeEventListener("focusout", focusOut);
  };
}

export function bindWebGestures(node: unknown, actions: {
  contacts: (contacts: Contact[], pointerType: string, forcePan?: boolean) => boolean | void;
  shortcuts: () => ReaderShortcuts;
  overText?: (point: Point) => boolean;
  selectedText?: () => string;
  onCopied?: () => void;
  scroll: (delta: Point) => void;
  zoom: WebZoomActions["zoom"];
  fit: () => void;
}) {
  if (!(node instanceof HTMLElement)) return;
  const surface = node;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const pointers = new Map<number, Contact>();
  let forcedDrag = false;
  const position = (event: { clientX: number; clientY: number }) => viewportPoint(surface, event);
  const hover = (forced: boolean, event?: PointerEvent) => {
    if (!pointers.size) surface.style.cursor = !forced && event && actions.overText?.(position(event)) ? "text" : "grab";
  };
  const forcePan = bindForcePan(surface, actions.shortcuts, listeners.signal, hover);
  const changed = (event: PointerEvent) => {
    const selecting = actions.contacts([...pointers.values()].slice(0, 2), event.pointerType, forcedDrag);
    if (pointers.size) surface.style.cursor = selecting ? "text" : "grabbing";
    else {
      forcedDrag = false;
      hover(forcePan(event), event);
    }
  };
  surface.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target instanceof Element && event.target.closest(interactive)) return;
    if (!pointers.size) forcedDrag = forcePan(event);
    event.preventDefault();
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { id: event.pointerId, ...position(event) });
    changed(event);
  }, options);
  surface.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) {
      if (event.pointerType === "mouse") hover(forcePan(event), event);
      return;
    }
    pointers.set(event.pointerId, { id: event.pointerId, ...position(event) });
    changed(event);
  }, options);
  const up = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    changed(event);
  };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    surface.addEventListener(name, up, options);
  }
  surface.addEventListener("wheel", (event) => {
    if (zoomFromWheel(surface, event, actions.zoom, actions.shortcuts()) || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientHeight : 1;
    actions.scroll({ x: event.deltaX * units, y: event.deltaY * units });
  }, { ...options, passive: false });
  if (actions.selectedText) surface.addEventListener("copy", (event) => {
    const text = actions.selectedText?.();
    if (event.target !== surface || !text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    actions.onCopied?.();
    event.preventDefault();
    event.stopPropagation();
  }, options);
  bindReaderZoomKeys(surface, actions, actions.shortcuts, listeners.signal);
  bindReaderScrollKeys(surface, actions.scroll, actions.shortcuts, listeners.signal);
  surface.style.cursor = "grab";
  return () => {
    listeners.abort();
    surface.style.cursor = "";
    actions.contacts([], "");
  };
}
