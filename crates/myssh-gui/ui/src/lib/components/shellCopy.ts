// Strings of the app shell and its popups (2026-12-11): the sidebar, theme toggle,
// session bar, workspace dividers, dialog scrim, connect progress, update banner and
// the support dialog, following `$language`. `zh` is typed as `en`, so a missing key
// or a changed signature fails svelte-check; shellCopy.test.ts checks the rest.

import { derived } from 'svelte/store';
import { language } from '$lib/stores/language';
import type { SessionKind } from '$lib/stores/sessions';

const en = {
  nav: {
    dashboard: 'Dashboard',
    snippets: 'Snippets',
    hidden: 'Hidden hosts',
    terminal: 'Terminal',
    settings: 'Settings'
  },
  expandSidebar: 'Expand sidebar (⌘B)',
  collapseSidebar: 'Collapse sidebar (⌘B)',
  toLight: 'Switch to light theme',
  toDark: 'Switch to dark theme',
  support: 'Support MySSH',
  connectedTerminals: (n: number) => `${n} connected terminal ${n === 1 ? 'session' : 'sessions'}`,
  connections: 'Connections',
  kinds: { terminal: 'terminal', sftp: 'sftp' } satisfies Record<SessionKind, string>,
  closeTab: (title: string) => `Close ${title}`,
  showPanel: 'Show directory panel',
  hidePanel: 'Hide directory panel',
  dismiss: 'Dismiss',
  connectProgress: 'SSH connection progress',
  update: {
    available: (version: string) => `Update available — v${version}`,
    ready: 'A newer MySSH release is ready.',
    download: 'Download',
    skip: 'Skip',
    dismiss: 'Dismiss',
    dismissLabel: 'Dismiss update notice'
  },
  about: {
    close: 'Close',
    headlineBefore: 'Free and ',
    headlineStrong: 'open source',
    headlineAfter: ', forever.',
    body: 'No paid tiers, no ads, no upsells. I build MySSH in the open and I do not plan to monetize it.',
    helps: 'Two small things help it grow',
    star: 'Star it on GitHub',
    releases: 'View MySSH releases'
  },
  transfers: {
    trigger: 'Transfers',
    title: 'Transfer history',
    progress: 'Transfer progress',
    clearCompleted: 'Clear completed',
    close: 'Close',
    total: 'Total',
    success: 'Succeeded',
    failed: 'Failed',
    colFile: 'File',
    colTime: 'Time',
    colSize: 'Size',
    colDuration: 'Duration',
    colStatus: 'Status',
    upload: 'Upload',
    download: 'Download',
    preparing: 'Preparing…',
    transferring: (pct: number) => `Transferring ${pct}%`,
    statusSuccess: 'Succeeded',
    statusFailed: 'Failed',
    statusCancelled: 'Cancelled',
    retry: 'Retry',
    cancel: 'Cancel',
    empty: 'No transfer records match this filter'
  }
};

export type ShellCopy = typeof en;

const zh: ShellCopy = {
  nav: {
    dashboard: '主机总览',
    snippets: '命令片段',
    hidden: '隐藏主机',
    terminal: '终端',
    settings: '设置'
  },
  expandSidebar: '展开侧边栏 (⌘B)',
  collapseSidebar: '收起侧边栏 (⌘B)',
  toLight: '切换到浅色主题',
  toDark: '切换到深色主题',
  support: '支持 MySSH',
  connectedTerminals: (n) => `已连接 ${n} 个终端会话`,
  connections: '连接',
  kinds: { terminal: '终端', sftp: '文件' },
  closeTab: (title) => `关闭 ${title}`,
  showPanel: '显示文件面板',
  hidePanel: '隐藏文件面板',
  // Not 「关闭」: a dialog's own close button already has that name.
  dismiss: '对话框背景',
  connectProgress: 'SSH 连接进度',
  update: {
    available: (version) => `有新版本 v${version}`,
    ready: 'MySSH 的新版本已发布。',
    download: '下载',
    skip: '跳过此版本',
    dismiss: '关闭',
    dismissLabel: '关闭更新提示'
  },
  about: {
    close: '关闭',
    headlineBefore: '永久免费，',
    headlineStrong: '开源',
    headlineAfter: '。',
    body: '没有付费版本，没有广告，也没有增值推销。MySSH 公开开发，不打算商业化。',
    helps: '两件小事能帮它成长',
    star: '在 GitHub 上点个 Star',
    releases: '查看 MySSH 发布版本'
  },
  transfers: {
    trigger: '传输',
    title: '传输历史',
    progress: '传输进度',
    clearCompleted: '清空已完成',
    close: '关闭',
    total: '传输总数',
    success: '成功',
    failed: '失败',
    colFile: '传输文件名',
    colTime: '传输时间',
    colSize: '文件大小',
    colDuration: '耗时',
    colStatus: '传输状态',
    upload: '上传',
    download: '下载',
    preparing: '准备中…',
    transferring: (pct: number) => `传输中 ${pct}%`,
    statusSuccess: '成功',
    statusFailed: '失败',
    statusCancelled: '已取消',
    retry: '重试',
    cancel: '取消',
    empty: '当前筛选条件下暂无传输记录'
  }
};

export const SHELL_COPY = { en, zh };

/** The table for the current interface language. */
export const shellCopy = derived(language, (l) => (l === 'zh-CN' ? zh : en));
