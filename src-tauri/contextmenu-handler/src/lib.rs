//! PADE's Windows 11 **modern** context-menu handler - an in-process COM server
//! implementing [`IExplorerCommand`] for the "Open in PADE" verb on folders.
//!
//! Windows 11 shows this menu first (before "Show more options"). Unlike the
//! legacy menu, it will only load a handler that has *package identity*, so this
//! DLL is registered through a sparse MSIX manifest (`../AppxManifest.xml`) rather
//! than the registry. The manifest maps our [`CLSID_OPEN_IN_PADE`] to this DLL and
//! declares the `Directory` / `Directory\Background` verbs that point at it; File
//! Explorer then `CoCreateInstance`s us in-proc via [`DllGetClassObject`].
//!
//! Flow: right-click a folder → Explorer builds us via the class factory →
//! [`IExplorerCommand_Impl::GetTitle`] labels the item → on click,
//! [`IExplorerCommand_Impl::Invoke`] reads the folder path out of the passed
//! `IShellItemArray` and launches the co-located `pade.exe` with it (PADE's
//! `launch_context` opens that path as the project).
//!
//! COM demands `unsafe` (raw vtable pointers, FFI), so - unlike the main crate -
//! `unsafe_code` is not forbidden here; every other lint stays at the strict bar.

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

use core::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicIsize, AtomicPtr, Ordering};

use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_NOTIMPL, E_POINTER, ERROR_SUCCESS,
    HINSTANCE, HMODULE, S_FALSE, S_OK,
};
use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx, IClassFactory, IClassFactory_Impl};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::Win32::UI::Shell::{
    ECS_ENABLED, ECS_HIDDEN, IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl,
    IShellItem, IShellItemArray, SHStrDupW, SIGDN_FILESYSPATH,
};
use windows_core::{BOOL, Error, GUID, HRESULT, IUnknown, Interface, PWSTR, Ref, Result, w};
use windows_implement::implement;

const FALLBACK_DWORD_SIZE: u32 = 4;

/// PADE's fixed context-menu CLSID. **Authoritative copy** - the exact same GUID
/// appears (with braces) in `../AppxManifest.xml` (`com:Class Id` and every
/// `desktop5:Verb Clsid`) and in `src/contextmenu/modern.rs`. Change all three
/// together. Value: `{C6FD5832-8BA5-4FDE-A5CC-A74C36AD27AC}`.
const CLSID_OPEN_IN_PADE: GUID = GUID::from_u128(0xC6FD_5832_8BA5_4FDE_A5CC_A74C_36AD_27AC);

/// `fdwReason` value Windows passes `DllMain` on load - we capture our own module
/// handle then (named, so the `== 1` test below reads as intent).
const DLL_PROCESS_ATTACH: u32 = 1;

/// Console-suppression flag for the launched `pade.exe`; keeps a stray `conhost`
/// window from flashing out of Explorer's process. Mirrors `pade`'s `util::command`.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The executable the verb launches, expected beside this DLL.
const PADE_EXECUTABLE: &str = "pade.exe";

/// The longest module path read back, in UTF-16 units - a path that fills the
/// buffer is treated as truncated and ignored.
const MAXIMUM_MODULE_PATH_UNITS: usize = 1024;

/// This DLL's own module handle, captured in [`DllMain`], so `Invoke` can find the
/// `pade.exe` sitting next to us. `AtomicPtr` stores the raw handle without an
/// `as` cast.
static DLL_INSTANCE: AtomicPtr<c_void> = AtomicPtr::new(null_mut());

/// Live COM objects + server locks. COM may unload us only when this hits zero.
static DLL_REFERENCES: AtomicIsize = AtomicIsize::new(0);

// ---------------------------------------------------------------------------
// The "Open in PADE" command.
// ---------------------------------------------------------------------------

#[implement(IExplorerCommand)]
struct OpenInPadeCommand;

