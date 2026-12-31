// ==UserScript==
// @name         Graduation Planner
// @namespace    molly-graduation-planner
// @version      0.5.0
// @description  Estimates graduation date from tasks per school day. Reads each subject's remaining credits from the transcript (in the background), counts partial progress in courses, skips weekends and school holidays, and uses 180 school days per year after the calendars run out.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/graduation-planner.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/graduation-planner.user.js
// ==/UserScript==

(function () {
  'use strict';

  const DEFAULT_GRAD_CREDITS = 44; // NYC high school credits needed to graduate. Change in the panel if needed.
  const DEFAULT_TASKS_PER_COURSE = 33; // used when the page does not show it (the progress page shows it)
  const COLLAPSED_KEY = 'gp-collapsed-v1';
  const PE_TASKS = 28;             // a half-credit PE course has 28 tasks
  const PANEL_ID = 'gp-panel';
  const STORE_TRANSCRIPT = 'gp-transcript';
  const STORE_PROGRESS = 'gp-progress';

  // ---------- 1. Dates ----------

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function keyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseKey(k) { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(d, n) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; }
  function rangeKeys(a, b) {
    const out = [];
    for (let d = parseKey(a); keyOf(d) <= b; d = addDays(d, 1)) out.push(keyOf(d));
    return out;
  }
  // Takes single dates like '2027-01-18' and ranges like ['2027-02-15', '2027-02-19'].
  function toSet(items) {
    const s = new Set();
    items.forEach((i) => { if (Array.isArray(i)) rangeKeys(i[0], i[1]).forEach((k) => s.add(k)); else s.add(i); });
    return s;
  }

  // 2026-27: official NYC calendar (schools.nyc.gov). Regents days and early dismissals still count as school days.
  const YEAR_2026_27 = {
    first: '2026-09-10', last: '2027-06-28',
    closed: toSet([
      ['2026-12-24', '2027-01-01'], // winter recess
      '2027-01-18',                 // MLK Day
      ['2027-02-15', '2027-02-19'], // midwinter recess
      '2027-03-09',                 // Eid al-Fitr
      '2027-03-26',                 // Good Friday
      ['2027-04-22', '2027-04-30'], // spring recess
      '2027-05-17',                 // Eid al-Adha
      '2027-05-31',                 // Memorial Day
      '2027-06-08',                 // Clerical Day
      '2027-06-10',                 // Anniversary Day / Chancellor's Conference Day
    ]),
    // Students at high schools and 6-12 schools do not attend this day. Other students do.
    highSchoolOnlyClosed: toSet(['2027-02-01']),
  };

  // 2027-28: PROJECTED dates from nyschoolcalendar.com. The official calendar is not out yet.
  const YEAR_2027_28 = {
    first: '2027-09-09', last: '2028-06-28',
    closed: toSet([
      '2027-10-11', '2027-10-28', '2027-11-11', '2027-11-25', '2027-11-26',
      ['2027-12-24', '2028-01-02'], // winter recess
      '2028-01-17', '2028-01-26',
      ['2028-02-21', '2028-02-25'], // midwinter recess
      ['2028-04-10', '2028-04-18'], // spring recess
      '2028-05-05', '2028-05-29', '2028-06-08', '2028-06-09',
    ]),
    highSchoolOnlyClosed: toSet([]),
  };
  // Election Day 2027-11-02 is listed as "remote learning" with no clear answer, so it is treated as a school day.

  // After the loaded calendars end, every school year is 180 school days (the state requirement).
  // The year runs from September 9 to June 28. Its weekdays are spread evenly so that exactly
  // 180 of them are school days, which keeps the holidays spread through the year.
  const MODEL_DAYS = 180;
  function modelSchoolDay(d) {
    const y0 = d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
    const start = new Date(y0, 8, 9);
    const end = new Date(y0 + 1, 5, 28);
    if (d < start || d > end) return false; // summer break
    let weekdays = 0;
    let index = -1;
    for (let x = new Date(start); x <= end; x = addDays(x, 1)) {
      const wd = x.getDay();
      if (wd === 0 || wd === 6) continue;
      if (keyOf(x) === keyOf(d)) index = weekdays;
      weekdays++;
    }
    if (index < 0) return false; // a weekend
    const skip = weekdays - MODEL_DAYS;
    return Math.floor((index + 1) * skip / weekdays) === Math.floor(index * skip / weekdays);
  }

  function lastLoadedDay(opts) {
    return opts.includeProjected ? YEAR_2027_28.last : YEAR_2026_27.last;
  }

  function isSchoolDay(d, opts) {
    const k = keyOf(d);
    const wd = d.getDay();
    if (wd === 0 || wd === 6) return false;
    const years = [YEAR_2026_27];
    if (opts.includeProjected) years.push(YEAR_2027_28);
    const year = years.find((y) => k >= y.first && k <= y.last);
    if (year) {
      if (year.closed.has(k)) return false;
      if (opts.highSchoolFeb1Closed && year.highSchoolOnlyClosed.has(k)) return false;
      return true;
    }
    if (k < YEAR_2026_27.first) return false;
    if (k > lastLoadedDay(opts)) return modelSchoolDay(d); // past the loaded calendars: 180-day estimate
    return false; // summer break between loaded years
  }

  // Counts school days from startKey up to and including endKey.
  function schoolDaysBetween(startKey, endKey, opts) {
    let n = 0;
    for (let d = parseKey(startKey); keyOf(d) <= endKey; d = addDays(d, 1)) if (isSchoolDay(d, opts)) n++;
    return n;
  }

  // Finds the date on which the count of school days reaches `needed`, starting from startKey.
  function finishDate(startKey, needed, opts) {
    if (needed <= 0) return { key: startKey };
    const stop = '2070-12-31'; // safety limit; far beyond any real student's timeline
    let n = 0;
    for (let d = parseKey(startKey); keyOf(d) <= stop; d = addDays(d, 1)) {
      if (isSchoolDay(d, opts)) {
        n++;
        if (n === needed) return { key: keyOf(d) };
      }
    }
    return { key: stop };
  }

  // True when the date falls after the calendar that was loaded (2028-29 onward).
  function isEstimate(key, opts) {
    return key > lastLoadedDay(opts);
  }

  // ---------- 2. Credits and tasks left ----------

  // PE 1, PE 2, Physical Education, and similar courses are worth 0.5 credits. Other courses are worth 1.
  function isPEName(name) {
    return /^\s*(PE\b|Physical Education)/i.test(name || '');
  }
  function creditForCourseName(name) {
    return isPEName(name) ? 0.5 : 1;
  }

  // subjects: [{ name, earned, required }] from the transcript. Credits above a requirement don't count.
  // Returns how many credits are still needed, split into PE and everything else.
  function remainingFromSubjects(subjects) {
    let pe = 0;
    let other = 0;
    subjects.forEach((s) => {
      const left = Math.max(0, s.required - s.earned);
      if (isPEName(s.name)) pe += left; else other += left;
    });
    return { pe, other, total: pe + other };
  }

  // cards: courses in progress now, as { pct (0 to 100), credit (1, or 0.5 for PE), name }.
  // Courses not started yet count as creditsPerCourse each, with avgTasks tasks; PE courses with PE_TASKS tasks.
  // Credits already in progress are taken off the remaining credits first.
  function estimateRemaining(cards, avgTasks, remaining, creditsPerCourse) {
    let tasks = 0;
    let peCardCredits = 0;
    let otherCardCredits = 0;
    cards.forEach((c) => {
      const pct = Math.min(100, Math.max(0, c.pct)) / 100;
      const isPE = c.credit === 0.5;
      tasks += (1 - pct) * (isPE ? PE_TASKS : avgTasks);
      if (isPE) peCardCredits += c.credit; else otherCardCredits += c.credit;
    });
    // PE credits left after courses already in progress. Any extra spills over into other subjects.
    let peLeft = remaining.pe - peCardCredits;
    let otherLeft = remaining.other - otherCardCredits;
    if (peLeft < 0) { otherLeft += peLeft; peLeft = 0; }
    otherLeft = Math.max(0, otherLeft);
    tasks += (otherLeft / creditsPerCourse) * avgTasks;
    tasks += (peLeft / 0.5) * PE_TASKS;
    return { tasks: Math.round(tasks), peLeft: Math.round(peLeft * 100) / 100, otherLeft: Math.round(otherLeft * 100) / 100 };
  }

  // ---------- 3. Reading the pages ----------

  // Subject bars on the transcript page look like "ELA: 3.5 / 8".
  function readTranscript(text) {
    const subjects = [];
    const re = /^\s*([A-Za-z][A-Za-z ]*?):\s*([\d.]+)\s*\/\s*([\d.]+)\s*$/gm;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (/standardized/i.test(m[1])) continue;
      subjects.push({ name: m[1].trim(), earned: parseFloat(m[2]), required: parseFloat(m[3]) });
    }
    return subjects;
  }

  // Each course card shows "Days Enrolled". The card is the smallest box that holds that label,
  // the "Rubrics Met" line, and a percentage bar.
  function findCards() {
    const found = [];
    const labels = [...document.querySelectorAll('*')].filter((el) =>
      el.children.length === 0 && /Days Enrolled:/i.test(el.textContent || ''));
    labels.forEach((label) => {
      let el = label;
      while (el && el !== document.body) {
        const t = el.innerText || '';
        if (/Rubrics Met:/i.test(t) && /%/.test(t)) break;
        el = el.parentElement;
      }
      if (!el || el === document.body) return;
      if (found.some((f) => f.el === el)) return;
      const pctMatch = (el.innerText || '').match(/(\d+(?:\.\d+)?)%/);
      const name = (el.innerText || '').split('\n').map((s) => s.trim()).find((s) => s.length > 0) || '';
      found.push({ el, pct: pctMatch ? parseFloat(pctMatch[1]) : 0, name, credit: creditForCourseName(name) });
    });
    return found.map((f) => ({ pct: f.pct, name: f.name, credit: f.credit }));
  }

  // ---------- Reading the transcript in the background ----------

  let reading = false;
  let lastAttempt = 0;
  let transcriptStatus = '';

  // The top bar has a "Transcript" link on the Tracker pages.
  function findTranscriptLink() {
    return [...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'Transcript' && a.href) || null;
  }

  // Loads the Transcript page in a hidden frame, reads the subject bars, and saves them.
  function readTranscriptInBackground() {
    if (reading) return;
    lastAttempt = Date.now();
    const link = findTranscriptLink();
    if (!link) {
      transcriptStatus = 'Transcript link not found on this page.';
      return;
    }
    reading = true;
    transcriptStatus = 'Reading the transcript in the background...';
    const frame = el('iframe', null, 'position:absolute;width:1200px;height:900px;left:-10000px;top:0;border:0;');
    frame.src = link.href;
    document.body.appendChild(frame);
    const started = Date.now();
    const timer = setInterval(() => {
      let text = '';
      try { text = frame.contentDocument && frame.contentDocument.body ? frame.contentDocument.body.innerText || '' : ''; } catch (e) { text = ''; }
      const subjects = /Progress Toward Graduation/i.test(text) ? readTranscript(text) : [];
      if (subjects.length) {
        clearInterval(timer);
        sessionStorage.setItem(STORE_TRANSCRIPT, JSON.stringify({ at: Date.now(), subjects }));
        transcriptStatus = 'Transcript read in the background at ' + clock(Date.now()) + '.';
        frame.remove();
        reading = false;
      } else if (Date.now() - started > 20000) {
        clearInterval(timer);
        frame.remove();
        reading = false;
        transcriptStatus = 'Could not read the transcript in the background. It will try again in a minute.';
      }
    }, 500);
  }

  // Saves what this page shows, so the other page can use it in the same tab.
  function saveFromPage() {
    const text = document.body ? (document.body.innerText || '') : '';
    const now = Date.now();
    if (/Progress Toward Graduation/i.test(text)) {
      const subjects = readTranscript(text);
      if (subjects.length) sessionStorage.setItem(STORE_TRANSCRIPT, JSON.stringify({ at: now, subjects }));
    }
    if (/Graduation Requirements/i.test(text)) {
      const creditsMatch = text.match(/Current Credits:\s*([\d.]+)/i);
      const avgMatch = text.match(/avgTotalTasksinCourse:\s*([\d.]+)/i);
      sessionStorage.setItem(STORE_PROGRESS, JSON.stringify({
        at: now,
        credits: creditsMatch ? parseFloat(creditsMatch[1]) : null,
        avgTasks: avgMatch ? parseFloat(avgMatch[1]) : null,
        cards: findCards(),
      }));
    }
  }

  function loadStored(key) {
    try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }

  function clock(ms) {
    if (!ms) return 'never';
    const d = new Date(ms);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // ---------- 4. Self-checks (run on load; results go to the console) ----------

  function runSelfTests() {
    const base = { highSchoolFeb1Closed: false, includeProjected: true };
    const oneCard = [{ pct: 9, credit: 1 }, { pct: 45, credit: 1 }];
    const checks = [
      ['Jan 4-8 2027 (Mon-Fri) has 5 school days', schoolDaysBetween('2027-01-04', '2027-01-08', base) === 5],
      ['Jan 18-22 2027 has 4 school days (MLK Day closed)', schoolDaysBetween('2027-01-18', '2027-01-22', base) === 4],
      ['Feb 15-19 2027 (midwinter recess) has 0 school days', schoolDaysBetween('2027-02-15', '2027-02-19', base) === 0],
      ['Jul 1 - Aug 31 2027 (summer) has 0 school days', schoolDaysBetween('2027-07-01', '2027-08-31', base) === 0],
      ['High school Feb 1 2027 PD day closed when option is on', schoolDaysBetween('2027-02-01', '2027-02-01', { highSchoolFeb1Closed: true, includeProjected: true }) === 0],
      ['Feb 1 2027 open when option is off', schoolDaysBetween('2027-02-01', '2027-02-01', base) === 1],
      ['5 school days from Jan 4 2027 ends Jan 8 2027', finishDate('2027-01-04', 5, base).key === '2027-01-08'],
      ['Finish date skips the MLK weekend', finishDate('2027-01-15', 2, base).key === '2027-01-19'],
      ['2028-29 school year has exactly 180 school days (model)', schoolDaysBetween('2028-09-09', '2029-06-28', base) === 180],
      ['2029-30 school year has exactly 180 school days (model)', schoolDaysBetween('2029-09-09', '2030-06-28', base) === 180],
      ['Summer 2029 (model) has 0 school days', schoolDaysBetween('2029-07-01', '2029-08-31', base) === 0],
      ['Fallback (no transcript): 18 credits left, two courses at 9% and 45%, 33 tasks each = 576', estimateRemaining(oneCard, 33, { pe: 0, other: 18, total: 18 }, 1).tasks === 576],
      ['Transcript: ELA 4.5, Social Studies 2, Math 1, Science 1, Elective 2 (10.5 other) and PE 1 = 403 tasks (33 per course, PE 28 per half course)', estimateRemaining([], 33, { pe: 1, other: 10.5, total: 11.5 }, 1).tasks === 403],
      ['A course at 100% adds nothing', estimateRemaining([{ pct: 100, credit: 1 }], 33, { pe: 0, other: 1, total: 1 }, 1).tasks === 0],
      ['PE in progress at 0% (half credit) takes 28 tasks and leaves 0.5 PE credit = 1 more PE course = 56 tasks', estimateRemaining([{ pct: 0, credit: 0.5 }], 33, { pe: 1, other: 0, total: 1 }, 1).tasks === 56],
      ['Credits above a requirement do not count (Art 3 of 2 = 0 left)', remainingFromSubjects([{ name: 'Art', earned: 3, required: 2 }]).total === 0],
      ['Transcript remaining: 11.5 credits total, PE 1 (from the test student)', (() => { const r = remainingFromSubjects([{ name: 'ELA', earned: 3.5, required: 8 }, { name: 'Social Studies', earned: 6, required: 8 }, { name: 'Math', earned: 5, required: 6 }, { name: 'Science', earned: 5, required: 6 }, { name: 'Foreign Language', earned: 2, required: 2 }, { name: 'Art', earned: 3, required: 2 }, { name: 'Elective', earned: 5, required: 7 }, { name: 'Health', earned: 1, required: 1 }, { name: 'PE', earned: 3, required: 4 }]); return r.total === 11.5 && r.pe === 1; })()],
      ['PE 1, PE 2, and Physical Education are 0.5 credits; Algebra and Speech PE are 1', creditForCourseName('PE 1') === 0.5 && creditForCourseName('PE 2') === 0.5 && creditForCourseName('Physical Education') === 0.5 && creditForCourseName('Algebra 1 [Regents]') === 1 && creditForCourseName('Speech PE') === 1],
    ];
    const failed = checks.filter((c) => !c[1]);
    checks.forEach((c) => console.log('Graduation Planner check ' + (c[1] ? 'PASS' : 'FAIL') + ': ' + c[0]));
    if (failed.length) console.warn('Graduation Planner: ' + failed.length + ' check(s) failed. Tell Molly before using the dates.');
  }

  // ---------- 5. Panel ----------

  function el(tag, props, style) {
    const e = document.createElement(tag);
    if (props) Object.keys(props).forEach((k) => { e[k] = props[k]; });
    if (style) e.style.cssText = style;
    return e;
  }

  function prettyDate(key) {
    const d = parseKey(key);
    return (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear();
  }

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const panel = el('div', { id: PANEL_ID }, 'position:fixed;left:12px;bottom:12px;width:340px;z-index:2147483640;background:#fff;border:2px solid #0055a4;border-radius:12px;padding:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);font:14px system-ui,sans-serif;color:#222;max-height:80vh;overflow:auto;');

    const title = el('strong', { textContent: 'Graduation Planner' }, 'font-size:16px;color:#0055a4;');
    const toggleBtn = el('button', { type: 'button', textContent: 'Hide' }, 'padding:4px 10px;border-radius:8px;border:1px solid #0055a4;background:#fff;color:#0055a4;');
    const headRow = el('div', null, 'display:flex;justify-content:space-between;align-items:center;gap:8px;');
    headRow.append(title, toggleBtn);
    const body = el('div', null, '');
    const readout = el('div', null, 'margin-top:6px;font-size:13px;color:#444;');
    const form = el('div', null, 'margin-top:8px;display:grid;grid-template-columns:1fr 90px;gap:6px 8px;align-items:center;');

    const inputs = {
      gradCredits: el('input', { type: 'number', min: '1', step: '1', value: String(DEFAULT_GRAD_CREDITS) }, 'width:90px;'),
      perCourse: el('input', { type: 'number', min: '0.5', step: '0.5', value: '1' }, 'width:90px;'),
      avgTasks: el('input', { type: 'number', min: '1', step: '1', placeholder: 'from page' }, 'width:90px;'),
      tasksPerDay: el('input', { type: 'number', min: '0.5', step: '0.5', value: '4' }, 'width:90px;'),
      hsFeb1: el('input', { type: 'checkbox', checked: true }),
      projected: el('input', { type: 'checkbox', checked: true }),
    };
    const labels = [
      ['Credits needed to graduate', inputs.gradCredits],
      ['Credits per course (not PE)', inputs.perCourse],
      ['Tasks per course (blank = from page)', inputs.avgTasks],
      ['Tasks per school day', inputs.tasksPerDay],
      ['Students skip Feb 1, 2027 (high school PD day)', inputs.hsFeb1],
      ['Use projected 2027-28 dates', inputs.projected],
    ];
    labels.forEach(([text, input]) => {
      form.append(el('span', { textContent: text }, 'font-size:13px;'), input);
    });

    const results = el('div', null, 'margin-top:10px;padding:8px;background:#f2f6fb;border-radius:8px;font-size:14px;');
    const scenariosTitle = el('div', { textContent: 'If the student does this many tasks per school day:' }, 'margin-top:10px;font-size:13px;color:#444;');
    const scenarios = el('table', null, 'width:100%;font-size:13px;border-collapse:collapse;margin-top:4px;');
    const note = el('div', { textContent: '* Estimate: past the loaded calendars (after June 2028), so each school year is counted as 180 school days. 2027-28 dates are projected. Check before sharing with a family.' }, 'margin-top:8px;font-size:11px;color:#666;');

    body.append(readout, form, results, scenariosTitle, scenarios, note);
    panel.append(headRow, body);
    document.body.appendChild(panel);

    function setCollapsed(collapsed) {
      body.style.display = collapsed ? 'none' : '';
      toggleBtn.textContent = collapsed ? 'Show' : 'Hide';
      try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
    }
    toggleBtn.addEventListener('click', () => setCollapsed(body.style.display !== 'none'));
    let savedCollapsed = false;
    try { savedCollapsed = localStorage.getItem(COLLAPSED_KEY) === '1'; } catch (e) { /* ignore */ }
    setCollapsed(savedCollapsed);

    function currentOptions() {
      return { highSchoolFeb1Closed: inputs.hsFeb1.checked, includeProjected: inputs.projected.checked };
    }

    // Works out what is known: subject credits from the transcript (if read), courses from the progress page (if read).
    function gather() {
      saveFromPage(); // this page's numbers, if it has any
      const tr = loadStored(STORE_TRANSCRIPT);
      const pr = loadStored(STORE_PROGRESS);
      const gradCredits = parseFloat(inputs.gradCredits.value) || DEFAULT_GRAD_CREDITS;
      const perCourse = parseFloat(inputs.perCourse.value) || 1;
      let avgTasks = inputs.avgTasks.value !== '' ? parseFloat(inputs.avgTasks.value) : (pr && pr.avgTasks);
      const assumedTasks = avgTasks === undefined || avgTasks === null || isNaN(avgTasks);
      if (assumedTasks) avgTasks = DEFAULT_TASKS_PER_COURSE;
      const cards = pr && pr.cards ? pr.cards : [];
      let remaining;
      let source;
      if (tr && tr.subjects && tr.subjects.length) {
        remaining = remainingFromSubjects(tr.subjects);
        source = 'transcript (read ' + clock(tr.at) + ')';
      } else if (pr && pr.credits !== null && pr.credits !== undefined) {
        const left = Math.max(0, gradCredits - pr.credits);
        remaining = { pe: 0, other: left, total: left };
        source = 'progress page total only (no transcript read yet)';
      } else {
        return { ok: false };
      }
      return { ok: true, remaining, cards, avgTasks, assumedTasks, perCourse, gradCredits, source, progressAt: pr && pr.at, transcriptAt: tr && tr.at };
    }

    function render() {
      const g = gather();
      readout.textContent = '';
      if (!g.ok) {
        readout.textContent = 'Open the student\'s progress page (or Transcript page) so the planner can read the numbers.';
        results.textContent = '';
        scenarios.innerHTML = '';
        return;
      }
      const est = estimateRemaining(g.cards, g.avgTasks, g.remaining, g.perCourse);
      readout.textContent = (transcriptStatus ? transcriptStatus + ' ' : '') + 'Credits left: ' + g.remaining.total + ' (PE ' + g.remaining.pe + ', other ' + g.remaining.other + '). Source: ' + g.source +
        '. Tasks per course: ' + g.avgTasks + (g.assumedTasks ? ' (assumed; type it in above if different)' : '') +
        '. Courses in progress: ' + g.cards.length + (g.cards.length ? ' (' + g.cards.map((c) => c.name + ' ' + Math.round(c.pct) + '%').join('; ') + ')' : '') +
        '. Tasks left (estimate): ' + est.tasks + '.';

      const opts = currentOptions();
      const today = keyOf(new Date());
      const tpd = parseFloat(inputs.tasksPerDay.value);
      if (isNaN(tpd) || tpd <= 0) {
        results.textContent = 'Type a number of tasks per school day above 0.';
      } else {
        const days = Math.ceil(est.tasks / tpd);
        const f = finishDate(today, days, opts);
        results.textContent = 'At ' + tpd + ' tasks per school day: about ' + days + ' school days. Estimated graduation: ' +
          prettyDate(f.key) + (isEstimate(f.key, opts) ? ' (estimate: past the loaded calendars, using 180 days a year)' : '') + '.';
      }

      scenarios.innerHTML = '';
      [2, 3, 4, 5, 6, 8].forEach((n) => {
        const days = Math.ceil(est.tasks / n);
        const f = finishDate(today, days, opts);
        const row = el('tr', null, 'border-top:1px solid #ddd;');
        row.append(el('td', { textContent: n + ' per day' }, 'padding:3px;'),
          el('td', { textContent: days + ' school days' }, 'padding:3px;'),
          el('td', { textContent: prettyDate(f.key) + (isEstimate(f.key, opts) ? '*' : '') }, 'padding:3px;text-align:right;'));
        scenarios.append(row);
      });
    }

    Object.values(inputs).forEach((input) => input.addEventListener('input', render));
    Object.values(inputs).forEach((input) => input.addEventListener('change', render));
    setInterval(render, 5000); // page numbers can change as the teacher works
    render();
  }

  // ---------- Start ----------

  runSelfTests();

  // The site changes pages without a full reload and can be slow, so keep checking for the
  // graduation headings for as long as the tab is open. Show the panel on those pages, hide it elsewhere.
  function checkPage() {
    const text = document.body ? document.body.innerText || '' : '';
    const onGraduationPage = /Graduation Requirements|Progress Toward Graduation/i.test(text);
    let panel = document.getElementById(PANEL_ID);
    if (onGraduationPage && !panel) {
      buildPanel();
      console.log('Graduation Planner: panel is ready.');
      panel = document.getElementById(PANEL_ID);
    }
    if (panel) panel.style.display = onGraduationPage ? '' : 'none';
    if (onGraduationPage) saveFromPage(); // keep the stored numbers fresh while the page is open
    // Read the transcript in the background when it is missing or more than 10 minutes old.
    // This page is not the transcript page itself, and a failed try waits a minute before retrying.
    const onTranscriptPage = /Progress Toward Graduation/i.test(text);
    if (onGraduationPage && !onTranscriptPage && !reading && Date.now() - lastAttempt > 60000) {
      const tr = loadStored(STORE_TRANSCRIPT);
      if (!tr || Date.now() - tr.at > 10 * 60 * 1000) readTranscriptInBackground();
    }
  }
  setInterval(checkPage, 1500);
})();
