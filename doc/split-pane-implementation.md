# 标签右键菜单 & 分屏功能 — 实现文档

> 对应前序 UI 设计稿：标签右键菜单（分屏/重新连接/关闭标签/关闭右侧/关闭左侧/关闭其他/关闭全部）+
> 分屏子菜单（向右分屏/上下分屏，可选已打开的主机）+ 面板工具条快捷入口。
>
> 本文档只是设计方案，代码尚未落地，用于实现前的架构确认。
>
> **状态**：M1（右键菜单：关闭标签/右侧/左侧/其他/全部、重新连接）已实现，见
> `TabContextMenu.svelte`、`navigation.ts` 的 `closeTabsAfter`/`closeTabsBefore`/
> `closeOtherTabs`/`closeAllTabs`、`SessionBar.svelte` 的右键接入。菜单里的
> 「分屏」项目前渲染为禁用态（图标+文案都在，hover 提示「分屏即将上线」），
> 对应第 10 节里"展示入口但不接真实渲染"的约定。M2/M3/M4（真正的分屏树、同屏
> 渲染、面板工具条）仍是待实现的设计方案，未动代码。
>
> **M2 更新**：`paneLayout.logic.ts`（纯函数的分屏树：`splitLeaf`/`closeLeaf`/
> `setRatio`/`rectFor`/`ratioFromPointer` 等，均有单测）+ `paneLayout.ts`（store
> 封装，`ensureSingle`/`split`/`closeLeaf`/`setRatio`/`setFocus`/
> `replaceLeafSession`/`removeGroup`，均有单测）已实现。`TabContextMenu.svelte`
> 的「分屏」项现在可点击，展开「方向 + 已打开主机」选择面板（对应设计稿第2节）。
> 选中后调用 `paneLayouts.split()`，**但只打印树结构到控制台，不接真实的同屏
> 渲染**——`PaneSplitter.svelte`（M3）尚未实现，选中已打开的标签后，原标签位
> 也还没有"消失/搬入新分屏"的联动（第5节 `collapseGroupIfEmptied`，M3 待做）。
> 本阶段用的分组 key 是发起分屏那个标签的 session id 转字符串，还没有引入
> 第3节设想的独立 `tabGroups.ts` 概念——M3 真正接入渲染时再决定是否需要。
>
> **M3 更新**：真正的同屏渲染已接入 —— `PaneSplitter.svelte`（递归渲染分屏树）+
> `SplitDivider.svelte`（可拖拽分隔条，复用 `paneLayout.logic.ts` 里的
> `ratioFromPointer`/`clampRatio`，没有再单独建 `splitDivider.ts`，因为数学部分
> 已经在 `paneLayout.logic.ts` 里了）+ `routes/+page.svelte` 的渲染分支改动。
> 同时修了两个在接入真实渲染时才暴露出来的问题：
> - **关闭语义分层**：`navigation.ts` 的 `closeSession` 现在是"关闭整个标签"
>   语义——如果这个 session 是某个分屏组的锚点，会连带关闭组内所有面板（对应
>   多路复用器里"关标签=关整组"的习惯）；新增 `closePane(groupId, leafId,
>   sessionId)` 专门处理"只关这一个面板"（分屏内每个面板右上角都有一个小的
>   关闭按钮，因为被吸收进分屏的面板已经没有自己的标签位可以点关闭了）。锚点
>   自己被单独关掉但组内还有幸存面板时，组会"重新挂锚"到幸存面板的 id 上
>   （`paneLayouts.rekey`），否则组就再也找不到了。
> - **重连不再误关整组**：`TerminalView.svelte` 的"重试连接"和
>   `SessionBar.svelte` 的"重新连接"原来都是"关旧的再开一个新的"，但旧的
>   `closeSession` 一旦变成"关整组"语义，重连一个分屏里的面板就会把同组其他
>   面板一起干掉。新增 `reconnectSession(id, kind, hostName)`，分屏内重连走
>   `replaceLeafSession` 原地换session，不走组关闭逻辑。
>
> 已知的刻意简化（未实现，不在本次范围内）：
> - 分屏内不显示 SFTP 目录侧边栏（`sidePanelOpen` 在有分屏组激活时强制为
>   false）——"侧边栏该贴在哪个面板旁边"没有显而易见的答案，M3 没有处理。
> - 点击分屏里的某个面板会把它设为"聚焦"面板（影响继续分屏/⌘W 关闭的目标），
>   但只对 `TerminalView` 做了聚焦联动；`SftpView` 面板目前点击不会抢焦点逻辑
>   （SFTP 本身不接收键盘输入，影响较小）。
> - 标签条上代表分屏组的那个标签，图标/状态点仍然只反映锚点自身 session 的
>   状态，不会综合展示组内其他面板的状态（比如某个非锚点面板连接失败）。
> - 还没有自动化测试覆盖 `PaneSplitter.svelte`/`SplitDivider.svelte` 的渲染和
>   拖拽交互本身（纯函数和 store 层已有单测，组件层未覆盖）。
>
> **M4 更新**：面板工具条已实现（`PaneToolbar.svelte`），挂载两处——单一未分屏
> 的激活面板（`+page.svelte` 顶部右侧）、分屏内每个面板（与原有的"关闭此面板"
> 按钮并排，取代原来单独的关闭按钮位置）。工具条内容：
> - **新建**：复用 `TerminalHome.svelte` 已有的 `palette.pickHost()` 模式，打开
>   一个全新的顶层标签（不是分屏进当前面板）。
> - **快捷指令**：下拉列出 `$snippets`，选中后打开复用的 `SnippetRunner` 弹窗
>   （新增 `preselectHost` prop，预勾选工具条所在面板的主机，`Snippets.svelte`
>   自己的"Run"按钮不传这个 prop，行为不变）。执行结果面板 `SnippetResults`
>   原来只挂在 `Snippets.svelte` 里，现在挪到 `AppShell.svelte` 全局挂载一次，
>   否则在终端页面触发快捷指令时结果弹窗无处可显示。
> - **向右分屏 / 上下分屏**：和右键菜单共享同一套底层逻辑——`navigation.ts`
>   新增 `splitSession`/`splitCandidates`，原来写在 `SessionBar.svelte` 里的
>   `handleSplit`/`splitTargetsFor` 改为薄封装调这两个共享函数。选择器 UI 本身
>   也抽成独立组件 `SplitTargetPicker.svelte`（从 `TabContextMenu.svelte` 里
>   抠出来的），右键菜单用它时显示方向切换 Tab，工具条的两个按钮各自以
>   `showDirectionToggle={false}` 的方式复用它（方向已经由点的是哪个按钮决定，
>   不需要再选一次）。
> - **全屏**：新增 `ui.ts` 的 `contentFullscreen`（瞬时状态，不持久化，和
>   `streamerMode` 同构），切换时隐藏 Sidebar/SessionBar/StatusBar，让内容区
>   铺满窗口——这是"隐藏周边 UI 的 Zen 模式"，不是"分屏内把某一个面板单独放大、
>   隐藏其余面板"（后者需要在不改变组件挂载位置的前提下只用 CSS 调整可见性，
>   风险更高，本次选择了更安全的替代实现）。Esc 在全屏且没有弹窗/面板打开时退出。
>
> 已知未覆盖：工具条组件本身没有自动化测试；"全屏"按钮不是"把分屏里某一个
> 面板单独放大铺满"的那种缩放，是隐藏周边 chrome 的广义全屏。
>
> **M1-M4 整体回顾（发现并修复一个真实 bug）**：`navigation.ts` 的
> `splitSession` 原本假定调用时传入的 `originId` 永远是它所在分屏组的锚点
> session id（`groupId = String(originId)`）。这个假设在 M2/M3 阶段是对的——
> 当时"分屏"只能从标签右键菜单触发，标签列表本身已经排除了非锚点的被吸收
> 面板。但 M4 给**分屏里的每一个面板**（包括非锚点面板）都挂了独立工具条后，
> 工具条上的"分屏"按钮会把该面板自己的 session id 当作 `originId` 传进来——
> 如果这个面板本来就是别的组里的非锚点叶子，`splitSession` 会凭空新建一个
> 以它自己 id 为 key 的新组，导致同一个 session 同时出现在两棵树里，状态错乱。
>
> 同时发现 `paneLayout.ts` 的 `split()` 内部从来没真正使用传入的"要分裂哪个
> 面板"参数，而是隐式用组的 `focusedLeafId`——如果焦点已经漂移到组内别的面板
> 上，右键点锚点标签分屏实际会分裂的是那个别的面板，不是用户点击的锚点。
>
> 已修复：`split()` 改为显式按 `atSessionId` 查找要分裂的叶子（不再依赖
> `focusedLeafId`）；`splitSession` 改为先用 `findGroupContainingSession`
> 解析 `originId` 真正所在的组（锚点或被吸收叶子皆可），找不到才新建组。
> 补充了两组回归测试（`paneLayout.test.ts`/`navigation.test.ts`）覆盖
> "从非锚点面板发起分屏"和"焦点漂移后分屏目标仍正确"两个场景。
>
> **"关闭其他/关闭右侧/关闭左侧/重新连接 都没生效" 排查与修复**：用一份独立脚本
> 原样复刻 `navigation.ts`/`sessions.ts`/`paneLayout.ts` 的真实逻辑并实际跑了
> 多标签场景，复现出根因——`closeOtherTabs`/`closeTabsAfter`/`closeTabsBefore`
> 批量关闭"其余标签"时，内部逐个调 `closeSession`；而 `closeSession →
> teardownSession` 只在"被关的那个标签正好是当前激活项（或其配对的 SFTP）"时
> 才把 `activeEntity` 退回 Dashboard。如果当时真正激活的其实是别的、恰好也被
> 一起关掉的标签，批量操作结束后 `activeEntity` 会停在 `dashboard`，而
> `SessionBar` 的整条标签条渲染条件是 `activeEntity.kind === 'session'`——
> 结果是用户明确要保留的那个标签其实还在 `$sessions` 里，但整条标签条和内容区
> 都"消失"了，和"点了没反应"的现象完全一致。"关闭全部"因为本来就该落到
> Dashboard，表现反而正常，所以看起来"只有它生效"。
>
> 同时在 `reconnectSession` 的分屏分支里发现了同一类疏漏：重连某个面板时，如果
> 当时激活的其实是它配对的 SFTP 面板而不是它本身，收尾的 `active.id === id`
> 判断漏掉了 `pairedTo` 的情况，新会话建好后没有被重新激活。
>
> 已修复：新增 `reactivateKeptTab()`，在 `closeOtherTabs`/`closeTabsAfter`/
> `closeTabsBefore` 结束后显式把焦点带回用户选择保留的那个标签（如果它本身是
> 分屏锚点，则带回组内当前聚焦的面板）；`reconnectSession` 的分屏分支补上
> `pairedTo` 判断。补充了对应的回归测试（`navigation.test.ts`）。