impl OpenInPadeCommand {
    fn new() -> Self {
        DLL_REFERENCES.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for OpenInPadeCommand {
    fn drop(&mut self) {
        DLL_REFERENCES.fetch_sub(1, Ordering::SeqCst);
    }
}

// windows-rs 0.59+ implements the `_Impl` trait for the macro-generated wrapper
// (`OpenInPadeCommand_Impl`), and hands interface args as `windows::core::Ref`.
impl IExplorerCommand_Impl for OpenInPadeCommand_Impl {
    /// The visible label. Explorer frees the returned buffer, so it must be
    /// `CoTaskMemAlloc`'d - `SHStrDupW` copies the literal into COM task memory.
    fn GetTitle(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        // SAFETY: the string is a literal; SHStrDupW copies it into COM-allocated memory the shell frees.
        unsafe { SHStrDupW(w!("Open in PADE")) }
    }

    /// Icon as `"path,index"`; we reuse the co-located `pade.exe`'s own icon.
    fn GetIcon(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        let Some(executable) = locate_pade_executable() else {
            return Err(E_NOTIMPL.into());
        };
        let reference = format!("{},0", executable.display());
        // SAFETY: the pointer addresses a NUL-terminated buffer that outlives the call; the result is a COM copy.
        unsafe { SHStrDupW(windows_core::PCWSTR(to_wide(&reference).as_ptr())) }
    }

    fn GetToolTip(&self, _items: Ref<'_, IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLSID_OPEN_IN_PADE)
    }

    /// Show the verb, or hide it when the app's toggle is off. Explorer calls this
    /// while building the menu, so reading the flag here (fresh, per right-click) is
    /// what lets the picker's toggle show/hide "Open in PADE" *immediately* - even
    /// for a handler Explorer still has cached - with no Explorer restart. This
    /// mirrors how `PowerToys`' File Locksmith / `PowerRename` keep their handler
    /// registered and hide it via `GetState`.
    fn GetState(&self, _items: Ref<'_, IShellItemArray>, _ok_to_be_slow: BOOL) -> Result<u32> {
        let state = if is_context_menu_hidden() {
            ECS_HIDDEN
        } else {
            ECS_ENABLED
        };
        u32::try_from(state.0).map_err(|_| Error::from(E_FAIL))
    }

    /// Read every selected folder's filesystem path and open it in PADE.
    fn Invoke(&self, items: Ref<'_, IShellItemArray>, _context: Ref<'_, IBindCtx>) -> Result<()> {
        let executable = locate_pade_executable().ok_or_else(|| Error::from(E_FAIL))?;
        let items = items.ok()?;
        // SAFETY: `items` is a live IShellItemArray handed in by the shell.
        let count = unsafe { items.GetCount()? };
        for i_item in 0..count {
            // SAFETY: `i_item` is below the count the array reported.
            let item: IShellItem = unsafe { items.GetItemAt(i_item)? };
            // SAFETY: `item` is live; the returned string is owned and freed below.
            let wide: PWSTR = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH)? };
            // We own `wide`; convert then free before anything can early-return.
            // SAFETY: `wide` is a NUL-terminated string the shell just returned.
            let path = unsafe { wide.to_string() };
            // SAFETY: `wide` came from the shell allocator and is not used again.
            unsafe { CoTaskMemFree(Some(wide.as_ptr().cast::<c_void>())) };
            let Ok(path) = path else { continue };
            // Best-effort, detached - Explorer must never block on us.
            let _ = Command::new(&executable)
                .arg(&path)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
        Ok(())
    }

    /// No flyout / sub-commands - a single flat verb (`ECF_DEFAULT` is `0`).
    fn GetFlags(&self) -> Result<u32> {
        Ok(0)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

/// Absolute path of `pade.exe`, resolved relative to this DLL (they are
/// co-located at the sparse package's external location). Falls back to the sole
/// `.exe` beside us so a bundle that names it `PADE.exe` still works.
fn locate_pade_executable() -> Option<PathBuf> {
    let directory = current_module_path()?.parent()?.to_path_buf();
    let preferred = directory.join(PADE_EXECUTABLE);
    if preferred.is_file() {
        return Some(preferred);
    }
    std::fs::read_dir(&directory)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .find(|path| {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        })
}

/// This DLL's full path, from the module handle captured in [`DllMain`].
fn current_module_path() -> Option<PathBuf> {
    let module = HMODULE(DLL_INSTANCE.load(Ordering::SeqCst));
    if module.0.is_null() {
        return None;
    }
    let mut buffer = [0u16; MAXIMUM_MODULE_PATH_UNITS];
    // SAFETY: `buffer` is writable for its whole length and `module` was found by the caller.
    let length = usize::try_from(unsafe { GetModuleFileNameW(Some(module), &mut buffer) }).ok()?;
    let is_unusable_length = length == 0 || length >= buffer.len();
    if is_unusable_length {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(
        buffer.get(..length)?,
    )))
}

/// UTF-16, NUL-terminated, for passing a Rust string to a `PCWSTR` Win32 arg.
fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Whether the app has turned the menu off. PADE writes `HKCU\Software\PADE`
/// `ContextMenu` = `0` when the toggle is off (and `1`, or leaves it absent, when
/// on); we treat only an explicit `0` as hidden. Read fresh on every menu build so a
/// toggle takes effect at once. Any read error falls back to shown.
fn is_context_menu_hidden() -> bool {
    let mut value: u32 = 1;
    let mut size = u32::try_from(size_of::<u32>()).unwrap_or(FALLBACK_DWORD_SIZE);
    // SAFETY: every pointer refers to a local that lives across the call.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\PADE"),
            w!("ContextMenu"),
            RRF_RT_REG_DWORD,
            None,
            Some(std::ptr::from_mut(&mut value).cast::<c_void>()),
            Some(std::ptr::from_mut(&mut size)),
        )
    };
    status == ERROR_SUCCESS && value == 0
}

