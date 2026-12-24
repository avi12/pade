//! Every id, code and token of the sign-in, each its own type that only a check
//! can build (`util::validated`). None has `Debug` or `Display`, so none can
//! reach a log; the one way to the text is [`Expose`].

use crate::util::validated::{check_length, checked_text, Refusal};

/// Longer than any code, token or secret Google hands out.
const MAXIMUM_SECRET_BYTES: usize = 4096;

/// Non-empty, bounded and visible ASCII, which is all Google's values are.
fn check_secret(value: &str) -> Result<(), Refusal> {
    if value.is_empty() {
        return Err(Refusal::Empty);
    }
    check_length(value, MAXIMUM_SECRET_BYTES)?;
    let is_visible = value.bytes().all(|byte| byte.is_ascii_graphic());
    if !is_visible {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

/// The one way to a value's text, for the request or the check that needs it.
pub(in crate::calendar) trait Expose {
    fn expose(&self) -> &str;
}

macro_rules! secret_types {
    ($($(#[$meta:meta])* $name:ident),+ $(,)?) => {$(
        checked_text!(
            @newtype
            $(#[$meta])*
            #[derive(Clone, serde::Serialize)]
            #[serde(into = "String")]
            pub(crate) $name,
            check_secret
        );

        impl Expose for $name {
            fn expose(&self) -> &str {
                &self.0
            }
        }
    )+};
}

secret_types!(
    /// The OAuth client's id.
    ClientId,
    /// The OAuth client's secret.
    ClientSecret,
    /// What Google redirects with, spent once.
    AuthorizationCode,
    /// PKCE's proof that the exchange comes from whoever started the sign-in.
    CodeVerifier,
    /// Returned unchanged by Google, so only this sign-in's answer is taken.
    SignInState,
    /// The lasting consent; the one value PADE stores.
    RefreshToken,
    /// Good for about an hour, used once and never stored.
    AccessToken,
);

#[cfg(test)]
mod tests {
    use crate::calendar::auth::secret::*;

    #[test]
    fn blank_spaced_or_oversized_values_are_refused() {
        assert!(ClientId::try_from(String::from("an-id")).is_ok());
        for value in [
            String::new(),
            String::from("an id"),
            String::from("line\nbreak"),
            "a".repeat(MAXIMUM_SECRET_BYTES + 1),
        ] {
            assert!(ClientId::try_from(value).is_err());
        }
    }
}
