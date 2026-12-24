//! The loopback address Google redirects the browser back to, and the query it
//! comes back with, as a type only this sign-in's answer can build.

use std::net::Ipv4Addr;

use serde::Serialize;

use crate::calendar::auth::secret::{AuthorizationCode, Expose, SignInState};
use crate::util::percent_decode;

/// `http://127.0.0.1:port`, built only from a port.
#[derive(Serialize)]
pub(in crate::calendar) struct RedirectUri(String);

impl RedirectUri {
    pub(in crate::calendar) fn on_port(port: u16) -> Self {
        Self(format!("http://{}:{port}", Ipv4Addr::LOCALHOST))
    }

    #[cfg(test)]
    pub(in crate::calendar) fn expose(&self) -> &str {
        &self.0
    }
}

/// What Google said.
pub(in crate::calendar) enum Redirect {
    Code(AuthorizationCode),
    /// The user, or an administrator's policy, said no.
    Declined,
}

fn parameter<'query>(query: &'query str, name: &str) -> Option<&'query str> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find_map(|(found, value)| (found == name).then_some(value))
}

/// The redirect in a request, as `GET <target> HTTP/1.1`; `None` for anything
/// but this sign-in's answer.
pub(in crate::calendar) fn redirect_of(request: &str, state: &SignInState) -> Option<Redirect> {
    let mut line = request.lines().next()?.split(' ');
    let is_get = line.next() == Some("GET");
    let (_, query) = line.next()?.split_once('?')?;
    let is_ours = is_get && parameter(query, "state") == Some(state.expose());
    if !is_ours {
        return None;
    }
    if parameter(query, "error").is_some() {
        return Some(Redirect::Declined);
    }

    let code = percent_decode(parameter(query, "code")?)?;
    AuthorizationCode::try_from(code).ok().map(Redirect::Code)
}

#[cfg(test)]
mod tests {
    use crate::calendar::auth::redirect::*;

    fn state() -> SignInState {
        SignInState::try_from(String::from("ours")).expect("a state")
    }

    fn redirect(target: &str) -> Option<Redirect> {
        redirect_of(&format!("GET {target} HTTP/1.1\r\n"), &state())
    }

    #[test]
    fn only_this_sign_ins_answer_is_read() {
        assert!(matches!(
            redirect("/?state=ours&code=4%2Fa-code"),
            Some(Redirect::Code(code)) if code.expose() == "4/a-code"
        ));
        assert!(matches!(
            redirect("/?error=access_denied&state=ours"),
            Some(Redirect::Declined)
        ));
        for target in [
            "/?code=a&state=another",
            "/?code=a",
            "/?state=ours",
            "/?state=ours&code=",
            "/?state=ours&code=%2",
            "/favicon.ico",
        ] {
            assert!(redirect(target).is_none(), "{target}");
        }
        assert!(redirect_of("POST /?state=ours&code=a HTTP/1.1", &state()).is_none());
    }
}
