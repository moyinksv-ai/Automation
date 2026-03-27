/* ============================================================
   MAGIC THREADER PRO — popup.js
   The Brain: Semantic Slicing Engine + Persona Logic
   + chrome.storage persistence + Message Dispatch
   ============================================================ */

'use strict';

/* ──────────────────────────────────────────
   CONSTANTS
────────────────────────────────────────── */
const MAX_TWEET_LEN   = 280;
const STORAGE_KEY     = 'mtp_state';
const LABEL_RESERVE   = 8;   // " (1/12)" = 7 chars + space
const MIN_TWEET_LEN   = 10;  // discard ghost tweets below this

/* ──────────────────────────────────────────
   DOM REFERENCES
   All grabbed once at boot — no repeated queries
────────────────────────────────────────── */
const DOM = {
  input:           document.getElementById('thread-input'),
  charCount:       document.getElementById('char-count'),
  wordCount:       document.getElementById('word-count'),
  tweetCount:      document.getElementById('tweet-count'),
  charStat:        document.getElementById('char-stat'),
  tweetStat:       document.getElementById('tweet-stat'),
  btnSlice:        document.getElementById('btn-slice'),
  btnFire:         document.getElementById('btn-fire'),
  btnClear:        document.getElementById('btn-clear'),
  previewList:     document.getElementById('preview-list'),
  previewEmpty:    document.getElementById('preview-empty'),
  previewBadge:    document.getElementById('preview-badge'),
  progressTrack:   document.getElementById('progress-track'),
  progressFill:    document.getElementById('progress-fill'),
  statusBar:       document.getElementById('status-bar'),
  statusText:      document.getElementById('status-text'),
  personaTabs:     document.querySelectorAll('.persona-tab'),
  numberingToggle: document.getElementById('numbering-toggle'),
  hookToggle:      document.getElementById('hook-toggle'),
  delaySelect:     document.getElementById('delay-select'),
};

/* ──────────────────────────────────────────
   APPLICATION STATE
────────────────────────────────────────── */
let state = {
  persona:    'savage',
  tweets:     [],       // final sliced array
  numbering:  true,
  autoHook:   false,
  delay:      1200,
  firing:     false,
};

/* ──────────────────────────────────────────
   UTILITY HELPERS
────────────────────────────────────────── */

/**
 * Collapses multiple blank lines to a single blank line,
 * and trims leading/trailing whitespace from lines.
 */
function normalizeWhitespace(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}

/**
 * Split text into sentences. Respects:
 * - Abbreviations: Mr. Dr. vs. etc.
 * - Decimal numbers: 3.14, 1.5x
 * - Ellipsis: ... (not a sentence end)
 * - Sentence-ending: . ? ! followed by space + capital or end
 */
