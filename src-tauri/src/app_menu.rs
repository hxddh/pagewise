//! The native menu bar (v34): PageWise / File / Edit / View / Go / Window / Help.
//!
//! macOS only. Windows and Linux draw a menu bar inside the window, which
//! would be a new strip of chrome over the header; there the palette (⌘K) and
//! the header's ⋯ stay the way to every command, as before.
//!
//! Every custom item is a command the front end already has: choosing one
//! emits `MENU_EVENT` with the item's id, and `useNativeMenu` runs the palette
//! command or viewer action of that name. The menu adds no behaviour of its
//! own, so it cannot drift from what the keys and the palette do. The
//! accelerators shown are the shortcuts the front end already answers; the
//! webview sees a key first, and the menu only acts on one the page left alone.
//!
//! Edit and Window are the system's own items — without Edit, ⌘C/⌘V/⌘A stop
//! working in a macOS webview the moment the default menu is replaced.

use std::sync::Mutex;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// The event a custom item emits; its payload is the item's id.
pub const MENU_EVENT: &str = "pagewise://menu";

/// The event an Open Recent item emits (46.0): the file's path, or `null` for
/// Clear Menu.
pub const RECENT_EVENT: &str = "pagewise://recent";

const FILE_ID: &str = "file";
const RECENT_SUBMENU_ID: &str = "open-recent";
const RECENT_PREFIX: &str = "recent:";
const RECENT_CLEAR_ID: &str = "recent-clear";
/// As many as Preview and TextEdit list by default.
pub const RECENT_MENU_MAX: usize = 10;

/// The paths behind File ▸ Open Recent, in menu order. An item's id is its
/// index here, so a path never travels through the menu itself.
#[derive(Default)]
pub struct RecentMenu(Mutex<Vec<String>>);

/// A file the front end wants listed under File ▸ Open Recent.
#[derive(serde::Deserialize, Clone, Debug)]
pub struct RecentMenuEntry {
    pub path: String,
    pub name: String,
}

type Entry = (&'static str, &'static str, Option<&'static str>);

const FILE: &[Entry] = &[("open", "Open…", Some("CmdOrCtrl+O"))];

/// After File ▸ Open Recent (46.0). The library, which was "Open Recent…",
/// keeps its own item: it is where a file's progress and record are.
const FILE_REST: &[Entry] = &[
    ("library", "Library…", None),
    ("-", "", None),
    ("export", "Export…", None),
    // macOS prints the open PDF from Preview (`print_document_cmd`); the item says so (46.0).
    ("print", "Print in Preview…", Some("CmdOrCtrl+P")),
];

/// Find lives under Edit, as in every Mac app (45.0; it was under View).
const EDIT: &[Entry] = &[("search-doc", "Find…", Some("CmdOrCtrl+F"))];

const VIEW: &[Entry] = &[
    ("palette", "Command Palette…", Some("CmdOrCtrl+K")),
    ("-", "", None),
    ("zoom-in", "Zoom In", Some("CmdOrCtrl+=")),
    ("zoom-out", "Zoom Out", Some("CmdOrCtrl+-")),
    ("fit-width", "Fit Width", Some("CmdOrCtrl+0")),
    ("-", "", None),
    ("thumbnails", "Pages Sidebar", Some("CmdOrCtrl+B")),
    ("toggle-agent", "Assistant Panel", Some("CmdOrCtrl+\\")),
    ("record", "Record", None),
];

const GO: &[Entry] = &[
    ("prev-page", "Previous Page", Some("CmdOrCtrl+[")),
    ("next-page", "Next Page", Some("CmdOrCtrl+]")),
    ("-", "", None),
    ("back", "Back", Some("Alt+Left")),
    ("forward", "Forward", Some("Alt+Right")),
];

fn items<R: Runtime>(
    app: &AppHandle<R>,
    menu: &Submenu<R>,
    entries: &[Entry],
) -> tauri::Result<()> {
    for (id, label, accel) in entries {
        if *id == "-" {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        } else {
            menu.append(&MenuItem::with_id(app, *id, *label, true, *accel)?)?;
        }
    }
    Ok(())
}

/// The whole bar. Built once at start-up; the items stay enabled and the front
/// end ignores one whose command is unavailable (no document open, say), as the
/// palette does for a disabled row.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let app_menu = Submenu::with_items(
        app,
        "PageWise",
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(AboutMetadata::default()))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let file = Submenu::with_id(app, FILE_ID, "File", true)?;
    items(app, &file, FILE)?;
    let recent = Submenu::with_id(app, RECENT_SUBMENU_ID, "Open Recent", true)?;
    fill_recent(app, &recent, &[])?;
    file.append(&recent)?;
    items(app, &file, FILE_REST)?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    file.append(&PredefinedMenuItem::close_window(app, None)?)?;

    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
        ],
    )?;
    items(app, &edit, EDIT)?;

    let view = Submenu::new(app, "View", true)?;
    items(app, &view, VIEW)?;
    view.append(&PredefinedMenuItem::separator(app)?)?;
    view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;

    let go = Submenu::new(app, "Go", true)?;
    items(app, &go, GO)?;

    // The standard Window menu (45.0): Zoom, Bring All to Front, and — once it
    // is the app's windows menu — the list of open windows macOS keeps itself.
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::bring_all_to_front(app, None)?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp()?;

    // Help (45.0): marked as the app's help menu, macOS puts its menu search
    // field at the top — type a command's name to find it in the bar.
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[&MenuItem::with_id(
            app,
            HELP_ID,
            "PageWise Help",
            true,
            None::<&str>,
        )?],
    )?;
    #[cfg(target_os = "macos")]
    help.set_as_help_menu_for_nsapp()?;

    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &go, &window, &help])
}

