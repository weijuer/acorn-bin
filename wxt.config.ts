import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  manifest: {
    name: '__MSG_extName__',
    version: '5.2.0',
    description: '__MSG_extDescription__',
    default_locale: 'zh_CN',
    minimum_chrome_version: '114',
    permissions: [
      'sidePanel',
      'webRequest',
      'declarativeNetRequest',
      'tabs',
      'scripting',
      'downloads',
      'contextMenus',
      'storage',
      'notifications'
    ],
    host_permissions: ['<all_urls>'],
    action: {
      default_title: '__MSG_actionTitle__'
    },
    side_panel: {
      default_path: 'sidepanel.html'
    }
  }
});
