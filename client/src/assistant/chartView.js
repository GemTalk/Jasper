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

  function niceTicks(max) {
    if (!(max > 0)) return [0, 1];
    var raw = max / 5;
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
    for (var v = 0; v < max + step; v += step) {
      ticks.push(+v.toPrecision(12));
      if (v >= max) break;
    }
    return ticks;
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

      var width = Math.max(480, plotEl.clientWidth || 800);
      var shown = shownSeries();
      var rows = order(shown);
      var many = chart.series.length > 1;
      var legendW = many ? Math.min(240, 36 + CHAR * longest(chart.series)) : 0;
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

      if (vertical) {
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

      if (many) drawLegend(svg, width - legendW + 12, plotTop, colors, ink, muted);
      text(svg, 0, height - 10, source ? 'Source: ' + source : '', {
        fill: muted,
        'font-size': 11,
      });
      text(svg, width, height - 10, 'Jasper Assistant' + (when ? ' · ' + when : ''), {
        'text-anchor': 'end',
        fill: muted,
        'font-size': 11,
      });
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      plotEl.appendChild(svg);
    }

    /** The legend in stacking order: for upright columns the top segment first, as it is read. */
    function drawLegend(svg, x, y, colors, ink, muted) {
      var ids = chart.series.map(function (_, i) {
        return i;
      });
      if (orientation === 'vertical' && mode !== 'grouped') ids.reverse();
      var g = el('g', { class: 'legend' }, svg);
      ids.forEach(function (i, k) {
        var item = el(
          'g',
          { class: 'legend-item', 'data-series': i, role: 'button', tabindex: 0 },
          g,
        );
        var off = !!hidden[i];
        el(
          'rect',
          {
            x: x,
            y: y + k * 20,
            width: 11,
            height: 11,
            rx: 2,
            fill: colors[i % colors.length],
            opacity: off ? 0.25 : 1,
          },
          item,
        );
        var t = text(item, x + 18, y + k * 20 + 10, chart.series[i], { fill: off ? muted : ink });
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
      tipEl.hidden = false;
      var w = doc.defaultView.innerWidth || 800;
      tipEl.style.left = Math.min(ev.clientX + 14, w - 240) + 'px';
      tipEl.style.top = ev.clientY + 14 + 'px';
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
      orientation =
        chart.orientation || (chart.rows.length > MOST_COLUMNS ? 'horizontal' : 'vertical');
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
        };
      },
    };
  }

  window.JasperChartView = { wire: wire, niceTicks: niceTicks };
  if (typeof acquireVsCodeApi === 'function') wire(document, acquireVsCodeApi());
})();
