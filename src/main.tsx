import React from "react";
import ReactDOM from "react-dom/client";
import { installPromiseWithResolversPolyfill } from "./lib/polyfills";
import { I18nProvider, loadLocaleCatalog, resolveLocale } from "./i18n";
import { applyPageTone, applyReadingScale, applyTheme, loadPreferences, resolveTheme } from "./lib/preferences";
import { ThemeProvider } from "./hooks/useTheme";
import { applyWindowMaterial } from "./lib/window-material";
import { initTitlebar } from "./lib/titlebar";
import App from "./App";
import { warmPdfJs } from "./lib/pdf-loader";
import { warmPanels } from "./lazy-panels";
import { installContextMenuPolicy } from "./lib/native-context-menu";

installPromiseWithResolversPolyfill();
// In development the webview's menu keeps Inspect Element.
if (!import.meta.env.DEV) installContextMenuPolicy();
void initTitlebar();
if (resolveLocale("system") === "zh-CN") void loadLocaleCatalog("zh-CN");

void loadPreferences().then((prefs) => {
  applyTheme(resolveTheme(prefs.theme));
  applyPageTone(prefs.pageTone);
  applyReadingScale(prefs.readingScale);
  void applyWindowMaterial(resolveTheme(prefs.theme));
  const locale = resolveLocale(prefs.locale);
  if (locale === "zh-CN") void loadLocaleCatalog("zh-CN");
  document.documentElement.lang = locale === "zh-CN" ? "zh-CN" : "en";
  // Unreachable store: the window keeps its built-in look until the providers read again.
}, () => {});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </I18nProvider>
  </React.StrictMode>,
);

warmPdfJs();
warmPanels();
