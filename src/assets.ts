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
  'lab-panel': uikitml('lab.uikitml', 'Lab Panel'),
  menu: uikitml('menu.uikitml', 'Menu'),
  'length-label': uikitml('length-label.uikitml', 'Length Label'),
  inspector: uikitml('inspector.uikitml', 'Inspector'),
  keypad: uikitml('keypad.uikitml', 'Keypad'),
  scan: uikitml('scan.uikitml', 'Scan Panel'),
});
