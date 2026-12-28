<script lang="ts">
  // Line icons drawn in currentColor, so they inherit whichever text token the
  // parent sets and stay theme-correct. Registry grows as screens need glyphs.
  import type { IconName } from './icons';

  let { name, size = 18, label }: { name: IconName; size?: number; label?: string } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? 'img' : 'presentation'}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
>
  {#if name === 'sun'}
    <circle cx="12" cy="12" r="4" />
    <path
      d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"
    />
  {:else if name === 'moon'}
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  {:else if name === 'command'}
    <path
      d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"
    />
  {:else if name === 'search'}
    <circle cx="11" cy="11" r="7" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  {:else if name === 'eye'}
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
    <circle cx="12" cy="12" r="3" />
  {:else if name === 'dashboard'}
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
  {:else if name === 'snippets'}
    <polyline points="8 8 4 12 8 16" />
    <polyline points="16 8 20 12 16 16" />
  {:else if name === 'sftp'}
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  {:else if name === 'terminal'}
    <polyline points="4 7 9 12 4 17" />
    <line x1="12" y1="17" x2="20" y2="17" />
  {:else if name === 'close'}
    <line x1="6" y1="6" x2="18" y2="18" />
    <line x1="18" y1="6" x2="6" y2="18" />
  {:else if name === 'collapse'}
    <polyline points="13 7 8 12 13 17" />
    <polyline points="18 7 13 12 18 17" />
  {:else if name === 'expand'}
    <polyline points="11 7 16 12 11 17" />
    <polyline points="6 7 11 12 6 17" />
  {:else if name === 'check'}
    <polyline points="20 6 9 17 4 12" />
  {:else if name === 'play'}
    <polygon points="6 4 20 12 6 20 6 4" />
  {:else if name === 'edit'}
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
  {:else if name === 'fileEdit'}
    <path d="M12 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
    <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z" />
  {:else if name === 'trash'}
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  {:else if name === 'plus'}
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  {:else if name === 'folder'}
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  {:else if name === 'file'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
  {:else if name === 'fileShell'}
    <!-- Same page silhouette as 'file' (2026-12-02, "逐类型专属图标"): every
         file-type icon below keeps this exact outer shape and only swaps the
         small inner glyph (placed in the body's safe zone, x 7-17 / y 11-19,
         clear of the folded corner) so a listing still reads as "files" at a
         glance, with the glyph as the quick visual cue for which kind. ">_"
         prompt mark for a shell script. -->
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <polyline points="9 12.5 11.5 15 9 17.5" />
    <line x1="13" y1="17.5" x2="15.5" y2="17.5" />
  {:else if name === 'fileYaml'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="7.5" y1="12" x2="15.5" y2="12" />
    <line x1="7.5" y1="14.5" x2="13" y2="14.5" />
    <line x1="7.5" y1="17" x2="15.5" y2="17" />
  {:else if name === 'fileJson'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <path d="M9.5 11.5c-1.1.3-.9 1.5-.9 2s-.2 1.7.9 2" />
    <path d="M14.5 11.5c1.1.3.9 1.5.9 2s.2 1.7-.9 2" />
  {:else if name === 'fileConfig'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="7.5" y1="12" x2="15.5" y2="12" />
    <circle cx="11" cy="12" r="1" fill="currentColor" />
    <line x1="7.5" y1="15.5" x2="15.5" y2="15.5" />
    <circle cx="9.5" cy="15.5" r="1" fill="currentColor" />
    <line x1="7.5" y1="19" x2="15.5" y2="19" />
    <circle cx="13.5" cy="19" r="1" fill="currentColor" />
  {:else if name === 'filePython'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <path d="M9 13.5a2 2 0 0 1 2-2h2a1 1 0 0 1 1 1v2" />
    <path d="M15 16.5a2 2 0 0 1-2 2h-2a1 1 0 0 1-1-1v-2" />
  {:else if name === 'fileJs'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <polyline points="9 12.5 7 15 9 17.5" />
    <polyline points="15 12.5 17 15 15 17.5" />
    <line x1="12.7" y1="11.5" x2="11.3" y2="18.5" />
  {:else if name === 'fileMarkup'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <polyline points="9.5 12.5 7.5 15 9.5 17.5" />
    <polyline points="14.5 12.5 16.5 15 14.5 17.5" />
  {:else if name === 'fileCss'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="9.5" y1="11.5" x2="8.3" y2="18.5" />
    <line x1="13.5" y1="11.5" x2="12.3" y2="18.5" />
    <line x1="7.3" y1="14" x2="14.3" y2="14" />
    <line x1="6.8" y1="16.5" x2="13.8" y2="16.5" />
  {:else if name === 'fileMarkdown'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <polyline points="7.5 17.5 7.5 12 10 15.5 12.5 12 12.5 17.5" />
  {:else if name === 'fileSql'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="7.5" y1="12.5" x2="15.5" y2="12.5" />
    <line x1="7.5" y1="15" x2="15.5" y2="15" />
    <line x1="7.5" y1="17.5" x2="15.5" y2="17.5" />
    <line x1="10.5" y1="12.5" x2="10.5" y2="17.5" />
  {:else if name === 'fileDockerfile'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <rect x="7.5" y="13" width="9" height="5" rx="1" />
    <line x1="7.5" y1="15.5" x2="16.5" y2="15.5" />
  {:else if name === 'fileArchive'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="11" y1="11" x2="11" y2="19" stroke-dasharray="2 2" />
    <rect x="9.5" y="14" width="3" height="2" rx="0.5" fill="currentColor" />
  {:else if name === 'fileImage'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <circle cx="9" cy="13.5" r="1.2" />
    <path d="M7 18l3-3.5 2 2 2.5-3 2.5 4.5" />
  {:else if name === 'fileLog'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <line x1="7.5" y1="12" x2="15.5" y2="12" />
    <line x1="7.5" y1="14.5" x2="13" y2="14.5" />
    <line x1="7.5" y1="17" x2="15.5" y2="17" />
    <line x1="7.5" y1="19" x2="11" y2="19" />
  {:else if name === 'fileCert'}
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <polyline points="14 3 14 9 20 9" />
    <circle cx="9" cy="16.5" r="1.6" />
    <path d="M10.3 15.3 15.5 10" />
    <path d="M13.5 12l1.2 1.2" />
  {:else if name === 'upload'}
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    <polyline points="8 8 12 4 16 8" />
    <line x1="12" y1="4" x2="12" y2="16" />
  {:else if name === 'download'}
    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    <polyline points="8 12 12 16 16 12" />
    <line x1="12" y1="4" x2="12" y2="16" />
  {:else if name === 'refresh'}
    <polyline points="23 4 23 10 17 10" />
    <polyline points="1 20 1 14 7 14" />
    <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
  {:else if name === 'key'}
    <circle cx="8" cy="15" r="4" />
    <path d="M10.85 12.15 19 4" />
    <path d="M18 5l2 2" />
    <path d="M15 8l2 2" />
  {:else if name === 'shield'}
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <polyline points="9 12 11 14 15 10" />
  {:else if name === 'telegram'}
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  {:else if name === 'star'}
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
  {:else if name === 'settings'}
    <circle cx="12" cy="12" r="3" />
    <path
      d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
    />
  {:else if name === 'tunnel'}
    <path d="M8 3 4 7l4 4" />
    <path d="M4 7h16" />
    <path d="m16 21 4-4-4-4" />
    <path d="M20 17H4" />
  {:else if name === 'layers'}
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  {:else if name === 'chevron'}
    <polyline points="6 9 12 15 18 9" />
  {:else if name === 'grip'}
    <circle cx="9" cy="6" r="1" />
    <circle cx="15" cy="6" r="1" />
    <circle cx="9" cy="12" r="1" />
    <circle cx="15" cy="12" r="1" />
    <circle cx="9" cy="18" r="1" />
    <circle cx="15" cy="18" r="1" />
  {:else if name === 'more'}
    <circle cx="5" cy="12" r="1.25" fill="currentColor" />
    <circle cx="12" cy="12" r="1.25" fill="currentColor" />
    <circle cx="19" cy="12" r="1.25" fill="currentColor" />
  {:else if name === 'copy'}
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  {:else if name === 'lock'}
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  {:else if name === 'warning'}
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  {:else if name === 'link'}
    <path d="M10 13a5 5 0 0 0 7.07 0l3-3A5 5 0 0 0 13 2.93l-1.72 1.72" />
    <path d="M14 11a5 5 0 0 0-7.07 0l-3 3A5 5 0 0 0 11 21.07l1.71-1.71" />
  {:else if name === 'clock'}
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  {:else if name === 'monitor'}
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M8 21h8M12 17v4" />
  {:else if name === 'zap'}
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  {:else if name === 'tag'}
    <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
    <line x1="7" y1="7" x2="7.01" y2="7" />
  {:else if name === 'filter'}
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  {:else if name === 'penguin'}
    <!-- Tux, filled rather than outlined so it reads at 14–16px: the body with the
         belly, eyes and beak cut out (evenodd), and two feet. Self-contained — no
         icon package. -->
    <path
      fill="currentColor"
      stroke="none"
      fill-rule="evenodd"
      d="M12 1.6c-2.3 0-3.7 2-3.7 4.5 0 1.4-.4 2.4-1.2 3.6C5.9 11.4 4.6 13.4 4.6 16.2c0 3 3.2 4.9 7.4 4.9s7.4-1.9 7.4-4.9c0-2.8-1.3-4.8-2.5-6.5-.8-1.2-1.2-2.2-1.2-3.6 0-2.5-1.4-4.5-3.7-4.5zM12 11.3c-1.8 0-3.1 1.9-3.1 4.3s1.3 4.1 3.1 4.1 3.1-1.7 3.1-4.1-1.3-4.3-3.1-4.3zM10.6 5.1a.9 1.1 0 1 0 0 2.2.9 1.1 0 1 0 0-2.2zM13.4 5.1a.9 1.1 0 1 0 0 2.2.9 1.1 0 1 0 0-2.2zM10.8 8.3h2.4L12 9.9z"
    />
    <path
      fill="currentColor"
      stroke="none"
      d="M5.6 20.2c-1.3.3-2 1-1.7 1.6.4.7 2.6.6 4.3-.1.7-.3.9-.9.5-1.3-.7-.5-2-.4-3.1-.2zM18.4 20.2c1.3.3 2 1 1.7 1.6-.4.7-2.6.6-4.3-.1-.7-.3-.9-.9-.5-1.3.7-.5 2-.4 3.1-.2z"
    />
  {:else if name === 'plug'}
    <path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />
  {:else if name === 'offline'}
    <line x1="2" y1="2" x2="22" y2="22" />
    <path d="M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.24-2.76M16.85 11.25a10 10 0 0 1 2.22 1.68" />
    <path d="M2 8.82a15 15 0 0 1 4.17-2.65M10.66 5c4.01-.36 8.14.9 11.34 3.76" />
    <line x1="12" y1="20" x2="12.01" y2="20" />
  {:else if name === 'code'}
    <polyline points="7 8 3 12 7 16" />
    <polyline points="17 8 21 12 17 16" />
    <line x1="14" y1="5" x2="10" y2="19" />
  {:else if name === 'timer'}
    <circle cx="12" cy="13.5" r="7.5" />
    <path d="M12 10v3.5l2.2 1.8M10 2.5h4M12 2.5V6M18.6 6.4l1.4-1.4" />
  {:else if name === 'cpu'}
    <rect x="5" y="5" width="14" height="14" rx="2" />
    <rect x="9" y="9" width="6" height="6" rx="1" />
    <path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
  {:else if name === 'memory'}
    <rect x="3" y="6" width="18" height="12" rx="2" />
    <path d="M6 10h2m2 0h2m2 0h2m2 0h.01M7 18v2m5-2v2m5-2v2" />
  {:else if name === 'disk'}
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M3 14h18M7 17h.01M10 17h.01" />
  {:else if name === 'split'}
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <line x1="12" y1="4" x2="12" y2="20" />
  {:else if name === 'closeTabsRight'}
    <rect x="3" y="4" width="7" height="16" rx="1.5" />
    <rect x="13" y="4" width="8" height="16" rx="1.5" opacity="0.4" />
    <line x1="16" y1="9" x2="21" y2="15" />
    <line x1="21" y1="9" x2="16" y2="15" />
  {:else if name === 'closeTabsLeft'}
    <rect x="3" y="4" width="8" height="16" rx="1.5" opacity="0.4" />
    <rect x="14" y="4" width="7" height="16" rx="1.5" />
    <line x1="7" y1="9" x2="12" y2="15" />
    <line x1="12" y1="9" x2="7" y2="15" />
  {:else if name === 'closeTabsOthers'}
    <rect x="2" y="7" width="5" height="10" rx="1" opacity="0.4" />
    <line x1="3" y1="9" x2="6" y2="15" />
    <line x1="6" y1="9" x2="3" y2="15" />
    <rect x="9.5" y="5" width="5" height="14" rx="1" />
    <rect x="17" y="7" width="5" height="10" rx="1" opacity="0.4" />
    <line x1="18" y1="9" x2="21" y2="15" />
    <line x1="21" y1="9" x2="18" y2="15" />
  {:else if name === 'closeTabsAll'}
    <rect x="5" y="4" width="14" height="4.5" rx="1.3" opacity="0.4" />
    <rect x="5" y="9.7" width="14" height="4.5" rx="1.3" opacity="0.65" />
    <rect x="5" y="15.4" width="14" height="4.5" rx="1.3" />
  {:else if name === 'fullscreen'}
    <path d="M8 3H5a2 2 0 0 0-2 2v3" />
    <path d="M16 3h3a2 2 0 0 1 2 2v3" />
    <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
    <path d="M3 16v3a2 2 0 0 0 2 2h3" />
  {:else if name === 'layoutCards'}
    <rect x="3" y="4" width="7.5" height="7" rx="1.5" />
    <rect x="13.5" y="4" width="7.5" height="7" rx="1.5" />
    <rect x="3" y="13.5" width="7.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="7.5" height="6.5" rx="1.5" />
  {:else if name === 'layoutGrid'}
    <rect x="3" y="3" width="4.5" height="4.5" rx="1" />
    <rect x="9.75" y="3" width="4.5" height="4.5" rx="1" />
    <rect x="16.5" y="3" width="4.5" height="4.5" rx="1" />
    <rect x="3" y="10" width="4.5" height="4.5" rx="1" />
    <rect x="9.75" y="10" width="4.5" height="4.5" rx="1" />
    <rect x="16.5" y="10" width="4.5" height="4.5" rx="1" />
    <line x1="3" y1="19" x2="7.5" y2="19" />
    <line x1="9.75" y1="19" x2="14.25" y2="19" />
    <line x1="16.5" y1="19" x2="21" y2="19" />
  {:else if name === 'layoutList'}
    <line x1="8" y1="6" x2="21" y2="6" />
    <line x1="8" y1="12" x2="21" y2="12" />
    <line x1="8" y1="18" x2="21" y2="18" />
    <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
    <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
  {/if}
</svg>
