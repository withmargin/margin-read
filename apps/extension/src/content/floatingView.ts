// Pick a shell theme from the page's effective background: a dark page gets the dark shell,
// a light (or unknown/transparent) page gets the white shell.
export function detectPageTheme(doc: Document): "dark" | "light" {
  const view = doc.defaultView;
  /* v8 ignore next 3 -- A live document always exposes a defaultView. */
  if (!view) {
    return "light";
  }
  const background = effectivePageBackground(doc, view);
  if (!background) {
    return "light";
  }
  // Perceived brightness (YIQ); below mid-scale reads as a dark page.
  const brightness = (background.r * 299 + background.g * 587 + background.b * 114) / 1000;
  return brightness < 128 ? "dark" : "light";
}

function effectivePageBackground(
  doc: Document,
  view: Window
): { r: number; g: number; b: number } | undefined {
  for (const element of [doc.body, doc.documentElement]) {
    /* v8 ignore next 3 -- body/documentElement are always present when the host renders. */
    if (!element) {
      continue;
    }
    const color = parseRgbColor(view.getComputedStyle(element).backgroundColor);
    if (color && color.a > 0) {
      return color;
    }
  }
  return undefined;
}

// Parses the rgb()/rgba() strings that getComputedStyle returns. Returns undefined for
// anything else (e.g. a transparent keyword), which the caller treats as "no background".
function parseRgbColor(value: string): { r: number; g: number; b: number; a: number } | undefined {
  const match = /rgba?\(([^)]+)\)/i.exec(value);
  if (!match) {
    return undefined;
  }
  const parts = match[1]
    .split(/[,\s/]+/)
    .map((part) => Number.parseFloat(part))
    .filter((part) => Number.isFinite(part));
  /* v8 ignore next 3 -- getComputedStyle never returns an rgb() with fewer than 3 channels. */
  if (parts.length < 3) {
    return undefined;
  }
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length >= 4 ? parts[3] : 1 };
}

export function createFloatingControls(
  doc: Document,
  onToggle: () => void,
  onClose: () => void
): HTMLElement {
  const container = doc.createElement("div");
  container.className = "margin-floating";
  container.setAttribute("part", "container");

  const primary = doc.createElement("button");
  primary.type = "button";
  primary.className = "margin-floating__button margin-floating__button--primary";
  primary.setAttribute("part", "primary-button");
  primary.append(createTranslateIcon(doc));
  primary.addEventListener("click", onToggle);

  const close = doc.createElement("button");
  close.type = "button";
  close.className = "margin-floating__button margin-floating__button--secondary";
  close.setAttribute("part", "close-button");
  close.append(createCloseIcon(doc));
  close.title = "Turn off the Margin button";
  close.setAttribute("aria-label", "Turn off the Margin floating button");
  close.addEventListener("click", onClose);

  // Outer container: a backdrop that holds the button and doubles as the drag handle. Its
  // right edge is flush with the screen; the left side curves around the button.
  const shell = doc.createElement("div");
  shell.className = "margin-floating__shell";
  shell.setAttribute("part", "shell");
  shell.append(primary);

  const overlay = doc.createElement("div");
  overlay.className = "margin-floating__overlay";
  overlay.setAttribute("part", "overlay");
  overlay.hidden = true;

  // Close sits outside the shell (revealed on hover), so it never crowds the button.
  container.append(shell, close, overlay);
  return container;
}

// A geometric cross, so the mark is centred regardless of the font's "×" glyph metrics.
function createCloseIcon(doc: Document): SVGSVGElement {
  const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 10 10");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  icon.classList.add("margin-floating__close-icon");
  icon.innerHTML =
    '<path d="M2.4 2.4 7.6 7.6M7.6 2.4 2.4 7.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" />';
  return icon;
}

function createTranslateIcon(doc: Document): SVGSVGElement {
  const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 28 28");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  icon.classList.add("margin-floating__icon");
  icon.innerHTML = `
    <path class="margin-floating__icon-bg" d="M0 14C0 6.268 6.268 0 14 0s14 6.268 14 14-6.268 14-14 14S0 21.732 0 14Z" />
    <path class="margin-floating__icon-mark" d="M8.2 21.2v-8.65c0-2.05 1.45-3.83 3.45-4.24A3.35 3.35 0 0 1 14 5.2c1.53 0 2.87 1.03 3.25 2.5a4.33 4.33 0 0 1 2.55 3.95v9.55H8.2Z" />
    <path class="margin-floating__icon-accent" d="M10.7 13.1h6.6v1.45h-6.6v-1.45Zm0 3.15h4.9v1.45h-4.9v-1.45Z" />
    <g class="margin-floating__icon-badge">
      <circle cx="21.5" cy="21.5" r="5.6" />
      <path d="m18.8 21.4 1.8 1.8 3.7-4" />
    </g>
  `;
  return icon;
}

