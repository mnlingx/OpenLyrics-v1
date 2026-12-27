// Draws lyrics and keeps the current line in view.

const ANCHOR = 0.42; // How far down the screen the current line sits.

export class LyricsView {
  #root;
  #list = null;
  #lines = [];
  #active = null;

  constructor(root) {
    this.#root = root;
    new ResizeObserver(() => this.#scroll(false)).observe(root);
  }

  showMessage(title, detail = '') {
    const box = document.createElement('div');
    box.className = 'message';
    box.append(element('h2', title));
    if (detail) box.append(element('p', detail));
    this.#replace(box, 'message');
  }

  showPlain(text) {
    const box = document.createElement('div');
    box.className = 'plain';
    box.append(element('p', 'Lyrics for this song aren’t synced', 'note'), element('div', text, 'text'));
    this.#replace(box, 'plain');
  }

  showSynced(lines) {
    const list = document.createElement('ol');
    list.className = 'lines';
    this.#lines = lines.map(({ text }) => element('li', text || '♪', text ? '' : 'gap'));
    list.append(...this.#lines);
    this.#replace(list, 'synced');
    this.#list = list;
  }

  /** index -1 means the first line hasn't started yet. */
  setActive(index, animate = true) {
    if (!this.#list || index === this.#active) return;
    this.#lines.forEach((line, i) => {
      line.classList.toggle('past', i < index);
      if (i === index) line.setAttribute('aria-current', 'true');
      else line.removeAttribute('aria-current');
    });
    this.#scroll(animate && this.#active !== null, index);
    this.#active = index;
  }

  #scroll(animate, index = this.#active) {
    if (!this.#list || index === null) return;
    const line = this.#lines[Math.max(0, index)];
    const y = this.#root.clientHeight * ANCHOR - (line.offsetTop + line.offsetHeight / 2);
    this.#list.classList.toggle('still', !animate);
    this.#list.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
  }

  #replace(node, mode) {
    this.#list = null;
    this.#active = null;
    this.#root.dataset.mode = mode;
    this.#root.replaceChildren(node);
    this.#root.scrollTop = 0;
  }
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
