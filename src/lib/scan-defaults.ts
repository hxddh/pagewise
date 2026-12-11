/**
 * The per-question scan allowance's default, in one place (v44).
 *
 * `index-queue.ts` holds the live cap and `preferences.ts` the stored choice;
 * each used to write its own default (20 and 10), so until the preferences
 * loaded a question could scan twice what the reader's setting allows. Its own
 * module so that neither has to import the other.
 */
export const DEFAULT_AGENT_SCAN_PAGES = 10;
