// ==UserScript==
// @name         Task Name Search
// @namespace    molly-task-checker
// @version      0.6.2
// @description  On a student's page, checks their courses for a task name. Narrow the courses to your own with your name.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/task-checker.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/task-checker.user.js
// ==/UserScript==

(function () {
  'use strict';

  const GRADEBOOK_PATH = '/StaffMember/Student_GradeBook';
  // Each teacher's name is saved on their own device, so every teacher types their own once.
  const MY_NAME_STORE = 'ac-my-name-v1';

  const taskCache = new Map();        // course number -> tasks already read for the current student
  let knownCourses = new Map();       // course number -> { id, name, staffText } for the current student
  let knownFor = null;                // which student knownCourses belongs to
  let completedChecked = false;       // have we already looked for this student's completed courses
  let discovering = false;            // true while the completed courses are being looked for
  let courseRows = [];                // one entry per course on the panel: { id, name, staffText, box }
  let courseListEl = null;            // the box that holds the course checkboxes
  let currentSig = null;              // which courses the panel is showing, used to spot changes
  let studentId = null;
  let panel = null;
  let nameEl = null;
  let searchEl = null;
  let statusEl = null;
  let resultsEl = null;
  let summaryEl = null;
  let attempts = 0;
  let watchTimer = null;
  let bodyEl = null;        // everything below the title bar (hidden when the panel is minimized)
  let minimizeBtn = null;   // the Minimize / Show button on the title bar
  // Remembers where the panel was dragged to on this device. It always starts minimized.
  const POS_STORE = 'tc-pos-v1';

  function normalize(text) {
    return text.toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ---------- Saving your name on this device ----------

  function readMyName() {
    try {
      return localStorage.getItem(MY_NAME_STORE) || '';
    } catch (e) {
      return '';
    }
  }

  function saveMyName(name) {
    try {
      localStorage.setItem(MY_NAME_STORE, name);
    } catch (e) { /* ignore if storage is unavailable */ }
  }

  // ---------- Finding the courses on the page ----------

  const COURSE_SELECTOR = '[onclick*="coursegroupId"], [href*="coursegroupId"]';

  function countCourseLinks(el) {
    return el.querySelectorAll(COURSE_SELECTOR).length;
  }

  // Finds every course currently showing on the page, with its number, name, and the text of its card (which includes the staff names).
  function readCourses() {
    // Skip the gradebox, which has "Submitted Date" on it.
    if (/Submitted\s+Date/.test(document.body.textContent)) return [];

    const found = new Map();
    document.querySelectorAll(COURSE_SELECTOR).forEach((el) => {
      const text = (el.getAttribute('onclick') || '') + ' ' + (el.getAttribute('href') || '');
      const match = text.match(/coursegroupId=(\d+)/);
      const name = el.textContent.trim();
      if (!match || !name || found.has(match[1])) return;

      // Climb to the biggest box around this course that holds only this one course.
      let card = el;
      for (let i = 0; i < 8 && card.parentElement && countCourseLinks(card.parentElement) === 1; i++) {
        card = card.parentElement;
      }
      found.set(match[1], { id: match[1], name, staffText: normalize(card.textContent) });
    });
    return [...found.values()];
  }

  // Adds any courses on screen to the list for this student. Courses already in the list stay, even if hidden later.
  function mergeVisible() {
    readCourses().forEach((c) => {
      if (!knownCourses.has(c.id)) knownCourses.set(c.id, c);
    });
  }

  // The student number is not in the address bar, so it is found in the page's code.
  function findStudentId() {
    // Best source: the course links themselves, since each one names the student it belongs to.
    for (const el of document.querySelectorAll(COURSE_SELECTOR)) {
      const m = (el.getAttribute('onclick') || '').match(/studentId=(\d+)/i);
      if (m) return m[1];
    }
    const html = document.documentElement.innerHTML;
    const match = html.match(/StudentProgress\/(\d+)/) || html.match(/studentId=(\d+)/i);
    return match ? match[1] : null;
  }

  // Completed courses are hidden until "Toggle Completed Courses" is checked. Find that box.
  function findToggle() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (/Toggle Completed Courses/i.test(node.nodeValue)) {
        let el = node.parentElement;
        for (let i = 0; i < 4 && el; i++) {
          const box = el.querySelector('input[type="checkbox"]');
          if (box) return box;
          el = el.parentElement;
        }
      }
    }
    return null;
  }

  // Briefly checks "Toggle Completed Courses" to learn the completed courses, then puts the box back the way it was.
  async function discoverCompleted() {
    completedChecked = true;
    const toggle = findToggle();
    if (!toggle || toggle.checked) {
      mergeVisible(); // already showing, or there is no box
      refreshCourseList();
      return;
    }
    discovering = true;
    toggle.click();
    await sleep(1200);
    mergeVisible();
    const again = findToggle();
    if (again && again.checked) again.click(); // restore the box to unchecked
    await sleep(300);
    discovering = false;
    refreshCourseList();
  }

  // Runs the completed-course lookup once per student, when the panel is opened (or searched).
  // If a lookup is already running, wait for that one instead of starting another.
  let discoveryPromise = null;
  function ensureCompleted() {
    if (discoveryPromise) return discoveryPromise;
    if (completedChecked || knownCourses.size === 0) return Promise.resolve();
    discoveryPromise = discoverCompleted().finally(() => { discoveryPromise = null; });
    return discoveryPromise;
  }

  // Reads one course's task table for this student, the same table the gradebook shows.
  async function fetchTasks(courseId) {
    const url = `${GRADEBOOK_PATH}?studentId=${studentId}&coursegroupId=${courseId}`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // The page can hold more than one table (for example, a chart's). Use the one whose columns include "Task."
    const tables = [...doc.querySelectorAll('table')];
    const table = tables.find((t) => /\btask\b/i.test(t.querySelector('tr') ? t.querySelector('tr').textContent : ''))
      || tables.sort((a, b) => b.querySelectorAll('tr').length - a.querySelectorAll('tr').length)[0];
    if (!table) throw new Error('no task table found');

    // Find the columns by their header names. Header cells may be <th> or <td>, so check the first row of the table.
    const headerRow = table.querySelector('tr');
    const headers = headerRow
      ? [...headerRow.querySelectorAll('th, td')].map((c) => normalize(c.textContent))
      : [];
    const taskCol = headers.indexOf('task') >= 0 ? headers.indexOf('task') : 0;
    const statusCol = headers.indexOf('status');
    const submittedCol = headers.indexOf('submitted');

    const tasks = [];
    table.querySelectorAll('tr').forEach((tr) => {
      // Some rows put the task name in a header-style cell (<th>), so read both kinds of cell.
      // Skip the first row, which is the column titles.
      const cells = tr === headerRow ? [] : tr.querySelectorAll('td, th');
      if (cells.length === 0) return; // header row or spacer row
      const task = cells[taskCol] ? cells[taskCol].textContent.replace(/\s+/g, ' ').trim() : '';
      if (!task) return;
      tasks.push({
        task,
        status: statusCol >= 0 && cells[statusCol] ? cells[statusCol].textContent.trim() : '',
        submitted: submittedCol >= 0 && cells[submittedCol] ? cells[submittedCol].textContent.trim() : '',
      });
    });
    return tasks;
  }

  // ---------- Panel ----------

  function makeButton(label, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.style.cssText = 'padding:6px 8px;margin:4px 4px 0 0;border-radius:8px;border:1px solid #0055a4;background:#fff;color:#0055a4;font-size:14px;';
    btn.addEventListener('click', onClick);
    return btn;
  }

  function setStatus(msg) {
    statusEl.textContent = msg;
  }

  function updateSummary() {
    const checked = courseRows.filter((c) => c.box.checked).length;
    summaryEl.textContent = `Courses to check (${checked} of ${courseRows.length})`;
  }

  function setChecked(test) {
    courseRows.forEach((c) => { c.box.checked = test(c); });
    updateSummary();
  }

  // Checks only the courses whose staff names include the name in the box.
  function showMyCourses(quiet) {
    const me = normalize(nameEl.value);
    if (!me) {
      if (!quiet) setStatus('Type your name to narrow to your courses, or leave it blank to search all courses.');
      return;
    }
    saveMyName(nameEl.value.trim());
    let matches = 0;
    setChecked((c) => {
      const mine = c.staffText.includes(me);
      if (mine) matches++;
      return mine;
    });
    if (!quiet) {
      setStatus(matches
        ? `Showing ${matches} of your courses.`
        : 'No course lists that name. Check the spelling as it appears on your courses.');
    }
  }

  // Fills the course checkbox list for the student currently on screen.
  function rebuildCourseList(courses) {
    courseListEl.textContent = '';
    courseRows = courses.map((course) => {
      const label = document.createElement('label');
      label.style.cssText = 'display:block;padding:2px 0;';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = true;
      box.addEventListener('change', updateSummary);
      label.append(box, ' ' + course.name);
      courseListEl.appendChild(label);
      return { id: course.id, name: course.name, staffText: course.staffText, box };
    });
    updateSummary();
  }

  // Updates the course list only when the set of courses for this student has changed.
  function refreshCourseList() {
    const courses = [...knownCourses.values()];
    const sig = courses.map((c) => c.id).sort().join(',');
    if (sig === currentSig) return;
    currentSig = sig;
    rebuildCourseList(courses);
    if (normalize(nameEl.value)) showMyCourses(true);
  }

  // Shows or hides everything below the title bar. Width shrinks to the title bar when minimized.
  function setMinimized(on) {
    bodyEl.style.display = on ? 'none' : '';
    minimizeBtn.textContent = on ? 'Show' : 'Minimize';
    panel.style.width = on ? 'auto' : '380px';
    // Opening the panel is the moment to look up completed courses for this student.
    if (!on) ensureCompleted();
  }

  // Lets the panel be dragged by its title bar. Buttons and boxes don't start a drag.
  function makeDraggable(handle) {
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

  // Puts the panel back where it was last dragged on this device. Otherwise it stays in the bottom right.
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

  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'ac-panel';
    panel.style.cssText = 'position:fixed;right:16px;bottom:16px;width:380px;max-height:75vh;overflow:auto;z-index:2147483646;background:#fff;border:2px solid #0055a4;border-radius:12px;padding:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);font:15px system-ui,sans-serif;color:#222;';

    // Title bar: drag it to move the panel, or press Minimize to fold it away.
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:move;';
    const title = document.createElement('strong');
    title.textContent = 'Task Name Search';
    minimizeBtn = document.createElement('button');
    minimizeBtn.type = 'button';
    minimizeBtn.style.cssText = 'padding:4px 10px;border-radius:8px;border:1px solid #0055a4;background:#fff;color:#0055a4;';
    minimizeBtn.addEventListener('click', () => setMinimized(bodyEl.style.display !== 'none'));
    header.append(title, minimizeBtn);

    // Your name: the courses are narrowed to the ones that list this name.
    const nameLabel = document.createElement('div');
    nameLabel.style.cssText = 'margin-top:6px;font-size:13px;color:#555;';
    nameLabel.textContent = 'Optional: your name, as it appears on your courses. Type it to check only your courses. Leave it blank to check all courses.';
    nameEl = document.createElement('input');
    nameEl.type = 'text';
    nameEl.placeholder = 'Optional, e.g. First Last';
    nameEl.value = readMyName();
    // 16px font stops iPhone Safari from zooming in when you tap the box.
    nameEl.style.cssText = 'width:100%;box-sizing:border-box;padding:6px;font-size:16px;border:1px solid #888;border-radius:8px;';

    // Task name search.
    searchEl = document.createElement('input');
    searchEl.type = 'search';
    searchEl.placeholder = 'Task name to look for…';
    searchEl.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;padding:8px;font-size:16px;border:1px solid #888;border-radius:8px;';
    searchEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearch();
    });

    const buttons = document.createElement('div');
    buttons.append(
      makeButton('Search', runSearch),
      makeButton('Show my courses', () => showMyCourses(false)),
      makeButton('Show all', () => setChecked(() => true)),
      makeButton('Clear', () => setChecked(() => false)),
      makeButton('Refresh data', () => {
        taskCache.clear();
        setStatus('Saved task lists cleared. The next search will read them again.');
      })
    );

    const details = document.createElement('details');
    details.style.marginTop = '6px';
    summaryEl = document.createElement('summary');
    courseListEl = document.createElement('div');
    courseListEl.style.cssText = 'margin-top:4px;max-height:200px;overflow:auto;font-size:14px;';
    details.append(summaryEl, courseListEl);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'margin-top:6px;color:#555;font-size:13px;min-height:1.2em;';

    resultsEl = document.createElement('div');

    bodyEl = document.createElement('div');
    bodyEl.append(nameLabel, nameEl, searchEl, buttons, details, statusEl, resultsEl);
    panel.append(header, bodyEl);
    document.body.appendChild(panel);

    // Start minimized every time. Use the saved spot if the panel was dragged on this device.
    restorePosition();
    makeDraggable(header);
    setMinimized(true);

    nameEl.addEventListener('change', () => showMyCourses(false));

    refreshCourseList();
    // If this device already has a name saved, narrow the list right away.
    if (normalize(nameEl.value)) {
      showMyCourses(true);
      setStatus(`Found ${knownCourses.size} courses. Showing your courses; press Show all to see every course.`);
    } else {
      setStatus(`Found ${knownCourses.size} courses. Searching all of them now; type your name above to narrow to your courses (optional).`);
    }
  }

  // Runs when the page changes. If a different student is on screen, start over for that student.
  function checkForChanges() {
    if (!panel || discovering) return;
    const id = findStudentId();
    if (id !== knownFor) {
      knownFor = id;
      studentId = id;
      knownCourses = new Map();
      taskCache.clear(); // saved tasks belong to the previous student
      completedChecked = false;
      setStatus('Student changed. Loading their courses…');
    }
    mergeVisible();
    // Only look up completed courses while the panel is open. Otherwise wait until it is opened.
    if (bodyEl && bodyEl.style.display !== 'none') ensureCompleted();
    refreshCourseList();
  }

  function watchForChanges() {
    new MutationObserver(() => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(checkForChanges, 500);
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ---------- Searching ----------

  async function runSearch() {
    // Open the panel so the results can be seen.
    if (bodyEl && bodyEl.style.display === 'none') setMinimized(false);
    const q = normalize(searchEl.value);
    if (!q) {
      setStatus('Type a task name first.');
      return;
    }
    await ensureCompleted(); // make sure completed courses are in the list before choosing
    const picked = courseRows.filter((c) => c.box.checked);
    if (picked.length === 0) {
      setStatus('No courses are checked.');
      return;
    }

    resultsEl.textContent = '';
    const hits = [];
    const problems = [];
    const readCounts = [];

    for (let i = 0; i < picked.length; i++) {
      const course = picked[i];
      setStatus(`Checking ${i + 1} of ${picked.length}: ${course.name}…`);
      let tasks = taskCache.get(course.id);
      if (!tasks) {
        try {
          tasks = await fetchTasks(course.id);
          taskCache.set(course.id, tasks);
        } catch (e) {
          problems.push(course.name);
          continue;
        }
      }
      readCounts.push({ name: course.name, count: tasks.length });
      tasks.forEach((t) => {
        if (normalize(t.task).includes(q)) {
          hits.push({ course: course.name, task: t.task, status: t.status, submitted: t.submitted });
        }
      });
    }
    console.log('Task Name Search: tasks read per course', readCounts);

    showResults(hits, problems, q, picked.length, readCounts);
  }

  function showResults(hits, problems, q, checkedCount, readCounts) {
    resultsEl.textContent = '';

    const summary = document.createElement('div');
    summary.style.cssText = 'font-weight:bold;margin-top:8px;';
    summary.textContent = hits.length
      ? `${hits.length} match${hits.length === 1 ? '' : 'es'} for "${q}" in ${checkedCount} courses:`
      : `No match for "${q}" in the ${checkedCount} courses checked.`;
    resultsEl.appendChild(summary);

    hits.forEach((h) => {
      const row = document.createElement('div');
      row.style.cssText = 'margin-top:6px;padding:6px;border:1px solid #ccc;border-radius:8px;';
      const line1 = document.createElement('div');
      line1.style.fontWeight = 'bold';
      line1.textContent = h.task;
      const line2 = document.createElement('div');
      line2.style.cssText = 'font-size:13px;color:#555;';
      line2.textContent = `${h.course} · ${h.status || 'no status'}${h.submitted ? ' · submitted ' + h.submitted : ''}`;
      row.append(line1, line2);
      resultsEl.appendChild(row);
    });

    // Shows how many tasks were read from each course, so an empty course stands out.
    const counts = document.createElement('div');
    counts.style.cssText = 'margin-top:8px;font-size:12px;color:#555;';
    counts.textContent = 'Tasks read per course: ' + readCounts.map((r) => `${r.name} ${r.count}`).join(' · ');
    resultsEl.appendChild(counts);

    if (problems.length) {
      const warn = document.createElement('div');
      warn.style.cssText = 'margin-top:8px;color:#a00;font-size:13px;';
      warn.textContent = `Could not read: ${problems.join(', ')}. Those courses were NOT checked.`;
      resultsEl.appendChild(warn);
    }

    setStatus('Done.');
  }

  // ---------- Start ----------

  // The course list can appear a moment after the page loads, so try a few times.
  function start() {
    const visible = readCourses();
    if (visible.length === 0) {
      // Keep trying every second; the course list may still be drawing. The page watcher also rechecks later.
      if (attempts++ === 10) console.log('Task Name Search: no courses found yet; still watching the page.');
      setTimeout(start, 1000);
      return;
    }
    studentId = findStudentId();
    if (!studentId) {
      console.log('Task Name Search: could not find the student number on this page.');
      return;
    }
    knownFor = studentId;
    mergeVisible();
    buildPanel();
    watchForChanges();
  }

  start();
})();
