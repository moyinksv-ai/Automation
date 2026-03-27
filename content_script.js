/* ============================================================
   MAGIC THREADER PRO — content_script.js
   The Executioner: High-resiliency DOM injection
   Strategy: ARIA roles → data-testid → structural proximity → text matching
   Dispatch: InputEvent + ClipboardEvent + KeyboardEvent (human mimicry)
   ============================================================ */

'use strict';

/* ──────────────────────────────────────────
   CONSTANTS
────────────────────────────────────────── */
const MTP_TAG       = '[MagicThreader]';
const MAX_WAIT_MS   = 12000;  // Max time to wait for any element
const POLL_INTERVAL = 180;    // DOM polling interval (ms)
const CLICK_SETTLE  = 320;    // Wait after click for React to settle
const TYPE_SETTLE   = 120;    // Wait after typing for React state update
const POST_SETTLE   = 900;    // Wait after Post click before next tweet

/* ──────────────────────────────────────────
   LOGGER
────────────────────────────────────────── */
const log  = (...a) => console.log(MTP_TAG,  ...a);
const warn = (...a) => console.warn(MTP_TAG, ...a);
const err  = (...a) => console.error(MTP_TAG,...a);

/* ──────────────────────────────────────────
   SLEEP UTILITY
────────────────────────────────────────── */
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ──────────────────────────────────────────
   RESILIENT ELEMENT FINDER
   Resolves when found, rejects after timeout.
   Accepts CSS selector string OR finder function.
────────────────────────────────────────── */
function waitForElement(target, timeout = MAX_WAIT_MS) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;

    const find = () => {
      try {
        return typeof target === 'function'
          ? target()
          : document.querySelector(target);
      } catch (_) { return null; }
    };

    const immediate = find();
    if (immediate) return resolve(immediate);

    const timer = setInterval(() => {
      if (Date.now() > deadline) {
        clearInterval(timer);
        const label = typeof target === 'function' ? 'custom finder' : target;
        reject(new Error(`Timeout waiting for: ${label}`));
        return;
      }
      const el = find();
      if (el) { clearInterval(timer); resolve(el); }
    }, POLL_INTERVAL);
  });
}

/* ──────────────────────────────────────────
   VISIBILITY CHECK
────────────────────────────────────────── */
function isVisible(el) {
  if (!el) return false;
  const rect  = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== 'none' &&
         style.visibility !== 'hidden' &&
         style.opacity !== '0';
}

/* ──────────────────────────────────────────
   BUTTON FINDERS
   Layer 2 + 3 of the targeting ladder.
────────────────────────────────────────── */
function findButtonByLabel(pattern) {
  return Array.from(
    document.querySelectorAll('[role="button"], button')
  ).find(el => pattern.test((el.getAttribute('aria-label') || '').trim())) || null;
}

function findButtonByText(pattern) {
  return Array.from(
    document.querySelectorAll('[role="button"], button')
  ).find(el => pattern.test((el.innerText || el.textContent || '').trim())) || null;
}

