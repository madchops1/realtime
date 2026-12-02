// Home page only: the data-stream background, the example console, tabs, the price calculator and the example video.
(function () {
  'use strict';

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Data-stream field ----------
     Rows of page source drift sideways and thin out toward the middle, so the copy stays readable.
     The left side is raw HTML tokens; the right side is the markdown they become. */
  var HTML_TOKENS = '<div class="post"><h1>Title</h1><p>Text <a href="/x">link</a></p><ul><li>item</li></ul><script>var a=1;</script><span id="n">42</span></div> ';
  var MD_TOKENS = '# Title  Text [link](/x)  - item  - item  ## Section  > quote  **bold**  `code`  1. first  2. second  | a | b |  --- ';
  var PALETTES = {
    hero: { color: '255,255,255', max: 0.5, edge: 0.34 },
    band: { color: '120,145,255', max: 0.55, edge: 0.4 },
    price: { color: '200,255,46', max: 0.16, edge: 1 },
  };

  function hash(x, y) {
    var n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }
  /** Smooth value noise in 0..1. */
  function noise(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  function startField(canvas) {
    var palette = PALETTES[canvas.getAttribute('data-field')] || PALETTES.hero;
    var ctx = canvas.getContext('2d');
    var CELL_W = 9, CELL_H = 17;
    var cols = 0, rows = 0, visible = true, last = 0;

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var rect = canvas.getBoundingClientRect();
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '12px "Geist Mono", ui-monospace, Menlo, monospace';
      ctx.textBaseline = 'top';
      cols = Math.ceil(rect.width / CELL_W);
      rows = Math.ceil(rect.height / CELL_H);
    }

    function draw(time) {
      var t = time / 1000;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (var y = 0; y < rows; y++) {
        var speed = 1.2 + hash(y, 7) * 3.2;
        var shift = Math.floor(t * speed);
        for (var x = 0; x < cols; x++) {
          var fx = x / cols;
          // 1 at both edges, 0 across the middle band.
          var edge = Math.max(0, (Math.abs(fx - 0.5) * 2 - (1 - palette.edge)) / palette.edge);
          if (edge <= 0.02) continue;
          var n = noise(x * 0.07 - t * 0.18, y * 0.16 + t * 0.05);
          var alpha = Math.max(0, (n - 0.34) * 1.9) * edge * palette.max;
          if (alpha < 0.03) continue;
          var tokens = fx < 0.5 ? HTML_TOKENS : MD_TOKENS;
          var ch = tokens.charAt((x + shift + y * 13) % tokens.length);
          if (ch === ' ') continue;
          ctx.fillStyle = 'rgba(' + palette.color + ',' + alpha.toFixed(3) + ')';
          ctx.fillText(ch, x * CELL_W, y * CELL_H);
        }
      }
    }

    function frame(time) {
      if (visible && time - last > 90) {
        last = time;
        draw(time);
      }
      requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener('resize', function () {
      resize();
      draw(performance.now());
    });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
      }).observe(canvas);
    }
    draw(4000);
    // Redraw once the mono font has loaded, so the first frame is not set in the fallback.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { resize(); draw(4000); });
    if (!reduceMotion) requestAnimationFrame(frame);
  }

  /* ---------- Example console ----------
     A prompt with a link in it, the plugin reading the page, and the markdown the AI is handed. */
  var SCENARIOS = [
    {
      prompt: 'Summarise https://en.wikipedia.org/wiki/Web_scraping',
      steps: [['found', '1 link in prompt'], ['read', '200 · 890 ms'], ['context', 'markdown added']],
      meta: ['200', 'http', '890 ms'],
      out: [
        ['h', '# Web scraping'],
        ['', ''],
        ['', 'Web scraping, web harvesting, or web data extraction is data scraping used for extracting data from websites.'],
        ['', ''],
        ['h', '## Techniques'],
        ['', ''],
        ['', '- Text pattern matching'],
        ['', '- HTML parsing'],
        ['', '- DOM parsing'],
      ],
    },
    {
      prompt: 'Who is quoted on https://quotes.toscrape.com/js/ ?',
      steps: [['found', '1 link in prompt'], ['read', '200 · 1,573 ms'], ['context', 'markdown added']],
      meta: ['200', 'browser', '1,573 ms'],
      out: [
        ['', '“The world as we have created it is a process of our thinking. It cannot be changed without changing our thinking.”'],
        ['l', 'by Albert Einstein'],
        ['', ''],
        ['', '“It is our choices, Harry, that show what we truly are, far more than our abilities.”'],
        ['l', 'by J.K. Rowling'],
      ],
    },
  ];

  function startDemo(root) {
    var promptEl = document.getElementById('demo-prompt');
    var metaEl = document.getElementById('demo-meta');
    var outEl = document.getElementById('demo-out');
    var tiers = {};
    root.querySelectorAll('[data-tier]').forEach(function (li) {
      tiers[li.getAttribute('data-tier')] = li;
    });
    var wait = function (ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };

    function setTier(name, state, text) {
      var li = tiers[name];
      if (state) li.setAttribute('data-state', state);
      else li.removeAttribute('data-state');
      li.querySelector('.state').textContent = text || '';
    }
    function reset() {
      Object.keys(tiers).forEach(function (name) { setTier(name, '', ''); });
      promptEl.textContent = '';
      metaEl.textContent = '';
      outEl.textContent = '';
    }
    function showMeta(meta) {
      metaEl.innerHTML = '';
      [['status', meta[0], true], ['read with', meta[1]], ['elapsed', meta[2]], ['billed', '$0.01', true]].forEach(function (pair) {
        var span = document.createElement('span');
        var b = document.createElement('b');
        b.textContent = pair[1];
        if (pair[2]) b.className = 'ok';
        span.append(pair[0] + ' ', b);
        metaEl.appendChild(span);
      });
    }
    function line(kind, text) {
      var span = document.createElement('span');
      if (kind) span.className = kind;
      outEl.append(span, '\n');
      return span;
    }
    function finish(s) {
      promptEl.textContent = s.prompt;
      s.steps.forEach(function (step) { setTier(step[0], 'hit', step[1]); });
      showMeta(s.meta);
      s.out.forEach(function (l) { line(l[0], l[1]).textContent = l[1]; });
    }

    async function play(s) {
      reset();
      for (var i = 1; i <= s.prompt.length; i++) {
        promptEl.textContent = s.prompt.slice(0, i);
        await wait(16);
      }
      await wait(350);
      // The page is read in the second step, so the markdown appears while the third one runs.
      for (var k = 0; k < s.steps.length; k++) {
        var step = s.steps[k];
        setTier(step[0], 'run', k === 1 ? 'reading' : '');
        if (k < 2) await wait(k === 1 ? 950 : 400);
        else {
          showMeta(s.meta);
          for (var j = 0; j < s.out.length; j++) {
            var text = s.out[j][1];
            var span = line(s.out[j][0], text);
            for (var c = 0; c < text.length; c += 3) {
              span.textContent = text.slice(0, c + 3);
              await wait(12);
            }
          }
        }
        setTier(step[0], 'hit', step[1]);
        await wait(300);
      }
      await wait(3600);
    }

    if (reduceMotion) {
      finish(SCENARIOS[1]);
      return;
    }
    (async function loop() {
      for (var i = 1; ; i = (i + 1) % SCENARIOS.length) await play(SCENARIOS[i]);
    })();
  }

  /* ---------- Code tabs ---------- */
  function initTabs() {
    document.querySelectorAll('[data-tabs]').forEach(function (block) {
      var buttons = block.querySelectorAll('[data-tab]');
      var panes = block.querySelectorAll('[data-pane]');
      buttons.forEach(function (button) {
        button.addEventListener('click', function () {
          var name = button.getAttribute('data-tab');
          buttons.forEach(function (b) { b.setAttribute('aria-selected', String(b === button)); });
          panes.forEach(function (pane) { pane.hidden = pane.getAttribute('data-pane') !== name; });
        });
      });
      // In a tabbed code block the shared copy button copies whichever pane is showing.
      var copy = block.classList.contains('code') ? block.querySelector('.copy-btn') : null;
      if (copy) {
        var fresh = copy.cloneNode(true);
        copy.replaceWith(fresh);
        window.RTF.bindCopy(fresh, function () {
          var pane = block.querySelector('[data-pane]:not([hidden])');
          return pane ? pane.textContent.replace(/\n$/, '') : '';
        });
      }
    });
  }

  /* ---------- Price calculator ---------- */
  function initCalc() {
    var range = document.getElementById('calc-range');
    if (!range) return;
    var count = document.getElementById('calc-count');
    var total = document.getElementById('calc-total');
    function update() {
      var n = Number(range.value);
      count.textContent = window.RTF.formatInt(n);
      total.textContent = '$' + window.RTF.formatInt(n * 0.01);
    }
    range.addEventListener('input', update);
    update();
  }

  /* ---------- Example video ----------
     Plays while it is on screen and pauses when it scrolls away. With reduced motion it waits
     for the visitor to press play. The scene start times match apps/video/index.html. */
  function initShowcase() {
    var video = document.getElementById('showcase-video');
    if (!video) return;
    // The cards under the video jump to their part of it, and light up while that part plays.
    var cards = Array.prototype.slice.call(document.querySelectorAll('[data-seek]'));
    cards.forEach(function (card) {
      card.addEventListener('click', function () {
        video.currentTime = Number(card.getAttribute('data-seek'));
        video.muted = false; // A click is a request to watch, so the narration comes on.
        video.play().catch(function () {});
        video.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      });
    });
    video.addEventListener('timeupdate', function () {
      var current = null;
      cards.forEach(function (card) {
        if (video.currentTime >= Number(card.getAttribute('data-seek'))) current = card;
      });
      if (video.currentTime >= 39.2) current = null;
      cards.forEach(function (card) { card.setAttribute('aria-pressed', String(card === current)); });
    });
    if (reduceMotion || !('IntersectionObserver' in window)) return;
    var stoppedByVisitor = false, pausedByScroll = false;
    video.addEventListener('pause', function () {
      if (pausedByScroll) pausedByScroll = false;
      else stoppedByVisitor = true;
    });
    video.addEventListener('play', function () { stoppedByVisitor = false; });
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) {
        if (!stoppedByVisitor) video.play().catch(function () {});
      } else if (!video.paused) {
        pausedByScroll = true;
        video.pause();
      }
    }, { threshold: 0.4 }).observe(video);
  }

  /* ---------- Connect dropdown ----------
     Picking a tool opens its steps in the install section below. */
  function initConnect() {
    document.querySelectorAll('[data-connect]').forEach(function (root) {
      var toggle = root.querySelector('.connect-toggle');
      var menu = root.querySelector('.connect-menu');
      var links = menu.querySelectorAll('a');
      function setOpen(open, focusFirst) {
        menu.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        if (open && focusFirst) links[0].focus();
      }
      toggle.addEventListener('click', function () { setOpen(menu.hidden); });
      toggle.addEventListener('keydown', function (event) {
        if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true, true); }
      });
      menu.addEventListener('keydown', function (event) {
        var index = Array.prototype.indexOf.call(links, document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          links[(index + (event.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length].focus();
        }
      });
      root.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && !menu.hidden) { setOpen(false); toggle.focus(); }
      });
      document.addEventListener('click', function (event) {
        if (!root.contains(event.target)) setOpen(false);
      });
      links.forEach(function (link) {
        link.addEventListener('click', function () {
          var tab = document.querySelector('.install-nav [data-tab="' + link.getAttribute('data-install') + '"]');
          if (tab) tab.click();
          setOpen(false);
        });
      });
    });
  }

  function init() {
    document.querySelectorAll('canvas[data-field]').forEach(startField);
    var demo = document.getElementById('demo');
    if (demo) startDemo(demo);
    initTabs();
    initConnect();
    initCalc();
    initShowcase();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
