/**
 * The loading screen: a bar over the black page while the scene's basic part loads (the engine, the scene
 * description, the material packages with their textures' coarse levels, every VGEO container opened and every
 * instance placed). Rendering is off until then; what streams afterwards (VGEO pages, finer texture levels, the
 * terrain's virtual-texture pages) streams with the picture up.
 *
 * Progress is the sum of weighted steps, each reporting its own fraction, so the bar only moves forward.
 */
export class LoadingScreen {
  private readonly root = document.getElementById('loading')!;
  private readonly bar = document.getElementById('loading-bar')!;
  private readonly label = document.getElementById('loading-label')!;
  private readonly steps = new Map<string, { weight: number; done: number }>();
  private shown = 0;

  /** `steps`: each step's share of the bar, by name. */
  constructor(steps: Record<string, number>) {
    for (const [name, weight] of Object.entries(steps)) this.steps.set(name, { weight, done: 0 });
  }

  /** Step `name` is at `fraction` (0…1); `text` replaces the line under the bar. */
  set(name: string, fraction: number, text?: string): void {
    const step = this.steps.get(name);
    if (step) step.done = Math.max(step.done, Math.min(1, Math.max(0, fraction)));
    if (text !== undefined) this.label.textContent = text;
    let total = 0, done = 0;
    for (const s of this.steps.values()) { total += s.weight; done += s.weight * s.done; }
    const value = total > 0 ? done / total : 0;
    if (value < this.shown) return;
    this.shown = value;
    this.bar.style.transform = `scaleX(${value})`;
    this.root.setAttribute('aria-valuenow', String(Math.round(value * 100)));
  }

  /** The bar stops and says what went wrong. */
  fail(text: string): void {
    this.root.classList.add('failed');
    this.label.textContent = text;
  }

  /** Fade out, then leave the page. */
  done(): void {
    this.bar.style.transform = 'scaleX(1)';
    this.root.classList.add('done');
    this.root.addEventListener('transitionend', () => this.root.remove(), { once: true });
    setTimeout(() => this.root.remove(), 1500);
  }
}
