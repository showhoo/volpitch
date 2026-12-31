/**
 * Safe typed DOM builder (`el`, `clearChildren`, `svgIcon`).
 * Guarantees ZERO `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.
 */

export type DomChild = Node | string | number | null | undefined | false;

export interface DomAttrs {
  id?: string;
  className?: string;
  text?: string;
  title?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  href?: string;
  src?: string;
  alt?: string;
  for?: string;
  name?: string;
  role?: string;
  tabIndex?: number;
  disabled?: boolean;
  checked?: boolean;
  hidden?: boolean;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  dataset?: Record<string, string | undefined>;
  attrs?: Record<string, string | number | boolean | undefined>;
  on?: {
    [K in keyof HTMLElementEventMap]?: (ev: HTMLElementEventMap[K]) => void;
  };
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: DomAttrs | null,
  children?: DomChild[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (attrs) {
    if (attrs.id !== undefined) node.id = attrs.id;
    if (attrs.className !== undefined) node.className = attrs.className;
    if (attrs.text !== undefined) node.textContent = attrs.text;
    if (attrs.title !== undefined) node.title = attrs.title;
    if (attrs.role !== undefined) node.setAttribute("role", attrs.role);
    if (attrs.tabIndex !== undefined) node.tabIndex = attrs.tabIndex;
    if (attrs.for !== undefined) node.setAttribute("for", attrs.for);
    if (attrs.name !== undefined) node.setAttribute("name", attrs.name);
    if (attrs.type !== undefined) node.setAttribute("type", attrs.type);
    if (attrs.placeholder !== undefined) node.setAttribute("placeholder", attrs.placeholder);
    if (attrs.href !== undefined) node.setAttribute("href", attrs.href);
    if (attrs.src !== undefined) node.setAttribute("src", attrs.src);
    if (attrs.alt !== undefined) node.setAttribute("alt", attrs.alt);
    if (attrs.min !== undefined) node.setAttribute("min", String(attrs.min));
    if (attrs.max !== undefined) node.setAttribute("max", String(attrs.max));
    if (attrs.step !== undefined) node.setAttribute("step", String(attrs.step));

    if (attrs.disabled !== undefined) {
      (node as unknown as HTMLButtonElement).disabled = attrs.disabled;
    }
    if (attrs.checked !== undefined) {
      (node as unknown as HTMLInputElement).checked = attrs.checked;
    }
    if (attrs.hidden !== undefined) {
      node.hidden = attrs.hidden;
    }
    if (attrs.value !== undefined) {
      if ("value" in node) {
        (node as unknown as HTMLInputElement).value = attrs.value;
      } else {
        node.setAttribute("value", attrs.value);
      }
    }

    if (attrs.dataset) {
      for (const [k, v] of Object.entries(attrs.dataset)) {
        if (v !== undefined) {
          node.dataset[k] = v;
        }
      }
    }

    if (attrs.attrs) {
      for (const [k, v] of Object.entries(attrs.attrs)) {
        if (v === undefined || v === false) continue;
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }

    if (attrs.on) {
      for (const [eventName, handler] of Object.entries(attrs.on)) {
        if (typeof handler === "function") {
          node.addEventListener(eventName, handler as EventListener);
        }
      }
    }
  }

  if (children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
  }

  return node;
}

export function clearChildren(node: Element): void {
  node.replaceChildren();
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Builds a decorative crisp inline SVG icon via `createElementNS` (aria-hidden="true"). */
export function svgIcon(pathDataList: string[], size = 15): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const d of pathDataList) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

export const ICONS = {
  volumeOn: [
    "M11 5L6 9H2v6h4l5 4V5z",
    "M15.5 8.5a5 5 0 0 1 0 7",
    "M19 5a10 10 0 0 1 0 14",
  ],
  volumeMute: [
    "M11 5L6 9H2v6h4l5 4V5z",
    "M22 9l-6 6",
    "M16 9l6 6",
  ],
  reset: [
    "M3 12a9 9 0 1 0 3-6.7L3 8",
    "M3 3v5h5",
  ],
  loop: [
    "M17 2l4 4l-4 4",
    "M3 11v-1a4 4 0 0 1 4-4h14",
    "M7 22l-4-4l4-4",
    "M21 13v1a4 4 0 0 1-4 4H3",
  ],
  sliders: [
    "M4 21v-7",
    "M4 10V3",
    "M12 21v-9",
    "M12 8V3",
    "M20 21v-5",
    "M20 12V3",
    "M2 14h4",
    "M10 8h4",
    "M18 16h4",
  ],
  chevronDown: ["M6 9l6 6l6-6"],
  chevronUp: ["M18 15l-6-6l-6 6"],
  externalTab: ["M14 3h7v7", "M10 14L21 3", "M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"],
  shield: ["M12 3l7 3v6c0 5-3.5 8-7 9c-3.5-1-7-4-7-9V6z"],
  pin: ["M12 17v5", "M9 3h6l1 7l3 3v2H5v-2l3-3l1-7z"],
};
