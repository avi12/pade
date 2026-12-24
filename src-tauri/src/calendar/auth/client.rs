//! The OAuth client of the user's own Google Cloud project, from two keys of a
//! `.env` file in PADE's settings folder. PADE ships none and copies neither.
//! The file is read afresh each time, so an edit needs no restart.

use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::{Serialize, Serializer};

use crate::calendar::auth::secret::{ClientId, ClientSecret};
use crate::workspace::store::config_directory;

const FILE_NAME: &str = ".env";
/// The repository root, whose `.env` a debug build also takes.
#[cfg(debug_assertions)]
const REPOSITORY_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
/// Far more than two keys and their comments take.
const MAXIMUM_FILE_BYTES: u64 = 64 * 1024;
const BYTE_ORDER_MARK: char = '\u{feff}';
const COMMENT: char = '#';
const QUOTES: [char; 2] = ['"', '\''];

pub(in crate::calendar) struct Client {
    pub(in crate::calendar) client_id: ClientId,
    pub(in crate::calendar) client_secret: ClientSecret,
}

/// The two keys read, written to a window by their `.env` names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClientKey {
    ClientId,
    ClientSecret,
}

impl ClientKey {
    const fn name(self) -> &'static str {
        match self {
            Self::ClientId => "PADE_GOOGLE_CLIENT_ID",
            Self::ClientSecret => "PADE_GOOGLE_CLIENT_SECRET",
        }
    }
}

impl Serialize for ClientKey {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.name())
    }
}

/// The keys that are unset or unusable.
pub(in crate::calendar) type MissingKeys = Vec<ClientKey>;

/// A value as written after `=`: quoted up to its closing quote, else up to a
/// comment. Anything else after a closing quote, or no closing quote, is no
/// value.
fn unquoted(written: &str) -> Option<&str> {
    let written = written.trim();
    let quoted = QUOTES
        .into_iter()
        .find_map(|quote| Some((quote, written.strip_prefix(quote)?)));
    let Some((quote, rest)) = quoted else {
        let end = written
            .match_indices(COMMENT)
            .map(|(index, _)| index)
            .find(|&index| written[..index].ends_with(char::is_whitespace))
            .unwrap_or(written.len());
        let is_all_comment = written.starts_with(COMMENT);
        return (!is_all_comment).then(|| written[..end].trim_end());
    };

    let (value, after) = rest.split_once(quote)?;
    let after = after.trim_start();
    let is_clean_end = after.is_empty() || after.starts_with(COMMENT);
    is_clean_end.then_some(value)
}

/// The value the file's text gives `key`; the last line naming it wins.
fn value_of(text: &str, key: &str) -> Option<String> {
    text.trim_start_matches(BYTE_ORDER_MARK)
        .lines()
        .filter_map(|line| line.split_once('='))
        .rfind(|(name, _)| name.trim() == key)
        .and_then(|(_, written)| unquoted(written))
        .filter(|value| !value.is_empty())
        .map(String::from)
}

/// The client from these files' texts, an earlier one winning key by key.
fn client_from(texts: &[String]) -> Result<Client, MissingKeys> {
    let value = |key: ClientKey| texts.iter().find_map(|text| value_of(text, key.name()));
    let client_id = value(ClientKey::ClientId).and_then(|text| ClientId::try_from(text).ok());
    let client_secret =
        value(ClientKey::ClientSecret).and_then(|text| ClientSecret::try_from(text).ok());
    match (client_id, client_secret) {
        (Some(client_id), Some(client_secret)) => Ok(Client {
            client_id,
            client_secret,
        }),
        (client_id, client_secret) => Err([
            (client_id.is_none(), ClientKey::ClientId),
            (client_secret.is_none(), ClientKey::ClientSecret),
        ]
        .into_iter()
        .filter_map(|(is_missing, key)| is_missing.then_some(key))
        .collect()),
    }
}

/// A file's text; no file is simply none. Only the kind of a failure is logged.
fn read(path: &Path) -> Option<String> {
    let mut text = String::new();
    let outcome =
        File::open(path).and_then(|file| file.take(MAXIMUM_FILE_BYTES).read_to_string(&mut text));
    match outcome {
        Ok(_) => Some(text),
        Err(error) => {
            let is_worth_telling = error.kind() != ErrorKind::NotFound;
            if is_worth_telling {
                eprintln!("[pade] calendar: could not read a .env: {}", error.kind());
            }
            None
        }
    }
}

/// Where the keys are looked for, the first winning.
fn files() -> impl Iterator<Item = PathBuf> {
    let settings = config_directory().ok();
    #[cfg(debug_assertions)]
    let repository = Some(PathBuf::from(REPOSITORY_ROOT));
    #[cfg(not(debug_assertions))]
    let repository = None::<PathBuf>;
    [settings, repository]
        .into_iter()
        .flatten()
        .map(|directory| directory.join(FILE_NAME))
}

/// The client as this user set it.
pub(in crate::calendar) fn client_of_this_user() -> Result<Client, MissingKeys> {
    let texts: Vec<String> = files().filter_map(|path| read(&path)).collect();
    client_from(&texts)
}

#[cfg(test)]
mod tests {
    use crate::calendar::auth::client::*;
    use crate::calendar::auth::secret::Expose;

    fn id_of(text: &str) -> Option<String> {
        value_of(text, ClientKey::ClientId.name())
    }

    #[test]
    fn the_keys_survive_a_byte_order_mark_crlf_quotes_and_comments() {
        let text = "\u{feff}PADE_GOOGLE_CLIENT_ID = \"an#id\" # mine\r\n\
                    # PADE_GOOGLE_CLIENT_SECRET=commented-out\r\n\
                    PADE_GOOGLE_CLIENT_SECRET='a-secret'\r\n\
                    OTHER=ignored\r\n";
        assert_eq!(id_of(text).as_deref(), Some("an#id"));
        assert_eq!(
            value_of(text, ClientKey::ClientSecret.name()).as_deref(),
            Some("a-secret")
        );
        let unquoted = "PADE_GOOGLE_CLIENT_ID=a#b # a comment";
        assert_eq!(id_of(unquoted).as_deref(), Some("a#b"));
    }

    #[test]
    fn an_empty_broken_or_other_value_is_none() {
        for text in [
            "PADE_GOOGLE_CLIENT_ID=",
            "PADE_GOOGLE_CLIENT_ID= # later",
            "PADE_GOOGLE_CLIENT_ID=\"unclosed",
            "PADE_GOOGLE_CLIENT_ID=\"a\"b",
            "PADE_GOOGLE_CLIENT_IDS=a",
        ] {
            assert_eq!(id_of(text), None, "{text}");
        }
    }

    #[test]
    fn an_earlier_file_wins_unless_its_key_is_empty_and_missing_keys_are_named() {
        let settings = String::from("PADE_GOOGLE_CLIENT_ID=mine\nPADE_GOOGLE_CLIENT_SECRET=");
        let repository =
            String::from("PADE_GOOGLE_CLIENT_ID=other\nPADE_GOOGLE_CLIENT_SECRET=spare");
        let Ok(client) = client_from(&[settings.clone(), repository]) else {
            unreachable!("both keys are set across the files")
        };
        assert_eq!(client.client_id.expose(), "mine");
        assert_eq!(client.client_secret.expose(), "spare");
        assert_eq!(
            client_from(&[settings]).err(),
            Some(vec![ClientKey::ClientSecret])
        );
        assert_eq!(
            client_from(&[]).err(),
            Some(vec![ClientKey::ClientId, ClientKey::ClientSecret])
        );
    }
}
