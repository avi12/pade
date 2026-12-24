//! What connecting leaves behind: the refresh token, sealed with Windows' data
//! protection in one file under PADE's data folder. The client is not kept: it
//! stays in the user's `.env` file (`client`).

use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::calendar::auth::secret::RefreshToken;
use crate::util::{pade_data_directory, write_atomically};

const GRANT_DIRECTORY_NAME: &str = "google-calendar";
const GRANT_FILE_NAME: &str = "grant.bin";

/// The user's consent, as Google hands it out.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::calendar) struct Grant {
    pub(in crate::calendar) refresh_token: RefreshToken,
}

/// What is on disk.
pub(in crate::calendar) enum Stored {
    Nothing,
    /// A file this user can't open, or that no longer holds a grant.
    Damaged,
    Grant(Grant),
}

/// Where the grant is kept.
#[derive(Debug)]
pub(in crate::calendar) struct GrantStore(PathBuf);

impl GrantStore {
    /// The one under PADE's data folder.
    pub(in crate::calendar) fn of_this_user() -> Option<Self> {
        pade_data_directory().map(|directory| Self(directory.join(GRANT_DIRECTORY_NAME)))
    }

    fn file(&self) -> PathBuf {
        self.0.join(GRANT_FILE_NAME)
    }

    /// Whether anything is kept, without opening it.
    pub(in crate::calendar) fn is_kept(&self) -> bool {
        self.file().exists()
    }

    pub(in crate::calendar) fn load(&self) -> Stored {
        let sealed = match std::fs::read(self.file()) {
            Ok(sealed) => sealed,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Stored::Nothing,
            Err(_) => return Stored::Damaged,
        };
        data_protection::unprotect(&sealed)
            .ok()
            .and_then(|plain| serde_json::from_slice(&plain).ok())
            .map_or(Stored::Damaged, Stored::Grant)
    }

    pub(in crate::calendar) fn save(&self, grant: &Grant) -> io::Result<()> {
        let plain = serde_json::to_vec(grant).map_err(io::Error::other)?;
        let sealed = data_protection::protect(&plain)
            .map_err(|error| io::Error::other(format!("{error:?}")))?;
        std::fs::create_dir_all(&self.0)?;
        write_atomically(&self.file(), &sealed)
    }

    /// Remove everything kept; nothing there is already removed.
    pub(in crate::calendar) fn delete(&self) -> io::Result<()> {
        match std::fs::remove_dir_all(&self.0) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    #[cfg(test)]
    pub(in crate::calendar) fn in_directory(directory: PathBuf) -> Self {
        Self(directory)
    }
}

#[cfg(test)]
mod tests {
    use crate::calendar::auth::grant::*;
    #[cfg(windows)]
    use crate::calendar::auth::secret::Expose;

    #[cfg(windows)]
    #[test]
    fn a_grant_is_sealed_on_disk_and_deleted_whole() {
        let directory =
            std::env::temp_dir().join(format!("pade-calendar-grant-{}", std::process::id()));
        let store = GrantStore::in_directory(directory.clone());
        assert!(matches!(store.load(), Stored::Nothing));
        assert!(!store.is_kept());

        let refresh_token =
            RefreshToken::try_from(String::from("a-refresh-token")).expect("a token");
        store.save(&Grant { refresh_token }).expect("saved");
        let sealed = std::fs::read(store.file()).expect("a file");
        assert!(!String::from_utf8_lossy(&sealed).contains("a-refresh-token"));
        let Stored::Grant(loaded) = store.load() else {
            unreachable!("the grant was just saved")
        };
        assert_eq!(loaded.refresh_token.expose(), "a-refresh-token");

        std::fs::write(store.file(), b"damaged").expect("overwritten");
        assert!(matches!(store.load(), Stored::Damaged));

        store.delete().expect("deleted");
        assert!(!directory.exists());
        store.delete().expect("nothing to delete");
    }
}