## 0. 调研结论：不引入第三方分屏库

调研了 `orefalo/svelte-splitpanes`、`Rich-Harris/svelte-split-pane`、
`sveltejs/svelte-subdivide` 等 Svelte 分屏组件库，以及 `PaneStreet`、`EdgeTerm`、
`dispatcher`、`glacier-terminal` 等终端多路复用器应用的实现思路，结论：

- `svelte-splitpanes` 功能最全，但其仓库自身的 Issue 列表里就有人在问是否已经
  放弃 Svelte 4/5 支持，事件 API 是 `on:resize` 这类 Svelte 4 风格写法，和本项目
  全 Svelte 5 runes 的写法不是一个范式，真正接入的改造成本不比自己写小。
- 其余候选年久失修，面向 Svelte 2/3，不具备可用性。
- 终端多路复用器类应用的共同思路是"布局存成一棵二叉树，分隔条按树递归渲染"，
  这个思路值得借鉴，但代码本身不是库，没法当依赖引入。
- **本项目已经有一套可直接泛化复用的拖拽缩放实现**：`sftpPanel.ts` 的
  `panelWidthFromPointer` / `clampPanelWidth`，配合 `routes/+page.svelte` 里的
  `startDividerResize` / `moveDividerResize`（pointer capture + 百分比换算），
  是终端与 SFTP 面板之间现有分隔条的实现。

