import type { IconName } from '$lib/theme';

export const ALL_HOSTS_LABEL = '全部主机';
export const NO_GROUP_LABEL = '不指定分组';

export const GROUP_ICONS: readonly { id: IconName; label: string }[] = [
  { id: 'folder', label: '文件夹' },
  { id: 'terminal', label: '终端' },
  { id: 'monitor', label: '电脑' },
  { id: 'disk', label: '存储' },
  { id: 'cpu', label: '芯片' },
  { id: 'layers', label: '层叠' },
  { id: 'tunnel', label: '隧道' },
  { id: 'link', label: '链接' },
  { id: 'shield', label: '盾牌' },
  { id: 'key', label: '钥匙' },
  { id: 'snippets', label: '代码' },
  { id: 'star', label: '星标' }
];

export const GROUP_COLORS = [
  { id: 'slate', label: '灰色', light: '#526078', dark: '#b0bad0' },
  { id: 'red', label: '红色', light: '#bd3545', dark: '#ff8a94' },
  { id: 'orange', label: '橙色', light: '#ad4d15', dark: '#ffab75' },
  { id: 'amber', label: '金色', light: '#896006', dark: '#f2ca64' },
  { id: 'green', label: '绿色', light: '#12795a', dark: '#66d8ae' },
  { id: 'blue', label: '蓝色', light: '#0967d2', dark: '#91bcff' },
  { id: 'violet', label: '紫色', light: '#7144bf', dark: '#c2a3ff' },
  { id: 'pink', label: '粉色', light: '#a93878', dark: '#f392c9' }
];

export function groupIcon(id: string): IconName {
  return GROUP_ICONS.find((option) => option.id === id)?.id ?? GROUP_ICONS[0].id;
}

export function groupColor(id: string): (typeof GROUP_COLORS)[number] {
  return GROUP_COLORS.find((option) => option.id === id) ?? GROUP_COLORS[0];
}
