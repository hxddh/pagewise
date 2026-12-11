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

use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Runtime};

/// The event a custom item emits; its payload is the item's id.
pub const MENU_EVENT: &str = "pagewise://menu";

type Entry = (&'static str, &'static str, Option<&'static str>);

const FILE: &[Entry] = &[
    ("open", "Open…", Some("CmdOrCtrl+O")),
    ("library", "Open Recent…", None),
    ("-", "", None),
    ("export", "Export…", None),
    ("print", "Print…", Some("CmdOrCtrl+P")),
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

    let file = Submenu::new(app, "File", true)?;
    items(app, &file, FILE)?;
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

/// A custom item chosen: hand its id to the front end. Predefined items are
/// handled by the system and never arrive here with an id of ours.
pub fn forward<R: Runtime>(app: &AppHandle<R>, id: &str) {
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
        || [FILE, EDIT, VIEW, GO]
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
    }

    #[test]
    fn ids_are_unique() {
        let mut ids: Vec<&str> = [FILE, EDIT, VIEW, GO]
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