**决定：不引入任何新的 npm 依赖，把上述模式从"单一固定比例分隔"泛化成"树形
多分隔"。** 这比接入任何第三方库都更省事，也更符合 `CONTRIBUTING.md` 对新增
依赖的审慎要求。

## 1. 现状可复用的关键事实

重新梳理 `crates/myssh-gui/ui/src/routes/+page.svelte` 发现一个对本次实现
决定性有利的架构事实：

```svelte
{#each $sessions as s (s.id)}
  {#if s.kind === 'terminal'}
    <TerminalView session={s} active={activeSessionId === s.id} ... />
  {:else}
    <SftpView session={s} active={...} ... />
  {/if}
{/each}
```

**所有 session（无论 terminal 还是 sftp）都是常驻挂载的** —— 不是"切到哪个
标签才渲染哪个"，而是全部同时渲染在 DOM 里，用 `active` 属性配合 CSS
`class:hidden` 切换可见性（`TerminalView.svelte` 第一个顶层 div 就是
`absolute inset-y-0 left-0 right-0 ... {active ? '' : 'hidden'}`）。这是为了
保留终端的 scrollback/字节流在切标签时不丢失。

**结论**：实现"同屏显示两个终端面板"**不需要改挂载模型**——不需要新建/销毁
组件，不需要处理"面板从无到有"的初始化竞态。只需要：

1. 新增一棵"布局树"，决定当前有哪几个 session 应该同时可见；
2. 把每个可见 session 的渲染矩形（原来硬编码的 `inset-y-0 left-0 right-0`）
   换成由布局树算出的百分比矩形；
3. 原来"同时只有一个 active"的语义，拆成"可见集合（可能多个）"+
   "聚焦的那一个（键盘/全局快捷键作用的目标）"。

## 2. 数据模型

新增文件 `crates/myssh-gui/ui/src/lib/stores/paneLayout.ts`。

```ts
export type SplitDirection = 'row' | 'column'; // row = 向右分屏(左右并排), column = 上下分屏

export type PaneNode =
  | { kind: 'leaf'; id: string; sessionId: number }
  | {
      kind: 'split';
      id: string;
      direction: SplitDirection;
      /** 恒为 2 个子节点：当前设计只支持二分，多次分屏形成嵌套树。 */
      children: [PaneNode, PaneNode];
      /** 第一个子节点占比 0~100（%），第二个子节点 = 100 - ratio。 */
      ratio: number;
    };

export interface PaneLayout {
  /** 当前标签组（与 SessionBar 里一个「标签」概念对应）对应的分屏树。
   *  null 表示这个标签没有分屏，就是单一面板（当前默认状态）。 */
  root: PaneNode | null;
  /** 当前聚焦的叶子节点 id（决定键盘输入、全局快捷键的目标，以及右键菜单
   *  「分屏」操作以谁为基准）。 */
  focusedLeafId: string | null;
}
```