function splitSentences(text) {
  // Protect abbreviations and decimals
  const protected_ = text
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|Fig|vol|approx|est|govt|dept)\./gi,
             (m) => m.replace('.', '\x00'))
    .replace(/(\d+)\.(\d+)/g, '$1\x00$2');

  // Split on sentence-ending punctuation
  const raw = protected_.split(/(?<=[.?!])\s+(?=[A-Z"'(])/);

  return raw
    .map(s => s.replace(/\x00/g, '.').trim())
    .filter(Boolean);
}

/**
 * Split text on clause boundaries (commas, semicolons, em-dashes).
 * Used only as last resort before word boundary.
 */
function splitClauses(text) {
  return text
    .split(/(?<=,|;|—)\s+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Detect if a line starts with a numbered list item.
 * Matches: "1." "1)" "1:" at start of line.
 */
function isNumberedListItem(line) {
  return /^\d+[.):]/.test(line.trim());
}

/**
 * Safe split: never breaks mid-word or mid-number.
 * Chunks a string to fit within maxLen characters.
 */
function wordSafeChunk(text, maxLen) {
  const chunks = [];
  let remaining = text.trim();

  while (remaining.length > maxLen) {
    let cutAt = maxLen;

    // Walk back to the last word boundary
    while (cutAt > 0 && !/\s/.test(remaining[cutAt])) {
      cutAt--;
    }

    // No space found — force cut at maxLen (pathological case: one giant word)
    if (cutAt === 0) cutAt = maxLen;

    chunks.push(remaining.slice(0, cutAt).trim());
    remaining = remaining.slice(cutAt).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

/* ──────────────────────────────────────────
   PERSONA FORMATTERS
   Applied BEFORE slicing — transforms raw text
   to match persona style.
────────────────────────────────────────── */
const PersonaFormatter = {

  /**
   * SAVAGE:
   * - Capitalise key "power words"
   * - Convert "—" and " - " to line breaks (each clause = its own segment)
   * - Add trailing "…" to non-question/exclamation sentences
   * - Prefer aggressive short segments
   */
  savage(text) {
    const POWER_WORDS = [
      'never','always','stop','start','truth','lie','broke','rich',
      'real','fake','win','lose','everyone','nobody','most','best',
      'worst','only','free','pay','money','time','life','dead',
      'wrong','right','now','today','tomorrow','change','fear',
    ];

    let out = text;

    // Capitalise power words in context
    POWER_WORDS.forEach(word => {
      const re = new RegExp(`\\b${word}\\b`, 'gi');
      out = out.replace(re, word.toUpperCase());
    });

    // Em-dash and hyphen-dash → hard newline (forces separate tweet segments)
    out = out.replace(/\s*[—–]\s*/g, '\n');
    out = out.replace(/\s+-\s+/g, '\n');

    return out;
  },

  /**
   * EDUCATIONAL:
   * - Ensure numbered list items each start on their own line
   * - Preserve logical groupings
   * - No aggressive reformatting — structure is the message
   */
  educational(text) {
    // Force each numbered item onto its own line
    let out = text.replace(/([.!?])\s+(\d+[.):])/g, '$1\n$2');
    out = out.replace(/\s+(\d+[.):]\s)/g, '\n$1');
    return out;
  },

  /**
   * STORY:
   * - Preserve em-dashes as narrative devices (don't break on them)
   * - Ensure paragraph breaks are clean
   * - Protect conjunctions at line-starts
   */
  story(text) {
    // Protect "But", "And", "Yet", "So" at start of sentences
    // by ensuring they stay with the following clause
    let out = text.replace(/\n(But|And|Yet|So|Because|Although|However)\s+/gi,
                           (_, conj) => ` ${conj} `);
    return out;
  },
};

/* ──────────────────────────────────────────
   PRIORITY-BASED SEMANTIC SLICER
   The core engine. Ladder:
   P1: Paragraph breaks (\n\n)
   P2: Numbered list items (^\d+.)
   P3: Sentence boundaries
   P4: Clause boundaries (, ; —)
   P5: Word boundary (never mid-word/mid-number)
────────────────────────────────────────── */
function semanticSlice(rawText, persona) {
  if (!rawText || !rawText.trim()) return [];

  // 1. Normalize whitespace
  let text = normalizeWhitespace(rawText);

  // 2. Apply persona formatter
  if (PersonaFormatter[persona]) {
    text = PersonaFormatter[persona](text);
  }

  // 3. Determine effective max length
  //    If numbering is on, reserve chars for label " (X/N)"
  const maxLen = state.numbering
    ? MAX_TWEET_LEN - LABEL_RESERVE
    : MAX_TWEET_LEN;

  // 4. STAGE 1 — Split by paragraphs (P1)
  const paragraphs = text
    .split(/\n\n+/)
    .map(p => p.trim())
    .filter(p => p.length > 0);

  const segments = [];

  for (const para of paragraphs) {

    // Check if this paragraph is itself a numbered list block
    const lines = para.split('\n').map(l => l.trim()).filter(Boolean);
    const isListBlock = lines.every(l => isNumberedListItem(l));

    if (isListBlock) {
      // STAGE 2a — Each numbered list item = its own segment (P2)
      lines.forEach(line => segments.push(line));
      continue;
    }

    // Check for mixed: some lines are numbered items, some are prose
    const hasSomeListItems = lines.some(l => isNumberedListItem(l));
    if (hasSomeListItems) {
      // Split so numbered items are separated from prose
      let buffer = '';
      for (const line of lines) {
        if (isNumberedListItem(line)) {
          if (buffer.trim()) {
            segments.push(buffer.trim());
            buffer = '';
          }
          segments.push(line);
        } else {
          buffer += (buffer ? ' ' : '') + line;
        }
      }
      if (buffer.trim()) segments.push(buffer.trim());
      continue;
    }

    // Pure prose paragraph — join lines, then split by sentences (P3)
    const prose = lines.join(' ');

    if (prose.length <= maxLen) {
      segments.push(prose);
      continue;
    }

    // STAGE 3 — Split by sentences (P3)
    const sentences = splitSentences(prose);

    let buffer = '';
    for (const sentence of sentences) {

      const candidate = buffer ? buffer + ' ' + sentence : sentence;

      if (candidate.length <= maxLen) {
        buffer = candidate;
      } else {
        // Flush current buffer
        if (buffer) segments.push(buffer.trim());

        if (sentence.length <= maxLen) {
          buffer = sentence;
        } else {
          // STAGE 4 — Sentence too long: try clause split (P4)
          const clauses = splitClauses(sentence);
          let clauseBuffer = '';

          for (const clause of clauses) {
            const clauseCandidate = clauseBuffer
              ? clauseBuffer + ', ' + clause
              : clause;

            if (clauseCandidate.length <= maxLen) {
              clauseBuffer = clauseCandidate;
            } else {
              if (clauseBuffer) segments.push(clauseBuffer.trim());

              if (clause.length <= maxLen) {
                clauseBuffer = clause;
              } else {
                // STAGE 5 — Clause still too long: word-safe chunk (P5)
                const wordChunks = wordSafeChunk(clause, maxLen);
                wordChunks.forEach((chunk, i) => {
                  if (i < wordChunks.length - 1) {
                    segments.push(chunk);
                  } else {
                    clauseBuffer = chunk;
                  }
                });
              }
            }
          }
          buffer = clauseBuffer;
        }
      }
    }

    if (buffer.trim()) segments.push(buffer.trim());
  }

  // 5. Post-process segments: merge orphans, filter ghosts
  const merged = mergeOrphans(segments, maxLen);

  // 6. Apply persona-specific post-processing
  const styled = applyPersonaStyle(merged, persona);

  // 7. Apply numbering labels if enabled
  return state.numbering ? applyNumbering(styled) : styled;
}

/* ──────────────────────────────────────────
   ORPHAN MERGER
   Merge tiny segments (< MIN_TWEET_LEN) with
   the previous segment if it fits.
────────────────────────────────────────── */
function mergeOrphans(segments, maxLen) {
  const result = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].trim();

    if (!seg) continue;

    // If tiny AND previous exists AND they'd fit together
    if (
      seg.length < MIN_TWEET_LEN &&
      result.length > 0 &&
      result[result.length - 1].length + 1 + seg.length <= maxLen
    ) {
      result[result.length - 1] += ' ' + seg;
    } else {
      result.push(seg);
    }
  }

  return result;
}

/* ──────────────────────────────────────────
   PERSONA STYLE POST-PROCESSOR
   Applied per-tweet AFTER slicing
────────────────────────────────────────── */
function applyPersonaStyle(tweets, persona) {
  return tweets.map((tweet, i) => {
    switch (persona) {

      case 'savage': {
        // First tweet: force uppercase if it's short enough to be a hook
        let t = tweet;
        if (i === 0 && tweet.length <= 120) {
          t = tweet.toUpperCase();
        }
        // Add ellipsis to non-terminal non-question non-exclamation tweets
        const isLast = i === tweets.length - 1;
        const endsTerminally = /[.?!…]$/.test(t.trim());
        if (!isLast && !endsTerminally) {
          t = t + '…';
        }
        return t;
      }

      case 'educational': {
        // Ensure numbered items start with the number bolded (plain text — no markdown on X)
        // Add a 🔹 emoji prefix to non-numbered list items for visual scanning
        let t = tweet;
        if (!isNumberedListItem(t) && !t.startsWith('🔹') && i > 0) {
          // Only prefix if it looks like a standalone point (not a sentence mid-paragraph)
          if (t.length < 120 && !t.endsWith(',')) {
            t = '🔹 ' + t;
          }
        }
        return t;
      }

      case 'story': {
        // Story: preserve as-is, but ensure first tweet ends with "—" for suspense hook
        let t = tweet;
        const isLast = i === tweets.length - 1;
        if (!isLast) {
          const endsClean = /[.?!…—]$/.test(t.trim());
          if (!endsClean) {
            t = t + ' —';
          }
        }
        return t;
      }

      default:
        return tweet;
    }
  });
}

/* ──────────────────────────────────────────
   NUMBERING LABELS
   Appends " (1/N)" to each tweet.
   Recalculates N based on final tweet count.
────────────────────────────────────────── */
function applyNumbering(tweets) {
  const total = tweets.length;
  return tweets.map((tweet, i) => {
    const label = ` (${i + 1}/${total})`;
    // If adding label makes it too long, trim tweet end first
    if (tweet.length + label.length > MAX_TWEET_LEN) {
      const trimmed = tweet.slice(0, MAX_TWEET_LEN - label.length - 1).trimEnd();
      return trimmed + label;
    }
    return tweet + label;
  });
}

/* ──────────────────────────────────────────
   AUTO HOOK GENERATOR
   When hookToggle is on, prepend a punchy
   first tweet based on persona.
────────────────────────────────────────── */
function generateHook(tweets, persona) {
  if (!state.autoHook || tweets.length === 0) return tweets;

  const hooks = {
    savage: [
      'Nobody talks about this. 🔥 Thread:',
      'This will offend the weak. Good. 🧵',
      'The TRUTH nobody wants to say:',
      'Stop scrolling. Read this. 👇',
    ],
    educational: [
      'Everything you need to know — in one thread:',
      'I spent hours learning this so you don\'t have to. 🧵',
      'A complete breakdown 👇',
      'Step-by-step guide. Save this. 📌',
    ],
    story: [
      'Let me tell you a story. 📖',
      'This happened. And it changed everything. 🧵',
      'A thread worth reading slowly. 👇',
      'It started with one decision…',
    ],
  };

  const pool = hooks[persona] || hooks.savage;
  const hook = pool[Math.floor(Math.random() * pool.length)];

  // Don't add if first tweet is already hook-like (short, punchy)
  if (tweets[0] && tweets[0].length <= 60) return tweets;

  return [hook, ...tweets];
}

/* ──────────────────────────────────────────
   STATUS HELPER
────────────────────────────────────────── */
function setStatus(type, text) {
  const bar = DOM.statusBar;
  bar.className = `status-bar ${type}`;
  DOM.statusText.textContent = text;
}

/* ──────────────────────────────────────────
   PROGRESS HELPER
────────────────────────────────────────── */
function setProgress(current, total) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  DOM.progressTrack.classList.remove('hidden');
  DOM.progressFill.style.width = `${pct}%`;
  DOM.progressTrack.setAttribute('aria-valuenow', pct);
}

