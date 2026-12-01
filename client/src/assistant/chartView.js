// The Jasper Assistant's chart tab: a stacked bar chart, drawn as one SVG holding its title, plot,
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
  // Narrower than this, the legend goes under the chart rather than beside it.
  var NARROW = 640;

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

  /** A time as an axis label, as fine as the span it sits in needs. */
  function timeLabel(ms, span) {
    var d = new Date(ms);
    var two = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    var hm = two(d.getHours()) + ':' + two(d.getMinutes());
    if (span <= 10 * 60 * 1000) return hm + ':' + two(d.getSeconds());
    if (span <= 2 * 86400 * 1000) return hm;
    var month = d.toLocaleString('en-US', { month: 'short' });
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

  function wire(doc, vscode) {
    var chart = null;
    var source = '';
    var when = '';
    var orientation = 'vertical';
    var mode = 'stacked';
    var sort = 'given';
    var hidden = {};
    var logScale = false;
    // Draw lines as steps: null until the user picks, when whole numbers over time are (stepped).
    var steps = null;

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
            text(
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

    /** The legend in stacking order: for upright columns the top segment first, as it is read. A
     *  column of entries at (x, y); given `across`, rows of entries that wrap within that width,
     *  answering the height they take. */
    function drawLegend(svg, x, y, colors, ink, muted, across) {
      var ids = chart.series.map(function (_, i) {
        return i;
      });
      if (chart.type !== 'line' && orientation === 'vertical' && mode !== 'grouped') ids.reverse();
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

    function svgText() {
      var svg = plotEl.querySelector('svg');
      return svg ? new XMLSerializer().serializeToString(svg) : '';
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
      if (!msg || msg.command !== 'chart') return;
      chart = msg.chart;
      source = msg.source || '';
      when = msg.when || '';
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
    doc.defaultView.addEventListener('resize', function () {
      if (redraw) return;
      redraw = setTimeout(function () {
        redraw = null;
        render();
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
        };
      },
    };
  }

  window.JasperChartView = { wire: wire, niceTicks: niceTicks };
  if (typeof acquireVsCodeApi === 'function') wire(document, acquireVsCodeApi());
})();
