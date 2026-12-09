/**
 * Release an engine nobody has used for `idleMs`. Extracted from TTSService
 * (2026-10-30) so every speech engine shares it; layer L2.
 *
 * A warm engine holds its model resident whether or not anyone is listening
 * (kokoro worker ~723 MB RSS, pocket server ~584 MB, both measured), so an
 * engine quiet for `idleMs` is dropped and paid for again on the next request.
 * `idleMs` 0 means never release.
 */
export class IdleRelease {
  /**
   * @param {number} idleMs
   * @param {(reason: string) => void} release
   */
  constructor(idleMs, release) {
    this._idleMs = Number.isFinite(idleMs) && idleMs > 0 ? idleMs : 0;
    this._release = release;
    /** @type {ReturnType<typeof setTimeout>|null} */
    this._timer = null;
  }

  /** Arm, or re-arm, the timer: called on every use. */
  arm() {
    if (this._idleMs <= 0) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this._release(`idle ${this._idleMs}ms`);
    }, this._idleMs);
    // A ten-minute timer must never be the reason the process refuses to exit.
    this._timer.unref?.();
  }

  cancel() {
    clearTimeout(this._timer);
    this._timer = null;
  }
}