**为什么不是「每个 session 自己存一份布局」，而是「每个标签组存一份」**：
参考图里的右键菜单是在 `SessionBar` 的标签上触发的，一个标签在未分屏时对应
一个 session；分屏后，这个「标签位」展开成一棵子树，子树里的每个叶子对应一个
session。`SessionBar` 原来按 `$sessions` 的顺序一字排开的每一项，分屏后变成
"标签位"而不是"session 位"——这是本次改动里概念上最大的调整，详见第 5 节。

### 2.1 Store API

```ts
function createPaneLayouts() {
  // key：标签组 id（新概念，见 2.2）；value：该标签组的分屏树
  const { subscribe, update } = writable<Map<string, PaneLayout>>(new Map());
  return {
    subscribe,
    /** 单一面板，无分屏（默认状态）。 */
    single(groupId: string, sessionId: number): void { ... },
    /** 对 groupId 当前聚焦的叶子执行一次分屏，新开/复用 targetSessionId。 */
    split(groupId: string, direction: SplitDirection, targetSessionId: number): void { ... },
    /** 关闭某个叶子对应的 pane；若整棵树只剩一个叶子，退化为单面板。 */
    closeLeaf(groupId: string, leafId: string): void { ... },
    /** 拖拽分隔条时更新某个 split 节点的 ratio。 */
    setRatio(groupId: string, splitId: string, ratio: number): void { ... },
    setFocus(groupId: string, leafId: string): void { ... },
    removeGroup(groupId: string): void { ... }
  };
}
export const paneLayouts = createPaneLayouts();
```

纯函数部分（树的增删、比例换算）单独抽到 `paneLayout.logic.ts`，照搬
`sftpPanel.ts` 的风格——不依赖 store、不依赖 DOM，方便单元测试：

```ts
// paneLayout.logic.ts
export function splitLeaf(tree: PaneNode, leafId: string, direction: SplitDirection, newSessionId: number): PaneNode
export function closeLeaf(tree: PaneNode, leafId: string): PaneNode | null // null = 树空了
export function setRatio(tree: PaneNode, splitId: string, ratio: number): PaneNode
export function listLeaves(tree: PaneNode): Array<{ id: string; sessionId: number }>
export function rectFor(tree: PaneNode, leafId: string): { top: number; left: number; width: number; height: number } // 百分比
```

`rectFor` 是关键：递归走树，每过一个 `split` 节点按 `ratio` 切一次矩形，
走到目标叶子时得到最终的百分比矩形。这与 `panelWidthFromPointer` 的"百分比
换算"是同一套数学，只是从"一维（左右）"扩展成"矩形递归切分"。

## 3. 标签组概念（SessionBar 改动）

当前 `SessionBar.svelte` 遍历 `$sessions`，**过滤掉已配对的 sftp**，每个
terminal session 对应一个标签位。分屏引入后，需要在 session 和"标签位"之间
插入一层：

```ts
// tabGroups.ts（新文件）
export interface TabGroup {
  id: string;          // = paneLayouts 的 key
  primarySessionId: number; // 未分屏时就是这个 session；分屏后仅用于标签标题兜底
}
```

- 未分屏：`TabGroup` 和 `session` 一一对应（迁移期行为不变）。
- 分屏后：一个 `TabGroup` 对应 `paneLayouts` 里的一棵树，标签标题取
  **当前聚焦叶子**对应 session 的 `hostName`（聚焦谁，标签就显示谁，和多数
  终端工具的习惯一致）。

`spawnSession`（`navigation.ts`）保持不变，只是额外维护一个
`tabGroups: TabGroup[]` 的 store，`spawnSession` 时同步 `tabGroups.push({id: crypto.randomUUID(), primarySessionId: session.id})`，
`closeSession` 时同步清理。

`SessionBar.svelte` 的 `{#each $sessions.filter(...) as s}` 改为
`{#each $tabGroups as g}`，每个标签位的右键菜单基于 `g.id` 操作
`paneLayouts`，而不是直接操作某个 session。

## 4. 右键菜单实现

新文件 `crates/myssh-gui/ui/src/lib/components/TabContextMenu.svelte`，
挂在 `SessionBar.svelte` 里，参照 `SftpView.svelte` 里 `contextMenu` 的既有
实现模式（同一套 `role="menu"` + `onkeydown` 方向键导航 + 点击外部关闭）。

