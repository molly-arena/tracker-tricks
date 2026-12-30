// ==UserScript==
// @name         Gradebook Helper
// @namespace    molly-gradebook-helper
// @version      0.8.1
// @description  Loads every submission, adds search, a "To grade" counter, a "Talk to" tab for students to explain things, and confetti
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/gradebook-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/gradebook-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  // This panel is for the gradebox only. Skip the student pages, which have their own tools.
  if (/StudentProgress|Student_GradeBook/i.test(location.pathname)) return;

  // The text that appears on every submission card in the gradebook.
  const CARD_TEXT = 'Submitted Date:';
  // Button labels added to each card. They are ignored when identifying a card.
  const TALK_TEXT = '💬 Talk later';
  const BACK_TEXT = '✓ Back to grade box';
  const OTHER_TEXT = '👤 Other grader';
  // Where the "Talk to" list is saved on this device (browser storage).
  const TALK_STORE = 'gh-talk-keys-v1';
  // Where the "Other teacher" list is saved on this device (browser storage). It also syncs through the sheet.
  const OTHER_STORE = 'gh-other-keys-v1';
  // Sync: each teacher's web app address (from their own Google Apps Script setup) is typed in once per device
  // and saved here. The script never contains it, so automatic updates can't erase it.
  const SYNC_URL_STORE = 'gh-sync-url-v1';
  // The sync code you typed on this device is saved here.
  const SYNC_TOKEN_STORE = 'gh-sync-token-v1';
  // Remembers whether the panel was collapsed on this device.
  const COLLAPSE_STORE = 'gh-collapsed-v1';
  // Remembers where the panel was dragged to on this device.
  // (v2 so that positions saved by earlier versions don't override the new top-right start.)
  const POS_STORE = 'gh-pos-v2';
  let collapseBtn = null; // the Hide / Show button
  let panelBody = null;   // everything below the top row (tabs, search, status)
  // Safety cap: the auto-loader gives up after this many scroll rounds so it can never run forever.
  const MAX_LOAD_ROUNDS = 60;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let panel = null;       // the control box at the bottom of the screen
  let countEl = null;     // the count text, e.g. "To grade: 12"
  let statusEl = null;    // the small line of status messages
  let searchEl = null;    // the search box
  let reloadBtn = null;   // the "Reload all" button
  let gradeTabBtn = null; // the "Grade box" tab
  let talkTabBtn = null;  // the "Talk to" tab
  let otherTabBtn = null; // the "Other" tab (cards for another teacher to grade)
  let view = 'grade';     // which tab is showing: 'grade', 'talk' or 'other'
  let query = '';         // what is typed in the search box
  let lastTotal = null;   // grade-box count the last time we checked
  let loading = false;    // true while the auto-loader is scrolling
  let baseStatus = '';    // the status message to show when nothing else is happening
  let statusTimer = null;
  let debounceTimer = null;
  let talkKeys = loadTalkKeys(); // identifiers of cards marked "talk to"
  let otherKeys = loadOtherKeys(); // identifiers of cards marked "other teacher"

  // ---------- 0. Saving the "Talk to" list ----------

  function loadTalkKeys() {
    try {
      return new Set(JSON.parse(localStorage.getItem(TALK_STORE) || '[]'));
    } catch (e) {
      return new Set(); // if storage is unavailable, start with an empty list
    }
  }

  function saveTalkKeys() {
    try {
      localStorage.setItem(TALK_STORE, JSON.stringify([...talkKeys]));
    } catch (e) {
      flash('Could not save the Talk list on this device.');
    }
    pushTalkKeys(); // also send the change to your Google Sheet
  }

  function loadOtherKeys() {
    try {
      return new Set(JSON.parse(localStorage.getItem(OTHER_STORE) || '[]'));
    } catch (e) {
      return new Set();
    }
  }

  function saveOtherKeys() {
    try {
      localStorage.setItem(OTHER_STORE, JSON.stringify([...otherKeys]));
    } catch (e) {
      flash('Could not save the Other teacher list on this device.');
    }
  }

  // ---------- Sync between your devices (through your Google Sheet) ----------

  // Asks for the sheet's web app address once per device, then remembers it.
  // Pressing Cancel saves "off", so sync stays off on this device until its saved settings are cleared.
  function syncUrl() {
    const saved = localStorage.getItem(SYNC_URL_STORE) || '';
    if (saved.startsWith('https://') || saved === 'off') return saved.startsWith('https://') ? saved : '';
    const typed = (prompt(
      'Paste the link from your Google Sheet setup. It starts with https://script.google.com.\n\n' +
      'Press Cancel to keep your list on this device only.\n\n' +
      'Not sure what this is? See the Tracker helper scripts teacher guide:\n' +
      'https://docs.google.com/document/d/14unTmTRefWRu9zwCsvDJZdAQG3L1_B-pvKcJ9ROKoRc/edit'
    ) || '').trim();
    localStorage.setItem(SYNC_URL_STORE, typed.startsWith('https://') ? typed : 'off');
    return typed.startsWith('https://') ? typed : '';
  }

  // Asks for the sync code once per device, then remembers it.
  function syncToken() {
    let token = localStorage.getItem(SYNC_TOKEN_STORE);
    if (!token) {
      token = (prompt('Paste your Gradebook sync code:') || '').trim();
      if (token) localStorage.setItem(SYNC_TOKEN_STORE, token);
    }
    return token;
  }

  // Downloads the Talk list from the sheet. The sheet's copy wins.
  async function pullTalkKeys() {
    const url = syncUrl();
    if (!url) return;
    const token = syncToken();
    if (!token) return;
    try {
      const res = await fetch(`${url}?token=${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!Array.isArray(data.keys)) throw new Error(data.error || 'unexpected reply');
      talkKeys = new Set(data.keys);
      try { localStorage.setItem(TALK_STORE, JSON.stringify(data.keys)); } catch (e) { /* ignore */ }
      // Older sheet scripts don't send the Other list, so only update it when it arrives.
      if (Array.isArray(data.otherKeys)) {
        otherKeys = new Set(data.otherKeys);
        try { localStorage.setItem(OTHER_STORE, JSON.stringify(data.otherKeys)); } catch (e) { /* ignore */ }
      }
      lastTotal = null;
      refresh();
      flash(`Synced. ${talkKeys.size} on the Talk list.`);
    } catch (e) {
      flash("Sync failed. Using this device's list. Check your sync code.");
    }
  }

  // Uploads the whole Talk list to the sheet.
  async function pushTalkKeys() {
    const url = localStorage.getItem(SYNC_URL_STORE) || '';
    const token = localStorage.getItem(SYNC_TOKEN_STORE);
    if (!url.startsWith('https://') || !token) return;
    try {
      // text/plain keeps the request simple enough for the sheet to accept from this site.
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ token, keys: [...talkKeys], otherKeys: [...otherKeys] }),
      });
    } catch (e) {
      flash('Could not sync this change. It is saved on this device.');
    }
  }

  // Sync settings: change the sync code, change the web app link, or turn sync on or off on this device.
  function syncSettings() {
    const url = localStorage.getItem(SYNC_URL_STORE) || '';
    const isOn = url.startsWith('https://');
    const choice = (prompt(
      'Sync settings. Type a number, then press OK:\n\n' +
      '1 = change my sync code\n' +
      '2 = change my web app link\n' +
      '3 = ' + (isOn ? 'turn sync off on this device (its list stays here)' : 'turn sync on') + '\n\n' +
      'Press Cancel to close.'
    ) || '').trim();

    if (choice === '1') {
      const code = (prompt('Type the new sync code. It must match SYNC_CODE in your Apps Script file, and that file must be deployed with the new version first.') || '').trim();
      if (!code) return;
      localStorage.setItem(SYNC_TOKEN_STORE, code);
      if (!isOn) { flash('New code saved. Sync is off, so choose 3 to turn it on.'); return; }
      pullTalkKeys();
      return;
    }
    if (choice === '2' || (choice === '3' && !isOn)) {
      const typed = (prompt('Paste the link from your Google Sheet setup. It starts with https://script.google.com.') || '').trim();
      if (!typed.startsWith('https://')) { flash('No link saved. Sync is unchanged.'); return; }
      localStorage.setItem(SYNC_URL_STORE, typed);
      pullTalkKeys();
      return;
    }
    if (choice === '3' && isOn) {
      localStorage.setItem(SYNC_URL_STORE, 'off');
      flash('Sync is off on this device. Your lists stay here.');
    }
  }

  // ---------- 1. Finding the submission cards on the page ----------

  function countIn(el) {
    return (el.textContent.match(/Submitted Date:/g) || []).length;
  }

  // Returns one element per submission card currently on the page.
  function findCards() {
    const cards = new Set();
    // Laptop layout: a table with one row per submission.
    document.querySelectorAll('table').forEach((table) => {
      const isGradeTable = [...table.querySelectorAll('th')].some((th) => /Submitted\s+Date/i.test(th.textContent));
      if (!isGradeTable) return;
      table.querySelectorAll('tr').forEach((row) => {
        if (row.querySelector('th') || row.querySelectorAll('td').length === 0) return;
        if (!/\d{1,2}\/\d{1,2}\/\d{4}/.test(row.textContent)) return;
        cards.add(row);
      });
    });
    // Phone layout: cards that contain the words "Submitted Date:".
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || !node.nodeValue.includes(CARD_TEXT)) continue;
      if (/^(SCRIPT|STYLE|NOSCRIPT)$/.test(parent.tagName)) continue;
      // Climb up to the outermost box that still holds only this one submission.
      let card = parent;
      for (let i = 0; i < 8 && card.parentElement && countIn(card.parentElement) === 1; i++) {
        card = card.parentElement;
      }
      cards.add(card);
    }
    return [...cards];
  }

  // A stable identifier for a card. Our own button labels are removed, so adding a button doesn't change it.
  function cardKey(card) {
    return card.textContent
      .split(TALK_TEXT).join('')
      .split(BACK_TEXT).join('')
      .split(OTHER_TEXT).join('')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
  }

  // Adds the "Talk later" and "Other teacher" buttons to a card (once) and keeps their labels correct.
  function updateTalkButton(card) {
    const key = cardKey(card);
    const inTalk = talkKeys.has(key);
    const inOther = otherKeys.has(key);
    const group = inOther ? 'other' : inTalk ? 'talk' : 'grade';
    card.dataset.ghGroup = group;
    card.dataset.ghFlagged = group === 'grade' ? '' : '1';

    // On the laptop table, put the buttons together in their own cell at the end of the row.
    // The site reads the Task cell's text as the task name, so the buttons must stay out of it.
    let host = card;
    if (card.tagName === 'TR') {
      host = card.querySelector('td.gh-talk-cell');
      if (!host) {
        host = document.createElement('td');
        host.className = 'gh-talk-cell';
        // Stack the buttons one above the other, so the cell stays narrow and both stay on screen.
        host.style.cssText = 'white-space:normal;vertical-align:middle;';
        card.appendChild(host);
      }
    }
    const talkBtn = ensureCardButton(card, host, 'gh-talk-btn', () => toggleGroup(card, 'talk'));
    const otherBtn = ensureCardButton(card, host, 'gh-other-btn', () => toggleGroup(card, 'other'));
    setText(talkBtn, inTalk ? BACK_TEXT : TALK_TEXT);
    setText(otherBtn, inOther ? BACK_TEXT : OTHER_TEXT);
  }

  // Creates one small card button (once) and returns it.
  function ensureCardButton(card, host, cls, onClick) {
    let btn = card.querySelector('.' + cls);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cls;
      // Kept small so table rows don't grow taller.
      btn.style.cssText = 'display:block;margin:1px 0;padding:1px 4px;line-height:1.1;border-radius:5px;border:1px solid #0055a4;background:#fff;color:#0055a4;font-size:11px;white-space:nowrap;';
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation(); // don't let the site also react to this click
        onClick();
      });
      host.appendChild(btn);
    }
    return btn;
  }

  // Moves a card to the "talk" or "other" list, or back to the grade box if it is already there.
  // Nothing is deleted: the card stays findable on its tab.
  function toggleGroup(card, group) {
    const key = cardKey(card);
    const target = group === 'talk' ? talkKeys : otherKeys;
    const elsewhere = group === 'talk' ? otherKeys : talkKeys;
    if (target.has(key)) {
      target.delete(key);
      flash('Moved back to the grade box.');
    } else {
      target.add(key);
      elsewhere.delete(key);
      flash(group === 'talk'
        ? 'Moved to the "Talk to" tab. It is saved, not deleted.'
        : 'Moved to the "Other teacher" tab. It is saved, not deleted.');
    }
    saveTalkKeys();
    saveOtherKeys();
    lastTotal = null; // moving a card is not "grading", so don't celebrate
    refresh();
  }

  // Hides cards that belong to the other tab or don't match the search text. Returns how many are showing.
  function applyFilter(cards) {
    const q = query.trim().toLowerCase();
    let shown = 0;
    cards.forEach((card) => {
      // Each card's group is 'grade', 'talk' or 'other', and the tab names match.
      const inThisTab = (card.dataset.ghGroup || 'grade') === view;
      const match = inThisTab && (q === '' || card.textContent.toLowerCase().includes(q));
      card.style.display = match ? '' : 'none';
      if (match) shown++;
    });
    return shown;
  }

  // ---------- 2. The control panel ----------

  function readCollapsed() {
    try {
      return localStorage.getItem(COLLAPSE_STORE) === '1';
    } catch (e) {
      return false;
    }
  }

  // Hides or shows everything below the top row of the panel.
  function setCollapsed(on) {
    panelBody.style.display = on ? 'none' : '';
    collapseBtn.textContent = on ? 'Show' : 'Hide';
    try {
      localStorage.setItem(COLLAPSE_STORE, on ? '1' : '0');
    } catch (e) { /* ignore if storage is unavailable */ }
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'gh-panel';
    // On a laptop, start the panel in the top-right corner. You can drag it anywhere after that.
    // On a phone, keep it full width above the browser's bottom bar.
    // Decide by the kind of screen (touch or mouse), not by window width, so a narrow laptop window stays a small panel.
    const onPhone = window.matchMedia('(pointer: coarse)').matches;
    panel.style.cssText = [
      'position:fixed', onPhone ? 'left:8px;right:8px;bottom:84px' : 'right:16px;width:360px;top:16px', 'z-index:2147483646',
      'background:#fff', 'border:2px solid #0055a4', 'border-radius:12px',
      'padding:8px', 'box-shadow:0 2px 10px rgba(0,0,0,.25)',
      'font:15px system-ui,sans-serif', 'color:#222'
    ].join(';');

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;';

    countEl = document.createElement('strong');
    countEl.textContent = 'To grade: …';

    reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.textContent = 'Load all tasks';
    reloadBtn.style.cssText = 'padding:6px 10px;border-radius:8px;border:1px solid #0055a4;background:#fff;color:#0055a4;';
    reloadBtn.addEventListener('click', loadAll);

    collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.style.cssText = 'padding:6px 10px;border-radius:8px;border:1px solid #0055a4;background:#fff;color:#0055a4;';
    collapseBtn.addEventListener('click', () => setCollapsed(panelBody.style.display !== 'none'));

    row.append(countEl, reloadBtn, collapseBtn);

    // Tabs: the grade box and the "Talk to" list.
    const tabs = document.createElement('div');
    tabs.style.cssText = 'display:flex;gap:6px;margin-top:6px;';
    gradeTabBtn = makeTab('Grade box', 'grade');
    talkTabBtn = makeTab('Talk to', 'talk');
    otherTabBtn = makeTab('Other grader', 'other');
    tabs.append(gradeTabBtn, talkTabBtn, otherTabBtn);

    searchEl = document.createElement('input');
    searchEl.type = 'search';
    searchEl.placeholder = 'Search student or task…';
    // 16px font stops iPhone Safari from zooming in when you tap the box.
    searchEl.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;padding:8px;font-size:16px;border:1px solid #888;border-radius:8px;';
    searchEl.addEventListener('input', () => {
      query = searchEl.value;
      refresh();
    });

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'margin-top:4px;color:#555;min-height:1.2em;font-size:13px;';

    panelBody = document.createElement('div');
    const settingsRow = document.createElement('div');
    settingsRow.style.cssText = 'margin-top:6px;text-align:right;';
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.textContent = 'Sync settings';
    settingsBtn.style.cssText = 'padding:3px 8px;border-radius:6px;border:1px solid #888;background:#fff;color:#444;font-size:12px;';
    settingsBtn.addEventListener('click', syncSettings);
    settingsRow.append(settingsBtn);

    panelBody.append(tabs, searchEl, statusEl, settingsRow);

    panel.append(row, panelBody);
    document.body.appendChild(panel);
    updateTabStyles();
    setCollapsed(readCollapsed());

    // Laptop only: the panel can be dragged by its top row, and it remembers where it was left.
    if (!onPhone) {
      restorePosition();
      makeDraggable(row);
    }
  }

  // Lets the panel be dragged by a handle (the top row). Buttons and boxes inside it don't start a drag.
  function makeDraggable(handle) {
    handle.style.cursor = 'move';
    handle.style.touchAction = 'none';
    let dragging = false;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input')) return;
      const rect = panel.getBoundingClientRect();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      // Keep the panel on screen.
      const left = Math.min(Math.max(0, startLeft + e.clientX - startX), window.innerWidth - 80);
      const top = Math.min(Math.max(0, startTop + e.clientY - startY), window.innerHeight - 40);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });

    const stop = () => {
      if (!dragging) return;
      dragging = false;
      try {
        localStorage.setItem(POS_STORE, JSON.stringify({ left: panel.style.left, top: panel.style.top }));
      } catch (e) { /* ignore if storage is unavailable */ }
    };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  // Puts the panel back where it was last dragged on this device.
  function restorePosition() {
    try {
      const pos = JSON.parse(localStorage.getItem(POS_STORE) || 'null');
      if (!pos || !pos.left || !pos.top) return;
      panel.style.left = pos.left;
      panel.style.top = pos.top;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    } catch (e) { /* ignore a bad saved value */ }
  }

  function makeTab(label, which) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.tab = which;
    btn.style.cssText = 'flex:1;padding:6px 2px;border-radius:8px;border:1px solid #0055a4;font-size:13px;';
    btn.addEventListener('click', () => {
      view = which;
      updateTabStyles();
      refresh();
    });
    btn.textContent = label;
    return btn;
  }

  // Highlights the tab that is showing.
  function updateTabStyles() {
    [gradeTabBtn, talkTabBtn, otherTabBtn].forEach((btn) => {
      const active = btn.dataset.tab === view;
      btn.style.background = active ? '#0055a4' : '#fff';
      btn.style.color = active ? '#fff' : '#0055a4';
      btn.style.fontWeight = active ? 'bold' : 'normal';
    });
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setBaseStatus(msg) {
    baseStatus = msg;
    statusEl.textContent = msg;
  }

  // Shows a short message, then goes back to the normal status line.
  function flash(msg) {
    statusEl.textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { statusEl.textContent = baseStatus; }, 3000);
  }

  // ---------- 3. Loading everything (the auto-scroll) ----------

  async function loadAll() {
    if (loading) return;
    loading = true;
    reloadBtn.disabled = true;
    setBaseStatus('Loading every submission… this can take 10–20 seconds.');

    let last = -1;
    let calmRounds = 0; // rounds in a row where the number of cards didn't change
    for (let round = 0; round < MAX_LOAD_ROUNDS && calmRounds < 3; round++) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1500); // give the site time to fetch and draw the next batch
      const n = findCards().length;
      statusEl.textContent = `Loading… ${n} submissions so far`; // live progress, so the screen doesn't need to be watched
      if (n === last) {
        calmRounds++;
      } else {
        calmRounds = 0;
        last = n;
      }
    }

    window.scrollTo(0, 0);
    loading = false;
    reloadBtn.disabled = false;

    // Regression check: tell Molly plainly if nothing was found, so a site change is noticed.
    if (last === 0) {
      setBaseStatus('No submissions on the page right now. If you expected some, the page layout may have changed. Tell Claude.');
    } else {
      setBaseStatus(`Loaded ${last} submissions. Search is ready.`);
    }
    lastTotal = null; // treat the freshly loaded list as the new starting point
    refresh();
  }

  // ---------- 4. Confetti ----------

  function confetti(pieceCount) {
    const canvas = document.createElement('canvas');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2147483647;';
    document.body.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    const colors = ['#0055a4', '#ffc20e', '#e63946', '#2a9d8f', '#9b5de5'];
    const pieces = Array.from({ length: pieceCount }, () => ({
      x: Math.random() * canvas.width,
      y: -Math.random() * 200,
      vx: (Math.random() - 0.5) * 6,
      vy: 2 + Math.random() * 4,
      size: 6 + Math.random() * 6,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.3,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));

    let frame = 0;
    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pieces.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.08; // gravity
        p.angle += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        ctx.restore();
      });
      frame++;
      if (frame < 180) {
        requestAnimationFrame(draw); // about 3 seconds at normal speed
      } else {
        canvas.remove();
      }
    }
    requestAnimationFrame(draw);
  }

  function celebrate(remaining) {
    confetti(remaining === 0 ? 220 : 90);
    flash(remaining === 0 ? 'All caught up! 🎉' : `Nice, one down! ${remaining} to go 🎉`);
  }

  // ---------- 5. Keeping everything up to date ----------

  // Runs whenever the page changes. Adds buttons, sorts cards into tabs, updates the counts,
  // and celebrates when the grade-box count goes down.
  function refresh() {
    const cards = findCards();

    if (!panel) {
      if (cards.length === 0) return; // nothing to help with yet
      buildPanel();
      // No automatic loading: the page only scrolls when you press "Reload all."
      setBaseStatus('Showing the first submissions. Press "Load all tasks" to load the rest.');
    }

    // Show this panel only while a gradebox is on screen. It hides on a student's course view,
    // which has the same address, so the address can't be used to tell them apart.
    const onGradebox = /Submitted\s+Date/.test(document.body.textContent);
    panel.style.display = onGradebox ? '' : 'none';

    cards.forEach(updateTalkButton);

    const counts = { grade: 0, talk: 0, other: 0 };
    cards.forEach((c) => { counts[c.dataset.ghGroup || 'grade']++; });
    const gradeCount = counts.grade;
    const shown = applyFilter(cards);
    const q = query.trim();

    const countWords = { grade: 'To grade', talk: 'Talk to', other: 'Other grader' };
    const countLabel = `${countWords[view]}: ${counts[view]}`;
    setText(countEl, q ? `${countLabel} (showing ${shown})` : countLabel);
    setText(gradeTabBtn, `Grade box (${counts.grade})`);
    setText(talkTabBtn, `Talk to (${counts.talk})`);
    setText(otherTabBtn, `Other grader (${counts.other})`);

    // Celebrate only when a card leaves the grade box because it was graded, not because it was moved.
    // Celebrate only on the gradebox. Leaving it empties the count too, and that must not count as grading.
    if (!loading && onGradebox && lastTotal !== null && gradeCount < lastTotal) {
      if (gradeCount > 0) {
        celebrate(gradeCount);
      } else {
        // Wait a moment first, so a page refresh that briefly empties the list doesn't count as "all done".
        setTimeout(() => {
          const stillGradebox = /Submitted\s+Date/.test(document.body.textContent);
          if (stillGradebox && findCards().length === 0) celebrate(0);
        }, 2500);
      }
    }
    if (!loading) lastTotal = gradeCount;
  }

  function watchPage() {
    new MutationObserver(() => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(refresh, 400);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  // ---------- Start ----------
  watchPage();
  refresh();
  pullTalkKeys(); // fetch the latest Talk list from the sheet, if sync is set up on this device
})();
