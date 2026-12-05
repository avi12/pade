use windows::core::PCWSTR;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

use crate::ProtectionError;

/// Which way the bytes go.
#[derive(Clone, Copy)]
enum Direction {
    Seal,
    Open,
}

pub(crate) fn protect(plain: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    transform(plain, Direction::Seal)
}

pub(crate) fn unprotect(sealed: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    transform(sealed, Direction::Open)
}

fn transform(input: &[u8], direction: Direction) -> Result<Vec<u8>, ProtectionError> {
    // The API takes a mutable pointer, so it gets its own copy.
    let mut owned = input.to_vec();
    let source = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(owned.len()).map_err(|_| ProtectionError::TooLarge)?,
        pbData: owned.as_mut_ptr(),
    };
    let mut result = CRYPT_INTEGER_BLOB::default();
    // SAFETY: `source` points at `owned`, which outlives the call and holds
    // `cbData` bytes; `result` is a valid out pointer; every optional argument
    // is absent and no prompt can be shown.
    let outcome = unsafe {
        match direction {
            Direction::Seal => CryptProtectData(
                &raw const source,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &raw mut result,
            ),
            Direction::Open => CryptUnprotectData(
                &raw const source,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &raw mut result,
            ),
        }
    };
    outcome.map_err(|_| ProtectionError::Refused)?;

    let length = usize::try_from(result.cbData).map_err(|_| ProtectionError::TooLarge)?;
    // SAFETY: on success `pbData` points at `cbData` bytes the API allocated.
    let output = unsafe { std::slice::from_raw_parts(result.pbData, length) }.to_vec();
    // SAFETY: `pbData` came from the API's `LocalAlloc` and is freed once, after
    // its last use above.
    unsafe {
        LocalFree(Some(HLOCAL(result.pbData.cast())));
    }
    Ok(output)
}