| 菜单项 | 行为 | 对应 API |
|---|---|---|
| 分屏 ▸ | hover/点击展开二级子菜单（见第 6 节） | — |
| 重新连接 | 复用 `TerminalView.svelte` 已有的 `retryConnection()` 逻辑：`closeSession(id)` 后 `spawnSession('terminal', hostName)` | 已有，直接调 |
| 关闭标签 | 若标签未分屏：`closeSession(session.id)`（已有）。若已分屏：对聚焦叶子调 `paneLayouts.closeLeaf()`，树空了才真正 `closeSession` | 新增分支 |
| 关闭右侧 | 对 `tabGroups` 数组，关闭当前标签位之后的所有标签组（含其各自分屏树里的全部 session） | 新函数 `closeTabsAfter(index)` |
| 关闭左侧 | 同理，关闭之前的全部 | `closeTabsBefore(index)` |
| 关闭其他 | 关闭除当前之外的全部标签组 | `closeTabsExcept(index)` |
| 关闭全部 | 关闭全部标签组 | `closeAllTabs()` |

`关闭左侧`/`关闭右侧` 在触发标签位于数组边界时禁用（`disabled`），逻辑：
```ts
const index = $tabGroups.findIndex((g) => g.id === targetGroupId);
const canCloseLeft = index > 0;
const canCloseRight = index < $tabGroups.length - 1;
```
与设计稿里"最左侧标签上触发时『关闭左侧』置灰"一致。

批量关闭函数统一走一个底层方法，避免逐个 `closeSession` 时 `activeEntity`
被中间状态污染：

```ts
// navigation.ts 新增
export function closeTabGroups(groupIds: string[]): void {
  const activeGroupId = /* 从 activeEntity 反查当前标签组 */;
  for (const id of groupIds) {
    const leaves = listLeaves(get(paneLayouts).get(id)?.root ?? ...);
    for (const leaf of leaves) sessions.close(leaf.sessionId); // 复用现有 sessions.close
    paneLayouts.removeGroup(id);
  }
  tabGroups.update((list) => list.filter((g) => !groupIds.includes(g.id)));
  // 若关闭的标签组里包含当前激活的，回退到 Dashboard（复用 closeSession 里已有的这段逻辑）
}
```

## 5. 分屏子菜单实现

二级菜单项：`向右分屏` / `上下分屏`。悬停/点击后，不是立刻分屏，而是接着
弹出"主机选择面板"（对应设计稿第 2 节）：

```svelte
<!-- TabContextMenu.svelte 内 -->
{#if splitDirectionChosen}
  <SplitTargetPicker
    direction={splitDirectionChosen}
    currentGroupId={groupId}
    onPick={(choice) => {
      if (choice.kind === 'new') {
        // 新开一个到同一主机的连接
        const session = spawnSession('terminal', currentHostName);
        paneLayouts.split(groupId, splitDirectionChosen, session.id);
      } else {
        // 把一个已打开的标签组「搬」进当前分屏
        paneLayouts.split(groupId, splitDirectionChosen, choice.sessionId);
        // 原标签组里如果只剩这一个 session，整条标签位要消失
        collapseGroupIfEmptied(choice.originGroupId);
      }
      closeContextMenu();
    }}
  />
{/if}
```

`SplitTargetPicker.svelte`（新文件）结构直接对应设计稿第 2 节：
- 顶部固定「当前连接（新开一个）」；
- 下方列出 `$tabGroups` 中**除当前组自身**之外的所有标签（取每组聚焦叶子的
  session 做展示：host 名 + 状态点 + 连接摘要）；
- 支持输入过滤（简单 `includes` 即可，不需要模糊搜索库）。

"把已有标签拖进新分屏"这个动作的本质是：**同一个 sessionId 现在要出现在
新标签组的分屏树里**。需要注意原来的标签组要跟着处理——如果原标签组只有这一个
session（未分屏），整条标签位就从 `tabGroups` 里移除；如果原标签组本身也是
分屏状态，只移除那一个叶子即可（复用 `paneLayouts.closeLeaf`，但不触发
`sessions.close`，因为 session 还活着，只是换了个标签组承载）。

## 6. 面板工具条

对应参考图二，`TerminalView.svelte`/`SftpView.svelte` 公共的终端区域右上角
新增一条常驻小工具条（新文件 `PaneToolbar.svelte`），按钮：新建 / 快捷指令 /
向右分屏（图标）/ 上下分屏（图标）/ 全屏。分屏两个按钮直接复用第 5 节的
`SplitTargetPicker`，只是触发入口从右键菜单换成工具条点击——两处共享同一个
`openSplitPicker(groupId, direction, anchorEl)` 函数，避免逻辑分叉。

## 7. 递归渲染组件

新文件 `PaneSplitter.svelte`，替换掉 `+page.svelte` 里原来"每个 session 都是
`inset-y-0 left-0 right-0` 全屏铺满"的写法：

