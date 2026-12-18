const shapes = {
  back: '<path d="M20 12H4m6-6-6 6 6 6"/>',
  minimize: '<path d="M5 12h14"/>',
  maximize: '<rect x="5" y="5" width="14" height="14"/>',
  restore: '<path d="M8 5h11v11h-3M5 8h11v11H5Z"/>',
  files: '<rect x="8" y="3" width="12" height="15" rx="1"/><path d="M16 21H4V7"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  git: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M8 14c7 0 10-2 10-5"/>',
  play: '<path d="m7 4 14 8-14 8Z"/>',
  extensions:
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="m17.5 2 5 5-5 5-5-5Z"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M9 4v16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 14h18"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M12 4v16"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  folder: '<path d="M3 6h7l2 3h9v12H3Z"/>',
  file: '<path d="M5 3h9l5 5v13H5Z M14 3v6h5"/>',
  refresh: '<path d="M20 9a8 8 0 1 0 0 6M20 3v6h-6"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m5 9 7 7 7-7"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="m7 8 4 4-4 4m6 0h4"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/>',
  symbol: '<path d="M14 4h-3l-2 16H6m1-12h11"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  book: '<path d="M12 5v15M3 4c4 0 7 1 9 3 2-2 5-3 9-3v15c-4 0-7 1-9 3-2-2-5-3-9-3Z"/>',
  codemonkey: '<path fill-rule="evenodd" d="M12 23 C17 12 28 6 40 5 L38 11 C41 9 44 9 47 10 L43 14 C47 17 50 20 52 23 C65 20 67 41 54 43 L53 45 C52 49 48 51 43 54 Q32 61 21 54 C16 51 12 49 11 43 C-2 41 -1 20 12 23Z M10 27 C3 27 3 39 10 39Z M54 27 V39 C61 39 61 27 54 27Z M32 28 C23 19 14 26 14 34 V43 Q14 46 21 50 L26 53 Q32 57 38 53 L43 50 Q50 46 50 43 V34 C50 26 41 19 32 28Z M21.4 31.8 C22.1 31.1 23.2 31.1 23.9 31.8 L30.3 37.3 C31.1 38.0 31.1 39.2 30.3 39.9 L23.9 45.4 C23.2 46.1 22.1 46.0 21.4 45.3 C20.7 44.5 20.8 43.4 21.6 42.7 L26.4 38.6 L21.6 34.5 C20.8 33.8 20.7 32.6 21.4 31.8 Z M33 42.2 H44.5 A1.8 1.8 0 0 1 44.5 45.8 H33 A1.8 1.8 0 0 1 33 42.2 Z"/>',
};
// Most glyphs are 24x24 strokes. Codemonkey is a filled 64x64 silhouette, so it
// gets its own viewBox and fill; otherwise only a corner of it is visible.
const filled = new Set(["codemonkey"]);
export const icon = (name) =>
  filled.has(name)
    ? `<svg class="ico ico-filled" viewBox="0 0 64 64" aria-hidden="true">${shapes[name]}</svg>`
    : `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${shapes[name] || shapes.file}</svg>`;
export const hydrateIcons = (root = document) =>
  root.querySelectorAll("[data-icon]").forEach((e) => {
    e.insertAdjacentHTML("afterbegin", icon(e.dataset.icon));
    delete e.dataset.icon;
  });