// ---------------------------------------------------------------------------
// Class factory + DLL exports (the in-proc COM server contract).
// ---------------------------------------------------------------------------

#[implement(IClassFactory)]
struct OpenInPadeFactory;

impl IClassFactory_Impl for OpenInPadeFactory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<'_, IUnknown>,
        interface_id: *const GUID,
        object: *mut *mut c_void,
    ) -> Result<()> {
        if !outer.is_null() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let command: IExplorerCommand = OpenInPadeCommand::new().into();
        // SAFETY: `query` is QueryInterface: checks the IID, AddRefs, writes `object`.
        unsafe { command.query(interface_id, object).ok() }
    }

    fn LockServer(&self, lock: BOOL) -> Result<()> {
        if lock.as_bool() {
            DLL_REFERENCES.fetch_add(1, Ordering::SeqCst);
        } else {
            DLL_REFERENCES.fetch_sub(1, Ordering::SeqCst);
        }
        Ok(())
    }
}

/// Captures this DLL's module handle so [`current_module_path`] can locate the
/// neighbouring `pade.exe`. Windows calls this on load/unload.
#[unsafe(no_mangle)]
pub extern "system" fn DllMain(instance: HINSTANCE, reason: u32, _reserved: *mut c_void) -> BOOL {
    let is_process_attach = reason == DLL_PROCESS_ATTACH;
    if is_process_attach {
        DLL_INSTANCE.store(instance.0, Ordering::SeqCst);
    }
    BOOL(1)
}

/// Hands Explorer our [`IClassFactory`] for [`CLSID_OPEN_IN_PADE`].
///
/// # Safety
/// Per the COM `DllGetClassObject` contract `class_id` / `interface_id` must point
/// to valid [`GUID`]s and `object` to a valid `*mut *mut c_void` out-parameter.
#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllGetClassObject(
    class_id: *const GUID,
    interface_id: *const GUID,
    object: *mut *mut c_void,
) -> HRESULT {
    if object.is_null() {
        return E_POINTER;
    }
    // SAFETY: the caller passed a valid out-pointer for the object.
    unsafe { *object = null_mut() };
    let has_null_pointer = class_id.is_null() || interface_id.is_null();
    if has_null_pointer {
        return E_POINTER;
    }
    // SAFETY: the caller passed a valid class-id pointer.
    let is_other_class = unsafe { *class_id } != CLSID_OPEN_IN_PADE;
    if is_other_class {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = OpenInPadeFactory.into();
    // SAFETY: `object` and `interface_id` are the caller's valid COM pointers.
    unsafe { factory.query(interface_id, object) }
}

/// COM may unload this DLL only when no objects and no server locks remain.
#[unsafe(no_mangle)]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    let is_unreferenced = DLL_REFERENCES.load(Ordering::SeqCst) == 0;
    if is_unreferenced { S_OK } else { S_FALSE }
}