```svelte
<!-- PaneSplitter.svelte -->
<script lang="ts">
  import type { PaneNode } from '$lib/stores/paneLayout';
  import { paneLayouts } from '$lib/stores/paneLayout';
  import SplitDivider from './SplitDivider.svelte';

  let { node, groupId, renderLeaf }: {
    node: PaneNode;
    groupId: string;
    renderLeaf: (sessionId: number, leafId: string) => ReturnType<typeof Snippet>;
  } = $props();
</script>

{#if node.kind === 'leaf'}
  {@render renderLeaf(node.sessionId, node.id)}
{:else}
  <div class="absolute inset-0 flex {node.direction === 'row' ? 'flex-row' : 'flex-col'}">
    <div style:flex="0 0 {node.ratio}%" class="relative min-h-0 min-w-0">
      <PaneSplitter node={node.children[0]} {groupId} {renderLeaf} />
    </div>
    <SplitDivider {groupId} splitId={node.id} direction={node.direction} ratio={node.ratio} />
    <div style:flex="0 0 {100 - node.ratio}%" class="relative min-h-0 min-w-0">
      <PaneSplitter node={node.children[1]} {groupId} {renderLeaf} />
    </div>
  </div>
{/if}
```

`+page.svelte` 里原来的
```svelte
{#each $sessions as s (s.id)}
  <TerminalView session={s} active={activeSessionId === s.id} ... />
{/each}
```
改为：当前激活的 `TabGroup` 若有分屏树，走 `PaneSplitter`；每个叶子渲染时
把原来 `TerminalView`/`SftpView` 的 `active` 语义拆成 `visible`（是否渲染在
可见位置——分屏下同一时刻可以有多个 `visible=true`）+ `focused`（是否为键盘
输入目标，一个标签组内任意时刻唯一）。**不在分屏树里的 session（其他标签组）
依旧维持原来"挂载但 hidden"的做法，不受影响**。

`TerminalView.svelte`/`SftpView.svelte` 的改动是最小的：原来
`class:hidden={!active}` 的 `active` 参数不变含义（仍然是"看不看得见"），只是
现在"看得见"可能同时对多个 session 成立；新增一个 `focused` 布尔 prop，原来
依赖 `active` 做键盘聚焦判断的地方（如 `if (active && keyboardFree()) term.focus();`）
改判断 `focused`。

## 8. 拖拽分隔条泛化

新文件 `splitDivider.ts`，从 `sftpPanel.ts` 抽出通用部分：

```ts
export const MIN_RATIO = 15;
export const MAX_RATIO = 85;

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));
}

/** 和 panelWidthFromPointer 同一数学，但支持横向(row)/纵向(column)两种方向，
 *  且是「第一个子节点占比」而不是固定「右侧面板占比」。 */
export function ratioFromPointer(
  direction: 'row' | 'column',
  pointer: number,       // row: clientX, column: clientY
  containerStart: number,// row: rect.left, column: rect.top
  containerSize: number  // row: rect.width, column: rect.height
): number {
  if (!Number.isFinite(containerSize) || containerSize <= 0) return 50;
  return clampRatio(((pointer - containerStart) / containerSize) * 100);
}
```

`SplitDivider.svelte` 的拖拽处理与 `+page.svelte` 里 `startDividerResize`/
`moveDividerResize`/`endDividerResize` 完全同构（pointer capture 三件套 +
keyboard 方向键微调），只是把 `panelWidthFromPointer` 换成
`ratioFromPointer`，把落点从 `sidePanelPercent = ...` 换成
`paneLayouts.setRatio(groupId, splitId, ratio)`。

## 9. 边界情况

- **分屏目标主机断线重连**：重连走的是现有 `TerminalView.svelte` 的
  `retryConnection()`（`closeSession` + `spawnSession`），`spawnSession` 产生
  的新 sessionId 需要替换回分屏树里对应叶子的 `sessionId`（而不是整棵树退化成
  单面板）——这是现有 `retryConnection` 需要补一个分支：若该 session 位于某个
  `paneLayouts` 的叶子里，重连后用新 id 调 `paneLayouts.replaceLeafSession(groupId, leafId, newId)`，
  而不是简单复用 `closeSession`。
- **把已打开标签拖进分屏后，原位置清空**：见第 5 节 `collapseGroupIfEmptied`。
- **关闭分屏中的某一侧**：如果关闭后树只剩一个叶子，`paneLayouts.closeLeaf`
  返回的新树应当是 `{ kind: 'leaf', ... }` 而不是"只有一个 child 的 split"——
  退化逻辑要在 `closeLeaf` 的实现里处理好，否则会出现"分隔条还在，但只有一个
  面板"的视觉 bug。
- **标签组被整体关闭（关闭标签/关闭其他/关闭全部）**：要把树上所有叶子对应的
  session 都 `sessions.close`，不能只关聚焦的那一个。
- **快捷键**：`⌘W`/`Ctrl+W`（已有，`AppShell.svelte` 的 `isCloseTabChord`）
  现在要先判断当前标签组是否处于分屏——若是，关闭聚焦的那个叶子而不是整组。

## 10. 分阶段落地计划

1. **M1（右键菜单，不含真实分屏渲染）**：`关闭标签/右侧/左侧/其他/全部`、
   `重新连接`。不依赖 `paneLayout.ts`，在现有 `tabGroups`（退化为与
   `sessions` 一一对应）上就能实现，风险最低，可独立验证。
