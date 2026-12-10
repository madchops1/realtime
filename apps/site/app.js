// Shared helpers for every page. Loaded after config.js.
(function () {
  'use strict';

  var RTF = (window.RTF = window.RTF || {});
  var API = String(RTF.api || '').replace(/\/+$/, '');

  /**
   * Calls the API and returns `data`. Throws an Error carrying `code` and `status`
   * when the API answers with an error or cannot be reached.
   */
  RTF.request = async function (path, opts) {
    opts = opts || {};
    var headers = { accept: 'application/json' };
    if (opts.key) headers.authorization = 'Bearer ' + opts.key;
    // The sign-in cookie lives on the parent domain, so it has to be sent across to the API host.
    var init = { method: opts.method || 'GET', headers: headers, credentials: 'include' };
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    var res;
    try {
      res = await fetch(API + path, init);
    } catch (_) {
      throw apiError('NETWORK', 'Could not reach the Realtime Fetch API. Check your connection and try again.', 0);
    }
    var payload = null;
    try {
      payload = await res.json();
    } catch (_) {
      // Non-JSON answer (for example a gateway error page): handled below.
    }
    if (!res.ok || !payload || payload.success !== true) {
      var e = (payload && payload.error) || {};
      throw apiError(e.code || 'HTTP_' + res.status, e.message || 'The API answered with HTTP ' + res.status + '.', res.status);
    }
    return payload.data;
  };

  function apiError(code, message, status) {
    var err = new Error(message);
    err.code = code;
    err.status = status;
    return err;
  }

  RTF.copy = async function (text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // Fallback for browsers or contexts without the async clipboard API.
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (_e) {
        ok = false;
      }
      area.remove();
      return ok;
    }
  };

  /** Wires a button so that clicking it copies whatever `getText()` returns. */
  RTF.bindCopy = function (button, getText) {
    var label = button.textContent;
    button.addEventListener('click', async function () {
      var ok = await RTF.copy(getText());
      button.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(function () {
        button.textContent = label;
      }, 1600);
    });
  };

  RTF.setBusy = function (button, busy) {
    if (busy) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    } else {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  };

  /** Shows `message` in the element with this id (a role="alert" paragraph); empty hides it. */
  RTF.showError = function (el, message) {
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  };

  RTF.formatUsd = function (amount) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(amount) || 0);
  };

  RTF.formatInt = function (n) {
    return new Intl.NumberFormat('en-US').format(Number(n) || 0);
  };

  // Which link brought this visitor: the utm_* tags on the address they arrived by and the site that
  // linked here. Kept in this browser only and sent once, with a sign-in, so that a new account can
  // be credited to the link that led to it. The first link seen is kept; later ones do not replace it.
  var SOURCE_KEY = 'rtf_source';
  var SOURCE_TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
  var SOURCE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/;

  function readSource() {
    try {
      return JSON.parse(localStorage.getItem(SOURCE_KEY) || 'null') || {};
    } catch (_) {
      return {};
    }
  }

  function noteSource() {
    try {
      if (localStorage.getItem(SOURCE_KEY)) return;
      var found = {};
      var params = new URLSearchParams(window.location.search);
      SOURCE_TAGS.forEach(function (tag) {
        var value = params.get(tag);
        if (value && SOURCE_TOKEN.test(value)) found[tag] = value;
      });
      var from = document.referrer ? new URL(document.referrer).hostname : '';
      var own = window.location.hostname.replace(/^www\./, '');
      if (from && from !== own && !from.endsWith('.' + own) && SOURCE_TOKEN.test(from)) found.ref = from;
      if (Object.keys(found).length) localStorage.setItem(SOURCE_KEY, JSON.stringify(found));
    } catch (_) {
      // Storage is off or the referrer is not an address: the sign-in simply carries no source.
    }
  }

  /** "&utm_source=...&ref=..." for a sign-in link, or "" when this visitor came by no tagged link. */
  RTF.sourceQuery = function () {
    var saved = readSource();
    return SOURCE_TAGS.concat('ref')
      .filter(function (name) {
        return typeof saved[name] === 'string' && SOURCE_TOKEN.test(saved[name]);
      })
      .map(function (name) {
        return '&' + name + '=' + encodeURIComponent(saved[name]);
      })
      .join('');
  };

  noteSource();

  function initCodeBlocks() {
    document.querySelectorAll('.code').forEach(function (block) {
      var pre = block.querySelector('pre');
      var head = block.querySelector('.code-head');
      if (!pre || !head || head.querySelector('.copy-btn')) return;
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-btn';
      button.textContent = 'Copy';
      button.setAttribute('aria-label', 'Copy code to clipboard');
      head.appendChild(button);
      RTF.bindCopy(button, function () {
        return pre.textContent.replace(/\n$/, '');
      });
    });
  }

  function init() {
    initCodeBlocks();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
