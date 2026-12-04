import { JSDOM } from 'jsdom';

/**
 * A panel's served HTML, loaded into jsdom with its own scripts running, so a
 * test sees the page the user gets: the real stylesheet, the real view script,
 * and rows rendered from real host replies. jsdom resolves `cursor`,
 * `user-select` and the like from the stylesheet, but computes no layout and
 * matches no `:hover`; `hoverRulesFor` covers the hover case.
 *
 * jsdom ignores the page's Content-Security-Policy, so nonce'd scripts run as
 * they do in the webview.
 */
export interface ServedPage {
  window: Window & typeof globalThis;
  document: Document;
  /** Messages the page has posted to the host and the test has not yet taken. */
  takePosted(): Record<string, unknown>[];
  /** Deliver a host message to the page, as `webview.postMessage` does. */
  deliver(msg: unknown): void;
}

export function loadServedPage(html: string): ServedPage {
  let posted: Record<string, unknown>[] = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(win) {
      Object.assign(win, {
        acquireVsCodeApi: () => ({
          postMessage: (m: Record<string, unknown>) => posted.push(m),
          getState: () => undefined,
          setState: () => {},
        }),
      });
      // jsdom has no layout, so no scrolling either.
      win.Element.prototype.scrollIntoView = () => {};
    },
  });
  const win = dom.window as unknown as Window & typeof globalThis;
  return {
    window: win,
    document: win.document,
    takePosted() {
      const taken = posted;
      posted = [];
      return taken;
    },
    deliver(msg) {
      win.dispatchEvent(new dom.window.MessageEvent('message', { data: msg }));
    },
  };
}

/**
 * Pass messages between the page and its panel until both go quiet. `toHost`
 * is the panel's message handler; `hostPosts` is the mocked
 * `webview.postMessage`, whose calls are delivered to the page in order.
 */
export function exchangeUntilQuiet(
  page: ServedPage,
  toHost: (msg: Record<string, unknown>) => void,
  hostPosts: { mock: { calls: unknown[][] } },
): void {
  let delivered = hostPosts.mock.calls.length;
  for (let quiet = false; !quiet;) {
    const fromPage = page.takePosted();
    fromPage.forEach(toHost);
    const fromHost = hostPosts.mock.calls.slice(delivered).map((c) => c[0]);
    delivered += fromHost.length;
    fromHost.forEach((m) => page.deliver(m));
    quiet = fromPage.length === 0 && fromHost.length === 0;
  }
}

/**
 * The stylesheet rules that apply to `el` while the mouse is over it: those
 * whose selector, with `:hover` taken out, matches `el`.
 */
export function hoverRulesFor(page: ServedPage, el: Element): CSSStyleRule[] {
  const rules: CSSStyleRule[] = [];
  for (const sheet of Array.from(page.document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (!('selectorText' in rule)) continue;
      const styleRule = rule as CSSStyleRule;
      const hovered = styleRule.selectorText
        .split(',')
        .filter((s) => s.includes(':hover'))
        .map((s) => s.replace(/:hover/g, '').trim());
      if (hovered.some((s) => el.matches(s))) rules.push(styleRule);
    }
  }
  return rules;
}
