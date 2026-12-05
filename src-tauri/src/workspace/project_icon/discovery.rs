//! Logos a project shows or names without any ecosystem declaring one: the
//! image heading its README, then files that say they are its logo.

mod named;
mod readme;
mod words;

pub(super) use named::named_logos;
pub(super) use readme::header_logo as readme_header_logo;
