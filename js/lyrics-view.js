// Draws lyrics and the full-screen messages, and slides between lines.
// Only a few lines show at once: the previous one, the current one and what comes next.

const SLIDE_MS = 380;
const SLIDE_EASING = 'cubic-bezier(.2, .8, .2, 1)';
const ENTER_SHIFT_PX = 36;
const MIN_FONT_PX = 22;

const portrait = matchMedia('(orientation: portrait)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

export class LyricsView {
  #root;
  #list = null;
  #intro = null; // Dots shown before the first line.
  #lines = [];
  #active = null;
  #shown = new Map(); // line -> { y, size }, as last laid out
  #animations = [];

  constructor(root) {
    this.#root = root;
    new ResizeObserver(() => this.refresh()).observe(root);
    // Line heights change once the web font arrives.
    document.fonts.addEventListener('loadingdone', () => this.refresh());
  }

  showMessage(title, detail = '') {
    this.#showText('message', title, detail);
  }

  /** A centred message for when there is no track. */
  showIdle(title, detail = '') {
    this.#showText('idle', title, detail);
  }

  showPlain(text) {
    const box = element('div', '', 'plain');
    box.append(element('p', 'No timing for this song. Scroll to follow along.', 'note'));
    box.append(...text.split(/\r?\n/).map((line) => element('p', line, line.trim() ? 'text' : 'break')));
    this.#replace(box, 'plain');
  }

  showInstrumental() {
    const box = element('div', '', 'instrumental');
    box.append(dots(), element('p', 'Instrumental'));
    this.#replace(box, 'instrumental');
  }

  showMissing({ title, artists, artUrl }) {
    const box = element('div', '', 'missing');
    if (artUrl) {
      const art = document.createElement('img');
      art.alt = '';
      art.src = artUrl;
      box.append(art);
    }
    const text = element('div', '');
    text.append(
      element('h2', title),
      element('p', artists.join(', '), 'artist'),
      element('p', 'No lyrics found for this song'),
    );
    box.append(text);
    this.#replace(box, 'missing');
  }

  showSynced(lines) {
    const list = element('ol', '', 'lines');
    const gap = () => {
      const line = element('li', '', 'gap');
      line.append(dots());
      return line;
    };
    this.#intro = gap();
    this.#lines = lines.map(({ text }) => (text ? element('li', text) : gap()));
    list.append(this.#intro, ...this.#lines);
    this.#replace(list, 'synced');
    this.#list = list;
  }

  /** index -1 means the first line hasn't started yet. */
  setActive(index, animate = true) {
    if (!this.#list || index === this.#active) return;
    const previous = this.#active;
    this.#active = index;
    this.#lines.forEach((line, i) => {
      if (i === index) line.setAttribute('aria-current', 'true');
      else line.removeAttribute('aria-current');
    });
    this.#layout(animate && previous !== null, index < previous ? -1 : 1);
  }

  /** Lay the lines out again after the space or text size changed. */
  refresh() {
    if (this.#list && this.#active !== null) this.#layout(false);
  }

  /** The nearest `count` sung lines from `start`, walking by `step`. */
  #sungLines(start, step, count) {
    const found = [];
    for (let i = start; this.#lines[i] && found.length < count; i += step) {
      if (!isGap(this.#lines[i])) found.push(this.#lines[i]);
    }
    return found;
  }

  #layout(animate, direction = 1) {
    const height = this.#root.clientHeight;
    if (!height) return;
    const before = this.#shown;
    const current = this.#lines[this.#active] ?? this.#intro;
    const previous = isGap(current) ? [] : this.#sungLines(this.#active - 1, -1, 1);
    const [next, ...later] = this.#sungLines(this.#active + 1, 1, portrait.matches ? 3 : 1);

    // Read every style first, then place the lines.
    for (const line of before.keys()) {
      delete line.dataset.role;
      line.style.fontSize = line.style.overflowWrap = '';
    }
    current.dataset.role = 'current';
    if (previous[0]) previous[0].dataset.role = 'previous';
    if (next) next.dataset.role = 'next';
    for (const line of later) line.dataset.role = 'later';

    let visible = [...previous, current, next, ...later].filter(Boolean);
    const gap = parseFloat(getComputedStyle(this.#list).rowGap) || 0;
    const total = () => visible.reduce((sum, line) => sum + line.offsetHeight + gap, -gap);

    // When a long line needs the room, drop the lines around it, then shrink it. Never clip it.
    for (const line of [...later.reverse(), previous[0], next]) {
      if (total() <= height) break;
      if (!line) continue;
      delete line.dataset.role;
      visible = visible.filter((other) => other !== line);
    }
    let size = parseFloat(getComputedStyle(current).fontSize);
    const overflows = () => total() > height || current.scrollWidth > current.clientWidth;
    while (size > MIN_FONT_PX && overflows()) current.style.fontSize = `${--size}px`;
    if (current.scrollWidth > current.clientWidth) current.style.overflowWrap = 'anywhere';

    let y = (height - total()) / 2;
    this.#shown = new Map();
    for (const line of visible) {
      this.#shown.set(line, { y: Math.round(y), size: parseFloat(getComputedStyle(line).fontSize) });
      y += line.offsetHeight + gap;
    }

    for (const animation of this.#animations) animation.cancel();
    this.#animations = [];
    for (const [line, now] of this.#shown) line.style.transform = `translateY(${now.y}px)`;
    if (animate && !reducedMotion.matches) this.#slide(before, direction * ENTER_SHIFT_PX);
  }

  #slide(before, shift) {
    const play = (line, from, to) =>
      this.#animations.push(line.animate([from, to], { duration: SLIDE_MS, easing: SLIDE_EASING }));

    for (const [line, now] of this.#shown) {
      const then = before.get(line);
      const end = { transform: `translateY(${now.y}px) scale(1)`, opacity: 1 };
      if (then) play(line, { transform: `translateY(${then.y}px) scale(${then.size / now.size})`, opacity: 1 }, end);
      else play(line, { transform: `translateY(${now.y + shift}px) scale(1)`, opacity: 0 }, end);
    }
    for (const [line, then] of before) {
      if (this.#shown.has(line)) continue;
      play(
        line,
        { transform: `translateY(${then.y}px)`, opacity: 1, visibility: 'visible' },
        { transform: `translateY(${then.y - shift}px)`, opacity: 0, visibility: 'visible' },
      );
    }
  }

  #showText(mode, title, detail) {
    const box = element('div', '', 'message');
    box.append(element('h2', title));
    if (detail) box.append(element('p', detail));
    this.#replace(box, mode);
  }

  #replace(node, mode) {
    this.#list = null;
    this.#active = null;
    this.#shown = new Map();
    this.#animations = [];
    this.#root.dataset.mode = mode;
    this.#root.replaceChildren(node);
    this.#root.scrollTop = 0;
  }
}

const isGap = (line) => line.classList.contains('gap');

function dots() {
  const box = element('div', '', 'dots');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', 'Instrumental');
  box.append(element('span', ''), element('span', ''), element('span', ''));
  return box;
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
