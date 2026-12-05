//! Bytes sealed with Windows' Data Protection API: only the same Windows user
//! on the same machine can open them again.

// Rebuild when the shared target dir last served another checkout (.cargo/config.toml)
const _: Option<&str> = option_env!("PADE_CHECKOUT");

#[cfg(windows)]
mod windows_protection;

/// Why bytes could not be sealed or opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtectionError {
    /// The input is larger than the API can take.
    TooLarge,
    /// Windows refused: wrong user, another machine, or damaged bytes.
    Refused,
    /// The API exists only on Windows.
    Unsupported,
}

/// Seal `plain` to the signed in Windows user.
#[cfg(windows)]
pub fn protect(plain: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    windows_protection::protect(plain)
}

/// Open bytes [`protect`] sealed.
#[cfg(windows)]
pub fn unprotect(sealed: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    windows_protection::unprotect(sealed)
}

/// Without Windows nothing is stored, which is the safe answer.
#[cfg(not(windows))]
pub fn protect(_plain: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    Err(ProtectionError::Unsupported)
}

/// Without Windows nothing was ever sealed.
#[cfg(not(windows))]
pub fn unprotect(_sealed: &[u8]) -> Result<Vec<u8>, ProtectionError> {
    Err(ProtectionError::Unsupported)
}

#[cfg(all(test, windows))]
mod tests {
    use crate::{protect, unprotect, ProtectionError};

    #[test]
    fn sealed_bytes_open_again_and_hide_the_plain_ones() {
        let plain = b"a value nobody else should read";
        let sealed = protect(plain).expect("sealed");
        assert!(!sealed.windows(plain.len()).any(|part| part == plain));
        assert_eq!(unprotect(&sealed).expect("opened"), plain);
    }

    #[test]
    fn damaged_bytes_are_refused() {
        assert_eq!(unprotect(b"not sealed"), Err(ProtectionError::Refused));
    }
}