function hideProgress() {
  DOM.progressTrack.classList.add('hidden');
  DOM.progressFill.style.width = '0%';
}

/* ──────────────────────────────────────────
   COUNTER UPDATER
────────────────────────────────────────── */
function updateCounters(text) {
  const chars  = text.length;
  const words  = text.trim() ? text.trim().split(/\s+/).length : 0;
  const estTweets = chars > 0
    ? Math.ceil(chars / (MAX_TWEET_LEN - (state.numbering ? LABEL_RESERVE : 0)))
    : 0;

  DOM.charCount.textContent  = chars.toLocaleString();
  DOM.wordCount.textContent  = words.toLocaleString();
  DOM.tweetCount.textContent = estTweets;

  // Warn classes
  const charStat = DOM.charStat;
  charStat.className = 'meta-stat';
  if (chars > 5000)  charStat.classList.add('warn');
  if (chars > 14000) charStat.classList.add('danger');
}

/* ──────────────────────────────────────────
   PREVIEW RENDERER
────────────────────────────────────────── */
function renderPreview(tweets) {
  const list  = DOM.previewList;
  const empty = DOM.previewEmpty;
  const badge = DOM.previewBadge;

  // Clear existing tweet cards (but not the empty state)
  Array.from(list.querySelectorAll('.preview-item')).forEach(el => el.remove());

  if (!tweets || tweets.length === 0) {
    empty.style.display = '';
    badge.textContent = '0 tweets';
    DOM.btnFire.disabled = true;
    return;
  }

  empty.style.display = 'none';
  badge.textContent = `${tweets.length} tweet${tweets.length !== 1 ? 's' : ''}`;

  tweets.forEach((tweet, i) => {
    const len  = tweet.length;
    const over = len > MAX_TWEET_LEN;
    const warn = len > 240 && !over;

    // Animate in with staggered delay
    const item = document.createElement('div');
    item.className = 'preview-item';
    item.setAttribute('role', 'listitem');
    item.style.animationDelay = `${i * 40}ms`;

    const num = document.createElement('span');
    num.className = 'preview-num';
    num.setAttribute('aria-label', `Tweet ${i + 1}`);
    num.textContent = i + 1;

    const text = document.createElement('span');
    text.className = 'preview-text';
    text.textContent = tweet;

    const lenBadge = document.createElement('span');
    lenBadge.className = `preview-len${warn ? ' warn' : ''}${over ? ' over' : ''}`;
    lenBadge.textContent = len;
    lenBadge.setAttribute('aria-label', `${len} characters`);

    item.appendChild(num);
    item.appendChild(text);
    item.appendChild(lenBadge);
    list.appendChild(item);
  });

  DOM.btnFire.disabled = false;
}

