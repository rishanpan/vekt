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
    '<path d="m9 3 6 0 1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z"/><circle cx="12" cy="12" r="3"/>',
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
  codemonkey:
    '<path d="M7 4h10a3 3 0 0 1 3 3v1h-3.5a2.5 2.5 0 0 0 0 5H20v3a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z"/><circle cx="8.5" cy="9" r="1"/><circle cx="8.5" cy="14" r="1"/>',
};
export const icon = (name) =>
  `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${shapes[name] || shapes.file}</svg>`;
export const hydrateIcons = (root = document) =>
  root.querySelectorAll("[data-icon]").forEach((e) => {
    e.insertAdjacentHTML("afterbegin", icon(e.dataset.icon));
    delete e.dataset.icon;
  });
