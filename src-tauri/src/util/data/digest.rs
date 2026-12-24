//! Short, stable digests: the build fingerprints of PTY host copies and the
//! per-project keys that name PADE's per-project files.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

/// How many hex digits of a digest name a build or an instance.
const DIGEST_HEX_DIGITS: usize = 16;
/// The key stem for a launch directory with no name (a drive root).
const UNNAMED_INSTANCE: &str = "project";

/// The first hex digits of the sha256 of `bytes`. sha256 rather than std's
/// hasher, whose output may change between Rust releases - a key that moved
/// would orphan whatever was filed under the old one.
pub(crate) fn short_digest(bytes: &[u8]) -> String {
    let digest = crate::util::lowercase_hex(&Sha256::digest(bytes));
    digest
        .get(..DIGEST_HEX_DIGITS)
        .unwrap_or(&digest)
        .to_string()
}

/// The key for `directory`: its name (for a human reading the folder) plus a
/// stable digest of its lowercased path. One key per project names both its
/// PTY host instance and its IDE bridge file.
pub(crate) fn instance_key(directory: &Path) -> String {
    // Lowercased whole, name included: Windows paths ignore case, so two
    // spellings of one folder are one instance.
    let identity = PathBuf::from(directory.to_string_lossy().to_lowercase());
    let name = identity.file_name().map_or_else(
        || UNNAMED_INSTANCE.to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    format!(
        "{name}-{}",
        short_digest(identity.as_os_str().as_encoded_bytes())
    )
}

#[cfg(test)]
mod tests {
    use crate::util::data::digest::*;

    #[test]
    fn instance_keys_are_stable_and_case_blind() {
        let key = instance_key(Path::new(r"C:\Work\Pade"));
        assert_eq!(key, instance_key(Path::new(r"c:\work\pade")));
        assert!(key.starts_with("pade-"), "{key}");
        assert_ne!(key, instance_key(Path::new(r"C:\Work\Other")));
    }
}
