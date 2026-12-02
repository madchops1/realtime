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

  function initCheckout() {
    document.querySelectorAll('[data-checkout]').forEach(function (button) {
      var errorEl = document.getElementById(button.getAttribute('data-error') || 'checkout-error');
      var label = button.textContent;
      button.addEventListener('click', async function () {
        RTF.showError(errorEl, '');
        RTF.setBusy(button, true);
        button.textContent = 'Opening checkout…';
        try {
          var data = await RTF.request('/v1/billing/checkout', { method: 'POST', body: {} });
          if (!data || !data.url) throw new Error('The API did not return a checkout link.');
          window.location.assign(data.url);
        } catch (err) {
          // Signup starts with signing in; the account page continues to checkout afterwards.
          if (err.code === 'SIGN_IN_REQUIRED') {
            window.location.assign('/account?signup=1');
            return;
          }
          RTF.setBusy(button, false);
          button.textContent = label;
          RTF.showError(
            errorEl,
            'Could not start checkout: ' + err.message + ' If this keeps happening, email support@realtimefetch.com.',
          );
        }
      });
    });
    // Coming back with the browser's Back button restores the page from cache with the button still disabled.
    window.addEventListener('pageshow', function (event) {
      if (!event.persisted) return;
      document.querySelectorAll('[data-checkout]').forEach(function (button) {
        RTF.setBusy(button, false);
        if (button.dataset.label) button.textContent = button.dataset.label;
      });
    });
    document.querySelectorAll('[data-checkout]').forEach(function (button) {
      button.dataset.label = button.textContent;
    });
  }

  function init() {
    initCodeBlocks();
    initCheckout();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
