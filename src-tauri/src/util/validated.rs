//! Values checked where they enter the backend - the Rust side of the frontend's
//! zod schemas (`lib/validate.ts`). Serde builds each one only through its
//! check, so a command parameter or a parsed payload of one of these types
//! needs no second look further in.

#![expect(
    dead_code,
    reason = "adopted module by module; removed with the last one"
)]

use crate::util::{MAXIMUM_PATH_BYTES, MAXIMUM_SESSION_ID_BYTES};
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

/// For the checks whose own refusals are fixed sentences, so `?` mixes the two.
impl From<Refusal> for &'static str {
    fn from(refusal: Refusal) -> Self {
        match refusal {
            Refusal::Empty => "the value is empty",
            Refusal::TooLong => "the value is too long",
            Refusal::ForbiddenCharacter => "the value holds a character it can't",
            Refusal::EscapesItsFolder => "the path leaves its folder",
        }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str((*self).into())
    }
}

/// A string type that only its check can build, any refusal reading as the
/// check's own words. The plain form is an argument that only comes in, read as a
/// `str`; `@shared` is a value that also goes back out and keys collections.
/// Further derives are the caller's, so a secret opts out of `Debug`.
macro_rules! checked_text {
    (@newtype $(#[$meta:meta])* $visibility:vis $name:ident, $check:expr) => {
        $(#[$meta])*
        #[derive(serde::Deserialize)]
        #[serde(try_from = "String")]
        $visibility struct $name(String);

        impl TryFrom<String> for $name {
            type Error = String;

            fn try_from(value: String) -> Result<Self, String> {
                $check(value.as_str()).map_err(|refusal| refusal.to_string())?;
                Ok(Self(value))
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }
    };
    (@shared $(#[$meta:meta])* $visibility:vis $name:ident, $check:expr) => {
        $crate::util::validated::checked_text!(
            @newtype
            $(#[$meta])*
            #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
            $visibility $name, $check
        );

        impl $name {
            #[must_use]
            $visibility fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(&self.0)
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(&self.0)
            }
        }
    };
    ($(#[$meta:meta])* $name:ident, $check:expr) => {
        $crate::util::validated::checked_text!(@newtype $(#[$meta])* pub(crate) $name, $check);

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }

        impl std::ops::Deref for $name {
            type Target = str;

            fn deref(&self) -> &str {
                &self.0
            }
        }
    };
}
pub(crate) use checked_text;

/// Refuse `value` when it is longer than `maximum_bytes`.
pub(crate) fn check_length(value: &str, maximum_bytes: usize) -> Result<(), Refusal> {
    if value.len() > maximum_bytes {
        return Err(Refusal::TooLong);
    }
    Ok(())
}

/// Text of at most `maximum_bytes` that may be empty but never holds a NUL.
fn check_bounded_optional_text(value: &str, maximum_bytes: usize) -> Result<(), Refusal> {
    check_length(value, maximum_bytes)?;
    if value.contains('\0') {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

/// Text of at most `maximum_bytes` that says something.
pub(crate) fn check_bounded_text(value: &str, maximum_bytes: usize) -> Result<(), Refusal> {
    if value.trim().is_empty() {
        return Err(Refusal::Empty);
    }
    check_bounded_optional_text(value, maximum_bytes)
}

/// Path-sized text that may be empty.
pub(crate) fn check_optional_text(value: &str) -> Result<(), Refusal> {
    check_bounded_optional_text(value, MAXIMUM_PATH_BYTES)
}

/// Path-sized text that says something.
pub(crate) fn check_text(value: &str) -> Result<(), Refusal> {
    check_bounded_text(value, MAXIMUM_PATH_BYTES)
}

fn check_relative_path(value: &str) -> Result<(), Refusal> {
    check_text(value)?;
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
pub(crate) fn check_identifier(value: &str) -> Result<(), Refusal> {
    check_bounded_text(value, MAXIMUM_SESSION_ID_BYTES)?;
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
    check_text(value)?;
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

checked_text!(
    @shared
    /// A path, or a program given by path or name: not blank, bounded, no NUL.
    pub(crate) PathText,
    check_text
);
checked_text!(
    @shared
    /// A path that stays inside whatever folder it is joined to.
    pub(crate) RelativePath,
    check_relative_path
);
checked_text!(
    @shared
    /// A PADE session or agent conversation id.
    pub(crate) Identifier,
    check_identifier
);
checked_text!(
    @shared
    /// A commit's hexadecimal name.
    pub(crate) CommitSha,
    check_commit_sha
);
checked_text!(
    @shared
    /// A new project or workspace folder's name.
    pub(crate) ProjectName,
    check_project_name
);
checked_text!(
    /// Text a field may leave empty, which means none in particular.
    #[derive(Debug, Clone)]
    OptionalText,
    check_optional_text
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
    use crate::util::validated::{
        CommitSha, Identifier, OptionalText, PathText, ProjectName, RelativePath,
    };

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
    fn optional_text_may_be_empty_but_never_holds_a_nul() {
        assert!(parsed::<OptionalText>("").is_some());
        assert!(parsed::<OptionalText>("a\0b").is_none());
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