/* ──────────────────────────────────────────
   PERSONA TAB SWITCH
────────────────────────────────────────── */
function switchPersona(persona) {
  state.persona = persona;

  DOM.personaTabs.forEach(tab => {
    const isActive = tab.dataset.persona === persona;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });

  // Re-slice if there's content
  if (DOM.input.value.trim()) {
    sliceThread();
  }

  persistState();
  setStatus('idle', `Mode: ${persona.charAt(0).toUpperCase() + persona.slice(1)}. Slicing updated.`);
}

/* ──────────────────────────────────────────
   SLICE ACTION
────────────────────────────────────────── */
function sliceThread() {
  const raw = DOM.input.value;

  if (!raw.trim()) {
    setStatus('error', 'Paste some content first, King.');
    return;
  }

  setStatus('running', 'Slicing semantically…');

  // Slice
  let tweets = semanticSlice(raw, state.persona);

  // Apply auto-hook if enabled
  if (state.autoHook) {
    tweets = generateHook(tweets, state.persona);
    // Re-apply numbering after hook insertion
    if (state.numbering) {
      // Strip previous labels if any, re-number
      tweets = applyNumbering(tweets.map(t => t.replace(/\s*\(\d+\/\d+\)$/, '')));
    }
  }

  state.tweets = tweets;
  renderPreview(tweets);

  const overCount = tweets.filter(t => t.length > MAX_TWEET_LEN).length;

  if (overCount > 0) {
    setStatus('error', `Done — but ${overCount} tweet${overCount > 1 ? 's' : ''} over 280 chars. Check preview.`);
  } else {
    setStatus('success', `Sliced into ${tweets.length} tweets. Ready to fire 👑`);
  }

  persistState();
}

