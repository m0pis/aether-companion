import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mopis.aether',
  appName: 'Aether',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b0d14',
  },
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
};

export default config;
