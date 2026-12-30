// ==UserScript==
// @name         Task Sidebar Float
// @namespace    molly-task-sidebar-float
// @version      0.4.3
// @description  On the grading screen, keeps the right-hand menu on screen as the page scrolls, and makes each step in that menu scroll to its section.
// @include      *tracker.bronxarena.org*
// @grant        none
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/task-sidebar-float.user.js
// @downloadURL  https://raw.githubusercontent.com/molly-arena/tracker-tricks/main/task-sidebar-float.user.js
// ==/UserScript==

(function () {
  'use strict';

  // Only on wide screens (laptops). Phones keep the normal layout.
  let screenWidth = window.innerWidth;
  try { screenWidth = window.top.innerWidth; } catch (e) { /* keep this frame's width */ }
  if (screenWidth < 700) return;

  // Distance from the top of the screen. The blue Student banner is about 60px tall; this leaves room below it.
  const TOP_OFFSET = 110;

  // ---------- 1. Keeping the menu on screen ----------

  // The whole right-hand menu is the element with class "course-lesson-nav" (from the page's HTML).
  // The menu is taken out of the page's flow when it floats, so an empty "placeholder" box keeps its
  // place in the layout. Every time the page scrolls or zooms, the menu is placed where that
  // placeholder currently sits, so it always lines up again after a zoom change.
  let placeholder = null;
  let menuRef = null;
  let scheduled = false;

  function update() {
    scheduled = false;
    if (!menuRef || !placeholder) return;
    const place = placeholder.getBoundingClientRect();
    if (place.width === 0) return; // page is hidden or not laid out right now

    // Match the menu's height to its content, and its width and left edge to the placeholder.
    placeholder.style.setProperty('height', menuRef.offsetHeight + 'px', 'important');
    menuRef.style.setProperty('left', place.left + 'px', 'important');
    menuRef.style.setProperty('width', place.width + 'px', 'important');

    // Vertical position: keep it TOP_OFFSET below the top of the screen, even while the page scrolls.
    let frame = null;
    try { frame = window.frameElement; } catch (e) { frame = null; }
    let wanted = TOP_OFFSET;
    if (frame) wanted = TOP_OFFSET - frame.getBoundingClientRect().top;
    const maxTop = window.innerHeight - menuRef.offsetHeight - 8;
    menuRef.style.setProperty('top', Math.max(0, Math.min(wanted, maxTop)) + 'px', 'important');
    debugLog(menuRef, place, frame);
  }


  // ---------- Debugging (temporary) ----------
  // Prints the menu's position to the browser console when it changes. Set DEBUG to false once fixed.
  const DEBUG = true;
  let lastLog = '';
  function ancestorsThatBreakFixed(el) {
    const found = [];
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const reasons = [];
      if (cs.transform !== 'none') reasons.push('transform');
      if (cs.filter !== 'none') reasons.push('filter');
      if (cs.perspective !== 'none') reasons.push('perspective');
      if (cs.contain && cs.contain !== 'none') reasons.push('contain');
      if (cs.willChange && /transform|filter|perspective/.test(cs.willChange)) reasons.push('will-change');
      if (reasons.length) found.push((p.className || p.tagName) + ' [' + reasons.join(', ') + ']');
    }
    return found;
  }
  function debugLog(menu, place, frame) {
    if (!DEBUG) return;
    const info = {
      zoomRatio: (window.devicePixelRatio || 1).toFixed(2),
      innerWidth: window.innerWidth,
      placeholderLeft: Math.round(place.left),
      placeholderWidth: Math.round(place.width),
      menuLeft: menu.style.left,
      menuWidth: menu.style.width,
      menuTop: menu.style.top,
      frameTop: frame ? Math.round(frame.getBoundingClientRect().top) : 'no frame',
      offsetParent: menu.offsetParent ? (menu.offsetParent.className || menu.offsetParent.tagName) : 'none',
      fixedBrokenBy: ancestorsThatBreakFixed(menu).join(' > ') || 'none'
    };
    const text = JSON.stringify(info);
    if (text !== lastLog) {
      lastLog = text;
      console.log('SIDEBAR DEBUG ' + text);
    }
  }

  // Runs update at most once per animation frame, so scrolling stays smooth.
  function requestUpdate() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }

  function float(menu) {
    const rect = menu.getBoundingClientRect();
    if (rect.width === 0) return false; // not drawn yet

    menuRef = menu;
    placeholder = document.createElement('div');
    placeholder.className = 'sidebar-float-placeholder';
    placeholder.style.setProperty('width', rect.width + 'px');
    placeholder.style.setProperty('height', rect.height + 'px');
    menu.parentNode.insertBefore(placeholder, menu);

    menu.style.setProperty('position', 'fixed', 'important');
    menu.style.setProperty('right', 'auto', 'important');
    menu.style.setProperty('z-index', '2147483000', 'important');
    menu.style.setProperty('background', '#fff', 'important');
    update();

    // Re-place the menu on scroll and zoom, in this frame and in the page around it.
    window.addEventListener('resize', requestUpdate);
    window.addEventListener('scroll', requestUpdate, { passive: true });
    try { window.top.addEventListener('resize', requestUpdate); } catch (e) { /* not reachable */ }
    try { window.top.document.addEventListener('scroll', requestUpdate, { capture: true, passive: true }); } catch (e) { /* not reachable */ }
    // A slow safety check, in case the page changes size without firing a scroll or resize event.
    setInterval(requestUpdate, 500);
    return true;
  }

  // ---------- 2. Making each step scroll to its section ----------

  // Finds a visible section heading on the page whose text matches the step's text, outside the menu itself.
  function findSection(label) {
    const wanted = label.replace(/\s+/g, ' ').trim().toLowerCase();
    const candidates = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, div, span, strong, b, label')];
    return candidates.find((el) => {
      if (el.closest('.course-lesson-nav')) return false;
      if (el.offsetParent === null) return false;
      return (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === wanted;
    }) || null;
  }

  // Runs before the site's own click handler, but doesn't stop it, so the site keeps working as before.
  // The sections stay hidden until the "Lesson" button opens them. So if the section isn't showing,
  // press "Lesson" once, then scroll. "Lesson" is only pressed when needed, since pressing it again closes it.
  function lessonButton() {
    return [...document.querySelectorAll('.course-lesson-nav .btn')]
      .find((el) => el.textContent.trim() === 'Lesson') || null;
  }

  function goToSection(label, attemptsLeft) {
    const section = findSection(label);
    if (section) {
      section.style.scrollMarginTop = '120px'; // keeps the heading clear of the Student banner
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (attemptsLeft <= 0) {
      console.log('Task Sidebar Float: no section named "' + label + '" was found on this page.');
      return;
    }
    setTimeout(() => goToSection(label, attemptsLeft - 1), 200);
  }

  document.addEventListener('click', (event) => {
    const step = event.target.closest && event.target.closest('.course-lesson-nav-step');
    if (!step) return;
    const label = step.textContent.replace(/\s+/g, ' ').trim();
    if (!label) return;
    if (!findSection(label)) {
      const btn = lessonButton();
      if (btn) btn.click();
    }
    // Wait up to about 2 seconds for the section to appear, then scroll to it.
    goToSection(label, 10);
  }, true);

  // ---------- Start ----------

  // The page can take a few seconds to fill in, so try every half second for up to 15 seconds.
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    const menu = document.querySelector('.course-lesson-nav');
    if (menu && float(menu)) {
      clearInterval(timer);
      console.log('Task Sidebar Float: menu is now floating.');
      return;
    }
    if (tries > 30) {
      clearInterval(timer);
      console.log('Task Sidebar Float: could not find the menu on this page.');
    }
  }, 500);
})();
