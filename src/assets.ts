import { AssetType, defineAssets } from '@iwsdk/core';

const publicAssetUrl = (filePath: string): string =>
  `${import.meta.env.BASE_URL}${filePath.replace(/^\/+/u, '')}`;

const uikitml = (fileName: string, name: string) => ({
  url: publicAssetUrl(`ui/${fileName}`),
  type: AssetType.UIKitML,
  name,
});

export default defineAssets({
  'welcome-panel': uikitml('welcome.uikitml', 'Welcome Panel'),
  menu: uikitml('menu.uikitml', 'Menu'),
  'length-label': uikitml('length-label.uikitml', 'Length Label'),
  inspector: uikitml('inspector.uikitml', 'Inspector'),
  keypad: uikitml('keypad.uikitml', 'Keypad'),
  keyboard: uikitml('keyboard.uikitml', 'Workspace Keyboard'),
  settings: uikitml('settings.uikitml', 'Settings Panel'),
  workspace: uikitml('workspace.uikitml', 'AI Workspace'),
  'spatial-surface': uikitml('spatial-surface.uikitml', 'Spatial AI Surface'),
  scan: uikitml('scan.uikitml', 'Scan Panel'),
});