export function createFloatingStyles(doc: Document): HTMLStyleElement {
  const style = doc.createElement("style");
  style.textContent = `
    :host {
      all: initial;
      position: fixed;
      z-index: 2147483647;
      top: 50%;
      right: 0;
      transform: translateY(-50%);
      color-scheme: light;
      pointer-events: none;
    }

    /* Non-interactive positioning context: empty areas never block the underlying page. */
    .margin-floating {
      position: relative;
      pointer-events: none;
    }

    .margin-floating__shell {
      position: relative;
      box-sizing: border-box;
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      padding: 4px;
      /* Flat right edge (flush to screen), rounded left around the button. */
      border-radius: 999px 0 0 999px;
      background: rgb(255 255 255 / 92%);
      box-shadow: 0 10px 28px rgb(15 23 42 / 20%);
      opacity: 0.8;
      pointer-events: auto;
      cursor: grab;
      touch-action: none;
      transition:
        transform 140ms ease,
        box-shadow 140ms ease,
        opacity 140ms ease;
    }

    :host([data-theme="dark"]) .margin-floating__shell {
      background: rgb(17 24 39 / 88%);
      box-shadow: 0 10px 28px rgb(15 23 42 / 38%);
    }

    /* Idle controls stay slightly transparent to reduce intrusion; hover/focus over any
       part of the control (button or close) makes the whole thing solid. */
    .margin-floating:hover .margin-floating__shell,
    .margin-floating:focus-within .margin-floating__shell {
      opacity: 1;
      transform: translateY(-1px);
      box-shadow: 0 14px 34px rgb(15 23 42 / 32%);
    }

    .margin-floating__button {
      box-sizing: border-box;
      display: grid;
      place-items: center;
      border: 0;
      border-radius: 999px;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 0;
      line-height: 1;
      cursor: pointer;
      transition:
        transform 140ms ease,
        box-shadow 140ms ease,
        opacity 140ms ease;
    }

    .margin-floating__button:focus-visible {
      outline: 3px solid rgb(47 111 237 / 40%);
      outline-offset: 3px;
    }

    .margin-floating__button--primary {
      width: 32px;
      height: 32px;
      background: #d96890;
    }

    .margin-floating__button--primary[data-state="enabled"] {
      background: #d96890;
    }

    /* Outside the shell, to its left with a gap, so it never sits over the button. Themed
       against the page (not the shell) since it floats on the page background. */
    .margin-floating__button--secondary {
      position: absolute;
      top: 50%;
      right: 48px;
      width: 18px;
      height: 18px;
      color: #ffffff;
      background: rgb(30 41 59 / 55%);
      box-shadow: 0 2px 8px rgb(15 23 42 / 20%);
      opacity: 0;
      pointer-events: none;
      transform: translateY(-50%) scale(0.9);
    }

    :host([data-theme="dark"]) .margin-floating__button--secondary {
      color: #1e293b;
      background: rgb(255 255 255 / 78%);
    }

    .margin-floating__close-icon {
      width: 9px;
      height: 9px;
      display: block;
    }

    .margin-floating:hover .margin-floating__button--secondary,
    .margin-floating:focus-within .margin-floating__button--secondary {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(-50%) scale(1);
    }

    .margin-floating__icon {
      width: 18px;
      height: 18px;
      display: block;
    }

    .margin-floating__icon-bg {
      fill: #d96890;
      transition: fill 140ms ease;
    }

    .margin-floating__icon-mark {
      fill: #ffffff;
      transition: opacity 140ms ease;
    }

    .margin-floating__icon-accent {
      fill: #d96890;
      transition:
        fill 140ms ease,
        opacity 140ms ease;
    }

    .margin-floating__icon-badge {
      opacity: 0;
      transform: translate(1px, 1px) scale(0.86);
      transform-origin: 21.5px 21.5px;
      transition:
        opacity 140ms ease,
        transform 140ms ease;
    }

    .margin-floating__icon-badge circle {
      fill: #8ed081;
      stroke: #ffffff;
      stroke-width: 1.4;
    }

    .margin-floating__icon-badge path {
      fill: none;
      stroke: #ffffff;
      stroke-width: 1.45;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .margin-floating__button--primary[data-state="enabled"] .margin-floating__icon-bg {
      fill: #d96890;
    }

    .margin-floating__button--primary[data-state="enabled"] .margin-floating__icon-accent {
      fill: #d96890;
    }

    .margin-floating__button--primary[data-state="enabled"] .margin-floating__icon-badge {
      opacity: 1;
      transform: translate(1px, 1px) scale(1);
    }

    .margin-floating__overlay {
      position: absolute;
      right: 54px;
      top: 0;
      min-width: 220px;
      border-radius: 12px;
      background: #ffffff;
      box-shadow: 0 18px 48px rgb(15 23 42 / 22%);
    }

    @media (max-width: 720px) {
      :host {
        right: 0;
      }

      .margin-floating__shell {
        width: 36px;
        height: 36px;
      }

      .margin-floating__button--primary {
        width: 28px;
        height: 28px;
      }

      .margin-floating__icon {
        width: 16px;
        height: 16px;
      }
    }
  `;
  return style;
}
