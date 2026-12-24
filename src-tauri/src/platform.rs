//! PADE's reach into the desktop around it: its own windows, their crash
//! recovery and the hand-off of sessions between them (`window`, `recovery`),
//! the OS shell - file manager, terminal, browser, Explorer's context menu
//! (`desktop`, `contextmenu`) - the clipboard (`clipboard`), the file previews
//! the Change Feed and the commit view share, with the video transcoding behind
//! them (`preview`), the outside apps it hands off to or reports into
//! (`design`, `discord`), whether it runs from its MSIX package (`package`),
//! and the `WebView2` environment its windows launch into
//! (`webview_environment`).

pub(crate) mod clipboard;
pub(crate) mod contextmenu;
pub(crate) mod design;
pub(crate) mod desktop;
pub(crate) mod discord;
pub(crate) mod package;
pub(crate) mod preview;
pub(crate) mod recovery;
pub(crate) mod system_load;
#[cfg(windows)]
pub(crate) mod webview_environment;
pub(crate) mod window;
