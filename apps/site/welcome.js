// Post-checkout page: exchanges the Stripe Checkout session id for the API key and shows it once.
(function () {
  'use strict';

  var RTF = window.RTF;
  var STATES = ['loading', 'missing', 'error', 'issued-before', 'key'];

  function show(state) {
    STATES.forEach(function (name) {
      document.getElementById('state-' + name).hidden = name !== state;
    });
  }

  function fill(container, selector, value) {
    container.querySelectorAll(selector).forEach(function (el) {
      el.textContent = value || '';
    });
  }

  async function load(sessionId) {
    show('loading');
    try {
      var data = await RTF.request('/v1/billing/session?session_id=' + encodeURIComponent(sessionId));

      if (data.apiKey) {
        var view = document.getElementById('state-key');
        fill(view, '[data-email]', data.email);
        document.getElementById('api-key').textContent = data.apiKey;
        // Session storage only: lets the account page work in this tab without pasting the key again.
        try {
          sessionStorage.setItem('rtf_key', data.apiKey);
        } catch (_) {
          // Storage unavailable (private mode, blocked): the key is still on screen.
        }
        show('key');
        document.getElementById('state-key').querySelector('h1').focus();
        return;
      }

      var before = document.getElementById('state-issued-before');
      fill(before, '[data-email]', data.email);
      fill(before, '[data-prefix]', data.keyPrefix);
      show('issued-before');
    } catch (err) {
      document.getElementById('error-message').textContent = err.message;
      show('error');
    }
  }

  function init() {
    var sessionId = new URLSearchParams(window.location.search).get('session_id');
    if (!sessionId) {
      show('missing');
      return;
    }

    document.getElementById('state-key').querySelector('h1').setAttribute('tabindex', '-1');
    RTF.bindCopy(document.getElementById('copy-key'), function () {
      return document.getElementById('api-key').textContent;
    });
    document.getElementById('retry').addEventListener('click', function () {
      load(sessionId);
    });
    load(sessionId);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