/* ──────────────────────────────────────────
   FIRE ACTION
   Sends tweets to content_script.js via
   chrome.runtime messaging (→ background.js → content)
────────────────────────────────────────── */
async function fireThread() {
  if (state.firing) return;
  if (!state.tweets || state.tweets.length === 0) {
    setStatus('error', 'Slice your thread first.');
    return;
  }

  const overCount = state.tweets.filter(t => t.length > MAX_TWEET_LEN).length;
  if (overCount > 0) {
    setStatus('error', `${overCount} tweet(s) exceed 280 chars. Fix before firing.`);
    return;
  }

  state.firing = true;
  DOM.btnFire.disabled  = true;
  DOM.btnSlice.disabled = true;
  DOM.btnClear.disabled = true;

  setProgress(0, state.tweets.length);
  setStatus('running', `Firing tweet 1 of ${state.tweets.length}…`);

  try {
    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        {
          type:   'INJECT_THREAD',
          tweets: state.tweets,
          delay:  state.delay,
        },
        (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(res);
          }
        }
      );
    });

    if (response && response.success) {
      setStatus('success', `All ${state.tweets.length} tweets fired. Thread is live 👑`);
      hideProgress();
    } else {
      const msg = response?.error || 'Unknown injection error.';
      setStatus('error', `Fire failed: ${msg}`);
      hideProgress();
    }

  } catch (err) {
    setStatus('error', `Connection error: ${err.message}. Is X open in a tab?`);
    hideProgress();
  } finally {
    state.firing      = false;
    DOM.btnFire.disabled  = false;
    DOM.btnSlice.disabled = false;
    DOM.btnClear.disabled = false;
  }
}

/* ──────────────────────────────────────────
   CLEAR ACTION
────────────────────────────────────────── */
function clearAll() {
  DOM.input.value = '';
  state.tweets    = [];
  updateCounters('');
  renderPreview([]);
  setStatus('idle', 'Cleared. Ready for the next thread.');
  hideProgress();
  DOM.btnSlice.disabled = true;
  DOM.btnFire.disabled  = true;
  persistState();
}

