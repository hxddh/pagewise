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
//!
//! The labels are the front end's (v47 review): the bar is built in English at
//! start-up, and `set_menu_labels` rebuilds it in the reader's language once
//! the catalog is loaded and whenever the language changes. A label the front
//! end does not send stays English.

use std::collections::HashMap;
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

/// The files behind File ▸ Open Recent, in menu order, and the labels the bar
/// is drawn with. An item's id is its index here, so a path never travels
/// through the menu itself. The labels are kept so a rebuild can redraw the
/// recent files, and Open Recent can be redrawn in the reader's language.
#[derive(Default)]
pub struct RecentMenu {
    entries: Mutex<Vec<RecentMenuEntry>>,
    labels: Mutex<Labels>,
}

/// Menu text by item or submenu key (see `LABEL_KEYS`), from the front end.
pub type Labels = HashMap<String, String>;

/// Every key `set_menu_labels` takes: the custom items by id, the submenus,
/// and the system items, whose English text the bar would otherwise keep.
pub const LABEL_KEYS: &[&str] = &[
    // Submenus.
    "file",
    "edit",
    "view",
    "go",
    "window",
    "help-menu",
    "open-recent",
    // Custom items (their ids).
    "settings",
    "open",
    "library",
    "export",
    "print",
    "search-doc",
    "palette",
    "zoom-in",
    "zoom-out",
    "fit-width",
    "thumbnails",
    "toggle-agent",
    "record",
    "prev-page",
    "next-page",
    "back",
    "forward",
    "help",
    "recent-clear",
    // System items.
    "about",
    "services",
    "hide",
    "hide-others",
    "show-all",
    "quit",
    "close-window",
    "undo",
    "redo",
    "cut",
    "copy",
    "paste",
    "select-all",
    "fullscreen",
    "minimize",
    "maximize",
    "bring-all-to-front",
];

/// Longest label kept: a menu item is a few words.
const MAX_LABEL_CHARS: usize = 80;

/// The labels worth keeping: known keys only, trimmed, without control
/// characters, not empty and not absurdly long. Anything else stays English.
fn clean_labels(raw: Labels) -> Labels {
    raw.into_iter()
        .filter(|(k, _)| LABEL_KEYS.contains(&k.as_str()))
        .filter_map(|(k, v)| {
            let v = v.trim();
            let ok = !v.is_empty()
                && v.chars().count() <= MAX_LABEL_CHARS
                && !v.chars().any(char::is_control);
            ok.then(|| (k, v.to_string()))
        })
        .collect()
}

/// The text for `key`: the front end's, or the English the bar starts with.
fn text<'a>(labels: &'a Labels, key: &str, english: &'a str) -> &'a str {
    labels.get(key).map(String::as_str).unwrap_or(english)
}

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
    labels: &Labels,
) -> tauri::Result<()> {
    for (id, label, accel) in entries {
        if *id == "-" {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        } else {
            let label = text(labels, id, label);
            menu.append(&MenuItem::with_id(app, *id, label, true, *accel)?)?;
        }
    }
    Ok(())
}

/// The whole bar, in English. Built once at start-up; the items stay enabled
/// and the front end ignores one whose command is unavailable (no document
/// open, say), as the palette does for a disabled row.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    build_with(app, &Labels::new(), &[])
}

