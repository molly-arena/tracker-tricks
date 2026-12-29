// ==UserScript==
// @name         Grading Name Helper
// @namespace    molly-grading-name-helper
// @version      0.3.4
// @description  Remembers the student's name from the gradebox row you clicked, and shows it at the top of the full grading screen.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/grading-name-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/grading-name-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  const STORE_KEY = 'gn-last-click-v1';
  const BANNER_ID = 'gn-name-banner';

  function normalize(text) {
    return (text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  // Reads the submitted date and revision count from a gradebox row.
  // It matches each column by its heading (for example "Submitted Date" or "Revision Count").
  // If a heading isn't found, that item is left blank.
  function readRowDetails(row) {
    const details = { submitted: '', revisions: '' };
    const cells = [...row.children].filter((c) => c.tagName === 'TD');
    const table = row.closest('table');
    if (table) {
      [...table.querySelectorAll('th')].forEach((th, i) => {
        const cell = cells[i];
        if (!cell) return;
        const label = th.textContent.trim();
        if (!details.submitted && /submitted/i.test(label)) details.submitted = cell.textContent.trim();
        if (/revision/i.test(label)) details.revisions = cell.textContent.trim();
      });
    }
    // Fallback: take the first date in the row, if the heading wasn't found.
    if (!details.submitted) {
      const m = row.textContent.match(/\d{1,2}\/\d{1,2}\/\d{4}/);
      if (m) details.submitted = m[0];
    }
    return details;
  }

  // On the gradebox: when a task link in a row is clicked, remember that row's student, task, date and revisions.
  document.addEventListener('click', (event) => {
    const row = event.target.closest && event.target.closest('tr');
    if (!row) return;
    const studentLink = row.querySelector('a[onclick*="navToStudent"]');
    if (!studentLink) return;
    // The task link is the one that isn't the student link. (The student link is the one with navToStudent.)
    const taskLink = row.querySelector('a[onclick*="cancelDefault"]')
      || [...row.querySelectorAll('a')].find((a) => !/navToStudent/.test(a.getAttribute('onclick') || ''));
    const extra = readRowDetails(row);
    const record = {
      student: studentLink.textContent.trim(),
      task: taskLink ? taskLink.textContent.trim() : '',
      submitted: extra.submitted,
      revisions: extra.revisions,
    };
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(record));
    } catch (e) { /* ignore if storage is unavailable */ }
  }, true);

  // On the full grading screen: show the remembered student, if the task name matches.
  // Returns true when it is finished (shown, or not a case for this script), false if it should try again.
  function showStudentName(isLast) {
    if (!/CommonTask/i.test(location.pathname + location.href)) return true;
    let record = null;
    try {
      record = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null');
    } catch (e) { record = null; }
    if (!record || !record.student || !record.task) return true;

    // Compare with spaces and punctuation removed, and only the start of the task name, so small
    // differences in spacing or punctuation between the two pages don't hide the banner.
    const squash = (s) => normalize(s).replace(/[^a-z0-9]/g, '');
    // Read everything on the page, including text that isn't visible and the values inside boxes and menus.
    const boxTexts = [...document.querySelectorAll('input, textarea, select option')]
      .map((el) => el.value || el.textContent || '');
    const pageText = [document.title, document.documentElement.textContent, ...boxTexts].join(' ');
    const pageKey = squash(pageText);
    const fullKey = squash(record.task).slice(0, 40);
    // Also try the name without the "Task N:" part, in case the grading page leaves it out.
    const bareKey = squash(record.task.replace(/^\s*task\s*\d+\s*[:.\-–]\s*/i, '')).slice(0, 40);
    const found = (fullKey && pageKey.includes(fullKey)) || (bareKey && pageKey.includes(bareKey));
    if (!found) {
      // The grading page can load after the first check, so only report a miss on the last try.
      if (isLast) {
        console.log('Grading Name Helper: task name not found on this page. Looking for:', record.task);
        console.log('Grading Name Helper: start of the page text was:', pageText.replace(/\s+/g, ' ').slice(0, 400));
      }
      return false;
    }

    let el = document.getElementById(BANNER_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = BANNER_ID;
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483646;background:#e3f0fb;color:#0055a4;padding:6px 10px;font:bold 15px system-ui,sans-serif;border-bottom:2px solid #0055a4;';
      document.body.appendChild(el);
    }
    const parts = [`Student: ${record.student}`];
    if (record.submitted) parts.push(`Submitted: ${record.submitted}`);
    if (record.revisions) parts.push(`Revisions: ${record.revisions}`);
    el.textContent = parts.join('   ·   ');
    typeIntoStudentSearch(record.student);
    return true;
  }

  // Types the student's name into the site's Student search box (on the main page, outside this frame).
  // Only types if that panel is open. It doesn't press Enter or pick a result.
  function typeIntoStudentSearch(name) {
    let topDoc;
    try { topDoc = window.top.document; } catch (e) { return; } // the page isn't reachable from this frame

    function fill() {
      const box = topDoc.getElementById('txtStudent');
      if (!box || box.offsetParent === null) return false; // the Student panel is not open
      if (box.value !== name) {
        box.value = name;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('keyup', { bubbles: true }));
      }
      return true;
    }

    if (fill()) return; // the panel is already open, so just type

    // Open the "Student" panel from the left menu. Only an item whose text is exactly "Student" is clicked.
    const menuItem = [...topDoc.querySelectorAll('a, button, li, div, span')]
      .find((el) => el.textContent.trim() === 'Student' && el.offsetParent !== null);
    if (!menuItem) return; // menu not found, so leave the page alone
    menuItem.click();

    // Wait for the panel to slide open, then type. Give up after about 3 seconds.
    let waited = 0;
    const poll = setInterval(() => {
      waited += 200;
      if (fill() || waited >= 3000) clearInterval(poll);
    }, 200);
  }

  // The grading page can take a few seconds to fill in. Check every half second, for up to 15 seconds.
  // Typing into the Student box happens only once, on the try that finds the name.
  (function retry(attempt) {
    const isLast = attempt >= 30;
    if (showStudentName(isLast) || isLast) return;
    setTimeout(() => retry(attempt + 1), 500);
  })(0);
})();