/* ──────────────────────────────────────────
   TARGETING STRATEGIES
   Four-layer ladder. No raw class names.
────────────────────────────────────────── */
const Targets = {

  /* Main tweet composer textarea */
  composerTextarea() {
    // Layer 1: data-testid (X's QA contract — most stable)
    const byTestId = document.querySelector(
      '[data-testid="tweetTextarea_0"],' +
      '[data-testid="tweetTextarea_1"],' +
      '[data-testid*="tweetTextarea"]'
    );
    if (byTestId && isVisible(byTestId)) return byTestId;

    // Layer 2: ARIA role + contenteditable
    const byRole = document.querySelector(
      '[role="textbox"][contenteditable="true"][aria-multiline="true"]'
    );
    if (byRole && isVisible(byRole)) return byRole;

    // Layer 3: structural — visible contenteditable, not tiny (avoids search bar)
    return Array.from(
      document.querySelectorAll('[contenteditable="true"]')
    ).find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 100 && r.height > 30 && isVisible(el);
    }) || null;
  },

  /* "Post" / "Tweet" submit button */
  postButton() {
    return document.querySelector('[data-testid="tweetButtonInline"]') ||
           document.querySelector('[data-testid="tweetButton"]') ||
           findButtonByLabel(/^(post|tweet)$/i) ||
           findButtonByText(/^(post|tweet)$/i) ||
           null;
  },

  /* "Add Tweet" / "+" in thread composer */
  addTweetButton() {
    return document.querySelector('[data-testid="addButton"]') ||
           document.querySelector('[data-testid="add_tweet_button"]') ||
           findButtonByLabel(/add (another )?tweet/i) ||
           findButtonByLabel(/add to thread/i) ||
           findButtonByText(/add tweet/i) ||
           null;
  },

  /* Last visible textarea — the newly-added thread slot */
  lastThreadTextarea() {
    const all = Array.from(document.querySelectorAll(
      '[data-testid*="tweetTextarea"], [role="textbox"][contenteditable="true"]'
    )).filter(isVisible);
    return all.length > 0 ? all[all.length - 1] : null;
  },

  /* "Post All" / "Tweet All" in thread composer */
  postAllButton() {
    return document.querySelector('[data-testid="tweetButton"]') ||
           findButtonByLabel(/^(post all|tweet all)$/i) ||
           findButtonByText(/^(post all|tweet all)$/i) ||
           null;
  },
};

/* ──────────────────────────────────────────
   GET ELEMENT TEXT
   Handles contenteditable and input/textarea.
────────────────────────────────────────── */
function getElementText(el) {
  if (!el) return '';
  if (el.getAttribute('contenteditable') === 'true') {
    return el.innerText || el.textContent || '';
  }
  return el.value || '';
}

