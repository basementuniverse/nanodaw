// Small line icons, drawn on a 16×16 grid in the current text colour

const PATHS: Record<string, string> = {
  play: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none"/>',
  home: '<path d="M4 3.5v9M12.5 3.5v9L6 8z"/>',
  loop: '<path d="M3 7V6a2 2 0 0 1 2-2h7l-2-2M13 9v1a2 2 0 0 1-2 2H4l2 2"/>',
  follow: '<path d="M2 8h9M8 4.5 11.5 8 8 11.5M14 3v10"/>',
  undo: '<path d="M5.5 3 2.5 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6"/>',
  redo: '<path d="M10.5 3l3 3-3 3M13 6H6.5a3.5 3.5 0 0 0 0 7H10"/>',
  ghosts: '<rect x="2" y="4" width="5" height="2.5" rx=".5"/><rect x="8" y="9" width="6" height="2.5" rx=".5" fill="currentColor"/>',
  fit: '<path d="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3"/>',
  keyboard: '<rect x="1.5" y="4" width="13" height="8.5" rx="1.5"/><path d="M4 6.8h.01M6.7 6.8h.01M9.3 6.8h.01M12 6.8h.01M4 9.7h.01M12 9.7h.01M6.3 9.7h3.4"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5V3a.5.5 0 0 0-.5-.5H3a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h.5"/>',
  record: '<circle cx="8" cy="8" r="4.5" fill="currentColor" stroke="none"/>',
  click: '<path d="M5.5 2.5h5l2.5 11h-10zM3.5 10.5h9M8 10.5 11.5 4"/>',
  caret: '<path d="M5 6.5 8 9.5l3-3"/>',
  mappings: '<path d="M4 2.5v11M8 2.5v11M12 2.5v11"/><rect x="2.5" y="9" width="3" height="2.5" rx=".5" fill="currentColor"/><rect x="6.5" y="4" width="3" height="2.5" rx=".5" fill="currentColor"/><rect x="10.5" y="7" width="3" height="2.5" rx=".5" fill="currentColor"/>',
  arrange: '<circle cx="4" cy="4" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="4" cy="12" r="2"/><path d="M6 4.5 10 7.5M6 11.5 10 8.5"/>',
};

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PATHS[name] ?? '';
  return svg;
}