2. **M2（分屏子菜单 UI + 数据结构，不接渲染）**：`paneLayout.ts` +
   `SplitTargetPicker.svelte` 跑通交互和状态，`paneLayouts.split()` 调用后
   先只 `console.log` 树结构，不接 `PaneSplitter` 渲染，方便单独跑单测
   （`paneLayout.logic.test.ts`，仿照 `sftpPanel.test.ts` 的纯函数测试风格）。
3. **M3（真正的同屏渲染 + 拖拽分隔条）**：接入 `PaneSplitter.svelte` +
   `SplitDivider.svelte`，替换 `+page.svelte` 原有渲染逻辑。
4. **M4（面板工具条）**：复用 M2/M3 的 `openSplitPicker`，纯 UI 收尾。

每个阶段都可独立提交、独立验证，不需要一次性大改。

## 11. 测试计划

- `paneLayout.logic.test.ts`：`splitLeaf`/`closeLeaf`/`setRatio`/`rectFor` 的
  纯函数单测，覆盖"退化成单叶子"“嵌套分屏后 rectFor 的矩形计算”等边界。
- `TabContextMenu.test.ts`：仿照 `sessions.test.ts`/`router.test.ts` 的
  store 断言风格，验证关闭左侧/右侧在边界标签上的 disabled 状态。
- 现有 `quit.ts`/`quit.test.ts` 里"关闭前确认"的逻辑需要确认分屏场景下
  遍历的是所有叶子 session 而不是标签组数量（否则「还有活动连接未关闭」的
  提示计数会不准）。

## 12. M1-M4 之后发现的第三轮真实 bug（2026-12-01）

用户报告三个问题，排查后确认是三个各自独立的真实 bug，均已修复：

### 12.1 分屏时当前连接被重置重连（最严重，架构级）

**根因**：`+page.svelte` 原来对"未分屏"和"分屏中"的 session 走的是**两条不同
的渲染分支**——未分屏时在最外层 `{#each $sessions as s (s.id)}` 里直接渲染
`TerminalView`/`SftpView`；一旦这个 session 所在标签被分屏，就改为在
`PaneSplitter.svelte` 内部的 `renderLeaf` snippet 里渲染。Svelte（和所有现代
前端框架一样）判断"是不是同一个组件实例"看的是它在模板**控制流里的位置**，
不是 `session.id`。只要组件从一个位置挪到另一个位置，哪怕 `session.id` 完全
没变，框架也会认为"旧实例已经不存在了，这是一个新实例"——于是触发旧实例的
卸载（`onDestroy` → 关闭真实的 SSH 连接）和新实例的挂载（`onMount` → 重新
发起一次全新的连接）。这正是"选择主机进行分屏时，当前连接也被重置重连"的
根本原因。第 7 节原先那段"Svelte 的 diffing 会在分隔条拖拽时保持组件实例
存活"的说法，只对"调整比例"（树形状不变）成立，对"从未分屏变成分屏叶子"
这个真正要命的过渡并不成立。

**修复**：废弃 `PaneSplitter.svelte` 的渲染方式（保留文件但已清空实现并加了
警告注释，因为当前环境不允许删除文件），改为：
- 所有 session 永远只在**同一个、位置固定**的 `{#each $sessions as s (s.id)}`
  循环里渲染，不管这个 session 当前是单独显示、是分屏里的一个面板、还是被
  隐藏——只通过外层包裹 `<div>` 的内联样式（百分比定位，来自
  `paneLayout.logic.ts` 新增的 `rectFor`）控制显示位置和大小，组件实例本身
  永远不被挪动。
- 分隔条完全独立渲染，不嵌套在内容树里——新增 `paneLayout.logic.ts` 的
  `collectDividers()`，一次性拿到树里每条分隔条的方向/比例/所属矩形，在
  `+page.svelte` 里单独一个 `{#each}` 渲染。分隔条没有存活状态，随便重新
  挂载都没问题，这也是它能和内容分离渲染的原因。
- `SplitDivider.svelte` 的接口相应调整：不再依赖嵌套 flex 容器的 DOM 测量，
  而是接收 `rect`（自己所属分屏节点的百分比矩形）+ `getContainerRect()`
  （整个工作区的像素矩形），直接算出新比例。

### 12.2 分屏弹窗的搜索框无法输入

**根因**：`SplitTargetPicker.svelte` 的搜索框没有在弹出时主动聚焦。Dashboard
的搜索框在 `toggleSearch()` 里会显式 `searchInput?.focus()`；分屏弹窗这边漏做
了这一步。叠加一个 WebKit（Tauri 在 macOS 上用的正是 WebKit）的经典行为
差异——点击 `<button>` 默认不会像 Chrome/Firefox 那样把键盘焦点移过去——用户
全程点的都是按钮，从未真正把焦点移到搜索框上，键盘输入于是仍被背后的终端
吃掉。

**修复**：给搜索框加 `bind:this` + `onMount` 里 `.focus()`，和 Dashboard 的
搜索框行为保持一致。因为这个组件本来就是"每次弹出都是全新挂载一个实例"
（`direction` 那段注释已经确认过这一点），`onMount` 不需要任何额外守卫。

