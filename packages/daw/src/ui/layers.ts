import type { Engine } from '../audio/engine';
import type { Store } from '../state/store';
import { el } from './dom';

/** The usual layers, offered first when picking a track's layer */
export const LAYERS = ['melody', 'counter', 'harmony', 'bass', 'pad', 'drums'];

/**
 * The Layers button: a slider per layer, to hear what a game does when it
 * fades layers in and out (`player.setLayer`). It's a preview: the levels
 * aren't saved with the song.
 */
export class LayerPreview {
  public readonly element: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;

  public constructor(
    private readonly store: Store,
    private readonly engine: Engine,
  ) {
    this.button = el('button', {
      class: 'menu-button small',
      text: 'Layers',
      title: 'Hear layers fade in and out, as a game does (a preview: not saved)',
      on: { click: e => (e.stopPropagation(), this.panel.hidden ? this.open() : this.close()) },
    });
    this.panel = el('div', { class: 'menu layer-preview', attrs: { hidden: true } });
    this.element = el('div', { class: 'menu-wrap' }, this.button, this.panel);
    document.addEventListener('pointerdown', e => {
      if (!this.element.contains(e.target as Node)) this.close();
    });
    document.addEventListener('keydown', e => e.key === 'Escape' && this.close());
    engine.onChange(() => this.mark());
  }

  private open() {
    this.fill();
    this.panel.hidden = false;
  }

  private close() {
    this.panel.hidden = true;
  }

  /** The button lights up while any layer is turned down */
  private mark() {
    this.button.classList.toggle('on', [...this.engine.layerLevels.values()].some(v => v < 1));
  }

  private fill() {
    const layers = [...new Set(this.store.song.tracks.map(t => t.layer).filter((l): l is string => !!l))];
    const rows = layers.map(layer => {
      const level = this.engine.layerLevels.get(layer) ?? 1;
      const readout = el('span', { class: 'layer-level', text: `${Math.round(level * 100)}%` });
      const slider = el('input', { attrs: { type: 'range', min: '0', max: '100', value: String(Math.round(level * 100)), 'aria-label': layer } });
      slider.addEventListener('input', () => {
        const value = Number(slider.value) / 100;
        readout.textContent = `${slider.value}%`;
        this.engine.start();
        this.engine.setLayerLevel(layer, value);
      });
      return el('label', { class: 'layer-row' }, el('span', { class: 'layer-name', text: layer }), slider, readout);
    });
    const reset = el('button', {
      class: 'menu-item',
      on: {
        click: () => {
          for (const layer of layers) this.engine.setLayerLevel(layer, 1);
          this.fill();
        },
      },
    }, el('span', { text: 'All layers up' }), el('kbd', { text: '' }));
    this.panel.replaceChildren(
      el('div', { class: 'menu-heading', text: 'Layers, as a game fades them' }),
      ...(rows.length ? rows : [el('div', { class: 'menu-note', text: 'No track has a layer yet: click the tag under a track’s name to give it one.' })]),
      el('div', { class: 'menu-note', text: 'A preview: the levels aren’t saved with the song.' }),
      ...(rows.length ? [reset] : []),
    );
  }
}