/* ──────────────────────────────────────────
   CHROME STORAGE PERSISTENCE
────────────────────────────────────────── */
function persistState() {
  try {
    chrome.storage.local.set({
      [STORAGE_KEY]: {
        persona:   state.persona,
        numbering: state.numbering,
        autoHook:  state.autoHook,
        delay:     state.delay,
        inputText: DOM.input.value,
        tweets:    state.tweets,
      }
    });
  } catch (_) {
    // Storage unavailable in non-extension context — silently fail
  }
}

function loadState() {
  try {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      const saved = result[STORAGE_KEY];
      if (!saved) return;

      // Restore persona
      if (saved.persona) {
        state.persona = saved.persona;
        switchPersona(saved.persona);
      }

      // Restore options
      if (typeof saved.numbering === 'boolean') {
        state.numbering = saved.numbering;
        DOM.numberingToggle.checked = saved.numbering;
      }
      if (typeof saved.autoHook === 'boolean') {
        state.autoHook = saved.autoHook;
        DOM.hookToggle.checked = saved.autoHook;
      }
      if (saved.delay) {
        state.delay = saved.delay;
        DOM.delaySelect.value = String(saved.delay);
      }

      // Restore text
      if (saved.inputText) {
        DOM.input.value = saved.inputText;
        updateCounters(saved.inputText);
        DOM.btnSlice.disabled = !saved.inputText.trim();
      }

      // Restore tweets
      if (saved.tweets && saved.tweets.length > 0) {
        state.tweets = saved.tweets;
        renderPreview(saved.tweets);
        setStatus('idle', `Restored ${saved.tweets.length} tweets from last session.`);
      }
    });
  } catch (_) {
    // Non-extension context
  }
}

/* ──────────────────────────────────────────
   PROGRESS LISTENER (from content_script)
   Content script sends progress updates
   mid-injection via chrome.runtime messages.
────────────────────────────────────────── */
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'THREAD_PROGRESS') {
    const { current, total } = message;
    setProgress(current, total);
    setStatus('running', `Firing tweet ${current} of ${total}…`);
  }
});

/* ──────────────────────────────────────────
   EVENT BINDINGS
────────────────────────────────────────── */

// Input: live counters + enable/disable slice button
DOM.input.addEventListener('input', () => {
  const val = DOM.input.value;
  updateCounters(val);
  DOM.btnSlice.disabled = !val.trim();
  // Debounced auto-preview: if content changes invalidate old tweets
  if (state.tweets.length > 0) {
    state.tweets = [];
    renderPreview([]);
  }
});

// Persona tabs
DOM.personaTabs.forEach(tab => {
  tab.addEventListener('click', () => {
    switchPersona(tab.dataset.persona);
  });
});

// Slice button
DOM.btnSlice.addEventListener('click', sliceThread);

// Fire button
DOM.btnFire.addEventListener('click', fireThread);

// Clear button
DOM.btnClear.addEventListener('click', clearAll);

// Numbering toggle
DOM.numberingToggle.addEventListener('change', () => {
  state.numbering = DOM.numberingToggle.checked;
  DOM.numberingToggle.setAttribute('aria-checked', state.numbering ? 'true' : 'false');
  if (DOM.input.value.trim()) sliceThread();
  persistState();
});

// Hook toggle
DOM.hookToggle.addEventListener('change', () => {
  state.autoHook = DOM.hookToggle.checked;
  DOM.hookToggle.setAttribute('aria-checked', state.autoHook ? 'true' : 'false');
  if (DOM.input.value.trim()) sliceThread();
  persistState();
});

// Delay selector
DOM.delaySelect.addEventListener('change', () => {
  state.delay = parseInt(DOM.delaySelect.value, 10);
  persistState();
});

// Keyboard shortcut: Ctrl/Cmd + Enter = Slice; Shift + Enter = Fire
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    if (!DOM.btnSlice.disabled) sliceThread();
  }
  if (e.shiftKey && e.key === 'Enter' && !DOM.input.matches(':focus')) {
    e.preventDefault();
    if (!DOM.btnFire.disabled) fireThread();
  }
});

/* ──────────────────────────────────────────
   BOOT
────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  DOM.btnSlice.disabled = true;
  DOM.btnFire.disabled  = true;
  updateCounters('');
  loadState();
  setStatus('idle', 'Ready. Paste content to begin.');
});
