// ==UserScript==
// @name         Task Sidebar Float
// @namespace    molly-task-sidebar-float
// @version      0.4.1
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
  // The grading screen is inside a frame and the whole page scrolls, so the menu's position inside
  // the frame is recalculated on every scroll.
  function updateTop(menu) {
    let frame = null;
    try { frame = window.frameElement; } catch (e) { frame = null; }
    if (!frame) {
      menu.style.setProperty('top', TOP_OFFSET + 'px', 'important');
      return;
    }
    const frameRect = frame.getBoundingClientRect();
    const wanted = TOP_OFFSET - frameRect.top;
    const maxTop = window.innerHeight - menu.offsetHeight - 8;
    menu.style.setProperty('top', Math.max(0, Math.min(wanted, maxTop)) + 'px', 'important');
  }

  function float(menu) {
    const rect = menu.getBoundingClientRect();
    if (rect.width === 0) return false; // not drawn yet

    menu.style.setProperty('position', 'fixed', 'important');
    menu.style.setProperty('left', 'auto', 'important');
    menu.style.setProperty('right', Math.max(8, window.innerWidth - rect.right) + 'px', 'important');
    menu.style.setProperty('width', rect.width + 'px', 'important');
    menu.style.setProperty('z-index', '2147483000', 'important');
    menu.style.setProperty('background', '#fff', 'important');
    updateTop(menu);

    const follow = () => updateTop(menu);
    try { window.top.document.addEventListener('scroll', follow, { capture: true, passive: true }); } catch (e) { /* not reachable */ }
    try { window.top.addEventListener('resize', follow); } catch (e) { /* not reachable */ }
    window.addEventListener('resize', follow);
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
