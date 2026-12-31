// ==UserScript==
// @name         Graduation Planner
// @namespace    molly-graduation-planner
// @version      0.3.0
// @description  On a student's progress page, estimates the graduation date from tasks per school day. Counts partial progress in each course, skips weekends and school holidays, and uses 180 school days per year after the calendars run out.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/graduation-planner.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/graduation-planner.user.js
// ==/UserScript==

(function () {
  'use strict';

  const DEFAULT_GRAD_CREDITS = 44; // NYC high school credits needed to graduate. Change in the panel if needed.
  const PANEL_ID = 'gp-panel';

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
    label: '2026-27 official calendar',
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
    label: '2027-28 projected calendar',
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
  // Dates after the loaded calendars are estimates (see isEstimate).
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

  // ---------- 2. Tasks left ----------

  // cards: the courses in progress now, as { pct (0 to 100), credit (for example 1, or 0.5 for PE) }.
  // Courses not started yet count as creditsPerCourse each, and each one has avgTasks tasks.
  function estimateRemaining(cards, avgTasks, remainingCredits, creditsPerCourse) {
    let tasks = 0;
    let creditsInProgress = 0;
    cards.forEach((c) => {
      tasks += (1 - Math.min(100, Math.max(0, c.pct)) / 100) * avgTasks;
      creditsInProgress += c.credit;
    });
    const notStarted = Math.max(0, (remainingCredits - creditsInProgress) / creditsPerCourse);
    tasks += notStarted * avgTasks;
    return { tasks: Math.round(tasks), notStarted: Math.round(notStarted * 100) / 100 };
  }

  // PE 1, PE 2, and similar courses are worth 0.5 credits. Other courses are worth 1.
  function creditForCourseName(name) {
    return /^\s*(PE\b|Physical Education)/i.test(name) ? 0.5 : 1;
  }

  // ---------- 3. Reading the page ----------

  // Pulls the numbers the page already shows. Returns nulls for anything it cannot find.
  function readPage() {
    const text = document.body ? (document.body.innerText || '') : '';
    const creditsMatch = text.match(/Current Credits:\s*([\d.]+)/i);
    const avgMatch = text.match(/avgTotalTasksinCourse:\s*([\d.]+)/i);
    const cards = findCards();
    return {
      credits: creditsMatch ? parseFloat(creditsMatch[1]) : null,
      avgTasks: avgMatch ? parseFloat(avgMatch[1]) : null,
      cards: cards.map((c) => ({ pct: c.pct, credit: c.credit, name: c.name })),
    };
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
    return found;
  }

  // ---------- 4. Self-checks (run on load; results go to the console) ----------

  function runSelfTests() {
    const base = { highSchoolFeb1Closed: false, includeProjected: true };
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
      ['Tasks left: 18 credits, 1 per course, 33 per course, courses at 9% and 45%', estimateRemaining([{ pct: 9, credit: 1 }, { pct: 45, credit: 1 }], 33, 18, 1).tasks === 576],
      ['Tasks left: a course at 100% adds nothing', estimateRemaining([{ pct: 100, credit: 1 }], 33, 1, 1).tasks === 0],
      ['Tasks left: PE 1 at 0% and 0.5 credits left counts only the PE course', estimateRemaining([{ pct: 0, credit: 0.5 }], 33, 0.5, 1).tasks === 33],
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

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return;
    const panel = el('div', { id: PANEL_ID }, 'position:fixed;left:12px;bottom:12px;width:340px;z-index:2147483640;background:#fff;border:2px solid #0055a4;border-radius:12px;padding:10px;box-shadow:0 2px 10px rgba(0,0,0,.25);font:14px system-ui,sans-serif;color:#222;max-height:80vh;overflow:auto;');

    const title = el('strong', { textContent: 'Graduation Planner' }, 'font-size:16px;color:#0055a4;');
    const readout = el('div', null, 'margin-top:6px;font-size:13px;color:#444;');
    const form = el('div', null, 'margin-top:8px;display:grid;grid-template-columns:1fr 90px;gap:6px 8px;align-items:center;');

    const inputs = {
      gradCredits: el('input', { type: 'number', min: '1', step: '1', value: String(DEFAULT_GRAD_CREDITS) }, 'width:90px;'),
      creditsNow: el('input', { type: 'number', min: '0', step: '0.5', placeholder: 'from page' }, 'width:90px;'),
      perCourse: el('input', { type: 'number', min: '0.5', step: '0.5', value: '1' }, 'width:90px;'),
      avgTasks: el('input', { type: 'number', min: '1', step: '1', placeholder: 'from page' }, 'width:90px;'),
      tasksPerDay: el('input', { type: 'number', min: '0.5', step: '0.5', value: '4' }, 'width:90px;'),
      hsFeb1: el('input', { type: 'checkbox', checked: true }),
      projected: el('input', { type: 'checkbox', checked: true }),
    };
    const labels = [
      ['Credits needed to graduate', inputs.gradCredits],
      ['Credits earned now (blank = from page)', inputs.creditsNow],
      ['Credits per course', inputs.perCourse],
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

    panel.append(title, readout, form, results, scenariosTitle, scenarios, note);
    document.body.appendChild(panel);

    function currentOptions() {
      return { highSchoolFeb1Closed: inputs.hsFeb1.checked, includeProjected: inputs.projected.checked };
    }

    function render() {
      const page = readPage();
      const credits = inputs.creditsNow.value !== '' ? parseFloat(inputs.creditsNow.value) : page.credits;
      const avg = inputs.avgTasks.value !== '' ? parseFloat(inputs.avgTasks.value) : page.avgTasks;
      const gradCredits = parseFloat(inputs.gradCredits.value) || DEFAULT_GRAD_CREDITS;
      const perCourse = parseFloat(inputs.perCourse.value) || 1;
      const tpd = parseFloat(inputs.tasksPerDay.value);
      const opts = currentOptions();

      readout.textContent = '';
      if (credits === null || avg === null || isNaN(credits) || isNaN(avg)) {
        readout.textContent = 'Could not read the credits or tasks per course from this page. Type them in above.';
        results.textContent = '';
        scenarios.innerHTML = '';
        return;
      }
      const remainingCredits = Math.max(0, gradCredits - credits);
      const est = estimateRemaining(page.cards, avg, remainingCredits, perCourse);
      readout.textContent = 'Credits earned: ' + credits + '. Credits left: ' + remainingCredits +
        '. In-progress courses on this page: ' + page.cards.length +
        (page.cards.length ? ' (' + page.cards.map((c) => c.name + ' ' + Math.round(c.pct) + '%, ' + c.credit + ' credit').join('; ') + ')' : '') +
        '. Tasks left (estimate): ' + est.tasks + '.';

      const today = keyOf(new Date());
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

  function prettyDate(key) {
    const d = parseKey(key);
    return (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear();
  }

  // ---------- Start ----------

  runSelfTests();

  // Only show the panel on pages that have the graduation numbers.
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    const text = document.body ? document.body.innerText || '' : '';
    if (/Graduation Requirements/i.test(text)) {
      clearInterval(timer);
      buildPanel();
      console.log('Graduation Planner: panel is ready.');
      return;
    }
    if (tries > 30) clearInterval(timer);
  }, 500);
})();
