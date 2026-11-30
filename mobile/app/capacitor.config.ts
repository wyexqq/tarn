import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.tarn.mobile",
  appName: "Tarn",
  webDir: "dist",
  android: {
    adjustMarginsForEdgeToEdge: "force",
    backgroundColor: "#1a1918",
    allowMixedContent: process.env.TARN_TEST === "1",
    webContentsDebuggingEnabled: process.env.TARN_TEST === "1",
  },
  plugins: {
    SplashScreen: { launchShowDuration: 0, backgroundColor: "#1a1918", showSpinner: false },
    Keyboard: { resize: "native" },
    StatusBar: { overlaysWebView: false },
  },
};

export default config;
