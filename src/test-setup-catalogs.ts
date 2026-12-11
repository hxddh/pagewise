/**
 * The app loads the AI SDK's model catalogs on first need (src/model/catalogs.ts);
 * tests read capabilities synchronously, so the catalogs are loaded before any
 * test runs, as they are before any model call in the app.
 */
import { loadCatalogs } from "./model/catalogs";

await loadCatalogs();
