// ==UserScript==
// @name         Google Doc Retry
// @namespace    molly-google-doc-retry
// @version      0.3.0
// @description  When a task has a Document Submission but no attached file shows, reloads just the task panel (up to 3 times). Offers a Mark missing choice after that.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/google-doc-retry.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/google-doc-retry.user.js
// ==/UserScript==

(function () {
  'use strict';

  const MAX_TRIES = 3;
  const WAIT_BEFORE_CHECK_MS = 4000; // give the page time to draw the attached file
  const RELOAD_WAIT_MS = 2000;       // time to press "Don't reload" before the panel reloads
  const BANNER_ID = 'gd-retry-banner';

  // A Google sign-in popup means the doc will load, so the panel should not reload by itself.
  // We notice when this tab opens any popup window, and remember when it happened.
  const POPUP_KEY = 'gd-popup-last';
  const POPUP_WINDOW_MS = 5 * 60 * 1000; // a popup counts for 5 minutes after it opens
  function noteLoginPopup(url) {
    try { sessionStorage.setItem(POPUP_KEY, String(Date.now())); } catch (e) { /* ignore */ }
    console.log('Google Doc Retry: a popup window opened (' + (url || 'no address yet') + '). Auto reload is paused for 5 minutes.');
  }
  function sawLoginPopupRecently() {
    try {
      const t = parseInt(sessionStorage.getItem(POPUP_KEY) || '0', 10);
      return t > 0 && Date.now() - t < POPUP_WINDOW_MS;
    } catch (e) { return false; }
  }
  try {
    const originalOpen = window.open;
    window.open = function (url) {
      noteLoginPopup(typeof url === 'string' ? url : '');
      return originalOpen.apply(this, arguments);
    };
  } catch (e) { /* if this cannot be wrapped, the popup check just does nothing */ }

  // Only the task panel shows the Document Submission section. Skip everything else.
  if (!/CommonTask/i.test(location.pathname + location.href)) return;

  // Counts tries per task, so the limit holds across reloads of the same task.
  function taskKey() {
    return location.href.replace(/[?#].*$/, '') + (location.hash || '');
  }
  function getTries() {
    try { return parseInt(sessionStorage.getItem('gd-retry-' + taskKey()) || '0', 10); } catch (e) { return 0; }
  }
  function setTries(n) {
    try { sessionStorage.setItem('gd-retry-' + taskKey(), String(n)); } catch (e) { /* ignore */ }
  }

  // Remembers "don't reload" for this task, until the tab is closed.
  function isSkipped() {
    try { return sessionStorage.getItem('gd-skip-' + taskKey()) === '1'; } catch (e) { return false; }
  }
  function setSkipped() {
    try { sessionStorage.setItem('gd-skip-' + taskKey(), '1'); } catch (e) { /* ignore */ }
  }

  let pendingReload = null; // the timer for the next reload, so the button can cancel it

  // Shows the yellow message bar with optional buttons: [{ label, onClick }].
  function showBanner(msg, buttons) {
    let el = document.getElementById(BANNER_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = BANNER_ID;
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#fff3cd;color:#333;padding:6px 10px;font:14px system-ui,sans-serif;border-bottom:2px solid #d39e00;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    (buttons || []).forEach((b) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = b.label;
      btn.style.cssText = 'margin-left:10px;padding:3px 8px;border-radius:6px;border:1px solid #333;background:#fff;font-size:13px;';
      btn.addEventListener('click', b.onClick);
      el.appendChild(btn);
    });
    return el;
  }

  // Finds the "Task status" menu and selects the "Missing" choice. It does not submit the grade.
  function markMissing() {
    const label = [...document.querySelectorAll('label, td, th, div, span, b, strong')]
      .find((el) => /^\s*task status\s*:?\s*$/i.test(el.textContent || ''));
    let select = null;
    if (label) {
      let el = label;
      for (let i = 0; i < 4 && el && !select; i++) {
        select = el.querySelector('select');
        el = el.parentElement;
      }
    }
    if (!select) {
      select = [...document.querySelectorAll('select')].find((s) =>
        [...s.options].some((o) => /missing/i.test(o.textContent)));
    }
    // Prefer the exact "Missing Work" choice, then any choice containing "missing."
    const option = select && ([...select.options].find((o) => /^\s*missing work\s*$/i.test(o.textContent))
      || [...select.options].find((o) => /missing/i.test(o.textContent)));
    const el = document.getElementById(BANNER_ID);
    if (!select || !option) {
      el.firstChild.textContent = 'Could not find "Missing" in the Task status menu. Please choose it yourself.';
      return;
    }
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.scrollIntoView({ behavior: 'smooth', block: 'center' });
    select.focus();
    el.firstChild.textContent = `Task status set to "${option.textContent.trim()}." Check it, then press Submit Grade to save. Nothing is saved until you do.`;
  }

  // The attached file shows either as a "View file" link or as a direct Google Doc link.
  // If neither is on the page, the doc has not loaded (the bug).
  function hasAttachedFile() {
    return [...document.querySelectorAll('a')].some((a) =>
      /view file/i.test(a.textContent) || /docs\.google\.com\/document/i.test(a.href));
  }

  // The Document Submission section appears on any task that has one.
  function hasDocumentSubmission() {
    return /document submission/i.test(document.body.innerText || '');
  }

  setTimeout(() => {
    if (isSkipped()) return; // the teacher chose not to reload this task
    if (!hasDocumentSubmission()) return; // no Document Submission on this task
    if (hasAttachedFile()) {
      setTries(0); // the doc is showing, so reset the count for this task
      return;
    }

    const skipButton = {
      label: "Don't reload for this task",
      onClick: () => {
        setSkipped();
        if (pendingReload) clearTimeout(pendingReload); // cancel a reload that is about to happen
        const el = document.getElementById(BANNER_ID);
        if (el) el.remove();
      },
    };

    // A sign-in popup opened recently: the doc is expected to load, so do not reload automatically.
    // The banner still shows, with the buttons to reload or mark missing by hand.
    if (sawLoginPopupRecently()) {
      showBanner(
        'The attached doc has not shown yet, but a Google sign-in popup opened, so the panel is not reloading by itself. If the doc still does not show, press Reload panel.',
        [
          { label: 'Reload panel', onClick: () => location.reload() },
          { label: 'Mark missing', onClick: markMissing },
          skipButton,
        ]
      );
      return;
    }

    const tries = getTries();
    if (tries >= MAX_TRIES) {
      showBanner(
        'No attached doc after 3 tries. If the student was supposed to submit one, check that you are signed in to Google (and that the popup blocker is not stopping the sign-in), then press Reload panel. If there is no popup blocker and you are signed in, it is a safe bet to mark this "missing."',
        [
          { label: 'Reload panel', onClick: () => location.reload() },
          { label: 'Mark missing', onClick: markMissing },
          skipButton,
        ]
      );
      return;
    }

    setTries(tries + 1);
    showBanner(`The attached doc has not loaded. Reloading this panel in a few seconds (try ${tries + 1} of ${MAX_TRIES})…`, [skipButton]);
    // Wait before reloading, so there is time to press the button.
    pendingReload = setTimeout(() => location.reload(), RELOAD_WAIT_MS);
  }, WAIT_BEFORE_CHECK_MS);
})();
