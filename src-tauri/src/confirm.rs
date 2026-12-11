//! The confirm prompt as the system draws it (45.0).
//!
//! A destructive question — clear this conversation, delete these entries —
//! was an HTML card in a corner of the window. Every platform has its own
//! alert for it, attached to the window: a sheet on macOS, a task dialog on
//! Windows. The front end keeps its card for the browser harness and tests
//! (`ConfirmDialog.tsx`).

use tauri::{Runtime, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// The longest message shown; a prompt is a sentence, not a document.
const MAX_MESSAGE_CHARS: usize = 600;
const MAX_LABEL_CHARS: usize = 40;

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Ask, and answer whether the reader chose `confirm_label`.
#[tauri::command]
pub async fn confirm_native<R: Runtime>(
    window: WebviewWindow<R>,
    message: String,
    confirm_label: String,
    cancel_label: String,
    danger: bool,
) -> Result<bool, String> {
    let message = clip(&message, MAX_MESSAGE_CHARS);
    let buttons = MessageDialogButtons::OkCancelCustom(
        clip(&confirm_label, MAX_LABEL_CHARS),
        clip(&cancel_label, MAX_LABEL_CHARS),
    );
    let kind = if danger {
        MessageDialogKind::Warning
    } else {
        MessageDialogKind::Info
    };
    // Blocking show off the main thread, as the file pickers do (grants.rs).
    tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .message(message)
            .title("PageWise")
            .kind(kind)
            .buttons(buttons)
            .parent(&window)
            .blocking_show()
    })
    .await
    .map_err(|e| format!("Task join failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_text_is_clipped_on_a_character_boundary() {
        assert_eq!(clip("清除对话", 2), "清除");
        assert_eq!(clip("Clear", 40), "Clear");
        assert_eq!(
            clip(&"x".repeat(700), MAX_MESSAGE_CHARS).len(),
            MAX_MESSAGE_CHARS
        );
    }
}