/// The bar with the front end's labels and the files Open Recent lists.
fn build_with<R: Runtime>(
    app: &AppHandle<R>,
    labels: &Labels,
    recent_entries: &[RecentMenuEntry],
) -> tauri::Result<Menu<R>> {
    // A system item without a label keeps the system's own text, as before.
    let l = |key: &str| labels.get(key).map(String::as_str);
    let app_menu = Submenu::with_items(
        app,
        "PageWise",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                l("about"),
                Some(AboutMetadata::default()),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "settings",
                text(labels, "settings", "Settings…"),
                true,
                Some("CmdOrCtrl+,"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, l("services"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, l("hide"))?,
            &PredefinedMenuItem::hide_others(app, l("hide-others"))?,
            &PredefinedMenuItem::show_all(app, l("show-all"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, l("quit"))?,
        ],
    )?;

    let file = Submenu::with_id(app, FILE_ID, text(labels, "file", "File"), true)?;
    items(app, &file, FILE, labels)?;
    let recent = Submenu::with_id(
        app,
        RECENT_SUBMENU_ID,
        text(labels, "open-recent", "Open Recent"),
        true,
    )?;
    fill_recent(app, &recent, recent_entries, labels)?;
    file.append(&recent)?;
    items(app, &file, FILE_REST, labels)?;
    file.append(&PredefinedMenuItem::separator(app)?)?;
    file.append(&PredefinedMenuItem::close_window(
        app,
        l("close-window"),
    )?)?;

    let edit = Submenu::with_items(
        app,
        text(labels, "edit", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, l("undo"))?,
            &PredefinedMenuItem::redo(app, l("redo"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, l("cut"))?,
            &PredefinedMenuItem::copy(app, l("copy"))?,
            &PredefinedMenuItem::paste(app, l("paste"))?,
            &PredefinedMenuItem::select_all(app, l("select-all"))?,
            &PredefinedMenuItem::separator(app)?,
        ],
    )?;
    items(app, &edit, EDIT, labels)?;

    let view = Submenu::new(app, text(labels, "view", "View"), true)?;
    items(app, &view, VIEW, labels)?;
    view.append(&PredefinedMenuItem::separator(app)?)?;
    view.append(&PredefinedMenuItem::fullscreen(
        app,
        l("fullscreen"),
    )?)?;

    let go = Submenu::new(app, text(labels, "go", "Go"), true)?;
    items(app, &go, GO, labels)?;

    // The standard Window menu (45.0): Zoom, Bring All to Front, and — once it
    // is the app's windows menu — the list of open windows macOS keeps itself.
    let window = Submenu::with_items(
        app,
        text(labels, "window", "Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, l("minimize"))?,
            &PredefinedMenuItem::maximize(app, l("maximize"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::bring_all_to_front(
                app,
                l("bring-all-to-front"),
            )?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp()?;

    // Help (45.0): marked as the app's help menu, macOS puts its menu search
    // field at the top — type a command's name to find it in the bar.
    let help = Submenu::with_items(
        app,
        text(labels, "help-menu", "Help"),
        true,
        &[&MenuItem::with_id(
            app,
            HELP_ID,
            text(labels, HELP_ID, "PageWise Help"),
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
    labels: &Labels,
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
        text(labels, RECENT_CLEAR_ID, "Clear Menu"),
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
    let labels = match app.try_state::<RecentMenu>() {
        Some(state) => {
            *state.entries.lock().unwrap_or_else(|p| p.into_inner()) = entries.clone();
            state.labels.lock().unwrap_or_else(|p| p.into_inner()).clone()
        }
        None => Labels::new(),
    };
    let submenu = app
        .menu()
        .and_then(|m| m.get(FILE_ID))
        .and_then(|f| f.as_submenu().and_then(|f| f.get(RECENT_SUBMENU_ID)))
        .and_then(|r| r.as_submenu().cloned());
    match submenu {
        Some(recent) => fill_recent(app, &recent, &entries, &labels),
        None => Ok(()),
    }
}

/// The bar in the reader's language (v47 review): the front end's labels,
/// sent once its catalog is loaded and again whenever the language changes.
/// macOS rebuilds the bar with them (Open Recent's files included); elsewhere
/// there is no bar and they are only kept.
#[tauri::command]
pub fn set_menu_labels(app: AppHandle, labels: Labels) -> Result<(), String> {
    apply_labels(&app, labels).map_err(|e| e.to_string())
}

fn apply_labels<R: Runtime>(app: &AppHandle<R>, labels: Labels) -> tauri::Result<()> {
    let labels = clean_labels(labels);
    let Some(state) = app.try_state::<RecentMenu>() else {
        return Ok(());
    };
    {
        let mut kept = state.labels.lock().unwrap_or_else(|p| p.into_inner());
        if *kept == labels {
            return Ok(());
        }
        *kept = labels.clone();
    }
    if cfg!(target_os = "macos") {
        let entries = state
            .entries
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        app.set_menu(build_with(app, &labels, &entries)?)?;
    }
    Ok(())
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
        let paths: Vec<String> = state
            .entries
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .map(|e| e.path.clone())
            .collect();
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
    fn every_item_and_submenu_has_a_label_key() {
        for entries in [FILE, FILE_REST, EDIT, VIEW, GO] {
            for (id, _, _) in entries.iter().filter(|(id, _, _)| *id != "-") {
                assert!(LABEL_KEYS.contains(id), "{id} has no label key");
            }
        }
        for id in ["settings", HELP_ID, RECENT_CLEAR_ID, FILE_ID, RECENT_SUBMENU_ID] {
            assert!(LABEL_KEYS.contains(&id), "{id} has no label key");
        }
    }

    #[test]
    fn both_catalogs_carry_every_label() {
        for (name, raw) in [
            ("en", include_str!("../../src/i18n/locales/en.json")),
            ("zh-CN", include_str!("../../src/i18n/locales/zh-CN.json")),
        ] {
            let catalog: serde_json::Value = serde_json::from_str(raw).expect("catalog parses");
            for key in LABEL_KEYS {
                let label = catalog["nativeMenu"][key].as_str();
                assert!(
                    label.is_some_and(|l| !l.trim().is_empty()),
                    "{name}: nativeMenu.{key} missing"
                );
            }
        }
    }

    #[test]
    fn labels_keep_known_keys_only_and_fall_back_to_english() {
        let raw: Labels = [
            ("file", " 文件 "),
            ("open", "打开…"),
            ("unknown", "x"),
            ("view", ""),
            ("go", "a\u{7}b"),
            ("edit", &"长".repeat(MAX_LABEL_CHARS + 1)),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        let labels = clean_labels(raw);
        assert_eq!(text(&labels, "file", "File"), "文件");
        assert_eq!(text(&labels, "open", "Open…"), "打开…");
        assert!(!labels.contains_key("unknown"));
        assert_eq!(text(&labels, "view", "View"), "View");
        assert_eq!(text(&labels, "go", "Go"), "Go");
        assert_eq!(text(&labels, "edit", "Edit"), "Edit");
        assert_eq!(text(&labels, "help", "PageWise Help"), "PageWise Help");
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
