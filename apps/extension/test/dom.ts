export function makeElementVisible(element: HTMLElement): void {
  Object.defineProperty(element, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent ?? "";
    }
  });
  Object.defineProperty(element, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    }
  });
}

export function seedDocument(html: string): void {
  document.body.innerHTML = html;
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
    makeElementVisible(element);
  }
}

export function stubComputedStyle(): CSSStyleDeclaration {
  return new Proxy(
    {
      display: "block",
      visibility: "visible",
      opacity: "1",
      position: "static",
      width: "0px",
      height: "0px",
      maxWidth: "none",
      marginLeft: "0px",
      marginRight: "0px",
      boxSizing: "content-box",
      alignSelf: "auto",
      overflow: "visible",
      clip: "auto",
      clipPath: "none",
      left: "0px",
      top: "0px"
    },
    {
      get(target, prop) {
        if (prop in target) {
          return target[prop as keyof typeof target];
        }
        return "";
      }
    }
  ) as unknown as CSSStyleDeclaration;
}
