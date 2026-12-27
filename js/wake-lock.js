// Keeps the screen on while enabled. iOS drops the lock whenever the page is hidden,
// so call acquire() again when it returns.

export class ScreenWakeLock {
  #lock = null;
  #wanted = false;
  #pending = false;
  #onChange;

  /** onChange(isHeld) runs whenever the lock is gained, lost or refused. */
  constructor(onChange) {
    this.#onChange = onChange;
  }

  async acquire() {
    this.#wanted = true;
    if (this.#lock || this.#pending || document.visibilityState !== 'visible') return;
    this.#pending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!this.#wanted) return void lock.release();
      this.#lock = lock;
      lock.addEventListener('release', () => {
        this.#lock = null;
        this.#onChange(false);
      });
      this.#onChange(true);
    } catch {
      this.#onChange(false); // Unsupported, Low Power Mode, or a tap is needed first.
    } finally {
      this.#pending = false;
    }
  }

  release() {
    this.#wanted = false;
    this.#lock?.release();
  }
}
