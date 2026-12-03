// Account page: sign in with Google or GitHub (a session cookie) or with an API key (kept in sessionStorage
// only), start the free trial, add a card, view usage, manage billing, rotate the key.
(function () {
  'use strict';

  var RTF = window.RTF;
  var STORAGE_KEY = 'rtf_key';
  var $ = function (id) {
    return document.getElementById(id);
  };

  // Falls back to memory when sessionStorage is unavailable. Never localStorage.
  var memoryKey = '';
  var store = {
    get: function () {
      try {
        return sessionStorage.getItem(STORAGE_KEY) || memoryKey;
      } catch (_) {
        return memoryKey;
      }
    },
    set: function (key) {
      memoryKey = key;
      try {
        sessionStorage.setItem(STORAGE_KEY, key);
      } catch (_) {
        // Keep the in-memory copy only.
      }
    },
    clear: function () {
      memoryKey = '';
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch (_) {
        // Nothing stored.
      }
    },
  };

  var STATUS = {
    trial: { label: 'Free trial', badge: 'badge-ok', notice: '' },
    active: { label: 'Active', badge: 'badge-ok', notice: '' },
    past_due: {
      label: 'Past due',
      badge: 'badge-warn',
      notice: 'Your last payment failed. Choose “Manage billing” to update your card; scraping may be paused until it is resolved.',
    },
    canceled: {
      label: 'Canceled',
      badge: 'badge-bad',
      notice: 'This subscription is canceled, so the key no longer works for scraping. To start again, choose “Add a card”.',
    },
  };

  var API = String(RTF.api || '').replace(/\/+$/, '');
  var SIGN_IN_ERRORS = {
    sign_in_failed: 'That sign-in did not complete. The provider must share a verified email address. Please try again.',
    sign_in_expired: 'That sign-in took too long or was already used. Please try again.',
    provider_unavailable: 'That sign-in method is not available right now.',
  };
  /** The API key in use, or undefined to let the sign-in cookie speak. */
  var keyOrSession = function () {
    return store.get() || undefined;
  };

  // Set by the sign-up page so that, back from Google or GitHub, the free trial starts without another click.
  var SIGNUP_FLAG = 'rtf_signup';
  var signupIntent = {
    set: function () {
      try {
        sessionStorage.setItem(SIGNUP_FLAG, '1');
      } catch (_) {
        // Without it the person presses “Start free” themselves.
      }
    },
    take: function () {
      try {
        var had = sessionStorage.getItem(SIGNUP_FLAG) === '1';
        sessionStorage.removeItem(SIGNUP_FLAG);
        return had;
      } catch (_) {
        return false;
      }
    },
  };

  function showFinish(email) {
    $('signin').hidden = true;
    $('dashboard').hidden = true;
    $('finish-email').textContent = email || 'your account';
    $('finish').hidden = false;
    $('link-existing').hidden = false;
  }

  /** Shows a key that can only be shown now. `first`: the account's first key, not a replacement. */
  function showNewKey(apiKey, first) {
    $('new-key-title').textContent = first ? 'Your API key' : 'Your new API key';
    $('new-key-note').textContent = first
      ? 'Claude Code, Claude and ChatGPT sign in through your browser and do not need it. Cursor, Codex, the other tools and the API do.'
      : 'The previous key has stopped working, so update REALTIME_API_KEY wherever you set it. Apps that signed in through your browser (Claude Code, Claude, ChatGPT) have been disconnected and need to sign in again.';
    $('new-key-value').textContent = apiKey;
    $('new-key').hidden = false;
  }

  /** Starts the free trial for the signed-in person and opens their dashboard. */
  async function startTrial(email) {
    try {
      var data = await RTF.request('/v1/billing/trial', { method: 'POST', body: {} });
      if (data && data.apiKey) showNewKey(data.apiKey, true);
      await loadAccount(undefined);
    } catch (err) {
      showFinish(email);
      RTF.showError($('finish-error'), 'Could not start your free trial: ' + err.message);
    }
  }

  function showSignin(message) {
    $('dashboard').hidden = true;
    $('finish').hidden = true;
    $('link-existing').hidden = true;
    $('signin').hidden = false;
    $('new-key').hidden = true;
    $('new-key-value').textContent = '';
    RTF.showError($('signin-error'), message || '');
    $('key-input').value = '';
    if (message) $('key-input').focus();
  }

  function render(data) {
    var usage = data.usage || {};
    var status = STATUS[data.status] || { label: data.status || 'Unknown', badge: 'badge-warn', notice: '' };

    $('acct-email').textContent = data.email || '';
    $('acct-prefix').textContent = data.keyPrefix || '';
    var badge = $('acct-status');
    badge.textContent = status.label;
    badge.className = 'badge ' + status.badge;

    var free = data.freeScrapes;
    var left = free ? Math.max(0, free.granted - free.used) : 0;
    var onTrial = data.status === 'trial';
    var price = data.pricePerScrapeUsd ? RTF.formatUsd(data.pricePerScrapeUsd) : '';
    var noticeText = status.notice;
    if (onTrial && left === 0) {
      noticeText = 'Your free scrapes are used up, so scraping is paused. Add a card to keep going at ' + price + ' per successful scrape.';
    }
    var notice = $('status-notice');
    notice.textContent = noticeText;
    notice.hidden = !noticeText;

    // The free-scrapes panel stays while there is a trial to finish or free scrapes left to use.
    $('trial').hidden = !(free && (onTrial || left > 0));
    if (free) {
      $('trial-left').textContent = RTF.formatInt(left);
      $('trial-granted').textContent = 'of ' + RTF.formatInt(free.granted) + ' free scrapes';
      $('trial-used').textContent = RTF.formatInt(free.used);
      $('trial-price').textContent = price;
      $('trial-note').textContent = onTrial
        ? 'There is no card on file. When the free scrapes run out, scraping stops until you add one. Free scrapes you have left are still free after that.'
        : 'These are used first. After that, scrapes are billed to your card.';
    }
    var needsCard = onTrial || data.status === 'canceled';
    $('add-card-button').hidden = !needsCard;
    $('portal-button').hidden = onTrial;
    $('portal-help').hidden = onTrial;
    $('month').hidden = onTrial;
    // A trial account can be swapped for one the person already pays for.
    $('link-existing').hidden = !(onTrial && !store.get());

    $('acct-scrapes').textContent = RTF.formatInt(usage.scrapes);
    $('acct-limit').textContent = data.monthlyScrapeLimit ? 'of ' + RTF.formatInt(data.monthlyScrapeLimit) + ' per month' : '';
    $('acct-cost').textContent = RTF.formatUsd(usage.estimatedCostUsd);
    $('acct-price').textContent = data.pricePerScrapeUsd ? RTF.formatUsd(data.pricePerScrapeUsd) + ' per successful scrape' : '';
    $('acct-period').textContent = formatPeriod(usage.period);
    $('acct-rate').textContent = data.rateLimitPerMinute ? RTF.formatInt(data.rateLimitPerMinute) + ' requests per minute' : '';

    $('signin').hidden = true;
    $('finish').hidden = true;
    $('dashboard').hidden = false;
  }

  function formatPeriod(period) {
    var match = /^(\d{4})-(\d{2})$/.exec(period || '');
    if (!match) return period || '';
    var date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  }

  /** Loads the account for `key`. Returns true when the dashboard is showing. */
  async function loadAccount(key) {
    try {
      render(await RTF.request('/v1/account', { key: key }));
      return true;
    } catch (err) {
      if (err.code === 'NO_ACCOUNT') {
        showFinish('');
      } else if (err.status === 401) {
        store.clear();
        showSignin(key ? 'That API key was not recognised. Check it and try again.' : '');
      } else if ($('dashboard').hidden) {
        RTF.showError($('signin-error'), 'Could not load your account: ' + err.message);
      } else {
        RTF.showError($('action-error'), 'Could not refresh your account: ' + err.message);
      }
      return false;
    }
  }

  /** Runs an account action with the button disabled; a 401 sends the user back to sign-in. */
  async function withButton(button, busyLabel, action) {
    var label = button.textContent;
    RTF.showError($('action-error'), '');
    RTF.setBusy(button, true);
    button.textContent = busyLabel;
    try {
      await action();
    } catch (err) {
      if (err.status === 401) {
        store.clear();
        showSignin('You have been signed out. Sign in again to continue.');
      } else {
        RTF.showError($('action-error'), err.message);
      }
    } finally {
      RTF.setBusy(button, false);
      button.textContent = label;
    }
  }

  function init() {
    $('signin-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var key = $('key-input').value.trim();
      RTF.showError($('signin-error'), '');
      if (!key) {
        RTF.showError($('signin-error'), 'Paste your API key to sign in.');
        $('key-input').focus();
        return;
      }
      var button = $('signin-button');
      RTF.setBusy(button, true);
      button.textContent = 'Signing in…';
      store.set(key);
      var ok = await loadAccount(key);
      if (!ok) store.clear();
      RTF.setBusy(button, false);
      button.textContent = 'Sign in';
      if (ok) $('key-input').value = '';
    });

    $('portal-button').addEventListener('click', function () {
      withButton($('portal-button'), 'Opening billing…', async function () {
        var data = await RTF.request('/v1/billing/portal', { method: 'POST', key: keyOrSession(), body: {} });
        if (!data || !data.url) throw new Error('The API did not return a billing portal link.');
        window.location.assign(data.url);
      });
    });

    $('rotate-button').addEventListener('click', function () {
      var sure = window.confirm(
        'Rotate your API key?\n\nYour current key stops working immediately. You will need to update it everywhere you use it, including the Claude Code plugin.',
      );
      if (!sure) return;
      withButton($('rotate-button'), 'Rotating…', async function () {
        var data = await RTF.request('/v1/account/rotate-key', { method: 'POST', key: keyOrSession(), body: {} });
        if (!data || !data.apiKey) throw new Error('The API did not return a new key.');
        // Only a tab that signed in with the old key needs the new one to keep working.
        if (store.get()) store.set(data.apiKey);
        showNewKey(data.apiKey, false);
        if (data.keyPrefix) $('acct-prefix').textContent = data.keyPrefix;
        $('new-key').scrollIntoView({ block: 'center' });
      });
    });

    $('refresh-button').addEventListener('click', function () {
      withButton($('refresh-button'), 'Refreshing…', async function () {
        await loadAccount(keyOrSession());
      });
    });

    async function signOut() {
      store.clear();
      try {
        await RTF.request('/v1/auth/logout', { method: 'POST', body: {} });
      } catch (_) {
        // Signed out locally either way.
      }
      showSignin('');
    }
    $('signout-button').addEventListener('click', signOut);
    $('finish-signout').addEventListener('click', signOut);

    $('finish-start').addEventListener('click', async function () {
      var button = $('finish-start');
      RTF.showError($('finish-error'), '');
      RTF.setBusy(button, true);
      await startTrial($('finish-email').textContent);
      RTF.setBusy(button, false);
    });

    $('add-card-button').addEventListener('click', function () {
      withButton($('add-card-button'), 'Opening checkout…', async function () {
        var data = await RTF.request('/v1/billing/checkout', { method: 'POST', key: keyOrSession(), body: {} });
        if (!data || !data.url) throw new Error('The API did not return a checkout link.');
        window.location.assign(data.url);
      });
    });

    $('link-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var button = $('link-button');
      RTF.showError($('link-error'), '');
      RTF.setBusy(button, true);
      try {
        await RTF.request('/v1/account/link-key', { method: 'POST', body: { apiKey: $('link-input').value.trim() } });
        $('link-input').value = '';
        $('link-existing').open = false;
        $('new-key').hidden = true;
        await loadAccount(undefined);
      } catch (err) {
        RTF.showError($('link-error'), err.message);
      } finally {
        RTF.setBusy(button, false);
      }
    });

    RTF.bindCopy($('copy-new-key'), function () {
      return $('new-key-value').textContent;
    });

    start();
  }

  /** Works out which screen to show: the dashboard, the start of the free trial, or sign-in. */
  async function start() {
    var params = new URLSearchParams(window.location.search);
    var signup = params.get('signup') === '1';
    var error = SIGN_IN_ERRORS[params.get('error')] || '';
    // Back from Stripe Checkout after adding a card: confirm it, so the account is active before it is shown.
    var checkoutSession = params.get('session_id');
    if (checkoutSession) {
      try {
        await RTF.request('/v1/billing/session?session_id=' + encodeURIComponent(checkoutSession));
      } catch (_) {
        // Stripe's webhook activates the account as well; the dashboard shows where things stand.
      }
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (signup) {
      signupIntent.set();
      $('page-title').textContent = 'Create your account';
      $('signin-lead').textContent = 'Sign in to start with 100 free scrapes. No card needed.';
    }

    var saved = store.get();
    if (saved && !signup) {
      loadAccount(saved);
      return;
    }

    var me = { providers: [], signedIn: false };
    try {
      me = await RTF.request('/v1/auth/me');
    } catch (_) {
      // Sign-in buttons stay hidden; the API key form still works.
    }
    (me.providers || []).forEach(function (provider) {
      var link = document.querySelector('[data-provider="' + provider + '"]');
      if (!link) return;
      link.href = API + '/auth/' + provider + '/start?next=account';
      link.hidden = false;
      $('sso').hidden = false;
    });
    // With no sign-in provider set up, the API key form is the only way in, so show it outright.
    if ($('sso').hidden) {
      $('key-signin').open = true;
      $('key-signin').classList.add('only');
    }

    if (me.signedIn && me.hasAccount) {
      signupIntent.take();
      loadAccount(undefined);
    } else if (me.signedIn && signupIntent.take()) startTrial(me.email);
    else if (me.signedIn) showFinish(me.email);
    else if (error) RTF.showError($('signin-error'), error);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
