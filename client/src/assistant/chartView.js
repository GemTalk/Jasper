// The Jasper Assistant's chart tab: a bar chart, line chart, flame graph, timeline, call graph or
// class diagram (a call graph whose boxes are classes), drawn as one SVG holding its title, plot,
// legend and footer, so Save keeps all of it. Plain JS run in the webview; see chartPanel.ts.
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  // Eight hues in a fixed order that keeps neighbouring segments apart for colour-blind readers,
  // with their own steps for dark themes. A series keeps its colour when another is hidden.
  var LIGHT = [
    '#2a78d6',
    '#eb6834',
    '#1baf7a',
    '#eda100',
    '#e87ba4',
    '#008300',
    '#6250d6',
    '#e34948',
  ];
  var DARK = [
    '#3987e5',
    '#d95926',
    '#199e70',
    '#c98500',
    '#d55181',
    '#0ca30c',
    '#9085e9',
    '#e66767',
  ];
  // Width of a character of the chart's 12px text: near enough to lay labels out without measuring.
  var CHAR = 7;
  // The gap, in the surface colour, between touching segments and bars.
  var GAP = 2;
  // Upright columns fit about this many rows before their labels crowd; past it, bars lie flat.
  var MOST_COLUMNS = 30;
  // A flame graph's colour is how much of a method's time is its own, light to dark: one hue's
  // steps, from the same palette as the series colours.
  var RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];
  // A graph coloured by a measure: one hue, the more the stronger, each theme with steps of its
  // own; for no senders, the palette's red alone (an index into it).
  var MEASURE_LIGHT = ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96'];
  var MEASURE_DARK = ['#1757ac', '#2370cd', '#338ced', '#6aabf1', '#b6d5f8'];
  var UNSENT_COLOR = 7;
  // A class diagram's box: the height of a line in it, and the most variables, or methods, listed.
  var ROW = 15;
  var MOST_ROWS = 15;
  // What a class not yet in the stone as drawn says on its box, its colour (an index into the
  // palette), and what hovering it says.
  var STATE_WORDS = { new: 'new', changed: 'changed', deleted: 'deleted' };
  var STATE_COLORS = { new: 2, changed: 3, deleted: 7 };
  var STATE_TIPS = {
    new: 'Proposed: not in the stone until you apply it',
    changed: 'Drawn with proposed changes you have not applied yet',
    deleted: 'Proposed for deletion: still in the stone until you apply that',
  };
  var LINK_KEY = [
    ['inherits', 'inherits from'],
    ['holds', 'holds one', false],
    ['holds', 'holds many', true],
    ['uses', 'uses in its code'],
  ];
  // Narrower than this, the legend goes under the chart rather than beside it.
  var NARROW = 640;
  // A time axis steps by one of these, in milliseconds: round to the eye at every span.
  var TIME_STEPS = [
    1, 2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 15e3, 3e4, 6e4, 12e4, 3e5, 6e5, 9e5,
    18e5, 36e5, 72e5, 108e5, 216e5, 432e5, 864e5, 1728e5, 6048e5, 2592e6,
  ];

  /** Round ticks from at or below `lo` to at or past `hi`, about five steps of 1, 2, 2.5 or 5. */
  function niceRange(lo, hi) {
    if (!(hi > lo)) return lo === 0 && !(hi > 0) ? [0, 1] : [lo - 1, lo, lo + 1];
    var raw = (hi - lo) / 5;
    var pow = Math.pow(10, Math.floor(Math.log10(raw)));
    var step = 10 * pow;
    var steps = [1, 2, 2.5, 5];
    for (var i = 0; i < steps.length; i++) {
      if (steps[i] * pow >= raw) {
        step = steps[i] * pow;
        break;
      }
    }
    var ticks = [];
    for (var v = Math.floor(lo / step) * step; v < hi + step; v += step) {
      ticks.push(+v.toPrecision(12));
      if (v >= hi) break;
    }
    return ticks;
  }

  function niceTicks(max) {
    return niceRange(0, max);
  }

  /** A time as an axis label, as fine as the span it sits in needs, and, given the `step` between
   *  ticks, fine enough that no two ticks read the same. */
  function timeLabel(ms, span, step) {
    var d = new Date(ms);
    var two = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    var hm = two(d.getHours()) + ':' + two(d.getMinutes());
    if (span <= 10 * 60 * 1000) return hm + ':' + two(d.getSeconds());
    var month = d.toLocaleString('en-US', { month: 'short' });
    if (span > 86400 * 1000 && step && step < 86400 * 1000) {
      return month + ' ' + d.getDate() + ' ' + hm;
    }
    if (span <= 2 * 86400 * 1000) return hm;
    if (span <= 400 * 86400 * 1000) return month + ' ' + d.getDate();
    return month + ' ' + d.getFullYear();
  }

  function fmt(n) {
    var rounded = Math.round(n * 100) / 100;
    return Math.abs(rounded) >= 1000 ? rounded.toLocaleString('en-US') : String(rounded);
  }

  function clip(text, most) {
    return text.length > most ? text.slice(0, most - 1) + '…' : text;
  }

  function longest(texts) {
    return texts.reduce(function (most, t) {
      return Math.max(most, String(t).length);
    }, 0);
  }

  function sum(values) {
    return values.reduce(function (a, b) {
      return a + b;
    }, 0);
  }

  /**
   * A call graph's layers: each method one layer past the furthest caller that reaches it, so
   * every chain reads one way. A call back to a method already on the path (recursion, a cycle)
   * is a `back` call, left out of the layers and drawn looping round. A call across several
   * layers passes through a waypoint in each layer between, which takes a place in that layer
   * like a method, so it is routed between the boxes rather than through them. Within a layer,
   * places are ordered by where their neighbours sit, a few sweeps each way, so arrows cross less.
   * Places below `count` are methods; the rest are waypoints. `route[k]` is call k's places.
   */
  function graphLayout(count, calls) {
    var out = [];
    var into = [];
    for (var i = 0; i < count; i++) {
      out.push([]);
      into.push([]);
    }
    calls.forEach(function (c, k) {
      if (c.from !== c.to) {
        out[c.from].push(k);
        into[c.to].push(k);
      }
    });
    var back = calls.map(function (c) {
      return c.from === c.to;
    });
    var state = []; // undefined: not seen; 1: on the path; 2: done
    var visit = function (v) {
      state[v] = 1;
      out[v].forEach(function (k) {
        var w = calls[k].to;
        if (state[w] === 1) back[k] = true;
        else if (state[w] === undefined) visit(w);
      });
      state[v] = 2;
    };
    for (var r = 0; r < count; r++) if (into[r].length === 0 && state[r] === undefined) visit(r);
    for (var s = 0; s < count; s++) if (state[s] === undefined) visit(s);

    // Longest path from a start over the forward calls, taking each method after all its callers.
    var layer = [];
    var waiting = [];
    var ready = [];
    for (var v = 0; v < count; v++) {
      layer.push(0);
      waiting.push(
        into[v].filter(function (k) {
          return !back[k];
        }).length,
      );
      if (waiting[v] === 0) ready.push(v);
    }
    while (ready.length) {
      var u = ready.shift();
      out[u].forEach(function (k) {
        if (back[k]) return;
        var w = calls[k].to;
        layer[w] = Math.max(layer[w], layer[u] + 1);
        if (--waiting[w] === 0) ready.push(w);
      });
    }
    var up = [];
    var down = [];
    for (var n = 0; n < count; n++) {
      up.push([]);
      down.push([]);
    }
    var route = calls.map(function (c, k) {
      if (back[k]) return [c.from, c.to];
      var path = [c.from];
      for (var l = layer[c.from] + 1; l < layer[c.to]; l++) {
        layer.push(l);
        up.push([]);
        down.push([]);
        path.push(layer.length - 1);
      }
      path.push(c.to);
      for (var p = 1; p < path.length; p++) {
        down[path[p - 1]].push(path[p]);
        up[path[p]].push(path[p - 1]);
      }
      return path;
    });
    var layers = [];
    layer.forEach(function (l, at) {
      while (layers.length <= l) layers.push([]);
      layers[l].push(at);
    });
    var spot = [];
    var place = function () {
      layers.forEach(function (ids) {
        ids.forEach(function (m, k) {
          spot[m] = k / Math.max(1, ids.length - 1);
        });
      });
    };
    place();
    var sweep = function (ids, ends) {
      var keyed = ids.map(function (m, k) {
        var near = ends[m];
        var key = near.length
          ? near.reduce(function (a, o) {
              return a + spot[o];
            }, 0) / near.length
          : spot[m];
        return { m: m, key: key, k: k };
      });
      keyed.sort(function (a, b) {
        return a.key - b.key || a.k - b.k;
      });
      return keyed.map(function (e) {
        return e.m;
      });
    };
    for (var pass = 0; pass < 4; pass++) {
      for (var a = 1; a < layers.length; a++) {
        layers[a] = sweep(layers[a], up);
        place();
      }
      for (var b = layers.length - 2; b >= 0; b--) {
        layers[b] = sweep(layers[b], down);
        place();
      }
    }
    return { layers: layers, layer: layer, back: back, route: route };
  }

  function wire(doc, vscode) {
    var chart = null;
    var source = '';
    var when = '';
    // The prompt to the assistant the chart answers: shown on request, and kept in a saved SVG.
    var prompt = '';
    // False when the Jasper Assistant is off, so there is no one to ask about a mark.
    var canAsk = true;
    var showPromptEl = doc.getElementById('showPrompt');
    var promptBox = doc.getElementById('promptBox');
    var orientation = 'vertical';
    var mode = 'stacked';
    var sort = 'given';
    var hidden = {};
    var logScale = false;
    // Draw lines as steps: null until the user picks, when whole numbers over time are (stepped).
    var steps = null;
    // The flame graph: the node zoomed into, which way it grows, and its tree, built on arrival.
    var flameRoot = 0;
    var flameDown = true;
    // Whether a profile shows its graph or the profiler's own printed report.
    var flameView = 'graph';
    // A timeline's lane-name column, once the user drags its edge: null sizes it to the names.
    var laneWidth = null;
    // The stretch of a timeline zoomed into, as { lo, hi } in its own time; null shows it all.
    var zoom = null;
    // How a call graph is laid: 'across' or 'down' once the user picks; null picks what fits.
    var graphDir = null;
    // The call graph's boxes folded now (chart.foldable), by index, and whether it was last
    // drawn left to right: folding or unfolding keeps that, rather than choosing afresh.
    var foldedNodes = {};
    // A class diagram's boxes showing their methods now, by index, and whether it draws the lines
    // for what code uses, and the test classes.
    var unfoldedBoxes = {};
    var showUses = true;
    var showTests = false;
    var lastAcross = false;
    // What the graph's boxes are coloured by ('' for nothing), the measures read for it (null
    // until they arrive), and whether they are being read, or why they could not be.
    var colourBy = '';
    var measures = null;
    var measuring = false;
    var measureError = '';
    // The call graph's zoom, as a scale of its drawn size; while fitting it is worked out afresh
    // on every draw, so the whole graph stays in the tab as the tab is resized.
    var graphZoom = 1;
    var graphFitting = false;
    // Where the graph was last scrolled to while its tab was showing. A redraw starts the page
    // again at the top left, and a hidden tab reads as scrolled to 0, so the place is kept here.
    var graphPlace = null;
    var zoomAllEl = doc.getElementById('zoomAll');
    var reportEl = doc.getElementById('report');
    var codeBox = doc.getElementById('codeBox');

    /** Show the graph or the report, with the code profiled above either: only the graph has an
     *  image to save and a direction. */
    function showFlameView() {
      var flame = !!chart && chart.type === 'flame';
      var view = flame ? flameView : 'graph';
      setPressed('data-view', view);
      plotEl.hidden = view !== 'graph';
      reportEl.hidden = view === 'graph';
      reportEl.textContent =
        view === 'report' ? chart.report || 'The profiler gave no report.' : '';
      doc.getElementById('growTools').hidden = view !== 'graph';
      doc.getElementById('savePng').hidden = view !== 'graph';
      doc.getElementById('saveSvg').hidden = view !== 'graph';
      codeBox.hidden = !(flame && chart.code);
      doc.getElementById('codeText').textContent = flame && chart.code ? chart.code : '';
      hideTip();
    }
    var flameKids = [];
    var flameParent = [];

    function buildFlameTree() {
      flameKids = chart.nodes.map(function () {
        return [];
      });
      flameParent = chart.nodes.map(function () {
        return -1;
      });
      var stack = [];
      chart.nodes.forEach(function (n, i) {
        stack.length = n.depth;
        if (n.depth > 0 && stack[n.depth - 1] !== undefined) {
          flameParent[i] = stack[n.depth - 1];
          flameKids[stack[n.depth - 1]].push(i);
        }
        stack[n.depth] = i;
      });
    }

    /** Whether the lines are drawn as steps: a count sampled over time jumps, it does not slide. */
    function stepped() {
      if (steps !== null) return steps;
      return (
        chart.xKind === 'time' &&
        chart.rows.every(function (r) {
          return r.values.every(function (v) {
            return v === null || v === undefined || Math.round(v) === v;
          });
        })
      );
    }
    var plotEl = doc.getElementById('plot');
    var tipEl = doc.getElementById('tip');
    var sortEl = doc.getElementById('sort');

    function el(name, attrs, parent) {
      var node = doc.createElementNS(NS, name);
      for (var k in attrs) node.setAttribute(k, String(attrs[k]));
      if (parent) parent.appendChild(node);
      return node;
    }

    function text(parent, x, y, content, attrs) {
      var t = el('text', Object.assign({ x: x, y: y }, attrs || {}), parent);
      t.textContent = content;
      return t;
    }

    function cssColor(name, fallback) {
      var v = doc.defaultView.getComputedStyle(doc.body).getPropertyValue(name).trim();
      return v || fallback;
    }

    function shownSeries() {
      return chart.series
        .map(function (_, i) {
          return i;
        })
        .filter(function (i) {
          return !hidden[i];
        });
    }

    /** The rows' indices in the order drawn. */
    function order(shown) {
      var idx = chart.rows.map(function (_, i) {
        return i;
      });
      var total = function (i) {
        return sum(
          shown.map(function (s) {
            return chart.rows[i].values[s] || 0;
          }),
        );
      };
      if (sort === 'total') {
        idx.sort(function (a, b) {
          return total(b) - total(a);
        });
      } else if (sort === 'name') {
        idx.sort(function (a, b) {
          return chart.rows[a].label.localeCompare(chart.rows[b].label, undefined, {
            numeric: true,
            sensitivity: 'base',
          });
        });
      } else if (sort.indexOf('series:') === 0) {
        var s = Number(sort.slice(7));
        idx.sort(function (a, b) {
          return (chart.rows[b].values[s] || 0) - (chart.rows[a].values[s] || 0);
        });
      }
      return idx;
    }

    /** A bar's path, square where it meets the bar before it and rounded at its free end. */
    function barPath(x, y, w, h, roundEnd, horizontal) {
      if (w <= 0 || h <= 0) return '';
      var r = roundEnd ? Math.min(4, w / 2, h / 2) : 0;
      if (horizontal) {
        return (
          'M' +
          x +
          ',' +
          y +
          'H' +
          (x + w - r) +
          'Q' +
          (x + w) +
          ',' +
          y +
          ' ' +
          (x + w) +
          ',' +
          (y + r) +
          'V' +
          (y + h - r) +
          'Q' +
          (x + w) +
          ',' +
          (y + h) +
          ' ' +
          (x + w - r) +
          ',' +
          (y + h) +
          'H' +
          x +
          'Z'
        );
      }
      return (
        'M' +
        x +
        ',' +
        (y + h) +
        'V' +
        (y + r) +
        'Q' +
        x +
        ',' +
        y +
        ' ' +
        (x + r) +
        ',' +
        y +
        'H' +
        (x + w - r) +
        'Q' +
        (x + w) +
        ',' +
        y +
        ' ' +
        (x + w) +
        ',' +
        (y + r) +
        'V' +
        (y + h) +
        'Z'
      );
    }

    function render() {
      plotEl.textContent = '';
      if (!chart) return;
      var body = doc.body.classList;
      var dark = body.contains('vscode-dark') || body.contains('vscode-high-contrast');
      var colors = dark ? DARK : LIGHT;
      var ink = cssColor('--vscode-foreground', dark ? '#e0e0e0' : '#1f1f1f');
      var muted = cssColor('--vscode-descriptionForeground', dark ? '#a8a8a8' : '#616161');
      var surface = cssColor('--vscode-editor-background', dark ? '#1e1e1e' : '#ffffff');
      var gridInk = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)';
      var font = cssColor('--vscode-font-family', 'system-ui, sans-serif');

      var width = Math.max(320, plotEl.clientWidth || 800);
      if (chart.type === 'flame') {
        return renderFlame({ ink: ink, muted: muted, surface: surface, font: font, width: width });
      }
      if (isGraph()) {
        (chart.type === 'sequence' ? renderSequence : renderCallGraph)({
          dark: dark,
          colors: colors,
          ink: ink,
          muted: muted,
          surface: surface,
          font: font,
          width: width,
        });
        lightTour();
        if (graphPlace) {
          plotEl.scrollLeft = graphPlace.left;
          plotEl.scrollTop = graphPlace.top;
        }
        return;
      }
      if (chart.type === 'timeline') {
        return renderTimeline({
          colors: colors,
          ink: ink,
          muted: muted,
          surface: surface,
          gridInk: gridInk,
          font: font,
          width: width,
        });
      }
      var shown = shownSeries();
      var rows = order(shown);
      var many = chart.series.length > 1;
      // A narrow tab has no room beside the plot: the legend goes under it instead.
      var narrow = width < NARROW;
      var legendW = many && !narrow ? Math.min(240, 36 + CHAR * longest(chart.series)) : 0;
      var vertical = orientation === 'vertical';
      var pct = mode === 'percent';
      var grouped = mode === 'grouped';
      var valuesOf = function (r) {
        var row = chart.rows[r];
        var total = sum(
          shown.map(function (s) {
            return row.values[s] || 0;
          }),
        );
        return shown.map(function (s) {
          var v = Math.max(0, row.values[s] || 0);
          return pct ? (total > 0 ? (v / total) * 100 : 0) : v;
        });
      };
      var most = 0;
      rows.forEach(function (r) {
        var vs = valuesOf(r);
        most = Math.max(most, grouped ? Math.max.apply(null, vs.concat(0)) : sum(vs));
      });
      var ticks = pct ? [0, 25, 50, 75, 100] : niceTicks(most);
      var top = ticks[ticks.length - 1];
      var tickText = function (t) {
        return fmt(t) + (pct ? '%' : '');
      };
      var labels = rows.map(function (r) {
        return chart.rows[r].label;
      });

      var plotTop = chart.subtitle ? 70 : 52;
      // Named by aria-label, not a <title>: the browser shows a <title> as a tip over every bar.
      var svg = el('svg', {
        xmlns: NS,
        role: 'img',
        'aria-label': chart.title,
        'font-family': font,
        'font-size': 12,
      });
      el('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: surface }, svg);
      text(svg, 0, 24, chart.title, {
        'font-family': 'Georgia, "Times New Roman", serif',
        'font-size': 19,
        fill: ink,
      });
      if (chart.subtitle) text(svg, 0, 46, chart.subtitle, { fill: muted, 'font-size': 12.5 });

      var plot = el('g', {}, svg);
      var hits = el('g', {}, svg);
      var height;

      function hit(x, y, w, h, r) {
        var rect = el(
          'rect',
          { x: x, y: y, width: w, height: h, fill: 'transparent', 'data-row': r },
          hits,
        );
        if (chart.rows[r].opens) rect.setAttribute('class', 'opens');
        rect.addEventListener('mousemove', function (ev) {
          showTip(r, ev);
        });
        rect.addEventListener('mouseleave', hideTip);
        rect.addEventListener('click', function () {
          if (chart.rows[r].opens) vscode.postMessage({ command: 'open', index: r });
        });
      }

      if (chart.type === 'line') {
        height = drawLines(plot, hits, {
          shown: shown,
          width: width,
          legendW: legendW,
          plotTop: plotTop,
          colors: colors,
          ink: ink,
          muted: muted,
          gridInk: gridInk,
          surface: surface,
        });
      } else if (vertical) {
        var tickW = CHAR * longest(ticks.map(tickText)) + 10;
        var plotX = tickW;
        var plotW = width - legendW - plotX - 12;
        var plotH = 320;
        var n = Math.max(1, rows.length);
        var band = plotW / n;
        var labelChars = Math.min(24, longest(labels));
        var slant = labelChars * CHAR > band - 4;
        var every = slant ? Math.max(1, Math.ceil(15 / band)) : 1;
        var labelH = slant ? Math.ceil(labelChars * CHAR * 0.72) + 18 : 22;
        var y = function (v) {
          return plotTop + plotH - (top > 0 ? (v / top) * plotH : 0);
        };
        ticks.forEach(function (t) {
          el(
            'line',
            { x1: plotX, x2: plotX + plotW, y1: y(t), y2: y(t), stroke: t === 0 ? muted : gridInk },
            plot,
          );
          text(plot, plotX - 6, y(t) + 4, tickText(t), { 'text-anchor': 'end', fill: muted });
        });
        var barW = Math.min(56, band * 0.72);
        rows.forEach(function (r, j) {
          var x0 = plotX + j * band;
          var bx = x0 + (band - barW) / 2;
          var vs = valuesOf(r);
          if (grouped) {
            var sub = (barW - GAP * (vs.length - 1)) / Math.max(1, vs.length);
            vs.forEach(function (v, k) {
              var d = barPath(bx + k * (sub + GAP), y(v), sub, y(0) - y(v), true, false);
              if (d) el('path', { d: d, fill: colors[shown[k] % colors.length] }, plot);
            });
          } else {
            var acc = 0;
            var lastShown = -1;
            vs.forEach(function (v, k) {
              if (v > 0) lastShown = k;
            });
            vs.forEach(function (v, k) {
              if (v <= 0) return;
              var y1 = y(acc);
              var y2 = y(acc + v);
              var h = y1 - y2 - (acc > 0 ? GAP : 0);
              var d = barPath(bx, y2, barW, h, k === lastShown, false);
              if (d) el('path', { d: d, fill: colors[shown[k] % colors.length] }, plot);
              acc += v;
            });
            if (!pct && band >= 30 && rows.length <= 40 && acc > 0) {
              text(plot, x0 + band / 2, y(acc) - 5, fmt(acc), {
                'text-anchor': 'middle',
                fill: muted,
                'font-size': 11,
              });
            }
          }
          if (j % every === 0) {
            var lx = x0 + band / 2;
            var ly = plotTop + plotH + 15;
            var columnLabel = text(
              plot,
              lx,
              ly,
              clip(labels[j], 24),
              slant
                ? {
                    'text-anchor': 'end',
                    fill: ink,
                    transform: 'rotate(-45 ' + lx + ' ' + ly + ')',
                  }
                : { 'text-anchor': 'middle', fill: ink },
            );
            columnLabel.setAttribute('data-row', r);
          }
          hit(x0, plotTop, band, plotH + 6, r);
        });
        height = plotTop + plotH + labelH + 34;
      } else {
        var labelW = Math.min(28, longest(labels)) * CHAR + 12;
        var hx = labelW;
        var hw = width - legendW - hx - 56;
        var rowH = grouped ? Math.max(24, shown.length * 8 + 10) : 24;
        var barH = rowH - 10;
        var axisY = plotTop + 14;
        var y0 = axisY + 8;
        var x = function (v) {
          return hx + (top > 0 ? (v / top) * hw : 0);
        };
        ticks.forEach(function (t) {
          el(
            'line',
            {
              x1: x(t),
              x2: x(t),
              y1: y0,
              y2: y0 + rows.length * rowH,
              stroke: t === 0 ? muted : gridInk,
            },
            plot,
          );
          text(plot, x(t), axisY, tickText(t), { 'text-anchor': 'middle', fill: muted });
        });
        rows.forEach(function (r, j) {
          var ry = y0 + j * rowH;
          var by = ry + (rowH - barH) / 2;
          var vs = valuesOf(r);
          text(plot, hx - 8, ry + rowH / 2 + 4, clip(labels[j], 28), {
            'text-anchor': 'end',
            fill: ink,
            'data-row': r,
          });
          if (grouped) {
            var sub = (barH - GAP * (vs.length - 1)) / Math.max(1, vs.length);
            vs.forEach(function (v, k) {
              var d = barPath(x(0), by + k * (sub + GAP), x(v) - x(0), sub, true, true);
              if (d) el('path', { d: d, fill: colors[shown[k] % colors.length] }, plot);
            });
          } else {
            var acc = 0;
            var lastShown = -1;
            vs.forEach(function (v, k) {
              if (v > 0) lastShown = k;
            });
            vs.forEach(function (v, k) {
              if (v <= 0) return;
              var x1 = x(acc) + (acc > 0 ? GAP : 0);
              var d = barPath(x1, by, x(acc + v) - x1, barH, k === lastShown, true);
              if (d) el('path', { d: d, fill: colors[shown[k] % colors.length] }, plot);
              acc += v;
            });
            if (!pct && acc > 0) {
              text(plot, x(acc) + 6, ry + rowH / 2 + 4, fmt(acc), { fill: muted, 'font-size': 11 });
            }
          }
          hit(0, ry, hx + hw + 50, rowH, r);
        });
        height = y0 + rows.length * rowH + 40;
      }

      if (many && narrow) {
        height += drawLegend(svg, 0, height - 18, colors, ink, muted, width);
      } else if (many) {
        drawLegend(svg, width - legendW + 12, plotTop, colors, ink, muted);
      }
      var credit = 'Jasper Assistant' + (when ? ' \u00b7 ' + when : '');
      if (narrow) height += 16;
      text(svg, 0, height - (narrow ? 26 : 10), source ? 'Source: ' + source : '', {
        fill: muted,
        'font-size': 11,
      });
      text(svg, narrow ? 0 : width, height - 10, credit, {
        'text-anchor': narrow ? 'start' : 'end',
        fill: muted,
        'font-size': 11,
      });
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      plotEl.appendChild(svg);
    }

    /** The flame graph: the profiled code as the full width, each method under (or, rising, over)
     *  what called it, as wide as its share of the samples. A click zooms into a method; the path
     *  back out is above the graph. */
    function renderFlame(c) {
      var nodes = chart.nodes;
      var root = flameRoot < nodes.length ? flameRoot : 0;
      var rowH = 20;
      var barH = 18;
      var svg = el('svg', {
        xmlns: NS,
        role: 'img',
        'aria-label': chart.title,
        'font-family': c.font,
        'font-size': 12,
      });
      el('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: c.surface }, svg);
      text(svg, 0, 24, chart.title, {
        'font-family': 'Georgia, "Times New Roman", serif',
        'font-size': 19,
        fill: c.ink,
      });
      var stats = fmt(chart.samples) + ' samples in ' + fmt(chart.ms) + ' ms';
      text(svg, 0, 46, (chart.subtitle ? chart.subtitle + ' \u00b7 ' : '') + stats, {
        fill: c.muted,
        'font-size': 12.5,
      });

      // The path from the whole run to the method zoomed into, each step clickable.
      var path = [];
      for (var at = root; at >= 0; at = flameParent[at]) path.unshift(at);
      var crumbs = el('g', { class: 'crumbs' }, svg);
      var cx = 0;
      path.forEach(function (i, k) {
        var label = k === 0 ? 'Whole run' : clip(nodes[i].name, 40);
        var t = text(crumbs, cx, 70, label, {
          fill: i === root ? c.ink : c.muted,
          class: i === root ? '' : 'crumb',
          'data-node': i,
        });
        if (i !== root) {
          t.addEventListener('click', function () {
            flameRoot = i;
            render();
          });
        }
        cx += label.length * CHAR + 6;
        if (k < path.length - 1) {
          text(crumbs, cx, 70, '\u203a', { fill: c.muted });
          cx += 14;
        }
      });

      var plotTop = 84;
      var rootNode = nodes[root];
      var placed = [];
      if (!rootNode) {
        text(svg, 0, plotTop + 14, 'The profiler took no samples.', { fill: c.muted });
        svg.setAttribute('width', c.width);
        svg.setAttribute('height', plotTop + 40);
        plotEl.appendChild(svg);
        return;
      }
      var deepest = 0;
      (function place(i, x, w, level) {
        if (w < 1) return;
        placed.push({ i: i, x: x, w: w, level: level });
        if (level > deepest) deepest = level;
        var kx = x;
        flameKids[i].forEach(function (k) {
          var kw = rootNode.total > 0 ? (w * nodes[k].total) / Math.max(1, nodes[i].total) : 0;
          place(k, kx, kw, level + 1);
          kx += kw;
        });
      })(root, 0, c.width, 0);
      var rows = deepest + 1;
      var yOf = function (level) {
        return plotTop + (flameDown ? level : rows - 1 - level) * rowH;
      };
      var frames = el('g', {}, svg);
      placed.forEach(function (p) {
        var n = nodes[p.i];
        var share = n.total > 0 ? n.self / n.total : 0;
        var step = Math.min(RAMP.length - 1, Math.floor(share * RAMP.length));
        var g = el('g', { class: 'frame', 'data-node': p.i }, frames);
        var w = p.w > 3 ? p.w - GAP : p.w;
        el('rect', { x: p.x, y: yOf(p.level), width: w, height: barH, rx: 2, fill: RAMP[step] }, g);
        var room = Math.floor((w - 8) / CHAR);
        if (room >= 3) {
          // The share of the whole run follows the name only when both fit: the name is never cut
          // to make room for it, and the hover still gives both shares.
          var withShare = n.name + '  ' + runShare(n.total);
          text(
            g,
            p.x + 4,
            yOf(p.level) + 13,
            withShare.length <= room ? withShare : clip(n.name, room),
            {
              fill: step >= 3 ? '#ffffff' : '#0b0b0b',
              'font-size': 11.5,
            },
          );
        }
        g.addEventListener('mousemove', function (ev) {
          showFlameTip(p.i, ev);
        });
        g.addEventListener('mouseleave', hideTip);
        g.addEventListener('click', function () {
          if (p.i === root) return;
          flameRoot = p.i;
          hideTip();
          render();
        });
        g.addEventListener('dblclick', function () {
          if (n.method) vscode.postMessage({ command: 'open', index: p.i });
          else if (n.depth === 0 && chart.code) {
            codeBox.open = true;
            if (codeBox.scrollIntoView) codeBox.scrollIntoView({ block: 'nearest' });
          }
        });
      });

      var height = plotTop + rows * rowH + 14;
      // What the colour means, since no legend of series names says it.
      var key = el('g', { class: 'flame-key' }, svg);
      text(key, 0, height + 10, 'Time in the method itself:', { fill: c.muted, 'font-size': 11 });
      var kx0 = 26 * 6.2;
      text(key, kx0, height + 10, 'little', { fill: c.muted, 'font-size': 11 });
      RAMP.forEach(function (color, k) {
        el(
          'rect',
          { x: kx0 + 34 + k * 16, y: height + 1, width: 14, height: 11, rx: 2, fill: color },
          key,
        );
      });
      text(key, kx0 + 34 + RAMP.length * 16 + 4, height + 10, 'most', {
        fill: c.muted,
        'font-size': 11,
      });
      height += 40;
      text(svg, 0, height - 10, source ? 'Source: ' + source : '', {
        fill: c.muted,
        'font-size': 11,
      });
      text(svg, c.width, height - 10, 'Jasper Assistant' + (when ? ' \u00b7 ' + when : ''), {
        'text-anchor': 'end',
        fill: c.muted,
        'font-size': 11,
      });
      svg.setAttribute('width', c.width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + c.width + ' ' + height);
      plotEl.appendChild(svg);
    }

    /** Where each of a call graph's places goes, laid `across` (callers left of what they call)
     *  or down (callers above): a box per method, a point per waypoint, each layer centred. */
    function placeGraph(layout, boxW, boxH, across) {
      var mainGap = across ? 64 : 44;
      var crossGap = across ? 14 : 16;
      var mainSize = function (i) {
        return i < boxW.length ? (across ? boxW[i] : boxH[i]) : 0;
      };
      var crossSize = function (i) {
        return i < boxW.length ? (across ? boxH[i] : boxW[i]) : 6;
      };
      var crossLen = layout.layers.map(function (ids) {
        return ids.reduce(function (a, i) {
          return a + crossSize(i) + crossGap;
        }, -crossGap);
      });
      var widest = Math.max.apply(null, crossLen);
      var spots = [];
      var bands = [];
      var main = 0;
      layout.layers.forEach(function (ids, l) {
        var thick = Math.max.apply(null, ids.map(mainSize).concat([6]));
        bands.push({ lo: main, hi: main + thick });
        var cross = (widest - crossLen[l]) / 2;
        ids.forEach(function (i) {
          var m = main + (thick - mainSize(i)) / 2;
          var w = across ? mainSize(i) : crossSize(i);
          var h = across ? crossSize(i) : mainSize(i);
          spots[i] = across ? { x: m, y: cross, w: w, h: h } : { x: cross, y: m, w: w, h: h };
          cross += crossSize(i) + crossGap;
        });
        main += thick + mainGap;
      });
      var length = main - mainGap;
      return {
        spots: spots,
        bands: bands,
        width: across ? length : widest,
        height: across ? widest : length,
      };
    }

    /** The call graph: a box per method, class over selector, placed by graphLayout; an arrow
     *  from each caller to what it calls, a call back looping round outside the boxes. */
    function renderCallGraph(c) {
      var view = drawnGraph();
      var nodes = view.nodes;
      var calls = view.calls;
      var layout = graphLayout(nodes.length, calls);
      var parts = nodes.map(function (n) {
        if (n.lines) return { cls: n.lines[0], sel: n.lines[1] };
        // The first `>>`: a selector may hold one (`Behavior>>>>`, `Number>>>=`), a class never.
        var cut = n.name.indexOf('>>');
        return { cls: n.name.slice(0, cut), sel: n.name.slice(cut + 2) };
      });
      var rows = nodes.map(function (n, i) {
        return boxRows(n, view.at[i]);
      });
      var boxW = parts.map(function (p, i) {
        var longestRow = longest(
          rows[i].map(function (row) {
            return row.text;
          }),
        );
        var state = nodes[i].box ? STATE_WORDS[nodes[i].box.state] : '';
        var head = Math.max(p.cls.length + (state ? state.length + 2 : 0), p.sel.length);
        return Math.min(240, Math.max(90, 20 + CHAR * Math.max(head, longestRow)));
      });
      var boxH = rows.map(function (list) {
        return 38 + (list.length ? list.length * ROW + 8 : 0);
      });
      var anyBack = layout.back.some(function (b) {
        return b;
      });
      // Each call back gets its own lane round the outside and its own line in the gaps, so two
      // of them never share a line and leave the reader guessing which goes where.
      var LANE = 8;
      var lanes = [];
      var laneCount = 0;
      calls.forEach(function (call, k) {
        if (layout.back[k] && call.from !== call.to) lanes[k] = laneCount++;
      });
      var loop = anyBack ? 44 + LANE * Math.max(0, laneCount - 1) : 0;
      var acrossFit = placeGraph(layout, boxW, boxH, true);
      var downFit = placeGraph(layout, boxW, boxH, false);
      var across =
        graphDir !== null
          ? graphDir === 'across'
          : chart.classes
            ? // A superclass reads best above its subclasses.
              downFit.width + loop > c.width && acrossFit.width < downFit.width + loop
            : acrossFit.width <= c.width || acrossFit.width < downFit.width + loop;
      setPressed('data-graphdir', across ? 'across' : 'down');
      lastAcross = across;
      var fit = across ? acrossFit : downFit;
      var plotTop = 72 + (across ? 0 : 6);
      // Across, a call back runs into the first layer from the left and out of the last to the
      // right, and a call to itself loops past its box: room on both sides for them.
      var left = across && anyBack ? 32 : 0;
      var spots = fit.spots.map(function (p) {
        return { x: p.x + left, y: p.y + plotTop, w: p.w, h: p.h };
      });
      var bands = fit.bands.map(function (b) {
        return across ? { lo: b.lo + left, hi: b.hi + left } : b;
      });
      var width = Math.max(c.width, fit.width + (across ? left + (anyBack ? 30 : 0) : loop) + 4);
      // A call back from the last layer runs through the gap past it: room for that too.
      var plotBottom = plotTop + fit.height + (across ? loop : anyBack ? 32 : 0);

      var svg = el('svg', {
        xmlns: NS,
        role: 'img',
        'aria-label': chart.title,
        'font-family': c.font,
        'font-size': 12,
      });
      el('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: c.surface }, svg);
      text(svg, 0, 24, chart.title, {
        'font-family': 'Georgia, "Times New Roman", serif',
        'font-size': 19,
        fill: c.ink,
      });
      var leftOut = view.testsLeftOut
        ? '; ' +
          view.testsLeftOut +
          (view.testsLeftOut === 1 ? ' test class' : ' test classes') +
          ' not shown'
        : '';
      var counts = chart.counts || fmt(nodes.length) + ' methods, ' + fmt(calls.length) + ' calls';
      text(svg, 0, 46, (chart.subtitle ? chart.subtitle + ' · ' : '') + counts + leftOut, {
        fill: c.muted,
        'font-size': 12.5,
      });
      var defs = el('defs', {}, svg);
      var arrow = function (id, color) {
        var m = el(
          'marker',
          {
            id: id,
            viewBox: '0 0 10 10',
            refX: 9,
            refY: 5,
            markerWidth: 7,
            markerHeight: 7,
            orient: 'auto',
          },
          defs,
        );
        el('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }, m);
      };
      arrow('cg-arrow', c.muted);
      arrow('cg-arrow-on', c.colors[0]);
      arrow('cg-arrow-unfound', c.colors[1]);
      var triangle = function (id, color) {
        var m = el(
          'marker',
          {
            id: id,
            viewBox: '0 0 12 12',
            refX: 11,
            refY: 6,
            markerWidth: 11,
            markerHeight: 11,
            orient: 'auto-start-reverse',
          },
          defs,
        );
        el('path', { d: 'M1,1 L11,6 L1,11 z', fill: c.surface, stroke: color }, m);
      };
      // Three prongs spreading onto the box: it holds many of them.
      var prongs = function (id, color) {
        var m = el(
          'marker',
          {
            id: id,
            viewBox: '0 0 14 14',
            refX: 13,
            refY: 7,
            markerWidth: 18,
            markerHeight: 18,
            markerUnits: 'userSpaceOnUse',
            orient: 'auto',
          },
          defs,
        );
        el(
          'path',
          {
            d: 'M1,7 L13,1 M1,7 L13,7 M1,7 L13,13',
            fill: 'none',
            stroke: color,
            'stroke-width': 1.5,
          },
          m,
        );
      };
      prongs('cg-many', c.colors[1]);
      prongs('cg-many-on', c.colors[0]);
      triangle('cg-super', c.ink);
      triangle('cg-super-on', c.colors[0]);
      // How a line is drawn: what it means, and whether the box under the pointer is at its end.
      var look = function (call, lit) {
        if (call.link === 'inherits') {
          return {
            stroke: lit ? c.colors[0] : c.ink,
            'marker-start': 'url(#' + (lit ? 'cg-super-on' : 'cg-super') + ')',
          };
        }
        var dashed = call.link === 'holds' || !call.found;
        var end = dashed ? 'cg-arrow-unfound' : 'cg-arrow';
        if (lit) end = 'cg-arrow-on';
        if (call.link === 'holds' && call.many) end = lit ? 'cg-many-on' : 'cg-many';
        return {
          stroke: lit ? c.colors[0] : dashed ? c.colors[1] : c.muted,
          'marker-end': 'url(#' + end + ')',
          'stroke-dasharray': dashed ? '5 4' : undefined,
        };
      };
      var dress = function (line, call, lit) {
        var as = look(call, lit);
        Object.keys(as).forEach(function (name) {
          if (as[name] !== undefined) line.setAttribute(name, as[name]);
        });
        line.setAttribute('stroke-width', lit ? 2.2 : 1.3);
      };

      var pt = function (x, y) {
        return x + ',' + y;
      };
      // Where a call leaves a place and where it enters one, on the edges facing along the layers.
      var exitOf = function (i) {
        var p = spots[i];
        if (i >= nodes.length) {
          var band = bands[layout.layer[i]];
          return across
            ? { x: band.hi, y: p.y + p.h / 2 }
            : { x: p.x + p.w / 2, y: band.hi + plotTop };
        }
        return across ? { x: p.x + p.w, y: p.y + p.h / 2 } : { x: p.x + p.w / 2, y: p.y + p.h };
      };
      var entryOf = function (i) {
        var p = spots[i];
        if (i >= nodes.length) {
          var band = bands[layout.layer[i]];
          return across
            ? { x: band.lo, y: p.y + p.h / 2 }
            : { x: p.x + p.w / 2, y: band.lo + plotTop };
        }
        return across ? { x: p.x, y: p.y + p.h / 2 } : { x: p.x + p.w / 2, y: p.y };
      };
      // In a class diagram each line meets a box at a place of its own along its edge, in the
      // order of where the lines go, so the end that says one or many is not drawn over another.
      // A superclass's subclasses share one.
      var ports = {};
      if (chart.classes) {
        var sides = {};
        var meet = function (side, i, k, group, towards) {
          var at = (sides[side + i] = sides[side + i] || { box: i, side: side, ends: [] });
          var same = at.ends.find(function (e) {
            return e.group === group;
          });
          if (same) same.calls.push(k);
          else at.ends.push({ group: group, calls: [k], towards: towards });
        };
        var middle = function (i) {
          var p = spots[i];
          return across ? p.y + p.h / 2 : p.x + p.w / 2;
        };
        calls.forEach(function (call, k) {
          if (call.from === call.to) return;
          var route = layout.route[k];
          // A line back loops round past the last box: it meets the edge nearest that side.
          var back = layout.back[k];
          meet(
            'out',
            call.from,
            k,
            call.link === 'inherits' ? 'subclasses' : k,
            back ? Infinity : middle(route[1]),
          );
          meet('in', call.to, k, k, back ? Infinity : middle(route[route.length - 2]));
        });
        Object.keys(sides).forEach(function (name) {
          var at = sides[name];
          var p = spots[at.box];
          var edge = across ? p.h : p.w;
          var step = Math.min(26, edge / (at.ends.length + 1));
          at.ends.sort(function (a, b) {
            return a.towards === b.towards ? 0 : a.towards - b.towards;
          });
          at.ends.forEach(function (end, n) {
            var offset = edge / 2 + step * (n - (at.ends.length - 1) / 2);
            end.calls.forEach(function (k) {
              ports[at.side + k] = (across ? p.y : p.x) + offset;
            });
          });
        });
      }
      var atPort = function (point, side, k) {
        var port = ports[side + k];
        if (port === undefined) return point;
        return across ? { x: point.x, y: port } : { x: port, y: point.y };
      };
      // A line through `points`, each corner rounded.
      var corners = function (points) {
        var d = 'M' + pt(points[0][0], points[0][1]);
        for (var q = 1; q < points.length - 1; q++) {
          var p0 = points[q - 1];
          var p1 = points[q];
          var p2 = points[q + 1];
          var r = Math.min(
            8,
            Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 2,
            Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2,
          );
          var toward = function (from, to) {
            var len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
            return [
              from[0] + ((to[0] - from[0]) * r) / len,
              from[1] + ((to[1] - from[1]) * r) / len,
            ];
          };
          var inAt = toward(p1, p0);
          var outAt = toward(p1, p2);
          d += ' L' + pt(inAt[0], inAt[1]) + ' Q' + pt(p1[0], p1[1]) + ' ' + pt(outAt[0], outAt[1]);
        }
        var last = points[points.length - 1];
        return d + ' L' + pt(last[0], last[1]);
      };
      var curve = function (a, b) {
        if (across) {
          var mx = (b.x - a.x) / 2;
          return ' C' + pt(a.x + mx, a.y) + ' ' + pt(b.x - mx, b.y) + ' ' + pt(b.x, b.y);
        }
        var my = (b.y - a.y) / 2;
        return ' C' + pt(a.x, a.y + my) + ' ' + pt(b.x, b.y - my) + ' ' + pt(b.x, b.y);
      };
      var callPath = function (call, k) {
        var a = spots[call.from];
        var b = spots[call.to];
        if (call.from === call.to) {
          var cx = a.x + a.w;
          return (
            'M' +
            pt(cx - 16, a.y) +
            ' C' +
            pt(cx - 10, a.y - 24) +
            ' ' +
            pt(cx + 26, a.y - 12) +
            ' ' +
            pt(cx, a.y + 10)
          );
        }
        // A call back runs only through the gaps: out of the caller into the gap past its layer,
        // round the outside of the graph, and into the callee from the gap before its layer.
        if (layout.back[k]) {
          var from = bands[layout.layer[call.from]];
          var to = bands[layout.layer[call.to]];
          var lane = lanes[k];
          var gap = 10 + 6 * (lane % 4);
          if (across) {
            var low = plotTop + fit.height + 30 + LANE * lane;
            var ay = ports['out' + k] || a.y + a.h * 0.75;
            var by = ports['in' + k] || b.y + b.h * 0.75;
            return corners([
              [a.x + a.w, ay],
              [from.hi + gap, ay],
              [from.hi + gap, low],
              [to.lo - gap, low],
              [to.lo - gap, by],
              [b.x, by],
            ]);
          }
          // Left of the three-quarter mark, clear of a call to itself at the box's corner.
          var right = fit.width + 30 + LANE * lane;
          var ax = ports['out' + k] || a.x + a.w * 0.65;
          var bx = ports['in' + k] || b.x + b.w * 0.65;
          return corners([
            [ax, a.y + a.h],
            [ax, from.hi + plotTop + gap],
            [right, from.hi + plotTop + gap],
            [right, to.lo + plotTop - gap],
            [bx, to.lo + plotTop - gap],
            [bx, b.y],
          ]);
        }
        var route = layout.route[k];
        var at = atPort(exitOf(route[0]), 'out', k);
        var d = 'M' + pt(at.x, at.y);
        for (var r = 1; r < route.length; r++) {
          var into = entryOf(route[r]);
          if (r === route.length - 1) into = atPort(into, 'in', k);
          d += curve(at, into);
          at = exitOf(route[r]);
          if (r < route.length - 1) d += ' L' + pt(at.x, at.y);
        }
        return d;
      };

      var edges = el('g', { class: 'calls' }, svg);
      var edgeEls = calls.map(function (call, k) {
        var d = callPath(call, k);
        var g = el(
          'g',
          {
            class: 'call',
            'data-call': k,
            'data-from': view.at[call.from],
            'data-to': view.at[call.to],
          },
          edges,
        );
        var line = el(
          'path',
          {
            d: d,
            fill: 'none',
          },
          g,
        );
        dress(line, call, false);
        // A wide, clear stroke over the thin one, so an arrow is easy to hover.
        el('path', { d: d, fill: 'none', stroke: 'transparent', 'stroke-width': 10 }, g);
        g.addEventListener('mousemove', function (ev) {
          if (!dragged) showCallTip(view.callAt[k], ev);
        });
        g.addEventListener('mouseenter', function () {
          if (dragged) return;
          light(function (_, other) {
            return other === k;
          });
          outline(call.from, true);
          outline(call.to, true);
        });
        g.addEventListener('mouseleave', function () {
          light();
          outline(call.from, false);
          outline(call.to, false);
          hideTip();
        });
        return line;
      });

      // Pick out the lines `mine` answers true for, fading the rest; without it, none.
      var light = function (mine) {
        calls.forEach(function (call, k) {
          var lit = !!mine && mine(call, k);
          dress(edgeEls[k], call, lit);
          edgeEls[k].setAttribute('opacity', mine && !lit ? 0.35 : 1);
        });
      };
      var frames = [];
      var outline = function (i, on) {
        var frame = frames[i];
        frame.el.setAttribute('stroke-width', on ? 2.5 : frame.width);
      };
      var scale = measureScale(c);
      var boxes = el('g', {}, svg);
      nodes.forEach(function (n, i) {
        var p = spots[i];
        var start = layout.layer[i] === 0;
        var folded = view.at[i] < 0;
        var g = el(
          'g',
          folded
            ? { class: 'method opens fold' }
            : { class: 'method opens', 'data-node': view.at[i] },
          boxes,
        );
        var frame = el(
          'rect',
          {
            x: p.x,
            y: p.y,
            width: p.w,
            height: p.h,
            rx: 4,
            fill: c.surface,
            stroke: c.colors[0],
            'stroke-width': start ? 2 : 1,
          },
          g,
        );
        var state = n.box && n.box.state;
        var tint = c.colors[STATE_COLORS[state] || 0];
        if (n.box) {
          frame.setAttribute('stroke', tint);
          frame.setAttribute('stroke-width', 1);
        }
        frames[i] = { el: frame, width: frame.getAttribute('stroke-width') };
        if (folded || state === 'deleted') frame.setAttribute('stroke-dasharray', '4 3');
        el('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: 4, fill: tint, opacity: 0.1 }, g);
        var heat = folded ? null : measureColor(scale, boxMeasure(n).value);
        if (heat) {
          el(
            'rect',
            { x: p.x, y: p.y, width: p.w, height: p.h, rx: 4, fill: heat, opacity: 0.22 },
            g,
          );
          el(
            'rect',
            { class: 'heat', x: p.x, y: p.y, width: 6, height: p.h, rx: 3, fill: heat },
            g,
          );
        }
        if (STATE_WORDS[state]) {
          text(g, p.x + p.w - 8, p.y + 15, STATE_WORDS[state], {
            'text-anchor': 'end',
            fill: c.ink,
            'font-size': 11,
            'font-style': 'italic',
          });
        }
        var room = Math.floor((p.w - 16) / CHAR);
        text(g, p.x + 8, p.y + 15, clip(parts[i].cls, room), { fill: c.muted, 'font-size': 11 });
        text(g, p.x + 8, p.y + 30, clip(parts[i].sel, room), {
          fill: c.ink,
          'font-weight': 600,
        });
        if (rows[i].length) {
          el(
            'path',
            {
              d: 'M' + p.x + ',' + (p.y + 38) + ' h' + p.w,
              stroke: tint,
              'stroke-width': 1,
              opacity: 0.6,
            },
            g,
          );
        }
        rows[i].forEach(function (row, k) {
          var inset = row.kind === 'method' ? 20 : 8;
          var rowHeat = row.measured && measureColor(scale, measureOf(row.measured));
          if (rowHeat) {
            el(
              'rect',
              {
                class: 'heat',
                x: p.x + 9,
                y: p.y + 38 + ROW * (k + 1) - 9,
                width: 8,
                height: 8,
                rx: 2,
                fill: rowHeat,
              },
              g,
            );
          }
          var line = text(g, p.x + inset, p.y + 38 + ROW * (k + 1), clip(row.text, room), {
            fill: row.kind === 'var' ? c.ink : c.muted,
            'font-size': 11.5,
          });
          if (row.kind !== 'toggle') return;
          // The whole line takes the click, not just its letters.
          var hit = el(
            'rect',
            {
              class: 'show-methods',
              'data-methods-of': view.at[i],
              x: p.x,
              y: p.y + 38 + ROW * k + 2,
              width: p.w,
              height: ROW + 2,
              fill: 'transparent',
            },
            g,
          );
          hit.addEventListener('click', function (ev) {
            ev.stopPropagation();
            if (dragged) return;
            unfoldedBoxes[view.at[i]] = !unfoldedBoxes[view.at[i]];
            refold();
          });
          line.setAttribute('pointer-events', 'none');
        });
        g.addEventListener('mouseenter', function () {
          light(function (call) {
            return call.from === i || call.to === i;
          });
        });
        g.addEventListener('mousemove', function (ev) {
          if (dragged) return;
          if (folded) showFoldTip(n, ev);
          else showNodeTip(view.at[i], ev);
        });
        g.addEventListener('mouseleave', function () {
          light();
          hideTip();
        });
        g.addEventListener('click', function () {
          if (dragged) return;
          if (!folded) return vscode.postMessage({ command: 'open', index: view.at[i] });
          view.runs[i].forEach(function (k) {
            delete foldedNodes[k];
          });
          refold();
        });
      });
      grabToMove(svg);

      var height = plotBottom + 30;
      var key = el('g', { class: 'graph-key' }, svg);
      if (chart.classes) {
        var keyAt = 0;
        LINK_KEY.forEach(function (entry) {
          var drawn = calls.some(function (call) {
            return call.link === entry[0] && (entry[2] === undefined || !!call.many === entry[2]);
          });
          if (!drawn) return;
          var sample = el('path', { d: 'M' + keyAt + ',' + height + ' h28', fill: 'none' }, key);
          // Its arrowhead on the right, as its words read.
          if (entry[0] === 'inherits')
            sample.setAttribute('d', 'M' + (keyAt + 28) + ',' + height + ' h-28');
          dress(sample, { link: entry[0], many: entry[2], found: true }, false);
          text(key, keyAt + 34, height + 4, entry[1], { fill: c.muted, 'font-size': 11 });
          keyAt += 34 + 6.2 * entry[1].length + 22;
        });
        width = Math.max(width, keyAt);
      } else {
        el(
          'path',
          { d: 'M0,' + height + ' L28,' + height, stroke: c.muted, 'marker-end': 'url(#cg-arrow)' },
          key,
        );
        text(key, 34, height + 4, chart.edgeWord || 'calls', { fill: c.muted, 'font-size': 11 });
        if (
          calls.some(function (call) {
            return !call.found;
          })
        ) {
          el(
            'path',
            {
              d: 'M80,' + height + ' L108,' + height,
              stroke: c.colors[1],
              'stroke-dasharray': '5 4',
              'marker-end': 'url(#cg-arrow-unfound)',
            },
            key,
          );
          text(key, 114, height + 4, "not found in the caller's code", {
            fill: c.muted,
            'font-size': 11,
          });
        }
      }
      if (colourBy) {
        height += 26;
        width = Math.max(width, drawMeasureKey(svg, height, scale, c));
      }
      height += 40;
      var narrow = c.width < NARROW;
      if (narrow) height += 16;
      text(svg, 0, height - (narrow ? 26 : 10), source ? 'Source: ' + source : '', {
        fill: c.muted,
        'font-size': 11,
      });
      text(
        svg,
        narrow ? 0 : c.width,
        height - 10,
        'Jasper Assistant' + (when ? ' · ' + when : ''),
        { 'text-anchor': narrow ? 'start' : 'end', fill: c.muted, 'font-size': 11 },
      );
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      plotEl.appendChild(svg);
      showGraphZoom();
    }

    // The tour stop lit, by its place in chart.tour; ALL_STOPS lights them all; null, no tour.
    var ALL_STOPS = -1;
    var tourAt = null;
    var tourBarEl = doc.getElementById('tourBar');
    var tourBackEl = doc.getElementById('tourBack');
    var tourNextEl = doc.getElementById('tourNext');
    var tourAllEl = doc.getElementById('tourAll');

    /** The places the tour lights now: boxes of a call graph or class diagram, arrows of a
     *  sequence diagram. */
    function tourLit() {
      var lit = {};
      chart.tour.forEach(function (stop, k) {
        if (tourAt === ALL_STOPS || tourAt === k) {
          stop.lit.forEach(function (i) {
            lit[i] = true;
          });
        }
      });
      return lit;
    }

    /** Dim all but what the tour lights, and say where it is in the bar. */
    function lightTour() {
      var svg = plotEl.querySelector('svg');
      var touring = tourAt !== null && !!chart.tour;
      tourBarEl.hidden = !touring;
      if (!svg) return;
      svg.classList.toggle('touring', touring);
      svg.classList.toggle('all-stops', touring && tourAt === ALL_STOPS);
      if (!touring) return;
      var lit = tourLit();
      var seq = chart.type === 'sequence';
      var lanes = {};
      plotEl.querySelectorAll(seq ? 'g.step[data-node]' : 'g.method').forEach(function (g) {
        var on = !!lit[g.getAttribute('data-node')];
        g.classList.toggle('lit', on);
        if (on && seq) {
          var step = chart.steps[Number(g.getAttribute('data-node'))];
          lanes[step.from] = true;
          lanes[step.to] = true;
        }
      });
      plotEl.querySelectorAll('g.call').forEach(function (g) {
        g.classList.toggle(
          'lit',
          !!lit[g.getAttribute('data-from')] && !!lit[g.getAttribute('data-to')],
        );
      });
      plotEl.querySelectorAll('g.lane').forEach(function (g) {
        g.classList.toggle('lit', !!lanes[g.getAttribute('data-lane-index')]);
      });
      var n = chart.tour.length;
      var all = tourAt === ALL_STOPS;
      var unit = seq ? 'step' : 'stop';
      tourBackEl.disabled = !all && tourAt === 0;
      tourNextEl.disabled = !all && tourAt === n - 1;
      tourAllEl.setAttribute('aria-pressed', String(all));
      doc.getElementById('tourCount').textContent = all
        ? 'All ' + n + ' ' + unit + (n === 1 ? '' : 's')
        : unit.charAt(0).toUpperCase() + unit.slice(1) + ' ' + (tourAt + 1) + ' of ' + n;
      var stop = all ? null : chart.tour[tourAt];
      doc.getElementById('tourText').textContent = all
        ? seq
          ? 'Where it happens: ' + answerStops()
          : chart.tour
              .map(function (s, k) {
                return k + 1 + '. ' + s.at;
              })
              .join(' \u00b7 ')
        : (stop.answer ? 'Where it happens: ' : '') + stop.at + (stop.note ? ': ' + stop.note : '');
    }

    /** The steps that answer the question, by number and method. */
    function answerStops() {
      return chart.tour
        .map(function (s, k) {
          return s.answer ? 'step ' + (k + 1) + ', ' + s.at : null;
        })
        .filter(Boolean)
        .join(' \u00b7 ');
    }

    /** Zoom and scroll so what the tour lights fills most of the tab, never past full size. */
    function frameTour() {
      var view = plotEl.getBoundingClientRect();
      var box = null;
      plotEl.querySelectorAll('svg.touring .lit[data-node]').forEach(function (g) {
        var r = g.getBoundingClientRect();
        box = box
          ? {
              left: Math.min(box.left, r.left),
              top: Math.min(box.top, r.top),
              right: Math.max(box.right, r.right),
              bottom: Math.max(box.bottom, r.bottom),
            }
          : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      });
      if (!box || box.right <= box.left || !plotEl.clientWidth) return;
      var x = (box.left - view.left + plotEl.scrollLeft) / graphZoom;
      var y = (box.top - view.top + plotEl.scrollTop) / graphZoom;
      var w = (box.right - box.left) / graphZoom;
      var h = (box.bottom - box.top) / graphZoom;
      var room = 0.8;
      var scale = Math.min(1, (plotEl.clientWidth * room) / w, (plotEl.clientHeight * room) / h);
      graphFitting = false;
      graphZoom = Math.max(ZOOM_LEAST, Math.round(scale * 1000) / 1000);
      showGraphZoom();
      var left = x * graphZoom - plotEl.scrollLeft;
      var top = y * graphZoom - plotEl.scrollTop;
      if (left < 0 || left + w * graphZoom > plotEl.clientWidth) {
        plotEl.scrollLeft = (x + w / 2) * graphZoom - plotEl.clientWidth / 2;
      }
      if (top < 0 || top + h * graphZoom > plotEl.clientHeight) {
        plotEl.scrollTop = (y + h / 2) * graphZoom - plotEl.clientHeight / 2;
      }
    }

    /** Unfold the boxes, and show the test classes, that the tour lights now, so it never lights
     *  a box that is not drawn. Answers whether anything changed. */
    function revealTour() {
      var changed = false;
      Object.keys(tourLit()).forEach(function (i) {
        if (foldedNodes[i]) {
          delete foldedNodes[i];
          changed = true;
        }
        if (chart.nodes[i] && chart.nodes[i].test && !showTests && !allTests()) {
          showTests = true;
          testsEl.setAttribute('aria-pressed', 'true');
          changed = true;
        }
      });
      return changed;
    }

    /** Go to stop `k`. A sequence diagram's stops are its steps: it scrolls only, keeping the
     *  user's zoom, and tells the list of steps to follow. */
    function goToStop(k) {
      tourAt = k;
      if (chart.type !== 'sequence' && revealTour()) refold();
      lightTour();
      if (chart.type !== 'sequence') return frameTour();
      if (k === ALL_STOPS) return;
      lightStep(k);
      vscode.postMessage({ command: 'stepPicked', index: k });
    }

    tourBackEl.addEventListener('click', function () {
      goToStop(tourAt === ALL_STOPS ? chart.tour.length - 1 : Math.max(0, tourAt - 1));
    });
    tourNextEl.addEventListener('click', function () {
      goToStop(tourAt === ALL_STOPS ? 0 : Math.min(chart.tour.length - 1, tourAt + 1));
    });
    tourAllEl.addEventListener('click', function () {
      goToStop(tourAt === ALL_STOPS ? 0 : ALL_STOPS);
    });

    /** The key to a graph's colouring on the line at `y`: the colours with the numbers they
     *  stand for, or that the measures are being read, or why they could not be. Answers how
     *  wide it is. */
    function drawMeasureKey(svg, y, scale, c) {
      var key = el('g', { class: 'measure-key' }, svg);
      var head = colourWords() + ':';
      text(key, 0, y + 4, head, { fill: c.ink, 'font-size': 11 });
      var x = 8 + 6.2 * head.length;
      var say = function (words) {
        text(key, x, y + 4, words, { fill: c.muted, 'font-size': 11 });
        return x + 6.2 * words.length;
      };
      if (measuring) return say('reading from the stone…');
      if (measureError) return say('could not be read: ' + measureError);
      if (!scale) return x;
      if (!anyMeasured()) return say('nothing was read');
      if (scale.most === 0) return say('the method history could not be read');
      var swatch = function (color) {
        el('rect', { x: x, y: y - 5, width: 14, height: 10, rx: 2, fill: color }, key);
        x += 16;
      };
      if (colourBy === 'unsent') {
        swatch(scale.colors[0]);
        return say(" no senders found (a perform: of a built-up selector isn't seen)");
      }
      var unit = colourBy === 'changes' ? 'versions' : 'lines';
      if (scale.most <= 1) return say('every method has 1 ' + unit.replace(/s$/, ''));
      x = say('2') + 4;
      scale.colors.forEach(swatch);
      return say(fmt(scale.most) + ' ' + unit + '; uncoloured: 1');
    }

    /** Whether the chart is drawn as boxes and arrows the user zooms and drags. */
    function isGraph() {
      return !!chart && (chart.type === 'callGraph' || chart.type === 'sequence');
    }

    // The step picked in its list of steps, or by a click on its arrow: drawn lit until another is.
    var litStep = null;
    var stepLooks = [];

    /** Light step `k`'s arrow, and the tour's stop with it, without moving the diagram. */
    function markStep(k) {
      litStep = k;
      stepLooks.forEach(function (look, i) {
        look(i === k);
      });
      if (tourAt !== null && chart.tour && chart.tour[k]) {
        tourAt = k;
        lightTour();
      }
    }

    /** Light step `k`'s arrow, and bring it into view when it is out of sight. */
    function lightStep(k) {
      markStep(k);
      var g = plotEl.querySelector('[data-node="' + k + '"]');
      if (!g || !g.getBoundingClientRect) return;
      var box = g.getBoundingClientRect();
      var view = plotEl.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) {
        plotEl.scrollTop += box.top - view.top - view.height / 3;
      }
      if (box.left < view.left || box.right > view.right) {
        plotEl.scrollLeft += box.left - view.left - view.width / 3;
      }
    }

    /** The frames, a frame before every frame it holds, as answerFormats.ts orders them. */
    function outermostFirst(frames) {
      var span = function (f) {
        return f.sections[f.sections.length - 1].last - f.sections[0].first;
      };
      return frames.slice().sort(function (a, b) {
        return span(b) - span(a) || a.sections[0].first - b.sections[0].first;
      });
    }

    /** The frames' depths: how many frames each sits inside, `frames` being outermost first. */
    function frameDepths(frames) {
      return frames.map(function (f, i) {
        return frames.slice(0, i).filter(function (o) {
          return o.first <= f.first && f.last <= o.last;
        }).length;
      });
    }

    /** A pale band behind each frame's steps, as wide as the lanes and labels its steps touch, a
     *  frame inside another a little narrower; its kind as a small tag at its top left on a row
     *  of its own, each section's condition beside it or under the dotted line that starts the
     *  section. Only a condition Jasper did not find in the code gives a frame an outline:
     *  dashed. */
    function drawFrames(c, svg, frames, steps, laneX, laneW, extents) {
      var layer = el('g', { class: 'frames' }, svg);
      var depths = frameDepths(frames);
      frames.forEach(function (f, i) {
        var lo = Infinity;
        var hi = -Infinity;
        var reach = -Infinity;
        for (var k = f.first; k <= f.last; k++) {
          lo = Math.min(lo, steps[k].from, steps[k].to);
          hi = Math.max(hi, steps[k].from, steps[k].to);
          reach = Math.max(reach, extents[k]);
        }
        var inset = 6 + depths[i] * 7;
        var left = laneX(lo) - laneW / 2 + inset;
        var right = Math.max(laneX(hi) + laneW / 2, reach + 14) - inset;
        var unchecked = f.sections.some(function (sec) {
          return sec.codeFound === false;
        });
        // A break ends the enclosing fragment, so it is set apart at a glance: tinted in the
        // answers' red, its tag in red. A dash still marks an unchecked one.
        var isBreak = f.kind === 'break';
        var tint = isBreak ? c.colors[7] : c.muted;
        var g = el('g', { class: 'frame', 'data-frame': f.kind }, layer);
        var firstStep = f.sections[0].first;
        var lastStep = f.sections[f.sections.length - 1].last;
        var liftInside = function (on) {
          g.classList.toggle('hover-lit', on);
          plotEl.querySelectorAll('g.step[data-node]').forEach(function (step) {
            var k = Number(step.getAttribute('data-node'));
            if (k >= firstStep && k <= lastStep) step.classList.toggle('hover-lit', on);
          });
        };
        g.addEventListener('mouseenter', function () {
          liftInside(true);
        });
        // The steps are drawn over the band, so moving onto one leaves the band: stay lit until
        // the pointer is over neither.
        var insideBox = function (target) {
          if (!target || !target.closest) return false;
          if (target.closest('g.frame') === g) return true;
          var step = target.closest('g.step[data-node]');
          var k = step ? Number(step.getAttribute('data-node')) : -1;
          return k >= firstStep && k <= lastStep;
        };
        var leave = function (ev) {
          if (insideBox(ev.relatedTarget)) {
            var step = ev.relatedTarget.closest('g.step[data-node]');
            if (step) step.addEventListener('mouseleave', leave, { once: true });
            return;
          }
          liftInside(false);
        };
        g.addEventListener('mouseleave', leave);
        el(
          'rect',
          {
            x: left,
            y: f.top,
            width: right - left,
            height: f.bottom - f.top,
            fill: tint,
            'fill-opacity': isBreak ? 0.09 : 0.07,
            stroke: unchecked ? c.colors[1] : 'none',
            'stroke-dasharray': unchecked ? '5 4' : 'none',
            rx: 2,
          },
          g,
        );
        el(
          'path',
          {
            d: 'M' + left + ',' + f.top + ' V' + f.bottom,
            stroke: tint,
            'stroke-width': 2,
            'stroke-opacity': isBreak ? 0.8 : 0.35,
          },
          g,
        );
        var tagW = 10 + 7.6 * f.kind.length;
        var tag = el('g', { class: 'frame-tag' }, g);
        el('rect', { x: left, y: f.top, width: tagW + 4, height: 22, fill: 'transparent' }, tag);
        text(tag, left + 8, f.top + 15, f.kind, {
          class: 'frame-kind',
          fill: isBreak ? c.colors[7] : c.muted,
          'font-weight': 'bold',
          'font-size': 10.5,
          'letter-spacing': '0.06em',
          style: 'text-transform: uppercase',
        });
        tag.style.cursor = 'help';
        tag.addEventListener('mousemove', function (ev) {
          var lines = [FRAME_MEANING[f.kind] || f.kind];
          f.sections.forEach(function (sec) {
            lines.push(
              '[' +
                sec.condition +
                ']' +
                (sec.codeFound === false ? ' (not found in the code, so drawn dashed)' : ''),
            );
            if (sec.in) lines.push('In ' + sec.in);
          });
          tipLines(f.kind, lines);
          placeTip(ev);
        });
        tag.addEventListener('mouseleave', hideTip);
        var tagStep = holderStep(f.sections[0]);
        if (tagStep >= 0) {
          tag.style.cursor = 'pointer';
          tag.addEventListener('click', function () {
            if (dragged) return;
            goToHolder(tagStep);
          });
        }
        // A choice made in one method names it once, on the header; otherwise each branch does.
        var oneHolder = f.sections.every(function (sec) {
          return sec.in === f.sections[0].in;
        });
        var holder = function (x, yAt, sec, n) {
          if (!sec.in || (n > 0 && oneHolder)) return;
          var room = right - x - 8;
          var link = text(
            g,
            x,
            yAt,
            '',
            halo(c, {
              class: 'frame-holder',
              fill: c.muted,
              'font-size': 11.5,
              'stroke-opacity': 0.7,
            }),
          );
          var selector = sec.in.slice(sec.in.lastIndexOf('>>') + 2);
          if (!fitWords(link, ['in ' + sec.in, 'in ' + selector], room)) {
            link.remove();
            return;
          }
          var k = holderStep(sec);
          if (k < 0) return;
          link.style.cursor = 'pointer';
          link.addEventListener('mousemove', function (ev) {
            tipLines(
              sec.in,
              ['Where this ' + f.kind + (f.kind === 'loop' ? ' runs' : ' is decided')],
              'Click to go to step ' + (k + 1),
            );
            placeTip(ev);
          });
          link.addEventListener('mouseleave', hideTip);
          link.addEventListener('click', function () {
            if (dragged) return;
            goToHolder(k);
          });
        };
        var cond = function (x, yAt, sec, n) {
          var words = '[' + sec.condition + ']';
          var said = text(
            g,
            x,
            yAt,
            words,
            halo(c, {
              class: sec.codeFound === false ? 'condition unchecked' : 'condition',
              fill: sec.codeFound === false ? c.colors[1] : c.muted,
              'font-size': 11.5,
              'stroke-opacity': 0.7,
            }),
          );
          holder(x + textWidth(said, words) + 10, yAt, sec, n);
        };
        cond(left + 8 + tagW, f.top + 15, f.sections[0], 0);
        f.dividers.forEach(function (div) {
          el(
            'path',
            {
              d: 'M' + left + ',' + div.y + ' H' + right,
              stroke: c.muted,
              'stroke-dasharray': '2 3',
            },
            g,
          );
          cond(left + 8, div.y + 15, div.section, f.sections.indexOf(div.section));
        });
      });
    }

    /** The step where the method holding a frame's section starts: the last run of its steps before
     *  the section's first step, from that run's start; or else any; -1 when none does. */
    function holderStep(sec) {
      if (!sec.in) return -1;
      var any = -1;
      for (var k = chart.steps.length - 1; k >= 0; k--) {
        if (chart.steps[k].name !== sec.in) continue;
        if (k < sec.first) {
          while (k > 0 && chart.steps[k - 1].name === sec.in) k--;
          return k;
        }
        any = k;
      }
      return any;
    }

    /** Go to step `k` as a click on its arrow does, scrolling to it, since it may be far off. */
    function goToHolder(k) {
      if (tourAt !== null && chart.tour) return goToStop(k);
      lightStep(k);
      vscode.postMessage({ command: 'open', index: k });
    }

    // What each UML frame tag means, for its hover.
    var FRAME_MEANING = {
      loop: 'loop: the steps inside repeat, while its condition holds or once for each item.',
      alt: 'alt: alternatives. Only one branch runs, the first whose condition holds; a dotted line splits the branches.',
      opt: 'opt: optional. The steps inside run only when its condition holds, and are skipped otherwise.',
      break:
        'break: when its condition holds, these steps run and the rest of the enclosing fragment is skipped.',
    };
    // Width of a character of a frame's 11.5px header text, for when the page cannot measure it.
    var FRAME_CHAR = 6.3;

    function textWidth(node, words) {
      var measured = node.getComputedTextLength ? node.getComputedTextLength() : 0;
      return measured > 0 ? measured : words.length * FRAME_CHAR;
    }

    /** Put in `node` the first of `choices` that fits `room`, else the last cut short with "...";
     *  false when not even a few characters fit. */
    function fitWords(node, choices, room) {
      for (var i = 0; i < choices.length; i++) {
        node.textContent = choices[i];
        if (textWidth(node, choices[i]) <= room) return true;
      }
      var words = choices[choices.length - 1];
      while (words.length > 6) {
        words = words.slice(0, -1);
        node.textContent = words + '...';
        if (textWidth(node, words + '...') <= room) return true;
      }
      return false;
    }
    var SEQ_WAIT = 36;
    var SEQ_HEAD = 30;
    // Room right of a lane for a message a class sends itself, and the step's words beside it.
    var SEQ_SELF = 34;

    /** `words` in at most two lines of about `chars` characters, the second cut short with
     *  "..." when they do not fit. */
    function twoLines(words, chars) {
      var lines = [''];
      words.split(/\s+/).forEach(function (w) {
        var at = lines.length - 1;
        if (!lines[at] || (lines[at] + ' ' + w).length <= chars) {
          lines[at] = lines[at] ? lines[at] + ' ' + w : w;
        } else lines.push(w);
      });
      if (lines.length > 2) lines = [lines[0], lines.slice(1).join(' ')];
      if (lines[1] && lines[1].length > chars) lines[1] = lines[1].slice(0, chars - 3) + '...';
      return lines;
    }

    /** The loops of one step from one class to another, drawn as a fan alone, without their box. */
    function fanSteps(frames, steps) {
      var fans = {};
      frames.forEach(function (f) {
        var sec = f.sections[0];
        var s = steps[sec.first];
        if (f.kind !== 'loop' || sec.first !== sec.last || s.from === s.to) return;
        var shared = frames.some(function (o) {
          return o !== f && o.first <= sec.first && sec.first <= o.last && o.first === o.last;
        });
        if (!shared) fans[sec.first] = sec;
      });
      return fans;
    }

    /** Each step inside a loop box, to its innermost loop, so its arrow fans to show it repeats. */
    function loopedSteps(frames) {
      var looped = {};
      frames.forEach(function (f) {
        if (f.kind !== 'loop') return;
        for (var k = f.first; k <= f.last; k++) looped[k] = f.sections[0];
      });
      return looped;
    }

    /** Text attributes that keep words readable where a lifeline or rule runs behind them: an
     *  outline in the surface colour, painted under the glyphs. */
    function halo(c, attrs) {
      return Object.assign(
        {
          stroke: c.surface,
          'stroke-width': 3,
          'stroke-linejoin': 'round',
          'paint-order': 'stroke',
        },
        attrs,
      );
    }

    // Above and below its arrow, the room a step's words take, and the rows between steps.
    var SEQ_LINE = 16;
    var SEQ_GAP = 14;
    var SEQ_TAG_ROW = 24;
    var SEQ_DIVIDER_ROW = 22;
    var SEQ_NUM_R = 8;
    // Width of a character of the step labels' 12.5px text, near enough to lay them out.
    var SEQ_CHAR = 6.9;

    /** How step `s` is worded and where its words reach: `words` in at most two lines, `x`
     *  where they start, and how far they reach to the right. */
    function stepWords(s, laneX, laneW) {
      var x1 = laneX(s.from);
      var x2 = laneX(s.to);
      var self = s.from === s.to;
      var span = self ? laneW - SEQ_SELF : Math.abs(x2 - x1) - 20;
      // A label may run past its arrow's head, since each step has its row to itself.
      var words = twoLines(s.note || s.selector, Math.max(34, Math.floor(span / SEQ_CHAR)));
      var x = self ? x1 + SEQ_SELF + 8 : Math.min(x1, x2) + 14;
      var widest = Math.max(
        longest(words) * SEQ_CHAR,
        s.note ? s.selector.length * 6.1 : 0,
        s.answers && !self ? s.answers.length * SEQ_CHAR : 0,
      );
      return { words: words, x: x, reach: x + widest };
    }

    /** A column for each class, and an arrow for each step, in order, down the page: each
     *  numbered in a dot at its start, labelled in plain words by its note just above it, its
     *  selector small under it; sends in one colour and answers in another. Classes of one
     *  dictionary share a thin rule with its name over their heads. */
    function renderSequence(c) {
      var lanes = chart.lanes;
      var steps = chart.steps;
      var sendInk = c.colors[0];
      var answerInk = c.colors[7];
      var widestName = Math.max.apply(
        null,
        lanes.map(function (l) {
          return l.name.length;
        }),
      );
      var laneW = Math.max(170, Math.min(260, widestName * 8.5 + 40));
      var laneX = function (i) {
        return laneW * i + laneW / 2;
      };
      var worded = steps.map(function (s) {
        return stepWords(s, laneX, laneW);
      });
      var width = Math.max(
        c.width,
        laneW * lanes.length + SEQ_SELF,
        Math.max.apply(
          null,
          worded.map(function (w) {
            return w.reach + 20;
          }),
        ),
      );
      var svg = el('svg', {
        xmlns: NS,
        role: 'img',
        'aria-label': chart.title,
        'font-family': c.font,
        'font-size': 12,
      });
      // In the page before anything is drawn, so a frame's header can measure its words.
      plotEl.appendChild(svg);
      el('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: c.surface }, svg);
      text(svg, 0, 24, chart.title, {
        class: 'chart-title',
        'font-size': 17,
        'font-weight': 'bold',
        fill: c.ink,
      });
      var classes = lanes.filter(function (l) {
        return !l.outside;
      }).length;
      var counts =
        fmt(classes) +
        (classes === 1 ? ' class, ' : ' classes, ') +
        fmt(steps.length) +
        (steps.length === 1 ? ' step' : ' steps');
      text(svg, 0, 45, (chart.subtitle ? chart.subtitle + ' · ' : '') + counts, {
        fill: c.muted,
        'font-size': 13,
      });
      var defs = el('defs', {}, svg);
      [
        ['sq-arrow', sendInk, true],
        ['sq-arrow-answer', answerInk, false],
        ['sq-arrow-unfound', c.colors[1], true],
      ].forEach(function (a) {
        var m = el(
          'marker',
          {
            id: a[0],
            viewBox: '0 0 10 10',
            refX: 9,
            refY: 5,
            markerWidth: 6,
            markerHeight: 6,
            orient: 'auto',
          },
          defs,
        );
        el(
          'path',
          a[2]
            ? { d: 'M0,1 L10,5 L0,9 z', fill: a[1] }
            : { d: 'M1,1 L9,5 L1,9', fill: 'none', stroke: a[1], 'stroke-width': 1.5 },
          m,
        );
      });

      // The dictionaries the classes are in, named over their heads when there is more than one.
      var groups = [];
      lanes.forEach(function (l, i) {
        if (l.outside || !l.group) return;
        var last = groups[groups.length - 1];
        if (last && last.name === l.group && last.to === i - 1) last.to = i;
        else groups.push({ name: l.group, from: i, to: i });
      });
      var zoned =
        groups
          .map(function (g) {
            return g.name;
          })
          .filter(function (n, i, all) {
            return all.indexOf(n) === i;
          }).length > 1;
      var headTop = zoned ? 92 : 66;
      // Outermost first, so a frame's tag comes above those of the frames inside it.
      var allFrames = outermostFirst(chart.frames || []).map(function (f) {
        return {
          index: chart.frames.indexOf(f),
          kind: f.kind,
          sections: f.sections,
          first: f.sections[0].first,
          last: f.sections[f.sections.length - 1].last,
          dividers: [],
        };
      });
      var fans = fanSteps(allFrames, steps);
      var frames = allFrames.filter(function (f) {
        return !(fans[f.first] && fans[f.first] === f.sections[0]);
      });
      var looped = loopedSteps(frames);
      // Each step's words get room of their own above and below its arrow, and each frame's
      // tag a row of its own, so no label is crossed by a frame or crowded by the next step.
      var y = headTop + SEQ_HEAD + 6;
      var rows = steps.map(function (s, k) {
        frames.forEach(function (f) {
          f.sections.forEach(function (sec, n) {
            if (sec.first !== k) return;
            if (n === 0) {
              f.top = y + 6;
              y = f.top + SEQ_TAG_ROW;
            } else {
              f.dividers.push({ y: y + 6, section: sec });
              y += 6 + SEQ_DIVIDER_ROW;
            }
          });
        });
        var waitAt = null;
        if (s.waits) {
          waitAt = y + 8;
          y = waitAt + SEQ_WAIT - 12;
        }
        var lines = worded[k].words.length;
        var self = s.from === s.to;
        var above = self ? SEQ_NUM_R + 1 : 18 + (lines - 1) * SEQ_LINE;
        var echo = fans[k] || looped[k];
        var below = self
          ? 4 + (lines - 1) * SEQ_LINE + (s.note ? 15 : 0) + 6 + (echo ? 16 : 0)
          : (s.note || fans[k] ? 19 : SEQ_NUM_R + 2) + (echo ? 24 : 0);
        var at = { y: y + SEQ_GAP + above, waitAt: waitAt, fan: fans[k], echo: echo };
        y = at.y + below;
        if (s.answers && !self) {
          at.back = y + 22;
          y = at.back + 6;
        }
        frames
          .slice()
          .reverse()
          .forEach(function (f) {
            if (f.last !== k) return;
            f.bottom = y + 10;
            y = f.bottom;
          });
        return at;
      });
      var bottom = y + 16;

      if (zoned) {
        var zones = el('g', { class: 'zones' }, svg);
        groups.forEach(function (g) {
          var left = laneX(g.from) - laneW / 2 + 12;
          var right = laneX(g.to) + laneW / 2 - 12;
          var z = el('g', { class: 'zone', 'data-zone': g.name }, zones);
          el(
            'path',
            {
              d: 'M' + left + ',' + (headTop - 12) + ' H' + right,
              stroke: c.muted,
              'stroke-opacity': 0.6,
            },
            z,
          );
          text(z, left, headTop - 18, g.name, {
            fill: c.muted,
            'font-weight': 600,
            'font-size': 12,
          });
        });
      }

      var lifelines = el('g', { class: 'lifelines' }, svg);
      lanes.forEach(function (l, i) {
        var x = laneX(i);
        el(
          'path',
          {
            d: 'M' + x + ',' + (headTop + SEQ_HEAD) + ' V' + bottom,
            stroke: c.muted,
            'stroke-opacity': 0.3,
          },
          lifelines,
        );
        var g = el(
          'g',
          { class: 'lane', 'data-lane-name': l.name, 'data-lane-index': i },
          lifelines,
        );
        var headW = laneW - 24;
        el(
          'rect',
          { x: x - headW / 2, y: headTop, width: headW, height: SEQ_HEAD, fill: 'transparent' },
          g,
        );
        text(g, x, headTop + 17, l.name, {
          'text-anchor': 'middle',
          fill: l.outside ? c.muted : c.ink,
          'font-weight': l.outside ? 'normal' : 600,
          'font-style': l.outside ? 'italic' : 'normal',
          'font-size': 13,
        });
        el(
          'path',
          {
            class: 'lane-rule',
            d: 'M' + (x - headW / 2) + ',' + (headTop + SEQ_HEAD - 4) + ' h' + headW,
            stroke: l.outside ? c.muted : c.ink,
            'stroke-opacity': l.outside ? 0.35 : 0.55,
          },
          g,
        );
        if (l.outside) return;
        g.style.cursor = 'pointer';
        g.addEventListener('mousemove', function (ev) {
          tipLines(l.name, l.group ? ['In ' + l.group] : [], 'Click to open this class');
          placeTip(ev);
        });
        g.addEventListener('mouseleave', hideTip);
        g.addEventListener('click', function () {
          if (dragged) return;
          vscode.postMessage({ command: 'openLane', index: i });
        });
      });

      drawFrames(
        c,
        svg,
        frames,
        steps,
        laneX,
        laneW,
        worded.map(function (w) {
          return w.reach;
        }),
      );
      var waits = el('g', { class: 'waits' }, svg);
      var arrows = el('g', { class: 'steps' }, svg);
      stepLooks = [];
      steps.forEach(function (s, k) {
        var at = rows[k];
        if (at.waitAt !== null) {
          var band = el('g', { class: 'wait' }, waits);
          el(
            'rect',
            {
              x: 0,
              y: at.waitAt,
              width: Math.max(laneW * lanes.length, width),
              height: SEQ_WAIT - 12,
              fill: c.muted,
              opacity: 0.07,
            },
            band,
          );
          text(band, 8, at.waitAt + 16, 'Then, ' + s.waits, {
            fill: c.muted,
            'font-style': 'italic',
          });
        }
        var g = el('g', { class: 'step opens', 'data-node': k }, arrows);
        var x1 = laneX(s.from);
        var x2 = laneX(s.to);
        var self = s.from === s.to;
        var toward = x2 > x1 ? 1 : -1;
        var path = function (dy) {
          return self
            ? 'M' +
                (x1 + SEQ_NUM_R) +
                ',' +
                (at.y + dy) +
                ' H' +
                (x1 + SEQ_SELF) +
                ' v16 H' +
                (x1 + 3)
            : 'M' + (x1 + toward * SEQ_NUM_R) + ',' + (at.y + dy) + ' H' + (x2 - toward * 2);
        };
        var d = path(0);
        var ink = s.found ? sendInk : c.colors[1];
        var head = 'url(#' + (s.found ? 'sq-arrow' : 'sq-arrow-unfound') + ')';
        if (at.echo) {
          for (var f = 1; f <= 4; f++) {
            el(
              'path',
              {
                class: 'fan',
                d: path(f * (self ? 4 : 6)),
                fill: 'none',
                stroke: ink,
                'stroke-width': 1,
                opacity: 0.7 - f * 0.12,
                // On a send to itself the echoes' heads would pile up on the lifeline.
                'marker-end': self ? 'none' : head,
              },
              g,
            );
          }
        }
        var line = el('path', { d: d, fill: 'none' }, g);
        var label;
        var dress = function (lit) {
          line.setAttribute('stroke', ink);
          line.setAttribute('stroke-width', lit ? 2.5 : 1.25);
          line.setAttribute('marker-end', head);
          if (s.found) line.removeAttribute('stroke-dasharray');
          else line.setAttribute('stroke-dasharray', '6 4');
          if (label) label.setAttribute('font-weight', lit ? 'bold' : 'normal');
        };
        el('path', { d: d, fill: 'none', stroke: 'transparent', 'stroke-width': 14 }, g);
        var num = el('g', { class: 'step-num' }, g);
        if (chart.tour && chart.tour[k] && chart.tour[k].answer) {
          el(
            'circle',
            {
              class: 'answer-mark',
              cx: x1,
              cy: at.y,
              r: SEQ_NUM_R + 3.5,
              fill: 'none',
              stroke: ink,
              'stroke-width': 1.5,
            },
            num,
          );
        }
        el('circle', { cx: x1, cy: at.y, r: SEQ_NUM_R, fill: ink }, num);
        text(num, x1, at.y + 3.5, String(k + 1), {
          'text-anchor': 'middle',
          fill: '#ffffff',
          'font-weight': 'bold',
          'font-size': k + 1 > 99 ? 8 : 10,
        });
        // The note says what happens; the selector, under the arrow, says which method does it.
        var words = worded[k].words;
        var labelX = worded[k].x;
        var topY = self ? at.y + 4 : at.y - 7 - (words.length - 1) * SEQ_LINE;
        label = text(
          g,
          labelX,
          topY,
          '',
          halo(c, { class: 'step-label', fill: c.ink, 'font-size': 12.5 }),
        );
        var first = el('tspan', {}, label);
        first.textContent = words[0];
        if (words[1]) {
          var second = el('tspan', { x: labelX, dy: SEQ_LINE }, label);
          second.textContent = words[1];
        }
        var under = self
          ? topY + (words.length - 1) * SEQ_LINE + 15
          : at.y + 15 + (at.echo ? 24 : 0);
        var sub = s.note ? s.selector : '';
        if (at.fan) sub = (sub ? sub + ' · ' : '') + 'repeats [' + at.fan.condition + ']';
        if (sub) {
          text(
            g,
            labelX,
            under,
            sub,
            halo(c, {
              class: 'step-selector',
              fill: at.fan && at.fan.codeFound === false ? c.colors[1] : c.muted,
              'font-size': 11,
            }),
          );
        }
        stepLooks.push(dress);
        dress(k === litStep);
        if (at.back !== undefined) {
          var back = el('g', { class: 'answer' }, g);
          el(
            'path',
            {
              d: 'M' + x2 + ',' + at.back + ' H' + (x1 + toward * 2),
              fill: 'none',
              stroke: answerInk,
              'stroke-width': 1,
              'stroke-dasharray': '4 3',
              'marker-end': 'url(#sq-arrow-answer)',
            },
            back,
          );
          text(
            back,
            Math.min(x1, x2) + 14,
            at.back - 6,
            s.answers,
            halo(c, { fill: answerInk, 'font-size': 12 }),
          );
        }
        g.addEventListener('mouseenter', function () {
          if (!dragged) dress(true);
        });
        g.addEventListener('mouseleave', function () {
          dress(k === litStep);
          hideTip();
        });
        g.addEventListener('mousemove', function (ev) {
          if (dragged) return;
          var lines = [];
          if (s.note) lines.push(s.note);
          lines.push(
            lanes[s.from].outside
              ? 'Step ' + (k + 1) + ', started by ' + lanes[s.from].name
              : 'Step ' + (k + 1) + ', sent by ' + lanes[s.from].name,
          );
          if (at.echo) lines.push('Repeats: ' + at.echo.condition);
          if (s.waits) lines.push('After waiting ' + s.waits);
          if (s.answers) lines.push('Answers ' + s.answers);
          if (!s.found) lines.push("Jasper did not find this send in the sender's code.");
          if (at.fan && at.fan.codeFound === false) {
            lines.push('Jasper did not find the loop in the code.');
          }
          tipLines(s.name, lines, 'Click to go to this step');
          placeTip(ev);
        });
        g.addEventListener('click', function () {
          if (dragged) return;
          markStep(k);
          vscode.postMessage({ command: 'open', index: k });
        });
      });
      grabToMove(svg);

      var height = bottom + 30;
      var key = el('g', { class: 'graph-key' }, svg);
      var keyAt = 0;
      var keyEntry = function (sample, words) {
        el(
          'path',
          Object.assign({ d: 'M' + keyAt + ',' + height + ' h28', fill: 'none' }, sample),
          key,
        );
        text(key, keyAt + 34, height + 4, words, { fill: c.muted, 'font-size': 11 });
        keyAt += 34 + 6.2 * words.length + 22;
      };
      keyEntry(
        { stroke: sendInk, 'stroke-width': 1.25, 'marker-end': 'url(#sq-arrow)' },
        'sends, in the order numbered',
      );
      if (
        steps.some(function (s) {
          return s.answers && s.from !== s.to;
        })
      ) {
        keyEntry(
          {
            stroke: answerInk,
            'stroke-width': 1,
            'stroke-dasharray': '4 3',
            'marker-end': 'url(#sq-arrow-answer)',
          },
          'answers',
        );
      }
      if (
        steps.some(function (s) {
          return !s.found;
        })
      ) {
        keyEntry(
          {
            stroke: c.colors[1],
            'stroke-width': 1.25,
            'stroke-dasharray': '6 4',
            'marker-end': 'url(#sq-arrow-unfound)',
          },
          "not found in the sender's code",
        );
      }
      if (
        allFrames.some(function (f) {
          return f.sections.some(function (sec) {
            return sec.codeFound === false;
          });
        })
      ) {
        keyEntry(
          { stroke: c.colors[1], 'stroke-dasharray': '5 4' },
          'condition not found in the code',
        );
      }
      if (
        frames.some(function (f) {
          return f.kind === 'break';
        })
      ) {
        keyEntry(
          { stroke: c.colors[7], 'stroke-width': 4, opacity: 0.8 },
          'break: the rest of the enclosing fragment is skipped',
        );
      }
      width = Math.max(width, keyAt);
      height += 40;
      var narrow = c.width < NARROW;
      if (narrow) height += 16;
      text(svg, 0, height - (narrow ? 26 : 10), source ? 'Source: ' + source : '', {
        fill: c.muted,
        'font-size': 11,
      });
      text(
        svg,
        narrow ? 0 : c.width,
        height - 10,
        'Jasper Assistant' + (when ? ' · ' + when : ''),
        { 'text-anchor': narrow ? 'start' : 'end', fill: c.muted, 'font-size': 11 },
      );
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      plotEl.appendChild(svg);
      showGraphZoom();
    }

    var ZOOM_STEP = 1.25;
    var ZOOM_LEAST = 0.1;
    var ZOOM_MOST = 4;

    /** Size the graph on screen by its zoom. The svg keeps its drawn width and height
     *  attributes, which Save PNG and Save SVG use, so a saved picture is always full size. */
    function showGraphZoom() {
      var svg = plotEl.querySelector('svg');
      if (!svg) return;
      var w = Number(svg.getAttribute('width'));
      var h = Number(svg.getAttribute('height'));
      // A tab not laid out yet has no size to fit to: keep the zoom until it has.
      if (graphFitting && plotEl.clientWidth && plotEl.clientHeight) {
        var fits = Math.min(plotEl.clientWidth / w, plotEl.clientHeight / h, 1);
        graphZoom = Math.max(ZOOM_LEAST, fits);
      }
      if (graphZoom === 1) {
        svg.style.width = '';
        svg.style.height = '';
      } else {
        svg.style.width = Math.floor(w * graphZoom) + 'px';
        svg.style.height = Math.floor(h * graphZoom) + 'px';
      }
      zoomLevelEl.value = Math.round(graphZoom * 100) + '%';
      zoomFitEl.setAttribute('aria-pressed', String(graphFitting));
    }

    /** Zoom to `scale`, keeping the point of the plot `atX`, `atY` from its top left corner
     *  where it is on screen. */
    function zoomGraphTo(scale, atX, atY) {
      var before = graphZoom;
      graphFitting = false;
      graphZoom = Math.min(ZOOM_MOST, Math.max(ZOOM_LEAST, Math.round(scale * 1000) / 1000));
      var x = (plotEl.scrollLeft + atX) / before;
      var y = (plotEl.scrollTop + atY) / before;
      showGraphZoom();
      plotEl.scrollLeft = x * graphZoom - atX;
      plotEl.scrollTop = y * graphZoom - atY;
    }

    function zoomGraphAtCentre(scale) {
      zoomGraphTo(scale, plotEl.clientWidth / 2, plotEl.clientHeight / 2);
    }

    // Whether the press that just ended moved the graph: then its click opens nothing.
    var dragged = false;

    /** Drag the graph to scroll it, from anywhere on it, a box too: a press that moves a few
     *  pixels is a drag, one that does not is a click. */
    function grabToMove(svg) {
      svg.classList.add('grab');
      svg.addEventListener('mousedown', function (down) {
        if (down.button !== 0) return;
        down.preventDefault();
        var left = plotEl.scrollLeft;
        var top = plotEl.scrollTop;
        dragged = false;
        var move = function (ev) {
          var dx = ev.clientX - down.clientX;
          var dy = ev.clientY - down.clientY;
          if (!dragged && Math.abs(dx) + Math.abs(dy) < 4) return;
          if (!dragged) {
            dragged = true;
            svg.classList.add('grabbing');
            hideTip();
          }
          plotEl.scrollLeft = left - dx;
          plotEl.scrollTop = top - dy;
        };
        var up = function () {
          doc.removeEventListener('mousemove', move);
          doc.removeEventListener('mouseup', up);
          svg.classList.remove('grabbing');
          // The click this press ends comes after mouseup: let it see `dragged` first.
          setTimeout(function () {
            dragged = false;
          }, 0);
        };
        doc.addEventListener('mousemove', move);
        doc.addEventListener('mouseup', up);
      });
    }

    function tipLines(head, lines, hint) {
      tipEl.textContent = '';
      var h = doc.createElement('div');
      h.className = 'tip-head';
      h.textContent = head;
      tipEl.appendChild(h);
      lines.forEach(function (l) {
        var line = doc.createElement('div');
        line.className = 'tip-note';
        line.textContent = l;
        tipEl.appendChild(line);
      });
      if (hint) {
        var foot = doc.createElement('div');
        foot.className = 'tip-hint';
        foot.textContent = hint;
        tipEl.appendChild(foot);
      }
    }

    /** Whether box `i` of a foldable chain may fold: any but its first and last. */
    function canFold(i) {
      return !!chart.foldable && i > 0 && i < chart.nodes.length - 1;
    }

    /** Draw the graph again after a fold or unfold, laid out the way it is now. */
    function refold() {
      graphDir = lastAcross ? 'across' : 'down';
      hideTip();
      render();
    }

    /** Whether Uses hides the line. A test class's lines stay with its box: they are often all
     *  that ties it to the rest, and Tests hides both. */
    function hiddenWithUses(call) {
      return call.link === 'uses' && !chart.nodes[call.from].test;
    }

    /** The call graph's boxes and arrows as drawn: folded boxes (chart.foldable) next to each
     *  other are one box in their place. `at` gives each drawn box's node in the chart (-1 for a
     *  folded box), `runs` a folded box's nodes, and `callAt` each drawn arrow's call. */
    function drawnGraph() {
      var nodes = [];
      var at = [];
      var runs = [];
      var drawnAs = [];
      var testsLeftOut = 0;
      chart.nodes.forEach(function (n, i) {
        if (n.test && !showTests && !allTests()) {
          testsLeftOut++;
          return;
        }
        if (!(foldedNodes[i] && canFold(i))) {
          drawnAs[i] = nodes.length;
          nodes.push(n);
          at.push(i);
          return;
        }
        var last = nodes.length - 1;
        if (at[last] !== -1) {
          nodes.push(null);
          at.push(-1);
          runs[nodes.length - 1] = [];
          last = nodes.length - 1;
        }
        runs[last].push(i);
        drawnAs[i] = last;
      });
      runs.forEach(function (run, d) {
        if (!run) return;
        var names = run
          .map(function (k) {
            return chart.nodes[k].foldName || chart.nodes[k].name;
          })
          .join(', ');
        var count = run.length + (run.length === 1 ? ' more step' : ' more steps');
        nodes[d] = { name: count, lines: [names, count], note: names };
      });
      var calls = [];
      var callAt = [];
      chart.calls.forEach(function (call, k) {
        var from = drawnAs[call.from];
        var to = drawnAs[call.to];
        if (from === undefined || to === undefined) return;
        if (from === to && call.from !== call.to) return;
        if (!showUses && hiddenWithUses(call)) return;
        calls.push({
          from: from,
          to: to,
          note: call.note,
          found: call.found,
          link: call.link,
          many: call.many,
        });
        callAt.push(k);
      });
      return {
        nodes: nodes,
        calls: calls,
        at: at,
        runs: runs,
        callAt: callAt,
        testsLeftOut: testsLeftOut,
      };
    }

    /** Whether a class diagram holds test classes and nothing else: then they are what was asked
     *  for, and are drawn. */
    function allTests() {
      return chart.nodes.every(function (n) {
        return n.test;
      });
    }

    /** Whether the chart has methods in the stone its boxes can be coloured by. */
    function measurable() {
      return (
        !!chart &&
        chart.type === 'callGraph' &&
        chart.nodes.some(function (n) {
          return n.measured && n.measured.length;
        })
      );
    }

    function measureKey(m) {
      return m.className + (m.isMeta ? ' class' : '') + '>>' + m.selector;
    }

    /** The number colouring goes by for method `m`, as measureValue in methodMeasures.ts: for no
     *  senders 1 when it has none. Undefined when nothing was read for it. */
    function measureOf(m) {
      var read = measures && measures[measureKey(m)];
      if (!read) return undefined;
      if (colourBy === 'changes') return read.versions;
      if (colourBy === 'length') return read.lines;
      return read.senders === 0 ? 1 : 0;
    }

    /** One method's measure in words, as measureWords in methodMeasures.ts. */
    function measureWords(m) {
      var read = measures && measures[measureKey(m)];
      if (!read) return 'not read: not in the stone as drawn';
      if (colourBy === 'changes') {
        if (read.versions === undefined) return 'its method history could not be read';
        return read.versions === 1
          ? 'not changed since it was first recorded'
          : read.versions + ' versions';
      }
      if (colourBy === 'length') return read.lines + (read.lines === 1 ? ' line' : ' lines');
      return read.senders === 0
        ? 'no senders found'
        : read.senders + (read.senders === 1 ? ' sender' : ' senders');
    }

    /** Whether anything was read for any of the graph's methods. */
    function anyMeasured() {
      return chart.nodes.some(function (n) {
        return (n.measured || []).some(function (m) {
          return !!(measures && measures[measureKey(m)]);
        });
      });
    }

    /** The colour scale now: its colours, and the largest measure among the graph's methods. A
     *  method changed never, or one line long, is the scale's floor and takes no colour. */
    function measureScale(c) {
      if (!colourBy || !measures) return null;
      if (colourBy === 'unsent') return { colors: [c.colors[UNSENT_COLOR]], most: 1 };
      var most = 0;
      chart.nodes.forEach(function (n) {
        (n.measured || []).forEach(function (m) {
          var v = measureOf(m);
          if (v !== undefined && v > most) most = v;
        });
      });
      return { colors: c.dark ? MEASURE_DARK : MEASURE_LIGHT, most: most };
    }

    /** The colour for measure `v` on `scale`, or null for none. */
    function measureColor(scale, v) {
      if (!scale || v === undefined || v <= (colourBy === 'unsent' ? 0 : 1)) return null;
      if (colourBy === 'unsent') return scale.colors[0];
      var n = scale.colors.length;
      return scale.colors[Math.max(0, Math.min(n - 1, Math.ceil((n * v) / scale.most) - 1))];
    }

    /** A box's measure: its method's, or the largest of a class's methods, with that method; for
     *  no senders, how many of a class's methods have none. */
    function boxMeasure(n) {
      var list = n.measured || [];
      if (colourBy === 'unsent') {
        var none = list.filter(function (m) {
          return measureOf(m) === 1;
        });
        return { value: none.length ? 1 : 0, count: none.length, top: none[0] };
      }
      var best = { value: undefined, top: undefined };
      list.forEach(function (m) {
        var v = measureOf(m);
        if (v !== undefined && (best.value === undefined || v > best.value)) {
          best = { value: v, top: m };
        }
      });
      return best;
    }

    /** What hovering a box says of its measure. */
    function measureTipLines(n) {
      if (!colourBy || !n.measured || !n.measured.length) return [];
      if (measuring) return [colourWords() + ': reading…'];
      if (!measures) return [];
      if (!n.box) return [colourWords() + ': ' + measureWords(n.measured[0])];
      var b = boxMeasure(n);
      if (colourBy === 'unsent') {
        return [
          b.count +
            ' of its ' +
            n.measured.length +
            (n.measured.length === 1 ? ' method has' : ' methods have') +
            ' no senders found',
        ];
      }
      if (!b.top) return [];
      return ['Most: ' + b.top.selector + ', ' + measureWords(b.top)];
    }

    /** Ask for the measures, once per chart: the extension reads them from the stone. */
    function needMeasures() {
      if (!colourBy || measures || measuring) return;
      measuring = true;
      measureError = '';
      vscode.postMessage({ command: 'measure' });
    }

    /** The lines a class diagram's box lists under its name: its instance variables, then a line
     *  that shows or hides its methods, then those. Nothing for any other box. */
    function boxRows(n, at) {
      if (!n.box) return [];
      var some = function (list, kind) {
        var shown = list.slice(0, list.length > MOST_ROWS ? MOST_ROWS - 1 : MOST_ROWS);
        var out = shown.map(function (t, k) {
          var row = { kind: kind, text: t };
          if (kind === 'method' && n.measured) row.measured = n.measured[k];
          return row;
        });
        if (shown.length < list.length) {
          out.push({ kind: kind, text: '…and ' + (list.length - shown.length) + ' more' });
        }
        return out;
      };
      var rows = some(n.box.vars, 'var');
      var count = n.box.methods.length;
      if (count === 0) return rows;
      var open = !!unfoldedBoxes[at];
      rows.push({
        kind: 'toggle',
        text:
          (open ? JasperSymbols.expanded : JasperSymbols.collapsed) +
          ' ' +
          count +
          (count === 1 ? ' method' : ' methods'),
      });
      return open ? rows.concat(some(n.box.methods, 'method')) : rows;
    }

    function showFoldTip(n, ev) {
      tipLines(n.name, n.note ? [n.note] : [], 'Click to show them');
      placeTip(ev);
    }

    function showNodeTip(i, ev) {
      var n = chart.nodes[i];
      var callers = 0;
      var callees = 0;
      chart.calls.forEach(function (call) {
        if (call.to === i && call.from !== i) callers++;
        if (call.from === i && call.to !== i) callees++;
      });
      var lines = n.note ? [n.note] : [];
      if (n.box) {
        if (STATE_TIPS[n.box.state]) lines.push(STATE_TIPS[n.box.state]);
        chart.calls.forEach(function (call) {
          if (call.from === i || call.to === i) lines = lines.concat(call.says);
        });
        if (lines.length > 9)
          lines = lines.slice(0, 8).concat('…and ' + (lines.length - 8) + ' more');
      } else if (!chart.edgeWord) lines.push('Called by ' + callers + ' here, calls ' + callees);
      lines = lines.concat(measureTipLines(n));
      var hint = n.inspects
        ? 'Click to inspect'
        : n.proposal
          ? 'Click to see its changes'
          : n.method || n.opens
            ? 'Click to open'
            : undefined;
      if (canFold(i)) hint = hint ? hint + '; right-click to fold it' : 'Right-click to fold it';
      tipLines(n.name, lines, hint);
      placeTip(ev);
    }

    function showCallTip(k, ev) {
      var call = chart.calls[k];
      if (call.says) {
        var assistantSays =
          call.link === 'holds' ? ['What a variable holds is as the Assistant says.'] : [];
        tipLines('Relationship', call.says.concat(assistantSays));
        return placeTip(ev);
      }
      var lines = [
        chart.nodes[call.from].name + ' ' + (chart.edgeWord || 'calls'),
        chart.nodes[call.to].name,
      ];
      if (call.note) lines.push(call.note);
      if (!call.found) {
        lines.push(
          "Jasper did not find this send in the caller's code: it may be a perform:, or not a " +
            'call at all.',
        );
      }
      var what = chart.edgeWord ? 'Reference' : 'Call';
      tipLines(call.from === call.to && !chart.edgeWord ? 'Calls itself' : what, lines);
      placeTip(ev);
    }

    /** The timeline: a lane per session or class down the left, time across, each event a bar from
     *  its start to its end or a diamond at its moment. Events that overlap in a lane go on rows of
     *  their own within it, so none hides another. */
    function renderTimeline(c) {
      var events = chart.events;
      var shownEvent = function (e) {
        return chart.series.length === 0 || !hidden[e.series];
      };
      var many = chart.series.length > 1;
      var narrow = c.width < NARROW;
      var legendW = many && !narrow ? Math.min(240, 36 + CHAR * longest(chart.series)) : 0;
      var svg = el('svg', {
        xmlns: NS,
        role: 'img',
        'aria-label': chart.title,
        'font-family': c.font,
        'font-size': 12,
      });
      el('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: c.surface }, svg);
      text(svg, 0, 24, chart.title, {
        'font-family': 'Georgia, "Times New Roman", serif',
        'font-size': 19,
        fill: c.ink,
      });
      if (chart.subtitle) text(svg, 0, 46, chart.subtitle, { fill: c.muted, 'font-size': 12.5 });
      var plotTop = chart.subtitle ? 66 : 48;

      var lo = Infinity;
      var hi = -Infinity;
      events.forEach(function (e) {
        lo = Math.min(lo, e.start);
        hi = Math.max(hi, e.end === undefined ? e.start : e.end);
      });
      if (!(hi > lo)) hi = lo + (chart.timeKind === 'time' ? 1000 : 1);
      if (zoom) {
        lo = Math.max(lo, zoom.lo);
        hi = Math.min(hi, zoom.hi);
      }
      zoomAllEl.hidden = !zoom;
      var widest = Math.max(120, c.width - legendW - 176);
      var laneW =
        laneWidth === null
          ? Math.min(
              Math.max(200, Math.floor(c.width * 0.3)),
              16 + CHAR * longest(chart.lanes.concat(chart.laneColumn)),
            )
          : laneWidth;
      laneW = Math.max(60, Math.min(widest, laneW));
      var plotX = laneW;
      var plotW = Math.max(120, c.width - legendW - plotX - 16);
      // A moment at either end keeps its whole diamond inside the plot.
      var pad = 6;
      var xOf = function (t) {
        return plotX + pad + ((t - lo) / (hi - lo)) * (plotW - 2 * pad);
      };

      var left = plotX;
      var right = plotX + plotW;
      var tOf = function (x) {
        return lo + ((x - plotX - pad) / (plotW - 2 * pad)) * (hi - lo);
      };

      // Pack each lane's events into rows: a span goes on the first row it does not overlap, and a
      // moment on the row of a span it falls within, drawn over it, else on the first free row.
      // Only what is in view counts, cut at the plot's edges.
      var rowH = 22;
      var barH = 16;
      var placed = [];
      var laneRows = chart.lanes.map(function () {
        return [];
      });
      // Touching is not overlapping: a lock taken as the wait for it ends stays on one row.
      var overlaps = function (row, x0, x1) {
        return row.some(function (iv) {
          return iv.x0 < x1 - 0.5 && x0 < iv.x1 - 0.5;
        });
      };
      var spansFirst = [];
      events.forEach(function (e, i) {
        if (shownEvent(e) && e.end !== undefined) spansFirst.push(i);
      });
      events.forEach(function (e, i) {
        if (shownEvent(e) && e.end === undefined) spansFirst.push(i);
      });
      spansFirst.forEach(function (i) {
        var e = events[i];
        var rows = laneRows[e.lane];
        var k = 0;
        var at = xOf(e.start);
        if (e.end !== undefined) {
          var to = Math.max(xOf(e.end), at + 2);
          if (to < left || at > right) return;
          var x0 = Math.max(left, at);
          var x1 = Math.min(right, to);
          while (k < rows.length && overlaps(rows[k], x0, x1)) k++;
          rows[k] = (rows[k] || []).concat([{ x0: x0, x1: x1, span: true }]);
          placed[i] = { k: k, x0: x0, x1: x1 };
          return;
        }
        if (at < left - 1 || at > right + 1) return;
        k = rows.findIndex(function (row) {
          return row.some(function (iv) {
            return iv.span && iv.x0 <= at && at <= iv.x1;
          });
        });
        if (k < 0) {
          k = 0;
          while (k < rows.length && overlaps(rows[k], at - 6, at + 6)) k++;
        }
        // Kept on its row, over a span or not, so a span's time written beside it goes elsewhere.
        rows[k] = (rows[k] || []).concat([{ x0: at - 6, x1: at + 6 }]);
        placed[i] = { k: k, x0: at - 6, x1: at + 6 };
      });
      var laneTop = [];
      var y = plotTop + 24;
      chart.lanes.forEach(function (_, l) {
        laneTop[l] = y;
        y += Math.max(1, laneRows[l].length) * rowH + 8;
      });
      var plotBottom = y;

      // The time axis, at the top, with its grid running down through every lane.
      var axis = el('g', {}, svg);
      var ticks;
      var relative = chart.timeKind === 'time' && hi - lo < 10000;
      if (chart.timeKind === 'time') {
        var want = (hi - lo) / Math.max(2, Math.floor(plotW / 90));
        var step =
          TIME_STEPS.find(function (st) {
            return st >= want;
          }) || TIME_STEPS[TIME_STEPS.length - 1];
        ticks = [];
        // Under ten seconds, clock times would all read the same: the first tick gives the time,
        // the rest the seconds after it.
        for (var t = relative ? lo : Math.ceil(lo / step) * step; t <= hi + 1e-6; t += step) {
          ticks.push(t);
        }
      } else {
        ticks = niceRange(lo, hi).filter(function (t) {
          return t >= lo && t <= hi;
        });
      }
      text(axis, 0, plotTop + 8, clip(chart.laneColumn, Math.floor((laneW - 12) / CHAR)), {
        fill: c.muted,
      });
      ticks.forEach(function (t, k) {
        var x = xOf(t);
        el('line', { x1: x, x2: x, y1: plotTop + 14, y2: plotBottom, stroke: c.gridInk }, axis);
        var label =
          chart.timeKind !== 'time'
            ? fmt(t) + (chart.unit && k === ticks.length - 1 ? ' ' + chart.unit : '')
            : relative && k > 0
              ? '+' + fmt((t - lo) / 1000) + ' s'
              : timeLabel(t, relative ? 0 : hi - lo, step);
        text(axis, x, plotTop + 8, label, { 'text-anchor': 'middle', fill: c.muted });
      });

      chart.lanes.forEach(function (lane, l) {
        var top = laneTop[l];
        var h = Math.max(1, laneRows[l].length) * rowH;
        if (l > 0) {
          el(
            'line',
            { x1: 0, x2: plotX + plotW, y1: top - 4, y2: top - 4, stroke: c.gridInk },
            axis,
          );
        }
        var name = text(
          svg,
          0,
          top + Math.min(h, rowH) / 2 + 4,
          clip(lane, Math.floor((laneW - 12) / CHAR)),
          { fill: c.ink, 'data-lane': l },
        );
        el('title', {}, name).textContent = lane;
      });

      // Dragging the column's edge widens it; a double-click sizes it to the names again.
      var edge = el(
        'rect',
        {
          class: 'lane-resize',
          x: laneW - 8,
          y: plotTop,
          width: 8,
          height: plotBottom - plotTop,
          fill: 'transparent',
          style: 'cursor: col-resize',
        },
        svg,
      );
      el('title', {}, edge).textContent = 'Drag to widen the names; double-click to fit them';
      edge.addEventListener('mousedown', function (down) {
        down.preventDefault();
        var from = down.clientX;
        var move = function (ev) {
          laneWidth = Math.max(60, Math.min(widest, laneW + ev.clientX - from));
          render();
        };
        var up = function () {
          doc.removeEventListener('mousemove', move);
          doc.removeEventListener('mouseup', up);
        };
        doc.addEventListener('mousemove', move);
        doc.addEventListener('mouseup', up);
      });
      edge.addEventListener('dblclick', function (ev) {
        ev.stopPropagation();
        laneWidth = null;
        render();
      });

      // Drag across the plot to zoom into that stretch; a double-click shows it all again.
      var zoomArea = el(
        'rect',
        {
          class: 'zoom-area',
          x: left,
          y: plotTop,
          width: plotW,
          height: plotBottom - plotTop,
          fill: 'transparent',
          style: 'cursor: crosshair',
        },
        svg,
      );
      el('title', {}, zoomArea).textContent =
        'Drag across to zoom in on a stretch of time; double-click to see it all';
      // Over the bars too, which fill most of a busy plot; a click without a drag still opens one.
      svg.addEventListener('mousedown', function (down) {
        var box = svg.getBoundingClientRect();
        var downX = down.clientX - box.left;
        var downY = down.clientY - box.top;
        if (down.button !== 0 || downX < left || downX > right) return;
        if (downY < plotTop || downY > plotBottom) return;
        down.preventDefault();
        var origin = box.left;
        var from = Math.max(left, Math.min(right, downX));
        var band = el(
          'rect',
          {
            class: 'zoom-band',
            x: from,
            y: plotTop,
            width: 0,
            height: plotBottom - plotTop,
            fill: c.colors[0],
            'fill-opacity': 0.15,
            'pointer-events': 'none',
          },
          svg,
        );
        var to = from;
        var move = function (ev) {
          to = Math.max(left, Math.min(right, ev.clientX - origin));
          band.setAttribute('x', Math.min(from, to));
          band.setAttribute('width', Math.abs(to - from));
        };
        var up = function () {
          doc.removeEventListener('mousemove', move);
          doc.removeEventListener('mouseup', up);
          band.remove();
          if (Math.abs(to - from) < 6) return;
          zoom = { lo: tOf(Math.min(from, to)), hi: tOf(Math.max(from, to)) };
          render();
        };
        doc.addEventListener('mousemove', move);
        doc.addEventListener('mouseup', up);
      });
      svg.addEventListener('dblclick', function () {
        if (!zoom) return;
        zoom = null;
        render();
      });

      // Spans first, so a moment drawn on a span's row sits on top of it.
      var marks = el('g', {}, svg);
      spansFirst.forEach(function (i) {
        var e = events[i];
        var at = placed[i];
        if (!at) return;
        var color = chart.series.length === 0 ? c.colors[0] : c.colors[e.series % c.colors.length];
        var top = laneTop[e.lane] + at.k * rowH + (rowH - barH) / 2;
        var g = el('g', { class: 'event' + (e.opens ? ' opens' : ''), 'data-event': i }, marks);
        if (e.end === undefined) {
          var x = xOf(e.start);
          var cy = top + barH / 2;
          el(
            'path',
            {
              d:
                'M' +
                x +
                ',' +
                (cy - 7) +
                'L' +
                (x + 7) +
                ',' +
                cy +
                'L' +
                x +
                ',' +
                (cy + 7) +
                'L' +
                (x - 7) +
                ',' +
                cy +
                'Z',
              fill: color,
              stroke: c.surface,
              'stroke-width': 2,
            },
            g,
          );
          el('rect', { x: x - 9, y: top - 2, width: 18, height: barH + 4, fill: 'transparent' }, g);
        } else {
          x = at.x0;
          var full = at.x1 - at.x0;
          // A surface gap at the end keeps it apart from a span that starts as it stops.
          var w = Math.max(2, full > 4 ? full - GAP : full);
          el(
            'rect',
            { x: x, y: top, width: w, height: barH, rx: Math.min(4, w / 2), fill: color },
            g,
          );
          // With one kind of event its name says nothing; how long each took is what to compare.
          var took = duration(e.end - e.start);
          var said = chart.series.length > 1 ? e.label + ' \u00b7 ' + took : took;
          var room = Math.floor((w - 8) / CHAR);
          if (room >= said.length) {
            text(g, x + 4, top + 12, said, { fill: '#ffffff', 'font-size': 11.5 });
          } else {
            // Too short to hold it: the time goes just past either end, where nothing else on its
            // row is in the way.
            var others = laneRows[e.lane][at.k].filter(function (iv) {
              return !(iv.span && iv.x0 === at.x0 && iv.x1 === at.x1);
            });
            var tw = took.length * CHAR;
            // Past the end: stepping over a moment drawn at the very end, until something blocks.
            var after = x + w + 4;
            others
              .slice()
              .sort(function (p, q) {
                return p.x0 - q.x0;
              })
              .forEach(function (iv) {
                if (iv.x1 > at.x1 + 0.5 && iv.x0 < after + tw && iv.x0 <= after) after = iv.x1 + 3;
              });
            var afterFits =
              after + tw <= right &&
              !others.some(function (iv) {
                return iv.x0 < after + tw && iv.x1 > after;
              });
            var beforeEnd = x - 4;
            others
              .slice()
              .sort(function (p, q) {
                return q.x1 - p.x1;
              })
              .forEach(function (iv) {
                if (iv.x0 < at.x0 - 0.5 && iv.x1 > beforeEnd - tw && iv.x1 >= beforeEnd) {
                  beforeEnd = iv.x0 - 3;
                }
              });
            var beforeFits =
              beforeEnd - tw >= left &&
              !others.some(function (iv) {
                return iv.x1 > beforeEnd - tw && iv.x0 < beforeEnd;
              });
            if (afterFits) {
              text(g, after, top + 12, took, { fill: c.muted, 'font-size': 11.5 });
            } else if (beforeFits) {
              text(g, beforeEnd, top + 12, took, {
                fill: c.muted,
                'font-size': 11.5,
                'text-anchor': 'end',
              });
            } else if (room >= 3) {
              text(g, x + 4, top + 12, clip(chart.series.length > 1 ? e.label : took, room), {
                fill: '#ffffff',
                'font-size': 11.5,
              });
            }
          }
          if (w < 10) {
            el(
              'rect',
              { x: x - 4, y: top - 2, width: w + 8, height: barH + 4, fill: 'transparent' },
              g,
            );
          }
        }
        g.addEventListener('mousemove', function (ev) {
          showTimelineTip(i, ev, color);
        });
        g.addEventListener('mouseleave', hideTip);
        g.addEventListener('click', function () {
          if (e.opens) vscode.postMessage({ command: 'open', index: i });
        });
      });

      var height = plotBottom + 30;
      if (many && narrow) {
        height += drawLegend(svg, 0, height - 18, c.colors, c.ink, c.muted, c.width);
      } else if (many) {
        drawLegend(svg, c.width - legendW + 12, plotTop + 24, c.colors, c.ink, c.muted);
      }
      if (narrow) height += 16;
      text(svg, 0, height - (narrow ? 26 : 10), source ? 'Source: ' + source : '', {
        fill: c.muted,
        'font-size': 11,
      });
      text(
        svg,
        narrow ? 0 : c.width,
        height - 10,
        'Jasper Assistant' + (when ? ' \u00b7 ' + when : ''),
        {
          'text-anchor': narrow ? 'start' : 'end',
          fill: c.muted,
          'font-size': 11,
        },
      );
      svg.setAttribute('width', c.width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + c.width + ' ' + height);
      plotEl.appendChild(svg);
    }

    /** How long a span took: a time's in plain units, a plain number's in its own. */
    function duration(span) {
      if (chart.timeKind !== 'time') return fmt(span) + (chart.unit ? ' ' + chart.unit : '');
      if (span < 1000) return fmt(span) + ' ms';
      if (span < 60000) return fmt(span / 1000) + ' s';
      var min = Math.floor(span / 60000);
      if (min < 60) return min + ' min ' + Math.round((span % 60000) / 1000) + ' s';
      return Math.floor(min / 60) + ' h ' + (min % 60) + ' min';
    }

    function showTimelineTip(i, ev, color) {
      var e = chart.events[i];
      var at = function (t) {
        if (chart.timeKind !== 'time') return fmt(t) + (chart.unit ? ' ' + chart.unit : '');
        var d = new Date(t);
        var pad = function (n, w) {
          return String(n).padStart(w, '0');
        };
        return (
          pad(d.getHours(), 2) +
          ':' +
          pad(d.getMinutes(), 2) +
          ':' +
          pad(d.getSeconds(), 2) +
          '.' +
          pad(d.getMilliseconds(), 3)
        );
      };
      tipEl.textContent = '';
      var head = doc.createElement('div');
      head.className = 'tip-head';
      // With one kind of event, its lane is what names it.
      var oneKind = chart.series.length < 2;
      head.textContent = oneKind ? chart.lanes[e.lane] : e.label;
      tipEl.appendChild(head);
      var lines = oneKind ? [] : [[chart.laneColumn || 'Lane', chart.lanes[e.lane]]];
      if (e.end === undefined) {
        lines.push(['At', at(e.start)]);
      } else {
        lines.push(['From', at(e.start)], ['To', at(e.end)], ['Took', duration(e.end - e.start)]);
      }
      lines = lines.concat(e.details);
      lines.forEach(function (l, k) {
        var line = doc.createElement('div');
        line.className = 'tip-line';
        var swatch = doc.createElement('span');
        if (k === 0) {
          swatch.className = 'swatch';
          swatch.style.background = color;
        }
        var name = doc.createElement('span');
        name.textContent = l[0];
        var value = doc.createElement('span');
        value.className = 'tip-value';
        value.textContent = l[1];
        line.appendChild(swatch);
        line.appendChild(name);
        line.appendChild(value);
        tipEl.appendChild(line);
      });
      if (e.opens) {
        var hint = doc.createElement('div');
        hint.className = 'tip-hint';
        hint.textContent = 'Click to open';
        tipEl.appendChild(hint);
      }
      placeTip(ev);
    }

    /** Samples as a share of the whole run: one decimal under 10%, whole numbers above. */
    function runShare(samples) {
      var pct = (samples / Math.max(1, chart.samples)) * 100;
      return (pct < 10 ? pct.toFixed(1) : String(Math.round(pct))) + '%';
    }

    function showFlameTip(i, ev) {
      var n = chart.nodes[i];
      var all = Math.max(1, chart.samples);
      tipEl.textContent = '';
      var head = doc.createElement('div');
      head.className = 'tip-head';
      head.textContent = n.name;
      tipEl.appendChild(head);
      var lines = [
        ['With what it calls', fmt(n.total) + ' (' + fmt((n.total / all) * 100) + '%)'],
        ['In the method itself', fmt(n.self) + ' (' + fmt((n.self / all) * 100) + '%)'],
      ];
      // A block's receiver is always a block class: worth nothing to name.
      if (n.receiver && n.receiver.indexOf('ExecBlock') !== 0) lines.push(['Sent to', n.receiver]);
      lines.forEach(function (l) {
        var line = doc.createElement('div');
        line.className = 'tip-line';
        line.appendChild(doc.createElement('span'));
        var name = doc.createElement('span');
        name.textContent = l[0];
        var value = doc.createElement('span');
        value.className = 'tip-value';
        value.textContent = l[1];
        line.appendChild(name);
        line.appendChild(value);
        tipEl.appendChild(line);
      });
      var hint = doc.createElement('div');
      hint.className = 'tip-hint';
      hint.textContent =
        'Click to zoom in' +
        (n.method
          ? ', double-click to open'
          : n.depth === 0 && chart.code
            ? ', double-click to show its code'
            : '');
      tipEl.appendChild(hint);
      placeTip(ev);
    }

    /** The legend in stacking order: for upright columns the top segment first, as it is read. A
     *  column of entries at (x, y); given `across`, rows of entries that wrap within that width,
     *  answering the height they take. */
    function drawLegend(svg, x, y, colors, ink, muted, across) {
      var ids = chart.series.map(function (_, i) {
        return i;
      });
      var stacked = chart.type === undefined || chart.type === 'bar';
      if (stacked && orientation === 'vertical' && mode !== 'grouped') ids.reverse();
      var g = el('g', { class: 'legend' }, svg);
      var ex = x;
      var ey = y;
      ids.forEach(function (i, k) {
        var item = el(
          'g',
          { class: 'legend-item', 'data-series': i, role: 'button', tabindex: 0 },
          g,
        );
        var off = !!hidden[i];
        var w = 18 + CHAR * chart.series[i].length + 18;
        if (across) {
          if (ex > x && ex + w > x + across) {
            ex = x;
            ey += 20;
          }
        } else {
          ey = y + k * 20;
        }
        el(
          'rect',
          {
            x: ex,
            y: ey,
            width: 11,
            height: 11,
            rx: 2,
            fill: colors[i % colors.length],
            opacity: off ? 0.25 : 1,
          },
          item,
        );
        var t = text(item, ex + 18, ey + 10, chart.series[i], { fill: off ? muted : ink });
        if (across) ex += w;
        if (off) t.setAttribute('text-decoration', 'line-through');
        el('title', {}, item).textContent = (off ? 'Show ' : 'Hide ') + chart.series[i];
        var toggle = function () {
          if (hidden[i]) delete hidden[i];
          else hidden[i] = true;
          render();
        };
        item.addEventListener('click', toggle);
        item.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            toggle();
          }
        });
      });
      return ey - y + 24;
    }

    /** The line chart: a 2px line per shown series, broken where a value is missing, with a
     *  crosshair that names every line's value at the row nearest the pointer. Up to four lines are
     *  also named at their ends. Answers the height drawn. */
    function drawLines(plot, hits, c) {
      var rows = chart.rows;
      var n = rows.length;
      var vals = [];
      rows.forEach(function (r) {
        c.shown.forEach(function (s) {
          var v = r.values[s];
          if (typeof v === 'number' && isFinite(v) && (!logScale || v > 0)) vals.push(v);
        });
      });
      var lo = vals.length ? Math.min.apply(null, vals) : 0;
      var hi = vals.length ? Math.max.apply(null, vals) : 1;
      var yTicks;
      var yOf;
      var plotH = 300;
      var plotTop = c.plotTop + 8;
      if (logScale) {
        var a = Math.floor(Math.log10(lo || 1));
        var b = Math.ceil(Math.log10(hi || 10));
        if (b <= a) b = a + 1;
        yTicks = [];
        for (var e = a; e <= b; e++) yTicks.push(Math.pow(10, e));
        yOf = function (v) {
          return plotTop + plotH - ((Math.log10(v) - a) / (b - a)) * plotH;
        };
      } else {
        yTicks = niceRange(Math.min(0, lo), hi);
        var y0 = yTicks[0];
        var y1 = yTicks[yTicks.length - 1];
        yOf = function (v) {
          return plotTop + plotH - ((v - y0) / (y1 - y0)) * plotH;
        };
      }
      var labelled = chart.series.length > 1 && c.shown.length <= 4;
      var endW = labelled
        ? 14 +
          CHAR *
            Math.min(
              18,
              longest(
                c.shown.map(function (s) {
                  return chart.series[s];
                }),
              ),
            )
        : 8;
      var plotX = CHAR * longest(yTicks.map(fmt)) + 12;
      var plotW = c.width - c.legendW - plotX - endW - 8;
      var placed = chart.xKind === 'number' || chart.xKind === 'time';
      var xs = rows.map(function (r, i) {
        return placed ? r.x : i;
      });
      var xLo = n ? Math.min.apply(null, xs) : 0;
      var xHi = n ? Math.max.apply(null, xs) : 1;
      if (!(xHi > xLo)) {
        xLo -= 1;
        xHi += 1;
      }
      var xOf = function (x) {
        return plotX + ((x - xLo) / (xHi - xLo)) * plotW;
      };

      yTicks.forEach(function (t, k) {
        var y = yOf(t);
        var baseline = !logScale && t === 0;
        el(
          'line',
          {
            x1: plotX,
            x2: plotX + plotW,
            y1: y,
            y2: y,
            stroke: baseline || k === 0 ? c.muted : c.gridInk,
          },
          plot,
        );
        text(plot, plotX - 6, y + 4, fmt(t), { 'text-anchor': 'end', fill: c.muted });
      });
      var xTickY = plotTop + plotH + 16;
      if (chart.xKind === 'number') {
        niceRange(xLo, xHi).forEach(function (t) {
          if (t < xLo || t > xHi) return;
          text(plot, xOf(t), xTickY, fmt(t), { 'text-anchor': 'middle', fill: c.muted });
        });
      } else {
        var room = Math.max(
          1,
          Math.floor(
            plotW /
              (chart.xKind === 'time'
                ? 90
                : CHAR *
                    Math.min(
                      16,
                      longest(
                        rows.map(function (r) {
                          return r.label;
                        }),
                      ),
                    ) +
                  12),
          ),
        );
        var every = Math.max(1, Math.ceil(n / room));
        rows.forEach(function (r, i) {
          if (i % every !== 0) return;
          var t = chart.xKind === 'time' ? timeLabel(r.x, xHi - xLo) : clip(r.label, 16);
          // Kept inside the chart: the first and last labels would hang off its edges.
          var half = (t.length * CHAR) / 2;
          var at = Math.max(half, Math.min(c.width - half, xOf(xs[i])));
          text(plot, at, xTickY, t, { 'text-anchor': 'middle', fill: c.muted });
        });
      }
      if (chart.xColumn) {
        text(plot, plotX + plotW / 2, xTickY + 20, chart.xColumn, {
          'text-anchor': 'middle',
          fill: c.muted,
          'font-size': 11,
        });
      }

      var ends = [];
      c.shown.forEach(function (s) {
        var color = c.colors[s % c.colors.length];
        var d = '';
        var pen = false;
        var last = null;
        var asSteps = stepped();
        rows.forEach(function (r, i) {
          var v = r.values[s];
          if (typeof v !== 'number' || !isFinite(v) || (logScale && v <= 0)) {
            pen = false;
            return;
          }
          var px = xOf(xs[i]);
          var py = yOf(v);
          d +=
            pen && asSteps
              ? 'H' + px.toFixed(1) + 'V' + py.toFixed(1)
              : (pen ? 'L' : 'M') + px.toFixed(1) + ',' + py.toFixed(1);
          pen = true;
          last = py;
        });
        if (d) {
          el(
            'path',
            {
              d: d,
              fill: 'none',
              stroke: color,
              'stroke-width': 2,
              'stroke-linejoin': 'round',
              'stroke-linecap': 'round',
              class: 'series-line',
              'data-series': s,
            },
            plot,
          );
        }
        // Markers only where there are few points: on a dense line they hide it.
        if (n <= 12) {
          rows.forEach(function (r, i) {
            var v = r.values[s];
            if (typeof v !== 'number' || !isFinite(v) || (logScale && v <= 0)) return;
            el(
              'circle',
              {
                cx: xOf(xs[i]),
                cy: yOf(v),
                r: 4,
                fill: color,
                stroke: c.surface,
                'stroke-width': 2,
              },
              plot,
            );
          });
        }
        if (last !== null) ends.push({ s: s, y: last });
      });
      if (labelled) {
        ends.sort(function (p, q) {
          return p.y - q.y;
        });
        // Apart by a line each, and inside the plot: names of lines that end together would
        // otherwise pile onto the axis below it.
        var bottom = plotTop + plotH - 4;
        for (var k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 14);
        if (ends.length) ends[ends.length - 1].y = Math.min(ends[ends.length - 1].y, bottom);
        for (var j = ends.length - 2; j >= 0; j--)
          ends[j].y = Math.min(ends[j].y, ends[j + 1].y - 14);
        ends.forEach(function (end) {
          text(plot, plotX + plotW + 10, end.y + 4, clip(chart.series[end.s], 18), {
            fill: c.ink,
            class: 'end-label',
          });
        });
      }

      var cross = el(
        'line',
        {
          y1: plotTop,
          y2: plotTop + plotH,
          stroke: c.muted,
          'stroke-dasharray': '3 3',
          visibility: 'hidden',
        },
        hits,
      );
      var focus = el('g', { 'pointer-events': 'none' }, hits);
      var area = el(
        'rect',
        {
          x: plotX,
          y: plotTop,
          width: plotW,
          height: plotH,
          fill: 'transparent',
          class: 'crosshair',
        },
        hits,
      );
      area.addEventListener('mousemove', function (ev) {
        var box = area.getBoundingClientRect();
        var px = box.width > 0 ? plotX + ((ev.clientX - box.left) / box.width) * plotW : plotX;
        var best = 0;
        for (var i = 1; i < n; i++) {
          if (Math.abs(xOf(xs[i]) - px) < Math.abs(xOf(xs[best]) - px)) best = i;
        }
        var at = xOf(xs[best]);
        cross.setAttribute('x1', at);
        cross.setAttribute('x2', at);
        cross.setAttribute('visibility', 'visible');
        focus.textContent = '';
        c.shown.forEach(function (s) {
          var v = rows[best].values[s];
          if (typeof v !== 'number' || !isFinite(v) || (logScale && v <= 0)) return;
          el(
            'circle',
            {
              cx: at,
              cy: yOf(v),
              r: 4.5,
              fill: c.colors[s % c.colors.length],
              stroke: c.surface,
              'stroke-width': 2,
              class: 'focus-dot',
            },
            focus,
          );
        });
        showLineTip(best, ev, c.colors);
      });
      area.addEventListener('mouseleave', function () {
        cross.setAttribute('visibility', 'hidden');
        focus.textContent = '';
        hideTip();
      });
      return plotTop + plotH + 46 + 34;
    }

    function showLineTip(r, ev, colors) {
      var row = chart.rows[r];
      tipEl.textContent = '';
      var head = doc.createElement('div');
      head.className = 'tip-head';
      var x =
        chart.xKind === 'number' && typeof row.x === 'number'
          ? fmt(row.x)
          : chart.xKind === 'time' && typeof row.x === 'number'
            ? new Date(row.x).toLocaleString()
            : row.label;
      head.textContent = (chart.xColumn ? chart.xColumn + ' ' : '') + x;
      tipEl.appendChild(head);
      shownSeries().forEach(function (s) {
        var v = row.values[s];
        var line = doc.createElement('div');
        line.className = 'tip-line';
        var swatch = doc.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = colors[s % colors.length];
        var name = doc.createElement('span');
        name.textContent = chart.series[s];
        var value = doc.createElement('span');
        value.className = 'tip-value';
        value.textContent = typeof v === 'number' ? fmt(v) : '\u2013';
        line.appendChild(swatch);
        line.appendChild(name);
        line.appendChild(value);
        tipEl.appendChild(line);
      });
      placeTip(ev);
    }

    function placeTip(ev) {
      tipEl.hidden = false;
      var w = doc.defaultView.innerWidth || 800;
      tipEl.style.left = Math.min(ev.clientX + 14, w - 240) + 'px';
      tipEl.style.top = ev.clientY + 14 + 'px';
    }

    function showTip(r, ev) {
      var row = chart.rows[r];
      var dark =
        doc.body.classList.contains('vscode-dark') ||
        doc.body.classList.contains('vscode-high-contrast');
      var colors = dark ? DARK : LIGHT;
      var shown = shownSeries();
      var total = sum(
        shown.map(function (s) {
          return row.values[s] || 0;
        }),
      );
      tipEl.textContent = '';
      var head = doc.createElement('div');
      head.className = 'tip-head';
      head.textContent = row.label;
      tipEl.appendChild(head);
      var ids = shown.slice();
      if (orientation === 'vertical' && mode !== 'grouped') ids.reverse();
      ids.forEach(function (s) {
        var line = doc.createElement('div');
        line.className = 'tip-line';
        var swatch = doc.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = colors[s % colors.length];
        var name = doc.createElement('span');
        name.textContent = chart.series[s];
        var value = doc.createElement('span');
        value.className = 'tip-value';
        var v = row.values[s] || 0;
        value.textContent =
          fmt(v) + (mode === 'percent' && total > 0 ? ' (' + fmt((v / total) * 100) + '%)' : '');
        line.appendChild(swatch);
        line.appendChild(name);
        line.appendChild(value);
        tipEl.appendChild(line);
      });
      if (ids.length > 1) {
        var foot = doc.createElement('div');
        foot.className = 'tip-line tip-total';
        foot.innerHTML = '<span></span><span>Total</span><span class="tip-value"></span>';
        foot.lastChild.textContent = fmt(total);
        tipEl.appendChild(foot);
      }
      if (row.opens) {
        var hint = doc.createElement('div');
        hint.className = 'tip-hint';
        hint.textContent = 'Click to open';
        tipEl.appendChild(hint);
      }
      placeTip(ev);
    }

    function hideTip() {
      tipEl.hidden = true;
    }

    function setPressed(attr, value) {
      doc.querySelectorAll('[' + attr + ']').forEach(function (b) {
        b.setAttribute('aria-pressed', b.getAttribute(attr) === value ? 'true' : 'false');
      });
    }

    function fillSort() {
      sortEl.textContent = '';
      var options = [
        ['given', 'As the assistant sorted it'],
        ['total', 'Largest first'],
        ['name', 'By name'],
      ];
      if (chart.series.length > 1) {
        chart.series.forEach(function (s, i) {
          options.push(['series:' + i, 'By ' + s]);
        });
      }
      options.forEach(function (o) {
        var opt = doc.createElement('option');
        opt.value = o[0];
        opt.textContent = o[1];
        sortEl.appendChild(opt);
      });
      sortEl.value = sort;
    }

    doc.querySelectorAll('[data-orientation]').forEach(function (b) {
      b.addEventListener('click', function () {
        orientation = b.getAttribute('data-orientation');
        setPressed('data-orientation', orientation);
        render();
      });
    });
    doc.querySelectorAll('[data-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        mode = b.getAttribute('data-mode');
        setPressed('data-mode', mode);
        render();
      });
    });
    doc.querySelectorAll('[data-graphdir]').forEach(function (b) {
      b.addEventListener('click', function () {
        graphDir = b.getAttribute('data-graphdir');
        render();
      });
    });
    var zoomLevelEl = doc.getElementById('zoomLevel');
    var zoomFitEl = doc.getElementById('zoomFit');
    doc.getElementById('zoomIn').addEventListener('click', function () {
      zoomGraphAtCentre(graphZoom * ZOOM_STEP);
    });
    doc.getElementById('zoomOut').addEventListener('click', function () {
      zoomGraphAtCentre(graphZoom / ZOOM_STEP);
    });
    function zoomToTyped() {
      var percent = parseFloat(zoomLevelEl.value);
      if (isFinite(percent) && percent > 0) zoomGraphAtCentre(percent / 100);
      else showGraphZoom();
    }
    zoomLevelEl.addEventListener('change', zoomToTyped);
    zoomLevelEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') zoomToTyped();
      else if (ev.key === 'Escape') showGraphZoom();
    });
    zoomLevelEl.addEventListener('focus', function () {
      zoomLevelEl.select();
    });
    zoomFitEl.addEventListener('click', function () {
      graphFitting = true;
      showGraphZoom();
    });
    // Ctrl and the wheel zoom, as a trackpad's pinch does (it arrives as a wheel with Ctrl held);
    // the wheel alone still scrolls.
    plotEl.addEventListener(
      'wheel',
      function (ev) {
        if (!isGraph() || !(ev.ctrlKey || ev.metaKey)) return;
        ev.preventDefault();
        var box = plotEl.getBoundingClientRect();
        zoomGraphTo(
          graphZoom * Math.exp(-ev.deltaY * 0.002),
          ev.clientX - box.left,
          ev.clientY - box.top,
        );
      },
      { passive: false },
    );
    var usesEl = doc.getElementById('showUses');
    usesEl.addEventListener('click', function () {
      showUses = !showUses;
      usesEl.setAttribute('aria-pressed', String(showUses));
      refold();
    });
    var colourByEl = doc.getElementById('colourBy');
    /** The colouring's name, as its choice in the tab says it. */
    function colourWords() {
      var choice = colourByEl.querySelector('option[value="' + colourBy + '"]');
      return choice ? choice.textContent : colourBy;
    }
    colourByEl.addEventListener('change', function () {
      colourBy = colourByEl.value;
      needMeasures();
      hideTip();
      render();
    });
    var testsEl = doc.getElementById('showTests');
    testsEl.addEventListener('click', function () {
      showTests = !showTests;
      testsEl.setAttribute('aria-pressed', String(showTests));
      refold();
    });
    doc.querySelectorAll('[data-view]').forEach(function (b) {
      b.addEventListener('click', function () {
        flameView = b.getAttribute('data-view');
        showFlameView();
      });
    });
    // On the box's header, so a click must not also fold the box.
    doc.getElementById('openCode').addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ command: 'openCode' });
    });
    doc.getElementById('copyCode').addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      vscode.postMessage({ command: 'copyCode' });
    });
    doc.querySelectorAll('[data-grow]').forEach(function (b) {
      b.addEventListener('click', function () {
        flameDown = b.getAttribute('data-grow') === 'down';
        setPressed('data-grow', b.getAttribute('data-grow'));
        render();
      });
    });
    var stepsEl = doc.getElementById('steps');
    stepsEl.addEventListener('click', function () {
      steps = !stepped();
      stepsEl.setAttribute('aria-pressed', steps ? 'true' : 'false');
      render();
    });
    var logEl = doc.getElementById('logScale');
    logEl.addEventListener('click', function () {
      logScale = !logScale;
      logEl.setAttribute('aria-pressed', logScale ? 'true' : 'false');
      render();
    });
    sortEl.addEventListener('change', function () {
      sort = sortEl.value;
      render();
    });

    zoomAllEl.addEventListener('click', function () {
      zoom = null;
      render();
    });

    function showPrompt(on) {
      promptBox.hidden = !on;
      showPromptEl.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    showPromptEl.addEventListener('click', function () {
      showPrompt(promptBox.hidden);
    });
    doc.getElementById('copyPrompt').addEventListener('click', function () {
      vscode.postMessage({ command: 'copyPrompt' });
    });
    doc.getElementById('editPrompt').addEventListener('click', function () {
      vscode.postMessage({ command: 'editPrompt' });
    });

    // Right-click: Jasper's own menu on a bar, frame, event, box or their label, and never the
    // webview's Cut/Copy/Paste, which has nothing to cut or paste on a chart. Text boxes keep theirs.
    var menuEl = doc.getElementById('menu');
    function hideMenu() {
      menuEl.hidden = true;
    }
    function markAt(target) {
      var kinds = [
        ['data-row', 'row'],
        ['data-node', 'node'],
        ['data-event', 'event'],
        ['data-lane', 'lane'],
      ];
      for (var n = target; n && n !== plotEl; n = n.parentNode) {
        if (!n.getAttribute) continue;
        for (var k = 0; k < kinds.length; k++) {
          var v = n.getAttribute(kinds[k][0]);
          if (v !== null) return { kind: kinds[k][1], index: Number(v) };
        }
      }
      return null;
    }
    doc.addEventListener('contextmenu', function (ev) {
      if (ev.target.closest && ev.target.closest('#promptText, #codeText, #report')) return;
      ev.preventDefault();
      var mark = plotEl.contains(ev.target) ? markAt(ev.target) : null;
      if (!mark || !chart) return hideMenu();
      hideTip();
      menuEl.textContent = '';
      var items = [['copy', 'Copy name']];
      if (canAsk) items.push(['ask', 'Ask about this']);
      // A reference graph's box inspects its objects on a click, so its class is reached from here.
      var node = mark.kind === 'node' && chart.type === 'callGraph' && chart.nodes[mark.index];
      if (node && node.inspectsClass) items.push(['inspectClass', 'Inspect Class']);
      if (node && (node.inspects || node.proposal) && node.opens) {
        items.push(['openClass', 'Browse Class']);
      }
      if (node && canFold(mark.index)) items.push(['fold', 'Fold this step']);
      items.forEach(function (item) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.setAttribute('data-action', item[0]);
        b.textContent = item[1];
        b.addEventListener('click', function () {
          hideMenu();
          if (item[0] === 'fold') {
            foldedNodes[mark.index] = true;
            return refold();
          }
          vscode.postMessage({
            command: 'markMenu',
            action: item[0],
            kind: mark.kind,
            index: mark.index,
          });
        });
        menuEl.appendChild(b);
      });
      menuEl.hidden = false;
      var win = doc.defaultView;
      var left = Math.min(ev.clientX, win.innerWidth - menuEl.offsetWidth - 4);
      var top = Math.min(ev.clientY, win.innerHeight - menuEl.offsetHeight - 4);
      menuEl.style.left = Math.max(0, left) + 'px';
      menuEl.style.top = Math.max(0, top) + 'px';
    });
    doc.addEventListener('mousedown', function (ev) {
      if (!menuEl.contains(ev.target)) hideMenu();
    });
    doc.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') hideMenu();
    });
    doc.defaultView.addEventListener('blur', hideMenu);

    function svgText() {
      var svg = plotEl.querySelector('svg');
      if (!svg) return '';
      var saved = svg.cloneNode(true);
      // The zoom on screen is not part of the picture.
      saved.style.width = '';
      saved.style.height = '';
      if (!saved.getAttribute('style')) saved.removeAttribute('style');
      if (!prompt) return new XMLSerializer().serializeToString(saved);
      var desc = doc.createElementNS(NS, 'desc');
      desc.textContent = 'Prompt: ' + prompt;
      saved.insertBefore(desc, saved.firstChild);
      return new XMLSerializer().serializeToString(saved);
    }

    doc.getElementById('saveSvg').addEventListener('click', function () {
      vscode.postMessage({ command: 'save', format: 'svg', data: svgText() });
    });
    doc.getElementById('savePng').addEventListener('click', function () {
      var svg = plotEl.querySelector('svg');
      if (!svg) return;
      var w = Number(svg.getAttribute('width'));
      var h = Number(svg.getAttribute('height'));
      var url = URL.createObjectURL(new Blob([svgText()], { type: 'image/svg+xml' }));
      var img = new Image();
      img.onload = function () {
        var canvas = doc.createElement('canvas');
        canvas.width = w * 2;
        canvas.height = h * 2;
        var ctx = canvas.getContext('2d');
        ctx.scale(2, 2);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        vscode.postMessage({
          command: 'save',
          format: 'png',
          data: canvas.toDataURL('image/png').split(',')[1],
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        vscode.postMessage({ command: 'saveFailed' });
      };
      img.src = url;
    });

    function onMessage(event) {
      var msg = event.data;
      if (msg && msg.command === 'lightStep' && chart && chart.type === 'sequence') {
        return lightStep(msg.index);
      }
      if (msg && msg.command === 'measures' && chart && chart.type === 'callGraph') {
        measuring = false;
        measures = msg.measures || null;
        measureError = msg.error || '';
        return render();
      }
      if (!msg || msg.command !== 'chart') return;
      litStep = null;
      chart = msg.chart;
      tourAt = chart.tour && chart.tour.length ? chart.tourStart || 0 : null;
      tourBarEl.hidden = tourAt === null;
      source = msg.source || '';
      when = msg.when || '';
      prompt = msg.prompt || '';
      canAsk = msg.canAsk !== false;
      showPromptEl.hidden = !prompt;
      doc.getElementById('promptText').textContent = prompt;
      if (!prompt) showPrompt(false);
      var flame = chart.type === 'flame';
      zoom = null;
      zoomAllEl.hidden = true;
      doc.getElementById('flameTools').hidden = !flame;
      if (flame) {
        doc.getElementById('graphTools').hidden = true;
        doc.documentElement.classList.remove('fill-tab');
        doc.getElementById('barTools').hidden = true;
        doc.getElementById('lineTools').hidden = true;
        flameRoot = 0;
        flameView = 'graph';
        buildFlameTree();
        showFlameView();
        setPressed('data-grow', flameDown ? 'down' : 'up');
        render();
        return;
      }
      flameView = 'graph';
      showFlameView();
      doc.getElementById('graphTools').hidden = !isGraph();
      doc.getElementById('graphDir').hidden = chart.type !== 'callGraph';
      doc.documentElement.classList.toggle('fill-tab', isGraph());
      if (chart.type === 'timeline' || isGraph()) {
        graphDir = null;
        graphZoom = 1;
        graphFitting = false;
        graphPlace = null;
        foldedNodes = {};
        unfoldedBoxes = {};
        colourBy = (measurable() && chart.colourBy) || '';
        measures = chart.measures || null;
        measuring = false;
        measureError = '';
        colourByEl.value = colourBy;
        doc.getElementById('colourTools').hidden = !measurable();
        needMeasures();
        showUses = true;
        showTests = false;
        usesEl.setAttribute('aria-pressed', 'true');
        testsEl.setAttribute('aria-pressed', 'false');
        usesEl.hidden = !(chart.calls || []).some(function (call) {
          return hiddenWithUses(call);
        });
        testsEl.hidden =
          !chart.classes ||
          allTests() ||
          !chart.nodes.some(function (n) {
            return n.test;
          });
        if (chart.type === 'callGraph' && chart.foldable) {
          chart.foldable.folded.forEach(function (k) {
            foldedNodes[k] = true;
          });
        }
        doc.getElementById('barTools').hidden = true;
        doc.getElementById('lineTools').hidden = true;
        hidden = {};
        laneWidth = null;
        zoom = null;
        render();
        if (tourAt !== null) goToStop(tourAt);
        return;
      }
      var line = chart.type === 'line';
      orientation =
        (!line && chart.orientation) ||
        (chart.rows.length > MOST_COLUMNS ? 'horizontal' : 'vertical');
      logScale = false;
      logEl.setAttribute('aria-pressed', 'false');
      steps = null;
      stepsEl.setAttribute('aria-pressed', line && stepped() ? 'true' : 'false');
      doc.getElementById('barTools').hidden = line;
      doc.getElementById('lineTools').hidden = !line;
      mode = chart.series.length > 1 ? mode : 'stacked';
      sort = 'given';
      hidden = {};
      setPressed('data-orientation', orientation);
      setPressed('data-mode', mode);
      doc.getElementById('modes').hidden = chart.series.length < 2;
      fillSort();
      render();
    }

    doc.defaultView.addEventListener('message', onMessage);
    var redraw = null;
    plotEl.addEventListener('scroll', function () {
      if (plotEl.clientWidth) graphPlace = { left: plotEl.scrollLeft, top: plotEl.scrollTop };
    });
    doc.defaultView.addEventListener('resize', function () {
      // VS Code shrinks a tab it hides to nothing: drawing it then would only lose its place.
      if (!plotEl.clientWidth) return;
      if (redraw) return;
      redraw = setTimeout(function () {
        redraw = null;
        if (plotEl.clientWidth) render();
      }, 50);
    });
    // VS Code marks the theme on <body>: a theme change redraws in its colours.
    new doc.defaultView.MutationObserver(render).observe(doc.body, {
      attributes: true,
      attributeFilter: ['class'],
    });
    vscode.postMessage({ command: 'ready' });

    return {
      onMessage: onMessage,
      render: render,
      state: function () {
        return {
          orientation: orientation,
          mode: mode,
          sort: sort,
          hidden: Object.keys(hidden).map(Number),
          logScale: logScale,
          steps: chart && chart.type === 'line' ? stepped() : false,
          flameRoot: flameRoot,
          flameDown: flameDown,
          flameView: flameView,
          graphDir: graphDir,
        };
      },
    };
  }

  window.JasperChartView = { wire: wire, niceTicks: niceTicks, graphLayout: graphLayout };
  if (typeof acquireVsCodeApi === 'function') {
    var vscodeApi = acquireVsCodeApi();
    wire(document, vscodeApi);
    if (window.JasperAskPopup) {
      var ask = window.JasperAskPopup.wire(document, vscodeApi, {
        scope: document.getElementById('plot'),
      });
      window.addEventListener('message', function (event) {
        ask.onMessage(event.data);
      });
    }
  }
})();
