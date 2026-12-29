// The hover tip a webview draws for itself, shared by the Databases panel and the Explorer's
// Actions & Navigation pane. Each host loads it ahead of its own script and calls
// GsHoverTip.install(root); every element under root with a `data-tip` gets a tip.
//
// Why not `title`: the browser's own tooltip waits about a second and a half, which on a row
// of unlabelled icons reads as no tooltip at all, and it is a black box that looks nothing like
// VS Code's hovers beside it. This one appears after a short beat, in the editor's hover
// colours, as a fixed-position div on document.body, so no `overflow: hidden` clips it.
(function () {
  const DELAY_MS = 150;
  const CSS =
    '.gs-hover-tip {' +
    ' position: fixed; z-index: 40; max-width: 340px; white-space: pre-line;' +
    ' padding: 4px 8px; font-size: 0.9em; line-height: 1.4;' +
    ' background: var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background));' +
    ' color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));' +
    ' border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-widget-border, transparent));' +
    ' border-radius: 4px; box-shadow: 0 2px 8px rgba(0, 0, 0, .35); pointer-events: none; }';

  let tipEl = null;
  let tipAnchor = null;
  let tipText = null;
  let tipTimer = null;

  function hide() {
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = null;
    if (tipEl) tipEl.remove();
    tipEl = null;
    tipAnchor = null;
    tipText = null;
  }

  function show(anchor) {
    const text = anchor.dataset.tip || '';
    if (!text) return;
    const doc = anchor.ownerDocument;
    const win = doc.defaultView;
    const tip = doc.createElement('div');
    tip.className = 'gs-hover-tip';
    tip.setAttribute('role', 'tooltip');
    // textContent, never markup: tips carry class, selector and file names.
    tip.textContent = text;
    doc.body.appendChild(tip);
    const r = anchor.getBoundingClientRect();
    // Centred under the anchor, then pulled back inside the viewport; a tip near the bottom
    // flips above rather than hanging off the edge.
    const left = Math.max(
      6,
      Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, win.innerWidth - tip.offsetWidth - 6),
    );
    const below = r.bottom + 6;
    const top =
      below + tip.offsetHeight > win.innerHeight - 6 ? r.top - tip.offsetHeight - 6 : below;
    tip.style.left = left + 'px';
    tip.style.top = Math.max(6, top) + 'px';
    tipEl = tip;
    tipAnchor = anchor;
    tipText = text;
  }

  function anchorOf(target) {
    return target && target.closest ? target.closest('[data-tip]') : null;
  }

  function install(root) {
    const doc = root.ownerDocument || root;
    const win = doc.defaultView;
    if (!doc.getElementById('gs-hover-tip-style')) {
      const style = doc.createElement('style');
      style.id = 'gs-hover-tip-style';
      style.textContent = CSS;
      doc.head.appendChild(style);
    }
    // Hover arms the beat; moving onto something else (or nothing) drops it. The guard on the
    // same anchor keeps a tip steady while the pointer crosses the glyph inside its button.
    root.addEventListener('pointerover', (e) => {
      const anchor = anchorOf(e.target);
      if (anchor && anchor === tipAnchor) return;
      hide();
      if (!anchor) return;
      tipAnchor = anchor;
      tipTimer = setTimeout(() => {
        tipTimer = null;
        tipAnchor = null;
        if (anchor.isConnected) show(anchor);
      }, DELAY_MS);
    });
    // No pointerover fires for the space outside root, so leaving it must drop the tip.
    root.addEventListener('pointerleave', hide);
    root.addEventListener('focusin', (e) => {
      hide();
      const anchor = anchorOf(e.target);
      if (anchor) show(anchor);
    });
    root.addEventListener('focusout', hide);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hide();
    });
    // Fixed-positioned from where the anchor is right now, so a scroll or resize strands it.
    // Capture phase catches inner scrollers too.
    win.addEventListener('scroll', hide, true);
    win.addEventListener('resize', hide);
    // A redraw can take the anchor away, or change what its tip says, under a tip on show.
    new win.MutationObserver(() => {
      if (tipEl && (!tipAnchor.isConnected || tipAnchor.dataset.tip !== tipText)) hide();
    }).observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-tip'],
    });
  }

  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.GsHoverTip = { install: install, hide: hide };
})();
