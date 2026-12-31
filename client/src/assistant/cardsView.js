// The Jasper Assistant's method cards: each method a card holding its code, on a canvas the user
// pans, zooms and arranges. A click on a message in a card's code opens the method it runs as a
// new card beside it, with a line from the click, so the path read stays on screen. Plain JS run
// in the webview; see cardsPanel.ts.
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var CARD_WIDTH = 380;
  var COLUMN_GAP = 190;
  var CLASS_COLOURS = ['#3a86c8', '#2a9d8f', '#d08c1f', '#8e6cc4', '#c45a8f', '#6f9a35'];
  var ROW_GAP = 28;
  /** The code box's height a card opens with, and the least a resize leaves of a card: the
   *  max-height and min-width cardsPage.ts gives them. */
  var CODE_HEIGHT = 270;
  var CARD_MIN_WIDTH = 300;
  var CODE_MIN_HEIGHT = 60;
  var READABLE_ZOOM = 0.75;
  var ZOOM_MIN = 0.2;
  var ZOOM_MAX = 2;

  /**
   * Smalltalk source as tokens, each `{ kind, text, start }`: comment, string, char, symbol,
   * number, keyword (`at:`), name, binary (`+`, `->`), assign, space or punct. Enough to find
   * the messages a method sends; not a parser.
   */
  function tokenize(src) {
    var out = [];
    var i = 0;
    var n = src.length;
    var push = function (kind, end) {
      out.push({ kind: kind, text: src.slice(i, end), start: i });
      i = end;
    };
    var isLetter = function (c) {
      return /[A-Za-z_]/.test(c);
    };
    var isWord = function (c) {
      return /[A-Za-z0-9_]/.test(c);
    };
    var BINARY = '+-*/\\<>=~@%&?,|';
    while (i < n) {
      var c = src[i];
      var j;
      if (/\s/.test(c)) {
        j = i;
        while (j < n && /\s/.test(src[j])) j++;
        push('space', j);
      } else if (c === '"') {
        j = src.indexOf('"', i + 1);
        push('comment', j < 0 ? n : j + 1);
      } else if (c === "'") {
        j = i + 1;
        while (j < n) {
          if (src[j] === "'") {
            if (src[j + 1] === "'") j += 2;
            else break;
          } else j++;
        }
        push('string', Math.min(n, j + 1));
      } else if (c === '$') {
        push('char', Math.min(n, i + 2));
      } else if (c === '#') {
        j = i + 1;
        if (src[j] === '(' || src[j] === '[' || src[j] === '{') push('punct', j + 1);
        else if (src[j] === "'") {
          j++;
          while (j < n && src[j] !== "'") j++;
          push('symbol', Math.min(n, j + 1));
        } else if (j < n && isLetter(src[j])) {
          while (j < n && (isWord(src[j]) || src[j] === ':')) j++;
          push('symbol', j);
        } else {
          while (j < n && BINARY.indexOf(src[j]) >= 0) j++;
          push('symbol', Math.max(j, i + 1));
        }
      } else if (/[0-9]/.test(c)) {
        j = i;
        while (
          j < n &&
          /[0-9A-Za-z.]/.test(src[j]) &&
          !(src[j] === '.' && !/[0-9]/.test(src[j + 1] || ''))
        )
          j++;
        push('number', j);
      } else if (isLetter(c)) {
        j = i;
        while (j < n && isWord(src[j])) j++;
        if (src[j] === ':' && src[j + 1] !== '=') push('keyword', j + 1);
        else push('name', j);
      } else if (c === ':' && src[i + 1] === '=') {
        push('assign', i + 2);
      } else if (
        c === '^' ||
        c === '.' ||
        c === ';' ||
        c === '(' ||
        c === ')' ||
        c === '[' ||
        c === ']' ||
        c === '{' ||
        c === '}' ||
        c === ':'
      ) {
        push('punct', i + 1);
      } else if (BINARY.indexOf(c) >= 0) {
        j = i;
        while (j < n && BINARY.indexOf(src[j]) >= 0) j++;
        push('binary', j);
      } else {
        push('punct', i + 1);
      }
    }
    return out;
  }

  /** The index of the first token after the method's pattern (`at: key put: value`, `+ other`
   *  or `size`). */
  function patternEnd(tokens) {
    var k = 0;
    var next = function () {
      while (k < tokens.length && (tokens[k].kind === 'space' || tokens[k].kind === 'comment')) k++;
      return tokens[k];
    };
    var t = next();
    if (!t) return 0;
    if (t.kind === 'name') return k + 1;
    if (t.kind === 'binary' && t.text !== '|') {
      k++;
      return next() && tokens[k].kind === 'name' ? k + 1 : k;
    }
    while (t && t.kind === 'keyword') {
      k++;
      if (!(next() && tokens[k].kind === 'name')) return k;
      k++;
      t = next();
    }
    return k;
  }

  var PSEUDO = { self: 1, super: 1, true: 1, false: 1, nil: 1, thisContext: 1 };

  /** For each token, the selectors among `sends` it may stand for: a keyword part names those
   *  that hold it, a name in a unary message's place (after a value) names itself, and a binary
   *  operator after a value names itself. The method's own pattern, a temporaries' bar and a
   *  block's arguments are never messages. */
  function sendsAt(tokens, sends) {
    var body = patternEnd(tokens);
    var sent = {};
    sends.forEach(function (s) {
      sent[s] = true;
    });
    var result = [];
    var prev = null;
    var inTemps = false;
    var afterValue = function (t) {
      if (!t) return false;
      if (
        t.kind === 'name' ||
        t.kind === 'string' ||
        t.kind === 'char' ||
        t.kind === 'symbol' ||
        t.kind === 'number'
      )
        return true;
      return t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}');
    };
    tokens.forEach(function (t, k) {
      result[k] = null;
      if (k < body || t.kind === 'space' || t.kind === 'comment') return;
      // A bar after a block's last argument ends the arguments; one after `[`, `.` or a
      // statement's start opens temporaries, and the next closes them; one after a value is
      // the binary `|` message.
      if (t.kind === 'binary' && t.text === '|' && prev && prev.kind === 'arg') {
        prev = t;
        return;
      }
      if (t.kind === 'binary' && t.text === '|') {
        if (inTemps) inTemps = false;
        else if (!afterValue(prev)) inTemps = true;
        else if (sent['|']) result[k] = ['|'];
        prev = t;
        return;
      }
      if (inTemps) {
        prev = t;
        return;
      }
      if (t.kind === 'keyword') {
        var part = t.text.slice(0, -1);
        var holding = sends.filter(function (s) {
          return s.split(':').slice(0, -1).indexOf(part) >= 0;
        });
        if (holding.length) result[k] = holding;
      } else if (
        t.kind === 'name' &&
        !PSEUDO[t.text] &&
        afterValue(prev) &&
        !(prev && prev.kind === 'punct' && prev.text === ':')
      ) {
        if (sent[t.text]) result[k] = [t.text];
      } else if (t.kind === 'binary' && afterValue(prev) && sent[t.text]) {
        result[k] = [t.text];
      }
      prev =
        t.kind === 'name' && prev && prev.kind === 'punct' && prev.text === ':'
          ? { kind: 'arg' }
          : t;
    });
    return result;
  }

  /** Each card's column: how many lines it is from the first card, in reading order, that
   *  reaches it. A line back to a card already placed (a cycle) moves nothing. */
  function columns(count, links) {
    var depth = [];
    for (var i = 0; i < count; i++) depth[i] = -1;
    for (var root = 0; root < count; root++) {
      if (depth[root] >= 0) continue;
      depth[root] = 0;
      var queue = [root];
      while (queue.length) {
        var at = queue.shift();
        links.forEach(function (l) {
          if (l.from === at && depth[l.to] < 0) {
            depth[l.to] = depth[at] + 1;
            queue.push(l.to);
          }
        });
      }
    }
    return depth;
  }

  function wire(doc, vscode) {
    var canvas = doc.getElementById('canvas');
    var world = doc.getElementById('world');
    var lines = doc.getElementById('lines');
    var zoomLevel = doc.getElementById('zoomLevel');
    var status = doc.getElementById('status');
    var menu = doc.getElementById('menu');
    var cards = {};
    var order = [];
    var links = [];
    var view = { x: 24, y: 24, z: 1 };
    // Each click's place, by the id its follow and pick carry back: replies can come late and
    // out of order, since a read waits out a run.
    var clicks = {};
    var clickCount = 0;
    var lastNumber = 0;
    var shown = null;
    var shownLink = null;
    var top = 1;
    var classColours = {};

    function width(c) {
      return c.el.offsetWidth || CARD_WIDTH;
    }

    function colourOf(cls) {
      if (!(cls in classColours)) {
        classColours[cls] = CLASS_COLOURS[Object.keys(classColours).length % CLASS_COLOURS.length];
      }
      return classColours[cls];
    }

    /** `Order class>>new` as its class and its selector. The first `>>`: a class name has no
     *  `>`, and a binary selector can start with one (`Magnitude>>>=`). */
    function nameParts(name) {
      var cut = name.indexOf('>>');
      return cut < 0
        ? { cls: '', selector: name }
        : { cls: name.slice(0, cut), selector: name.slice(cut + 2) };
    }

    /** The first message in card `c`'s code that may send `selector`. */
    function sendSpan(c, selector) {
      var spans = c.el.querySelectorAll('.send');
      for (var k = 0; k < spans.length; k++) {
        if (spans[k].selectors.indexOf(selector) >= 0) return spans[k];
      }
      return null;
    }

    function el(tag, cls, parent) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (parent) parent.appendChild(e);
      return e;
    }

    function applyView() {
      world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
      zoomLevel.value = Math.round(view.z * 100) + '%';
    }

    function zoomTo(z, cx, cy) {
      z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
      var r = canvas.getBoundingClientRect();
      var px = cx === undefined ? r.width / 2 : cx - r.left;
      var py = cy === undefined ? r.height / 2 : cy - r.top;
      view.x = px - ((px - view.x) * z) / view.z;
      view.y = py - ((py - view.y) * z) / view.z;
      view.z = z;
      applyView();
    }

    function bounds() {
      var b = null;
      order.forEach(function (id) {
        var c = cards[id];
        var h = c.el.offsetHeight || 200;
        var r = { l: c.x, t: c.y, r: c.x + width(c), b: c.y + h };
        b = b
          ? {
              l: Math.min(b.l, r.l),
              t: Math.min(b.t, r.t),
              r: Math.max(b.r, r.r),
              b: Math.max(b.b, r.b),
            }
          : r;
      });
      return b;
    }

    function fit() {
      var b = bounds();
      if (!b) return;
      var r = canvas.getBoundingClientRect();
      var w = r.width || 800;
      var h = r.height || 600;
      var z = Math.max(ZOOM_MIN, Math.min(1, (w - 48) / (b.r - b.l), (h - 48) / (b.b - b.t)));
      view.z = z;
      view.x = (w - (b.r - b.l) * z) / 2 - b.l * z;
      view.y = 40 - b.t * z;
      applyView();
    }

    /** Pan so card `c` is in view, if it is not. */
    function bringIntoView(c) {
      var r = canvas.getBoundingClientRect();
      var w = r.width || 800;
      var h = r.height || 600;
      var left = view.x + c.x * view.z;
      var topY = view.y + c.y * view.z;
      var right = left + width(c) * view.z;
      var bottom = topY + Math.min(c.el.offsetHeight || 200, h / 2) * view.z;
      if (right > w - 16) view.x -= right - w + 32;
      if (left < 16) view.x += 32 - left;
      if (bottom > h - 16) view.y -= bottom - h + 32;
      if (topY < 16) view.y += 32 - topY;
      applyView();
    }

    /** Pan, zooming out no further than keeps code readable, so the world box `b` is in view;
     *  when it can't fit, centre on the point `p` instead, at the same zoom. */
    function showBox(b, p) {
      var r = canvas.getBoundingClientRect();
      var w = r.width || 800;
      var h = r.height || 600;
      var z = Math.min(view.z, (w - 64) / (b.r - b.l), (h - 64) / (b.b - b.t));
      var visible = function (x, y) {
        return x >= 16 && y >= 16 && x <= w - 16 && y <= h - 16;
      };
      if (z < READABLE_ZOOM) {
        if (!visible(view.x + p.x * view.z, view.y + p.y * view.z)) {
          view.x = w / 2 - p.x * view.z;
          view.y = h / 2 - p.y * view.z;
        }
      } else if (
        z !== view.z ||
        !visible(view.x + b.l * z, view.y + b.t * z) ||
        !visible(view.x + b.r * z, view.y + b.b * z)
      ) {
        view.z = z;
        view.x = (w - (b.r - b.l) * z) / 2 - b.l * z;
        view.y = (h - (b.b - b.t) * z) / 2 - b.t * z;
      }
      applyView();
    }

    /** Show every card if that keeps the code readable; otherwise stay at full size. */
    function fitIfReadable() {
      var b = bounds();
      var r = canvas.getBoundingClientRect();
      var z = Math.min(
        1,
        ((r.width || 800) - 48) / (b.r - b.l),
        ((r.height || 600) - 48) / (b.b - b.t),
      );
      if (z >= READABLE_ZOOM) fit();
    }

    /** Zoom out to show every card when that keeps the code readable; otherwise pan to `c`. */
    function fitOrReveal(c) {
      var b = bounds();
      var r = canvas.getBoundingClientRect();
      var w = r.width || 800;
      var h = r.height || 600;
      var z = Math.min(1, (w - 48) / (b.r - b.l), (h - 48) / (b.b - b.t));
      if (z >= view.z) bringIntoView(c);
      else if (z >= READABLE_ZOOM) fit();
      else bringIntoView(c);
    }

    function place(c) {
      c.el.style.left = c.x + 'px';
      c.el.style.top = c.y + 'px';
    }

    function flash(c) {
      c.el.classList.remove('flash');
      void c.el.offsetWidth;
      c.el.classList.add('flash');
      c.el.style.zIndex = String(++top);
    }

    function renderCode(c, pre) {
      var tokens = tokenize(c.source);
      var marks = sendsAt(tokens, c.sends);
      var focus = c.focus;
      var focusEl = null;
      tokens.forEach(function (t, k) {
        var span = doc.createElement('span');
        span.textContent = t.text;
        span.className = 'tk-' + t.kind;
        if (focus && t.start < focus.end && t.start + t.text.length > focus.start) {
          span.classList.add('focus');
          if (!focusEl) focusEl = span;
        }
        var selectors = marks[k];
        if (selectors) {
          span.classList.add('send');
          span.selectors = selectors;
          span.title =
            selectors.length === 1
              ? 'Open the method #' + selectors[0] + ' runs, as a card'
              : 'Open the method one of these runs, as a card: #' + selectors.join(', #');
          span.addEventListener('click', function (ev) {
            ev.stopPropagation();
            follow(c, selectors, span, ev);
          });
        }
        pre.appendChild(span);
      });
      return focusEl;
    }

    function addCard(data, x, y) {
      var c = {
        id: data.id,
        name: data.name,
        dict: data.dict,
        note: data.note,
        source: data.source,
        sends: data.sends || [],
        focus: data.focus,
        x: x,
        y: y,
      };
      c.el = el('div', 'card', world);
      c.el.setAttribute('data-card', String(c.id));
      var parts = nameParts(c.name);
      c.el.style.setProperty('--class-colour', colourOf(parts.cls));
      var head = el('div', 'card-head', c.el);
      if (data.order) el('span', 'card-order', head).textContent = String(data.order);
      if (data.order === 1 && !data.followed) c.el.classList.add('start');
      if (data.followed) c.el.classList.add('followed');
      var title = el('span', 'card-title', head);
      title.title =
        c.name + (c.dict ? ' in ' + c.dict : '') + '. Click to show where the other cards send it.';
      el('span', 'card-class', title).textContent = parts.cls;
      el('span', 'card-selector', title).textContent = parts.selector;
      var askButton = el('button', 'card-ask', head);
      askButton.type = 'button';
      askButton.textContent = 'Ask';
      askButton.title = 'Ask the Jasper Assistant about this method';
      askButton.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var r = askButton.getBoundingClientRect();
        doc.dispatchEvent(
          new (doc.defaultView || window).CustomEvent('jasper-ask-card', {
            detail: { card: c.id, name: c.name, x: r.left, y: r.bottom + 6 },
          }),
        );
      });
      var open = el('button', 'card-open', head);
      open.type = 'button';
      open.textContent = 'Open';
      open.title = 'Open this method in an editor';
      open.addEventListener('click', function (ev) {
        ev.stopPropagation();
        vscode.postMessage({ command: 'open', card: c.id });
      });
      var close = el('button', 'card-close', head);
      close.type = 'button';
      close.textContent = 'x';
      close.title = 'Take this card off the canvas';
      close.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeCard(c.id);
      });
      if (c.note) el('div', 'card-note', c.el).textContent = c.note;
      var pre = el('pre', 'card-code', c.el);
      var focusEl = renderCode(c, pre);
      if (focusEl && pre.scrollTo) {
        pre.scrollTop = Math.max(0, focusEl.offsetTop - pre.offsetTop - 40);
      }
      pre.addEventListener('scroll', drawLines);
      var grip = el('div', 'card-resize', c.el);
      grip.title = 'Drag to resize this card';
      resizeCard(c, pre, grip);
      grabCard(c, head, function (ev) {
        if (ev.target.closest && ev.target.closest('.card-title')) showSenders(c);
      });
      cards[c.id] = c;
      order.push(c.id);
      if (data.order) lastNumber = Math.max(lastNumber, data.order);
      place(c);
      c.el.style.zIndex = String(++top);
      return c;
    }

    function clearSenders() {
      shown = null;
      shownLink = null;
      world.querySelectorAll('.sender-hit').forEach(function (s) {
        s.classList.remove('sender-hit');
      });
      world.querySelectorAll('.card.called').forEach(function (e) {
        e.classList.remove('called');
      });
    }

    /** Marks, in every card with a line to `c`, the messages that send its selector, and
     *  scrolls each one's code to the first; a second click on the same card clears them. */
    function showSenders(c) {
      var again = shown === c;
      clearSenders();
      if (again) {
        drawLines();
        say('');
        return;
      }
      var selector = nameParts(c.name).selector;
      var senders = [];
      var box = { l: c.x, t: c.y, r: c.x + width(c), b: c.y + 60 };
      var point = null;
      links.forEach(function (l) {
        var from = cards[l.from];
        if (l.to !== c.id || !from || senders.indexOf(from) >= 0) return;
        senders.push(from);
        var hits = Array.prototype.filter.call(from.el.querySelectorAll('.send'), function (s) {
          return s.selectors.indexOf(selector) >= 0;
        });
        hits.forEach(function (s) {
          s.classList.add('sender-hit');
        });
        if (hits.length) {
          var pre = hits[0].parentNode;
          pre.scrollTop = Math.max(0, hits[0].offsetTop - pre.offsetTop - pre.clientHeight / 3);
          var y = from.y + anchorY(from, { span: hits[0] });
          if (!point) point = { x: from.x + (hits[0].offsetLeft || 0), y: y };
          box = {
            l: Math.min(box.l, from.x),
            t: Math.min(box.t, y - 30),
            r: Math.max(box.r, from.x + width(from)),
            b: Math.max(box.b, y + 30),
          };
        }
      });
      shown = c;
      c.el.classList.add('called');
      showBox(box, point || { x: c.x + width(c) / 2, y: c.y + 30 });
      drawLines();
      say(
        senders.length
          ? '#' +
              selector +
              ' is sent from ' +
              senders
                .map(function (f) {
                  return nameParts(f.name).selector;
                })
                .join(', ') +
              '. Click its name again to clear.'
          : 'No card on the canvas sends #' + selector + '.',
      );
    }

    /** Marks both ends of line `l`: the message it leaves from, scrolled into view in its code,
     *  and the card it arrives at; brings the end out of view into view. A second click clears. */
    function showLink(l) {
      var again = shownLink === l;
      clearSenders();
      drawLines();
      if (again) return say('');
      var from = cards[l.from];
      var to = cards[l.to];
      if (!from || !to) return;
      shownLink = l;
      to.el.classList.add('called');
      var span = l.span && l.span.isConnected ? l.span : null;
      var start = { x: from.x + width(from) / 2, y: from.y + 30 };
      if (span) {
        span.classList.add('sender-hit');
        var pre = span.parentNode;
        pre.scrollTop = Math.max(0, span.offsetTop - pre.offsetTop - pre.clientHeight / 3);
        start = { x: from.x + (span.offsetLeft || 0), y: from.y + anchorY(from, { span: span }) };
      }
      var end = { x: to.x + width(to) / 2, y: to.y + 30 };
      var r = canvas.getBoundingClientRect();
      var endShown =
        view.x + to.x * view.z >= 0 &&
        view.y + to.y * view.z >= 0 &&
        view.x + end.x * view.z <= (r.width || 800) &&
        view.y + end.y * view.z <= (r.height || 600);
      showBox(
        {
          l: Math.min(from.x, to.x),
          t: Math.min(start.y, to.y) - 30,
          r: Math.max(from.x + width(from), to.x + width(to)),
          b: Math.max(start.y, end.y) + 30,
        },
        endShown ? start : end,
      );
      drawLines();
      var fromName = nameParts(from.name).selector;
      var toName = nameParts(to.name).selector;
      say(
        (l.selector
          ? '#' +
            l.selector +
            ' is sent from ' +
            fromName +
            (span ? ' (marked in its code)' : ', though not found in its code') +
            ' and runs '
          : 'This line goes from ' + fromName + ' to ') +
          toName +
          '. Click the line again to clear.',
      );
    }

    function removeCard(id) {
      var c = cards[id];
      if (!c) return;
      if (shown === c || (shownLink && (shownLink.from === id || shownLink.to === id))) {
        clearSenders();
      }
      c.el.remove();
      delete cards[id];
      order = order.filter(function (k) {
        return k !== id;
      });
      links = links.filter(function (l) {
        return l.from !== id && l.to !== id;
      });
      drawLines();
      describe();
      say(order.length ? '' : 'No cards left. Ask the Assistant again to lay some out.');
    }

    /** How far down card `a` the message a line leaves from is, kept inside its code's view;
     *  the title's height when the line has no message. */
    function anchorY(a, l) {
      var span = l.span && l.span.isConnected ? l.span : null;
      if (!span) return 20;
      var pre = span.parentNode;
      var top = pre.offsetTop || 0;
      var y = span.offsetTop - pre.scrollTop + 9;
      return Math.min(Math.max(y, top + 6), top + (pre.clientHeight || 200) - 6);
    }

    /** Where a line leaves card `a` for card `b`, and where it arrives. */
    function ends(l) {
      var a = cards[l.from];
      var b = cards[l.to];
      var ha = a.el.offsetHeight || 200;
      var wa = width(a);
      var wb = width(b);
      var y1 = a.y + anchorY(a, l);
      var y2 = b.y + 20;
      if (b.x >= a.x + wa) return { x1: a.x + wa, y1: y1, x2: b.x, y2: y2, dir: 1 };
      // A line back to an earlier card comes in low on its right, clear of the lines leaving it.
      if (b.x + wb <= a.x) {
        var hb = b.el.offsetHeight || 200;
        return { x1: a.x, y1: y1, x2: b.x + wb, y2: b.y + Math.max(40, hb - 28), dir: -1 };
      }
      var below = b.y > a.y;
      return {
        x1: a.x + wa / 2,
        y1: below ? a.y + ha : a.y,
        x2: b.x + wb / 2,
        y2: below ? b.y : b.y + (b.el.offsetHeight || 200),
        dir: 0,
      };
    }

    function svg(tag, attrs, parent) {
      var e = doc.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) {
        e.setAttribute(k, attrs[k]);
      });
      if (parent) parent.appendChild(e);
      return e;
    }

    function drawLines() {
      while (lines.firstChild) lines.removeChild(lines.firstChild);
      var defs = svg('defs', {}, lines);
      ['muted', 'followed', 'lit'].forEach(function (kind) {
        var m = svg(
          'marker',
          {
            id: 'arrow-' + kind,
            viewBox: '0 0 10 10',
            refX: '9',
            refY: '5',
            markerWidth: '7',
            markerHeight: '7',
            orient: 'auto-start-reverse',
          },
          defs,
        );
        svg('path', { d: 'M0,0 L10,5 L0,10 z', class: 'arrow-' + kind }, m);
      });
      links.forEach(function (l) {
        if (!cards[l.from] || !cards[l.to]) return;
        var e = ends(l);
        var bend = e.dir === 0 ? 0 : Math.max(40, Math.abs(e.x2 - e.x1) / 2) * e.dir;
        var d =
          e.dir === 0
            ? 'M' + e.x1 + ',' + e.y1 + ' L' + e.x2 + ',' + e.y2
            : 'M' +
              e.x1 +
              ',' +
              e.y1 +
              ' C' +
              (e.x1 + bend) +
              ',' +
              e.y1 +
              ' ' +
              (e.x2 - bend) +
              ',' +
              e.y2 +
              ' ' +
              e.x2 +
              ',' +
              e.y2;
        var kind = l.followed ? 'followed' : 'muted';
        var lit = (shown && l.to === shown.id) || l === shownLink ? ' lit' : '';
        var g = svg(
          'g',
          {
            class: 'link ' + kind + (l.found === false ? ' unfound' : '') + lit,
            'data-from': l.from,
            'data-to': l.to,
          },
          lines,
        );
        var arrow = lit ? 'lit' : kind;
        svg('path', { d: d, class: 'link-line', 'marker-end': 'url(#arrow-' + arrow + ')' }, g);
        // A wide, unseen stroke along the line, so a click needn't land on its 2px.
        svg('path', { d: d, class: 'link-hit' }, g);
        g.addEventListener('click', function (ev) {
          ev.stopPropagation();
          showLink(l);
        });
        var note = l.followed ? '' : l.note || '';
        var selector = l.selector ? '#' + l.selector : '';
        if (l.found === false) selector = (selector ? selector + ' ' : '') + '(not in its code)';
        label(g, e, wrap(note, 26), selector);
      });
    }

    function wrap(text, at) {
      var rows = [];
      text.split(' ').forEach(function (word) {
        var last = rows.length - 1;
        if (last >= 0 && (rows[last] + ' ' + word).length <= at) rows[last] += ' ' + word;
        else rows.push(word);
      });
      return rows.filter(Boolean);
    }

    /** A line's note just before its arrow, where the line runs level, its selector small
     *  under the arrow; on a line between stacked cards, beside its middle. */
    function label(g, e, rows, selector) {
      var level = e.dir !== 0;
      var x = level ? e.x2 - e.dir * 12 : (e.x1 + e.x2) / 2 + 8;
      var anchor = !level ? 'start' : e.dir > 0 ? 'end' : 'start';
      var y = level ? e.y2 - 7 - (rows.length - 1) * 14 : (e.y1 + e.y2) / 2 - 4;
      if (rows.length) {
        var t = svg('text', { x: x, y: y, 'text-anchor': anchor, class: 'link-label' }, g);
        rows.forEach(function (row, k) {
          svg('tspan', { x: x, dy: k ? 14 : 0 }, t).textContent = row;
        });
      }
      if (selector) {
        svg(
          'text',
          {
            x: x,
            y: level ? e.y2 + 15 : y + rows.length * 14 + 2,
            'text-anchor': anchor,
            class: 'link-selector',
          },
          g,
        ).textContent = selector;
      }
    }

    /** The line under the title saying what the tab shows, and a chip per class. */
    function describe() {
      var classes = [];
      order.forEach(function (id) {
        var cls = nameParts(cards[id].name).cls;
        if (classes.indexOf(cls) < 0) classes.push(cls);
      });
      var n = order.length;
      var reading = doc.getElementById('reading');
      if (reading) {
        reading.textContent =
          n +
          (n === 1 ? ' method' : ' methods') +
          ' in ' +
          classes.length +
          (classes.length === 1 ? ' class' : ' classes') +
          (n > 1
            ? ', numbered in reading order. An arrow is a message one sends to the next.'
            : '.');
      }
      var chips = doc.getElementById('classes');
      if (!chips) return;
      while (chips.firstChild) chips.removeChild(chips.firstChild);
      classes.forEach(function (cls) {
        var chip = el('span', 'class-chip', chips);
        chip.style.setProperty('--class-colour', colourOf(cls));
        chip.textContent = cls;
      });
    }

    function say(text) {
      status.textContent = text || status.getAttribute('data-hint') || '';
    }

    var steps = 0;

    function follow(c, selectors, span, ev) {
      hideMenu();
      var codeTop = span.offsetTop - (span.parentNode ? span.parentNode.scrollTop : 0);
      var click = ++clickCount;
      clicks[click] = { anchor: codeTop + 8, span: span, x: ev.clientX, y: ev.clientY };
      if (selectors.length === 1) return send(c.id, selectors[0], click);
      showMenu(
        ev.clientX,
        ev.clientY,
        'Which message?',
        selectors.map(function (s) {
          return {
            label: '#' + s,
            pick: function () {
              send(c.id, s, click);
            },
          };
        }),
      );
    }

    function send(from, selector, click) {
      say('Looking for #' + selector + '...');
      vscode.postMessage({ command: 'follow', card: from, selector: selector, click: click });
    }

    function showMenu(x, y, heading, items) {
      while (menu.firstChild) menu.removeChild(menu.firstChild);
      el('div', 'menu-head', menu).textContent = heading;
      items.forEach(function (item) {
        var b = el('button', '', menu);
        b.type = 'button';
        b.textContent = item.label;
        if (item.title) b.title = item.title;
        b.addEventListener('click', function () {
          hideMenu();
          item.pick();
        });
      });
      menu.hidden = false;
      menu.style.left = x + 'px';
      menu.style.top = y + 'px';
    }

    function hideMenu() {
      menu.hidden = true;
    }

    /** Where a card opened from card `from` goes: to its right, level with the click, moved
     *  down past any card already there. */
    function freeSpot(from, anchor) {
      var a = cards[from];
      var x = a ? a.x + width(a) + COLUMN_GAP : 0;
      var y = a ? a.y + Math.max(0, (anchor || 0) - 24) : 0;
      var clash = function () {
        return order.some(function (id) {
          var o = cards[id];
          var h = o.el.offsetHeight || 200;
          return o.x < x + CARD_WIDTH && x < o.x + width(o) && o.y < y + 160 && y < o.y + h;
        });
      };
      var guard = 0;
      while (clash() && guard++ < 200) y += 40;
      return { x: x, y: y };
    }

    function linkFollowed(from, to, selector, at) {
      var span = at ? at.span : undefined;
      var same = links.filter(function (l) {
        return l.from === from && l.to === to && l.followed;
      })[0];
      if (!same) {
        steps++;
        links.push({
          from: from,
          to: to,
          followed: true,
          selector: selector,
          span: span,
          step: steps,
        });
      }
      drawLines();
    }

    function arrange(data) {
      order.slice().forEach(function (id) {
        cards[id].el.remove();
      });
      cards = {};
      order = [];
      clicks = {};
      lastNumber = 0;
      steps = 0;
      classColours = {};
      var depth = columns(data.cards.length, data.links);
      var tallest = Math.max(1500, canvas.getBoundingClientRect().height || 0);
      var byColumn = [];
      data.cards.forEach(function (card, i) {
        var c = addCard(
          Object.assign({}, card, { order: data.cards.length > 1 ? i + 1 : undefined }),
          0,
          0,
        );
        (byColumn[depth[i]] = byColumn[depth[i]] || []).push(c);
      });
      // Columns left to right; one taller than the canvas goes on in a second column beside it.
      var x = 0;
      byColumn.forEach(function (column) {
        if (!column) return;
        var y = 0;
        var widest = 0;
        column.forEach(function (c) {
          var h = c.el.offsetHeight || 220;
          if (y > 0 && y + h > tallest) {
            x += widest + ROW_GAP * 2;
            y = 0;
            widest = 0;
          }
          c.x = x;
          c.y = y;
          place(c);
          y += h + ROW_GAP;
          widest = Math.max(widest, width(c));
        });
        x += widest + COLUMN_GAP;
      });
      links = data.links.map(function (l) {
        var from = cards[data.cards[l.from].id];
        var selector = nameParts(data.cards[l.to].name).selector;
        return {
          from: from.id,
          to: data.cards[l.to].id,
          note: l.note,
          found: l.found,
          selector: selector,
          span: sendSpan(from, selector),
        };
      });
      drawLines();
    }

    function onMessage(event) {
      var msg = event.data;
      if (!msg) return;
      if (msg.command === 'cards') {
        doc.getElementById('title').textContent = msg.title || '';
        doc.getElementById('subtitle').textContent = msg.subtitle || '';
        doc.getElementById('source').textContent = msg.source
          ? 'From ' + msg.source + (msg.when ? ', ' + msg.when : '')
          : '';
        arrange(msg);
        describe();
        view = { x: 24, y: 40, z: 1 };
        applyView();
        if (order.length > 1) fitIfReadable();
        say('');
      } else if (msg.command === 'addCard') {
        var existing = cards[msg.card.id];
        var c = existing;
        var at = clicks[msg.click];
        delete clicks[msg.click];
        if (!c) {
          var spot = freeSpot(msg.from, at ? at.anchor : 0);
          c = addCard(
            Object.assign({}, msg.card, { order: Math.max(lastNumber, 1) + 1, followed: true }),
            spot.x,
            spot.y,
          );
        }
        if (msg.from !== undefined && cards[msg.from] && msg.from !== c.id)
          linkFollowed(msg.from, c.id, msg.selector, at);
        flash(c);
        fitOrReveal(c);
        describe();
        say(
          existing ? msg.card.name + ' is already on the canvas: the line goes to its card.' : '',
        );
      } else if (msg.command === 'choices') {
        var where = clicks[msg.click] || { x: 40, y: 40 };
        showMenu(
          where.x,
          where.y,
          msg.methods.length + (msg.more ? '+' : '') + ' methods implement #' + msg.selector + ':',
          msg.methods.map(function (m, k) {
            return {
              label: m.name,
              title: m.dict ? m.name + ' in ' + m.dict : m.name,
              pick: function () {
                vscode.postMessage({
                  command: 'pick',
                  card: msg.from,
                  selector: msg.selector,
                  choice: k,
                  click: msg.click,
                });
              },
            };
          }),
        );
        say('');
      } else if (msg.command === 'say') {
        say(msg.text);
      }
    }

    /** Resizes card `c` by dragging `grip`, its bottom-right corner: the card's width and its
     *  code's height, past the limits a card opens with. */
    function resizeCard(c, pre, grip) {
      grip.addEventListener('mousedown', function (ev) {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        c.el.style.zIndex = String(++top);
        var sx = ev.clientX;
        var sy = ev.clientY;
        var w = width(c);
        var h = pre.clientHeight || CODE_HEIGHT;
        var move = function (e) {
          c.el.style.maxWidth = 'none';
          c.el.style.width = Math.max(CARD_MIN_WIDTH, w + (e.clientX - sx) / view.z) + 'px';
          pre.style.maxHeight = Math.max(CODE_MIN_HEIGHT, h + (e.clientY - sy) / view.z) + 'px';
          drawLines();
        };
        var up = function () {
          doc.removeEventListener('mousemove', move);
          doc.removeEventListener('mouseup', up);
        };
        doc.addEventListener('mousemove', move);
        doc.addEventListener('mouseup', up);
      });
    }

    /** Drags card `c` by `handle`; a press that doesn't move is a click, passed to `onClick`. */
    function grabCard(c, handle, onClick) {
      handle.addEventListener('mousedown', function (ev) {
        if (ev.button !== 0 || ev.target.tagName === 'BUTTON') return;
        ev.preventDefault();
        ev.stopPropagation();
        c.el.style.zIndex = String(++top);
        var sx = ev.clientX;
        var sy = ev.clientY;
        var ox = c.x;
        var oy = c.y;
        var moved = false;
        var move = function (e) {
          if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 3) moved = true;
          c.x = ox + (e.clientX - sx) / view.z;
          c.y = oy + (e.clientY - sy) / view.z;
          place(c);
          drawLines();
        };
        var up = function () {
          doc.removeEventListener('mousemove', move);
          doc.removeEventListener('mouseup', up);
          if (!moved) onClick(ev);
        };
        doc.addEventListener('mousemove', move);
        doc.addEventListener('mouseup', up);
      });
    }

    canvas.addEventListener('mousedown', function (ev) {
      if (ev.button !== 0 || ev.target.closest('.card')) return;
      hideMenu();
      ev.preventDefault();
      canvas.classList.add('panning');
      var sx = ev.clientX;
      var sy = ev.clientY;
      var ox = view.x;
      var oy = view.y;
      var move = function (e) {
        view.x = ox + e.clientX - sx;
        view.y = oy + e.clientY - sy;
        applyView();
      };
      var up = function () {
        canvas.classList.remove('panning');
        doc.removeEventListener('mousemove', move);
        doc.removeEventListener('mouseup', up);
      };
      doc.addEventListener('mousemove', move);
      doc.addEventListener('mouseup', up);
    });

    canvas.addEventListener(
      'wheel',
      function (ev) {
        // A wheel over a card's code scrolls the code, unless Ctrl asks for a zoom.
        if (!ev.ctrlKey && ev.target.closest && ev.target.closest('.card-code')) {
          var code = ev.target.closest('.card-code');
          if (code.scrollHeight > code.clientHeight) return;
        }
        ev.preventDefault();
        if (ev.ctrlKey) zoomTo(view.z * Math.exp(-ev.deltaY / 300), ev.clientX, ev.clientY);
        else {
          view.x -= ev.deltaX;
          view.y -= ev.deltaY;
          applyView();
        }
      },
      { passive: false },
    );

    doc.getElementById('zoomIn').addEventListener('click', function () {
      zoomTo(view.z * 1.25);
    });
    doc.getElementById('zoomOut').addEventListener('click', function () {
      zoomTo(view.z / 1.25);
    });
    doc.getElementById('zoomFit').addEventListener('click', fit);
    zoomLevel.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      var z = parseFloat(zoomLevel.value);
      if (z > 0) zoomTo(z / 100);
      else applyView();
    });
    doc.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      hideMenu();
      if (shown) showSenders(shown);
      else if (shownLink) showLink(shownLink);
    });
    doc.addEventListener('mousedown', function (ev) {
      if (!menu.hidden && !menu.contains(ev.target)) hideMenu();
    });

    applyView();
    say('');
    vscode.postMessage({ command: 'ready' });

    return {
      onMessage: onMessage,
      state: function () {
        return {
          view: { x: view.x, y: view.y, z: view.z },
          cards: order.map(function (id) {
            return { id: id, name: cards[id].name, x: cards[id].x, y: cards[id].y };
          }),
          links: links.map(function (l) {
            return {
              from: l.from,
              to: l.to,
              followed: !!l.followed,
              selector: l.selector,
              step: l.step,
            };
          }),
        };
      },
    };
  }

  /** The Ask pop-up, a question about code selected in a card naming that card. Each question
   *  says which cards are still on the canvas, under the numbers they show. */
  function wireAsk(doc, vscode) {
    if (!window.JasperAskPopup) return null;
    function shownCards() {
      return Array.prototype.map.call(doc.querySelectorAll('.card[data-card]'), function (e) {
        var n = e.querySelector('.card-order');
        return { id: Number(e.getAttribute('data-card')), order: n ? Number(n.textContent) : null };
      });
    }
    var ask = window.JasperAskPopup.wire(doc, vscode, {
      scope: doc.getElementById('canvas'),
      context: function (node) {
        var e = node && (node.nodeType === 1 ? node : node.parentElement);
        var card = e && e.closest('[data-card]');
        return card
          ? { card: Number(card.getAttribute('data-card')), shown: shownCards() }
          : { shown: shownCards() };
      },
    });
    doc.defaultView.addEventListener('message', function (event) {
      ask.onMessage(event.data);
    });
    doc.addEventListener('jasper-ask-card', function (ev) {
      var d = ev.detail;
      ask.openAbout({ card: d.card, shown: shownCards() }, d.name, d.x, d.y);
    });
    return ask;
  }

  window.JasperCardsView = {
    wire: wire,
    wireAsk: wireAsk,
    tokenize: tokenize,
    sendsAt: sendsAt,
    columns: columns,
  };
  if (typeof acquireVsCodeApi === 'function') {
    var vscodeApi = acquireVsCodeApi();
    var api = wire(document, vscodeApi);
    window.addEventListener('message', api.onMessage);
    wireAsk(document, vscodeApi);
  }
})();
