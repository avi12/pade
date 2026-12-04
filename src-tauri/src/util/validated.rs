//! Values checked where they enter the backend - the Rust side of the frontend's
//! zod schemas (`lib/validate.ts`). Serde builds each one only through its
//! check, so a command parameter or a parsed payload of one of these types
//! needs no second look further in.

#![expect(
    dead_code,
    reason = "adopted module by module; removed with the last one"
)]

use crate::util::{MAXIMUM_PATH_BYTES, MAXIMUM_SESSION_ID_BYTES};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

/// Mirrors `MAXIMUM_PROJECT_NAME_LENGTH` in `lib/validate.ts`.
const MAXIMUM_PROJECT_NAME_CHARACTERS: usize = 100;
/// The characters a folder name can't hold, as `ProjectName` refuses them.
const PATH_CHARACTERS: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
/// A commit named by anything from git's shortest abbreviation to a full SHA-256.
const COMMIT_SHA_CHARACTERS: std::ops::RangeInclusive<usize> = 4..=64;

/// Why a value was refused at the boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    Empty,
    TooLong,
    ForbiddenCharacter,
    EscapesItsFolder,
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Empty => "the value is empty",
            Self::TooLong => "the value is too long",
            Self::ForbiddenCharacter => "the value holds a character it can't",
            Self::EscapesItsFolder => "the path leaves its folder",
        })
    }
}

/// A string type that only its check can build.
macro_rules! validated_text {
    ($(#[$meta:meta])* $name:ident, $check:ident) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub(crate) struct $name(String);

        impl $name {
            pub(crate) fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = Refusal;

            fn try_from(value: String) -> Result<Self, Refusal> {
                $check(&value)?;
                Ok(Self(value))
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(&self.0)
            }
        }
    };
}

fn check_text(value: &str, maximum_bytes: usize) -> Result<(), Refusal> {
    if value.trim().is_empty() {
        return Err(Refusal::Empty);
    }
    if value.len() > maximum_bytes {
        return Err(Refusal::TooLong);
    }
    if value.contains('\0') {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

fn check_path(value: &str) -> Result<(), Refusal> {
    check_text(value, MAXIMUM_PATH_BYTES)
}

fn check_relative_path(value: &str) -> Result<(), Refusal> {
    check_path(value)?;
    let stays_inside = Path::new(value)
        .components()
        .all(|component| matches!(component, Component::Normal(_) | Component::CurDir));
    if stays_inside {
        Ok(())
    } else {
        Err(Refusal::EscapesItsFolder)
    }
}

/// An id that is safe as a registry key and as a file stem.
fn check_identifier(value: &str) -> Result<(), Refusal> {
    check_text(value, MAXIMUM_SESSION_ID_BYTES)?;
    let has_forbidden_character = value
        .chars()
        .any(|character| character.is_control() || PATH_CHARACTERS.contains(&character));
    if has_forbidden_character || value.starts_with('.') {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

fn check_commit_sha(value: &str) -> Result<(), Refusal> {
    let is_commit_sha = COMMIT_SHA_CHARACTERS.contains(&value.len())
        && value.bytes().all(|byte| byte.is_ascii_hexdigit());
    if is_commit_sha {
        Ok(())
    } else {
        Err(Refusal::ForbiddenCharacter)
    }
}

fn check_project_name(value: &str) -> Result<(), Refusal> {
    check_text(value, MAXIMUM_PATH_BYTES)?;
    if value.chars().count() > MAXIMUM_PROJECT_NAME_CHARACTERS {
        return Err(Refusal::TooLong);
    }
    let has_path_character = value
        .chars()
        .any(|character| character.is_control() || PATH_CHARACTERS.contains(&character));
    let is_dot_folder = value == "." || value == "..";
    if has_path_character || is_dot_folder {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

validated_text!(
    /// A path, or a program given by path or name: not blank, bounded, no NUL.
    PathText,
    check_path
);
validated_text!(
    /// A path that stays inside whatever folder it is joined to.
    RelativePath,
    check_relative_path
);
validated_text!(
    /// A PADE session or agent conversation id.
    Identifier,
    check_identifier
);
validated_text!(
    /// A commit's hexadecimal name.
    CommitSha,
    check_commit_sha
);
validated_text!(
    /// A new project or workspace folder's name.
    ProjectName,
    check_project_name
);

impl AsRef<Path> for PathText {
    fn as_ref(&self) -> &Path {
        Path::new(&self.0)
    }
}

impl AsRef<Path> for RelativePath {
    fn as_ref(&self) -> &Path {
        Path::new(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use crate::util::validated::{CommitSha, Identifier, PathText, ProjectName, RelativePath};

    fn parsed<Value: serde::de::DeserializeOwned>(text: &str) -> Option<Value> {
        serde_json::from_value(serde_json::Value::String(text.to_string())).ok()
    }

    #[test]
    fn deserializing_runs_the_check() {
        assert!(parsed::<PathText>(r"C:\repositories\project").is_some());
        assert!(parsed::<PathText>("  ").is_none());
        assert!(parsed::<PathText>("a\0b").is_none());
    }

    #[test]
    fn a_relative_path_cannot_leave_its_folder() {
        assert!(parsed::<RelativePath>("src/main.rs").is_some());
        assert!(parsed::<RelativePath>("../secret").is_none());
        assert!(parsed::<RelativePath>(r"C:\secret").is_none());
    }

    #[test]
    fn an_identifier_is_never_a_path() {
        assert!(parsed::<Identifier>("9f1c-4a2b").is_some());
        assert!(parsed::<Identifier>("a/b").is_none());
        assert!(parsed::<Identifier>("..").is_none());
    }

    #[test]
    fn commits_and_project_names_have_their_own_shapes() {
        assert!(parsed::<CommitSha>("2e4f37e1").is_some());
        assert!(parsed::<CommitSha>("HEAD").is_none());
        assert!(parsed::<ProjectName>("brave-otter").is_some());
        assert!(parsed::<ProjectName>("a:b").is_none());
    }
}
