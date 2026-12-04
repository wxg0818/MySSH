<script lang="ts">
  // ⚠️ SUPERSEDED, no longer imported anywhere (doc/split-pane-implementation.md
  // §7/§9's remount fix) — kept only because file deletion was declined; do not
  // reintroduce this component. Nesting leaf CONTENT (TerminalView/SftpView)
  // inside this recursive snippet-rendering physically relocates it into a
  // different part of the component tree the moment a session transitions from
  // "unsplit" to "a split leaf" (and back) — Svelte identifies a component
  // instance by its position in the control flow, not by a session id passed as
  // a prop, so that relocation silently destroys the live TerminalView and
  // mounts a brand new one, tearing down and reconnecting the user's SSH session
  // the instant they split a pane. routes/+page.svelte now renders every
  // session's content from one single, position-stable `{#each $sessions as s
  // (s.id)}` loop (always, whether split or not) and positions each with
  // percentage math from `rectFor` — dividers are rendered completely
  // separately, directly from `collectDividers`, since they hold no live state
  // and remounting them is harmless. The comment this component used to carry —
  // claiming Svelte's diffing kept TerminalView/SftpView alive across layout
  // changes — was true only for a ratio drag (tree shape unchanged), not for the
  // leaf-promotion transition, which is exactly the case that matters.
  //
  // Recursive renderer for one tab group's split tree (doc/split-pane-implementation.md
  // §7, M3). The tree shape only changes when a pane is split or closed — resizing a
  // divider only changes a `ratio` leaf value, so Svelte's diffing keeps every
  // TerminalView/SftpView component instance alive across a drag (same control-flow
  // position each render), which is what lets xterm's live PTY session survive it.
  //
  // A leaf wraps its content in `relative h-full w-full`: that's the nearest
  // positioned ancestor TerminalView/SftpView's own `absolute inset-y-0 left-0
  // right-0` fills, so neither of those components needed any layout changes to
  // work inside a split — they already fill whatever positioned box contains them.
  import type { Snippet } from 'svelte';
  import type { PaneNode } from '$lib/stores/paneLayout';
  import PaneSplitter from './PaneSplitter.svelte';

  let {
    node,
    renderLeaf,
    onRatio
  }: {
    node: PaneNode;
    /** `(sessionId, leafId)` — leafId lets the leaf's own close button and
     *  click-to-focus handler identify itself without threading extra lookups. */
    renderLeaf: Snippet<[number, string]>;
    onRatio: (splitId: string, ratio: number) => void;
  } = $props();
</script>

{#if node.kind === 'leaf'}
  <div class="relative h-full w-full">
    {@render renderLeaf(node.sessionId, node.id)}
  </div>
{:else}
  <div class="absolute inset-0 flex {node.direction === 'row' ? 'flex-row' : 'flex-col'}">
    <div class="relative min-h-0 min-w-0" style:flex="0 0 {node.ratio}%">
      <PaneSplitter node={node.children[0]} {renderLeaf} {onRatio} />
    </div>
    <!-- SplitDivider's props changed when the real divider rendering moved to
         +page.svelte (it now needs `rect`/`getContainerRect` for the
         position-stable approach) — this dead branch no longer instantiates it,
         since this whole component is superseded; see the note above. -->
    <div class="w-0 border-l border-default"></div>
    <div class="relative min-h-0 min-w-0" style:flex="0 0 {100 - node.ratio}%">
      <PaneSplitter node={node.children[1]} {renderLeaf} {onRatio} />
    </div>
  </div>
{/if}