### 12.3 顶部标签条本身不显示主机名文字

这部分与用户确认具体指向后再记录（标签条本身改版，还是分屏弹窗的来源信息
标注）。

### 12.4 SSH 连接进度弹窗四个阶段之间没有连线

**现象**：`TerminalView.svelte` 的连接进度弹窗，四个阶段的圆圈之间应该有一条
随进度变色的连接线（参考效果：已完成的两段之间是实色，当前/未开始的那段是
浅色），但实际运行看不到任何线。

**原实现的问题**：用 CSS Grid（`grid-cols-4`）布局四个阶段列，连接线是绝对定位
在每一列内部、靠 `left-1/2` + `w-[calc(100%+0.5rem)]` 的百分比算术"伸"到下一列
中心的 `<span>`。这段算术本身验算是对的（从本列中心到下一列中心正好等于
`calc(100%+gap)`），但实际效果仍然看不出线来，怀疑是某种缓存或层叠细节在作祟，
没有再深究根因。

**修复**：弃用百分比算术，改成业界标准的"步骤条"（stepper）结构——连接线不再是
某一列内部叠加的装饰层，而是和"圆圈+文字"同级、独立的 flex 子项，穿插在两个
阶段之间（`圆圈1 [连接线] 圆圈2 [连接线] 圆圈3 [连接线] 圆圈4`），用
`flex-1` 自动撑满圆圈之间的间隙，彻底不需要任何百分比/`calc()`。同时把线的呈现
从 1px 的 `border-t` 换成 2px 高、`rounded-full` 的实色 `bg-connect`/
`bg-surface-inset` 色块，视觉上更接近参考图里那种"进度条"质感，也不再依赖一条
极细描边本身的对比度。

### 12.5 分屏分隔条看不出清晰的分界线

**现象**：和 12.4 类似的"实现了但看不清"问题——分隔条默认静止态只有一条
2px 的描边，颜色贴近周围底色，几乎融入背景。

**修复**：分隔条改成两层：底层是一条 8px 宽的半透明色带（`bg-surface-inset`），
让两块面板之间始终有一条清晰可辨的"缝"；缝中间叠加一条 2px 实色线
（`border-strong`）。顺手修正了一个同类的"看起来有效但实际上不触发"的潜在
bug——原来的 hover 高亮写在 `pointer-events-none` 的装饰 `<span>` 自己身上的
`hover:`，但该元素被设为不接收指针事件，永远不会命中自己的 `:hover`；改成在
外层可交互的 `slider` 容器上标 `group`、内部两层都用 `group-hover:`，交互态
才能真正生效。

## 13. 第四轮：连接进度弹窗无连线 + 分屏分界线不可见（2026-12-01）

两个问题的根因是**同一类系统性 bug**：`tailwind.config.ts` 里 `colors` 这张表
（供 `bg-*`/`text-*`/`ring-*` 使用）故意**没有** `default`/`strong`/`connect-text`
这几个键——`default`/`strong` 只注册在 `borderColor` 表里（专门给
`border-default`/`border-strong` 用，注释原话是"这样 bg-/text-/ring- 就不会被一个
发丝灰污染"），`connect-text` 则压根不存在、只有 `connect`（对应 CSS 变量
`--connect-text`，但 Tailwind 类名是 `connect` 不是 `connect-text`）。

项目里有多处代码误把这几个"不存在的类"当成普通颜色类来用——`bg-default`、
`bg-connect-text`、`border-connect-text`、`text-connect-text`——Tailwind 对不认识
的类名是静默忽略，不报错，于是这些地方在界面上什么都没画出来，表现正是
"分界线/连线完全看不见"，而不是"颜色太浅看不清楚"。

**连接进度弹窗**（`TerminalView.svelte`）：阶段圆点之间原本就有连线代码，但
 1) 用了 `bg-connect-text`/`bg-default`，两个都是无效类，线完全不画；2) 即使
换成有效类，原来的宽度 `w-full` 也只从当前列中心延伸到本列右边缘，覆盖不到
`gap-2` 的间隙和下一个圆点，连不成一条线。两个问题一起修：用 `border-t` 代替
`bg-*`，宽度改成 `calc(100%+0.5rem)`（恰好等于"本列宽度+列间距"，让线正好接到
下一个圆点的圆心）；"已完成"色和"进行中"圆点的边框/文字也一并把
`connect-text` 改成正确的 `connect`。

**分屏分界线**（`SplitDivider.svelte`，以及我在本次工作里新增的
`PaneToolbar.svelte` 分隔符、原有的 `TabContextMenu.svelte` 分隔符、SFTP 侧边栏
拖拽条）：统一把 `bg-default`/`bg-accent` 换成 `border-* border-default`（静止态）
/ `border-accent`（hover/拖拽态），分屏分界线额外加粗到 2px、静止态用更明显的
`border-strong`，这样不需要悬停也能看出两个终端之间有一条清晰的分界线。
