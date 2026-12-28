import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.bsrmaps.gpsplus',
  appName: 'GPS Plus',
  webDir: 'dist',
  // No server.url: app bundles and serves local web assets from dist/
  android: {
    allowMixedContent: false,
    backgroundColor: '#e2e8f0',
  },
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#e2e8f0',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'disable',
      style: 'LIGHT',
    },
  },
};

export default config;