/* ──────────────────────────────────────────
   HTML ESCAPE (for DataTransfer HTML slot)
────────────────────────────────────────── */
function escapeHtml(text) {
  return text
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;')
    .replace(/'/g,  '&#039;');
}

/* ──────────────────────────────────────────
   ELEMENT CLEARING
   Clears a contenteditable in a React-safe way.
────────────────────────────────────────── */
async function clearElement(el) {
  el.focus();
  await sleep(80);

  if (el.getAttribute('contenteditable') === 'true') {
    // Select all → delete via execCommand
    document.execCommand('selectAll', false);
    await sleep(60);
    document.execCommand('delete', false);

    // Belt-and-suspenders: if still has content, force via keyboard event
    await sleep(80);
    if (getElementText(el).trim().length > 0) {
      el.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'a', keyCode: 65, ctrlKey: true,
        bubbles: true, cancelable: true,
      }));
      await sleep(40);
      el.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Delete', keyCode: 46,
        bubbles: true, cancelable: true,
      }));
    }
  } else {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value'
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(el, '');
      el.dispatchEvent(new Event('input',  { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  await sleep(TYPE_SETTLE);
}

/* ──────────────────────────────────────────
   REACT-RESISTANT EVENT DISPATCHER
   X uses React-controlled contenteditable.
   Standard value assignment is invisible to React.

   Strategy ladder:
   1. ClipboardEvent paste simulation (most reliable)
   2. execCommand + InputEvent (contenteditable path)
   3. nativeInputValueSetter (standard input fallback)
   4. Character-by-character KeyboardEvent (last resort)
────────────────────────────────────────── */
async function pasteIntoElement(el, text) {
  el.focus();
  await sleep(100);
  await clearElement(el);
  await sleep(TYPE_SETTLE);

  // Strategy 1: ClipboardEvent paste
  const pasteWorked = await tryClipboardPaste(el, text);
  if (pasteWorked) {
    log(`Paste strategy 1 succeeded (${text.length} chars)`);
    return;
  }

  // Strategy 2: execCommand insertText (contenteditable)
  if (el.getAttribute('contenteditable') === 'true') {
    const execWorked = document.execCommand('insertText', false, text);
    if (execWorked) {
      el.dispatchEvent(new Event('input',  { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(TYPE_SETTLE);
      if (getElementText(el).trim().length > 0) {
        log(`Paste strategy 2 succeeded (execCommand)`);
        return;
      }
    }
  }

  // Strategy 3: nativeInputValueSetter (standard inputs)
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype, 'value'
  )?.set || Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,   'value'
  )?.set;

  if (nativeSetter) {
    nativeSetter.call(el, text);
    el.dispatchEvent(new Event('input',  { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(TYPE_SETTLE);
    if (getElementText(el).trim().length > 0) {
      log(`Paste strategy 3 succeeded (nativeSetter)`);
      return;
    }
  }

  // Strategy 4: Character-by-character typing (slowest, most compatible)
  warn('Falling back to character-by-character typing…');
  await typeCharByChar(el, text);
}

/* ── Strategy 1: Clipboard paste simulation ── */
function tryClipboardPaste(el, text) {
  return new Promise((resolve) => {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      dt.setData('text/html', `<span>${escapeHtml(text)}</span>`);

      const evt = new ClipboardEvent('paste', {
        bubbles:       true,
        cancelable:    true,
        clipboardData: dt,
      });

      el.dispatchEvent(evt);

      setTimeout(() => {
        const content = getElementText(el).trim();
        // Verify at least the first 20 chars landed
        const snippet = text.replace(/\s+/g, ' ').slice(0, 20);
        resolve(content.length > 0 && content.includes(snippet.slice(0, 10)));
      }, 260);
    } catch (_) {
      resolve(false);
    }
  });
}

/* ── Strategy 4: Character-by-character ── */
async function typeCharByChar(el, text) {
  el.focus();
  for (const char of text) {
    const code = char.charCodeAt(0);
    el.dispatchEvent(new KeyboardEvent('keydown', {
      key: char, keyCode: code, which: code,
      bubbles: true, cancelable: true,
    }));
    el.dispatchEvent(new KeyboardEvent('keypress', {
      key: char, keyCode: code, which: code,
      bubbles: true, cancelable: true,
    }));
    el.dispatchEvent(new InputEvent('input', {
      inputType: 'insertText',
      data:      char,
      bubbles:   true,
      cancelable: true,
    }));
    el.dispatchEvent(new KeyboardEvent('keyup', {
      key: char, keyCode: code, which: code,
      bubbles: true, cancelable: true,
    }));
    // Human-like typing rhythm: 8–20ms per character
    await sleep(8 + Math.random() * 12);
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(TYPE_SETTLE);
}

/* ──────────────────────────────────────────
   SIMULATED CLICK
   Full pointer + mouse event sequence.
   React requires the full chain to register
   a synthetic onClick.
────────────────────────────────────────── */
async function simulateClick(el) {
  if (!el) throw new Error('simulateClick: null element');

  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  await sleep(140);

  const rect = el.getBoundingClientRect();
  const cx   = rect.left + rect.width  / 2;
  const cy   = rect.top  + rect.height / 2;

  const opts = {
    bubbles: true, cancelable: true,
    clientX: cx, clientY: cy,
    screenX: cx, screenY: cy,
    view:    window,
  };

  el.dispatchEvent(new PointerEvent('pointerover',  opts));
  el.dispatchEvent(new MouseEvent ('mouseover',     opts));
  el.dispatchEvent(new PointerEvent('pointerenter', opts));
  el.dispatchEvent(new MouseEvent ('mouseenter',    opts));
  el.dispatchEvent(new PointerEvent('pointerdown',  { ...opts, isPrimary: true }));
  el.dispatchEvent(new MouseEvent ('mousedown',     opts));
  el.dispatchEvent(new PointerEvent('pointerup',    { ...opts, isPrimary: true }));
  el.dispatchEvent(new MouseEvent ('mouseup',       opts));
  el.dispatchEvent(new MouseEvent ('click',         opts));

  await sleep(CLICK_SETTLE);
}

/* ──────────────────────────────────────────
   VERIFY TWEET POSTED
   Polls until textarea empties (React cleared it)
   or the element leaves the DOM.
────────────────────────────────────────── */
async function waitForTweetPost(textarea, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(300);
    if (!document.contains(textarea)) return true;     // element removed — posted
    if (!getElementText(textarea).trim()) return true; // emptied — posted
  }
  warn('Post confirmation timeout — proceeding cautiously');
  return false;
}

/* ──────────────────────────────────────────
   ENSURE COMPOSER OPEN
   Checks for an existing composer, or triggers
   the compose button if none found.
────────────────────────────────────────── */
async function ensureComposerOpen() {
  const existing = Targets.composerTextarea();
  if (existing && isVisible(existing)) return existing;

  // Attempt to click a compose trigger
  const triggers = [
    '[data-testid="SideNav_NewTweet_Button"]',
    '[aria-label*="compose" i]',
    '[data-testid="FloatingActionButton_Tweet_Button"]',
  ];

  for (const sel of triggers) {
    const btn = document.querySelector(sel);
    if (btn && isVisible(btn)) {
      log('Triggering composer via:', sel);
      await simulateClick(btn);
      await sleep(700);
      break;
    }
  }

  // Fallback: label/text search
  const composeBtn = findButtonByLabel(/compose/i) || findButtonByLabel(/new tweet/i);
  if (composeBtn && isVisible(composeBtn)) {
    await simulateClick(composeBtn);
    await sleep(700);
  }

  try {
    return await waitForElement(() => Targets.composerTextarea(), 7000);
  } catch (_) {
    throw new Error(
      'No tweet composer found on this page. ' +
      'Please open x.com and click the compose button, then retry.'
    );
  }
}

/* ──────────────────────────────────────────
   PROGRESS REPORTER
   Sends progress updates back to popup.js.
   Non-fatal if popup is closed.
────────────────────────────────────────── */
function reportProgress(current, total) {
  try {
    chrome.runtime.sendMessage({ type: 'THREAD_PROGRESS', current, total });
  } catch (_) { /* popup closed — ignore */ }
}

/* ──────────────────────────────────────────
   THREAD COMPOSER MODE
   X's native thread builder (Add Tweet button found).
   Stages all tweets then clicks Post All.
────────────────────────────────────────── */
async function threadComposerMode(tweets, delayMs) {
  log(`Thread composer mode: staging ${tweets.length} tweets…`);

  // Tweet 1 already injected before this function is called.
  reportProgress(1, tweets.length);

  for (let i = 1; i < tweets.length; i++) {
    await sleep(delayMs);
    log(`Adding tweet ${i + 1}…`);

    // Click "Add Tweet"
    const addBtn = await waitForElement(() => Targets.addTweetButton(), 6000);
    await simulateClick(addBtn);
    await sleep(500);

    // Get the newly added textarea (last in DOM)
    const nextTA = await waitForElement(() => Targets.lastThreadTextarea(), 5000);
    await pasteIntoElement(nextTA, tweets[i]);
    await sleep(TYPE_SETTLE * 2);

    // Verify + retry once if empty
    if (getElementText(nextTA).trim().length < 2) {
      warn(`Tweet ${i + 1} empty after paste, retrying…`);
      await pasteIntoElement(nextTA, tweets[i]);
      await sleep(TYPE_SETTLE * 3);
    }

    reportProgress(i + 1, tweets.length);
  }

  // All staged — fire Post All
  await sleep(600);
  log('All tweets staged. Firing Post All…');
  const postAll = await waitForElement(
    () => Targets.postAllButton() || Targets.postButton(),
    6000
  );
  await simulateClick(postAll);
  log('Thread posted — thread composer mode 👑');
}

/* ──────────────────────────────────────────
   SEQUENTIAL POST MODE
   Fallback: posts each tweet individually.
   Builds a natural reply chain.
────────────────────────────────────────── */
async function sequentialPostMode(tweets, delayMs, firstTA) {
  log('Sequential post mode. Posting tweet 1…');

  const postBtn1 = await waitForElement(() => Targets.postButton(), 6000);
  await simulateClick(postBtn1);
  await waitForTweetPost(firstTA);
  await sleep(POST_SETTLE);
  reportProgress(1, tweets.length);
  log('Tweet 1 posted.');

  for (let i = 1; i < tweets.length; i++) {
    await sleep(delayMs);
    log(`Posting tweet ${i + 1}…`);

    // Find or re-open composer
    let nextTA;
    try {
      nextTA = await waitForElement(() => Targets.composerTextarea(), 4000);
    } catch (_) {
      // Re-trigger compose button
      const btn = document.querySelector('[data-testid="SideNav_NewTweet_Button"]');
      if (btn) { await simulateClick(btn); await sleep(700); }
      nextTA = await waitForElement(() => Targets.composerTextarea(), 5000);
    }

    await pasteIntoElement(nextTA, tweets[i]);
    await sleep(TYPE_SETTLE * 2);

    const postBtn = await waitForElement(() => Targets.postButton(), 5000);
    await simulateClick(postBtn);
    await waitForTweetPost(nextTA);
    await sleep(POST_SETTLE);
    reportProgress(i + 1, tweets.length);
    log(`Tweet ${i + 1} posted.`);
  }

  log('All tweets posted — sequential mode 👑');
}

/* ──────────────────────────────────────────
   CORE THREAD INJECTOR
   Orchestrates the full injection sequence.
────────────────────────────────────────── */
async function injectThread(tweets, delayMs) {
  if (!tweets || tweets.length === 0) throw new Error('No tweets to inject.');

  log(`Injection start — ${tweets.length} tweets @ ${delayMs}ms delay`);
  reportProgress(0, tweets.length);

  // Step 1: Ensure composer is open, get first textarea
  const firstTA = await ensureComposerOpen();
  log('Composer acquired. Injecting tweet 1…');

  // Step 2: Paste tweet 1
  await pasteIntoElement(firstTA, tweets[0]);
  await sleep(TYPE_SETTLE * 2);

  // Step 3: Verify tweet 1 landed
  const firstContent = getElementText(firstTA).trim();
  if (!firstContent || firstContent.length < 3) {
    throw new Error(
      'Tweet 1 injection failed — content did not register in X\'s composer. ' +
      'Try opening the composer manually and retrying.'
    );
  }
  log(`Tweet 1 verified (${firstContent.length} chars).`);

  // Step 4: Single tweet path
  if (tweets.length === 1) {
    reportProgress(1, 1);
    const postBtn = await waitForElement(() => Targets.postButton(), 6000);
    await simulateClick(postBtn);
    log('Single tweet posted 👑');
    return;
  }

  // Step 5: Multi-tweet — detect thread composer availability
  const addBtn = await waitForElement(() => Targets.addTweetButton(), 3500).catch(() => null);

  if (addBtn && isVisible(addBtn)) {
    await threadComposerMode(tweets, delayMs);
  } else {
    warn('Add Tweet button not found — falling back to sequential post mode.');
    await sequentialPostMode(tweets, delayMs, firstTA);
  }
}

/* ──────────────────────────────────────────
   SPA NAVIGATION GUARD
   X uses pushState SPA routing — DOM can change
   mid-injection without a page reload.
   Observer detects this so we can surface a
   clean error rather than a cryptic DOM failure.
────────────────────────────────────────── */
let _navObserver  = null;
let _navDetected  = false;

function startNavGuard() {
  _navDetected = false;
  _navObserver = new MutationObserver(() => {
    if (!document.querySelector('[data-testid="primaryColumn"]') && !_navDetected) {
      _navDetected = true;
      warn('SPA navigation detected mid-injection.');
    }
  });
  _navObserver.observe(document.body, { childList: true, subtree: false });
}

function stopNavGuard() {
  if (_navObserver) { _navObserver.disconnect(); _navObserver = null; }
}

/* ──────────────────────────────────────────
   MESSAGE LISTENER
   Entry point: receives INJECT_THREAD from
   background.js (relayed from popup.js).
────────────────────────────────────────── */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type !== 'INJECT_THREAD') return false;

  const { tweets, delay } = message;

  if (!Array.isArray(tweets) || tweets.length === 0) {
    sendResponse({ success: false, error: 'No tweets received.' });
    return false;
  }

  (async () => {
    startNavGuard();
    try {
      await injectThread(tweets, delay || 1200);
      sendResponse(
        _navDetected
          ? { success: false, error: 'X navigated away mid-injection. Please retry.' }
          : { success: true }
      );
    } catch (e) {
      err('Injection error:', e.message);
      sendResponse({ success: false, error: e.message });
    } finally {
      stopNavGuard();
    }
  })();

  return true; // Keep channel open for async sendResponse
});

log('Executioner loaded. Awaiting injection command 👑');