/// The one item handled here rather than by the front end: it opens the guide in the browser.
const HELP_ID: &str = "help";
const HELP_URL: &str = "https://github.com/hxddh/pagewise#readme";

/// The labels of Open Recent: each file's name, and where two share a name,
/// the folder it is in after it ("report.pdf — Downloads"), as Finder does.
fn recent_labels(entries: &[RecentMenuEntry]) -> Vec<String> {
    entries
        .iter()
        .map(|e| {
            let shared = entries.iter().filter(|o| o.name == e.name).count() > 1;
            let folder = std::path::Path::new(&e.path)
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str());
            match (shared, folder) {
                (true, Some(folder)) => format!("{} — {folder}", e.name),
                _ => e.name.clone(),
            }
        })
        .collect()
}

fn fill_recent<R: Runtime>(
    app: &AppHandle<R>,
    menu: &Submenu<R>,
    entries: &[RecentMenuEntry],
) -> tauri::Result<()> {
    for item in menu.items()? {
        menu.remove(&item)?;
    }
    for (i, label) in recent_labels(entries).iter().enumerate() {
        let id = format!("{RECENT_PREFIX}{i}");
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    if !entries.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        RECENT_CLEAR_ID,
        "Clear Menu",
        !entries.is_empty(),
        None::<&str>,
    )?)?;
    Ok(())
}

/// The front end's list for File ▸ Open Recent (46.0), newest first. macOS
/// only, as the bar is; elsewhere the list is kept and nothing is drawn.
pub fn set_recent<R: Runtime>(
    app: &AppHandle<R>,
    mut entries: Vec<RecentMenuEntry>,
) -> tauri::Result<()> {
    entries.truncate(RECENT_MENU_MAX);
    if let Some(state) = app.try_state::<RecentMenu>() {
        *state.0.lock().unwrap_or_else(|p| p.into_inner()) =
            entries.iter().map(|e| e.path.clone()).collect();
    }
    let submenu = app
        .menu()
        .and_then(|m| m.get(FILE_ID))
        .and_then(|f| f.as_submenu().and_then(|f| f.get(RECENT_SUBMENU_ID)))
        .and_then(|r| r.as_submenu().cloned());
    match submenu {
        Some(recent) => fill_recent(app, &recent, &entries),
        None => Ok(()),
    }
}

/// What an Open Recent item stands for: a path, Clear Menu, or not one of them.
fn recent_choice(id: &str, paths: &[String]) -> Option<Option<String>> {
    if id == RECENT_CLEAR_ID {
        return Some(None);
    }
    let index: usize = id.strip_prefix(RECENT_PREFIX)?.parse().ok()?;
    paths.get(index).cloned().map(Some)
}

/// A custom item chosen: hand its id to the front end. Predefined items are
/// handled by the system and never arrive here with an id of ours.
pub fn forward<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(state) = app.try_state::<RecentMenu>() {
        let paths = state.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(choice) = recent_choice(id, &paths) {
            let _ = app.emit(RECENT_EVENT, choice);
            return;
        }
    }
    if id == HELP_ID {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().open_url(HELP_URL, None::<&str>);
        return;
    }
    if is_command(id) {
        let _ = app.emit(MENU_EVENT, id.to_string());
    }
}

fn is_command(id: &str) -> bool {
    id == "settings"
        || [FILE, FILE_REST, EDIT, VIEW, GO]
            .iter()
            .any(|entries| entries.iter().any(|(e, _, _)| *e == id && *e != "-"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_only_its_own_commands() {
        assert!(is_command("open"));
        assert!(is_command("settings"));
        assert!(is_command("back"));
        assert!(is_command("search-doc"));
        // Help opens its page in Rust; the front end never sees it.
        assert!(!is_command(HELP_ID));
        assert!(!is_command("-"));
        assert!(!is_command("quit"));
        // Open Recent's items go out as RECENT_EVENT, never as a command.
        assert!(!is_command("recent:0"));
        assert!(!is_command(RECENT_CLEAR_ID));
    }

    #[test]
    fn an_open_recent_item_is_its_path_by_index() {
        let paths = vec!["/a/x.pdf".to_string(), "/b/y.pdf".to_string()];
        assert_eq!(
            recent_choice("recent:1", &paths),
            Some(Some("/b/y.pdf".into()))
        );
        assert_eq!(recent_choice(RECENT_CLEAR_ID, &paths), Some(None));
        // Stale or foreign ids open nothing.
        assert_eq!(recent_choice("recent:2", &paths), None);
        assert_eq!(recent_choice("recent:-1", &paths), None);
        assert_eq!(recent_choice("open", &paths), None);
    }

    #[test]
    fn two_files_of_one_name_are_told_apart_by_folder() {
        let e = |path: &str, name: &str| RecentMenuEntry {
            path: path.into(),
            name: name.into(),
        };
        let labels = recent_labels(&[
            e("/u/Downloads/report.pdf", "report.pdf"),
            e("/u/Work/report.pdf", "report.pdf"),
            e("/u/Work/memo.pdf", "memo.pdf"),
        ]);
        assert_eq!(
            labels,
            ["report.pdf — Downloads", "report.pdf — Work", "memo.pdf"]
        );
    }

    #[test]
    fn ids_are_unique() {
        let mut ids: Vec<&str> = [FILE, FILE_REST, EDIT, VIEW, GO]
            .iter()
            .flat_map(|e| e.iter().map(|(id, _, _)| *id))
            .filter(|id| *id != "-")
            .collect();
        let n = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), n);
    }
}
