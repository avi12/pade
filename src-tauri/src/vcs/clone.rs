//! `git clone` for the picker's Get started card.
//!
//! Shells out to the user's `git`, like the rest of `vcs`. Passwords are exposed
//! only through a short-lived askpass environment, never process arguments or
//! the saved remote.

use crate::util::off_worker;
use crate::util::off_worker_or_default;
use crate::util::validated::PathText;
use crate::util::validated::{check_optional_text, check_text, checked_text};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use tauri::Url;

use crate::util::{
    command, home_directory, is_on_path, percent_encode, since_unix_epoch, succeeds_within,
};
use crate::workspace::FolderName;

use crate::vcs::DEFAULT_REMOTE_NAME;

/// Is the `git` CLI available? Gates the picker's Clone tab - without git the
/// tab shows an install prompt instead of a clone form.
#[tauri::command]
pub(crate) async fn vcs_git_installed() -> bool {
    off_worker_or_default(move || is_on_path("git")).await
}

/// The private-key filenames `ssh` tries by default; any one present means SSH
/// auth stands a chance.
const SSH_KEY_NAMES: &[&str] = &["id_ed25519", "id_ecdsa", "id_rsa", "id_dsa"];

/// Does the user have an SSH private key? An `ssh://`/`git@` clone URL without
/// one can't authenticate, so the picker offers HTTPS credentials instead.
#[tauri::command]
pub(crate) async fn vcs_has_ssh_key() -> bool {
    let Some(home) = home_directory() else {
        return false;
    };
    let ssh_directory = home.join(".ssh");
    SSH_KEY_NAMES
        .iter()
        .any(|name| ssh_directory.join(name).is_file())
}

/// How long the reachability probe may spend before ADE calls the repository
/// unreachable. Prompts are already disabled, but a firewalled host can sit on
/// the TCP connection far longer than a live URL check is worth.
const PROBE_REMOTE_TIMEOUT: Duration = Duration::from_secs(10);

/// Is `url` a repository the current environment can actually reach - it
/// exists, and the user's auth (SSH key, credential manager) can see it?
/// Backs the picker's live URL check: the destination folder name auto-fills
/// only once the repository answers. Prompts are disabled and the wait is
/// bounded, so a private repo the user can't see (or a host that never
/// answers) reports unreachable instead of hanging.
// `async` + `spawn_blocking`: a network round-trip (bounded, but seconds) that
// must never run synchronously on the MAIN thread.
#[tauri::command]
pub(crate) async fn vcs_probe_remote(url: ProbedRemote) -> bool {
    let Some(url) = url.0.map(String::from) else {
        return false;
    };
    off_worker_or_default(move || probe_remote(&url)).await
}

/// The bounded `git ls-remote` behind [`vcs_probe_remote`].
fn probe_remote(url: &str) -> bool {
    let mut ls_remote = command("git");
    ls_remote.args([
        "ls-remote",
        "--exit-code",
        "--",
        url,
        crate::vcs::HEAD_REFERENCE,
    ]);
    crate::vcs::harden_git(&mut ls_remote);
    succeeds_within(ls_remote, PROBE_REMOTE_TIMEOUT)
}

/// The `host` and `path` of any supported clone URL - `https://host/path`,
/// `ssh://git@host/path`, or scp-like `git@host:path` - or `None` when the
/// shape isn't one of those.
fn host_and_path(url: &str) -> Option<(String, String)> {
    let without_user = |host: &str| {
        host.rsplit_once('@')
            .map_or_else(|| host.to_string(), |(_, bare)| bare.to_string())
    };
    for scheme in ["https://", "http://", "ssh://", "git://"] {
        if let Some(rest) = url.strip_prefix(scheme) {
            let (host, path) = rest.split_once('/')?;
            return Some((without_user(host), path.to_string()));
        }
    }
    // scp-like `git@github.com:org/repo.git` - a user@host before the colon.
    let (user_host, path) = url.split_once(':')?;
    user_host
        .contains('@')
        .then(|| (without_user(user_host), path.to_string()))
}

/// The longest clone URL accepted at the native boundary.
const MAXIMUM_CLONE_URL_LENGTH: usize = 2048;

/// The environment variable the askpass script reads the password from, so the
/// password never appears in a process argument.
const PASSWORD_ENVIRONMENT_VARIABLE: &str = "PADE_GIT_PASSWORD";

checked_text!(
    /// A repository URL over an authenticated transport: HTTPS, SSH, or
    /// scp-like SSH, with no secret inside.
    CloneUrl,
    check_clone_url
);
checked_text!(
    /// The user name an HTTPS clone signs in with.
    GitUsername,
    check_text
);
checked_text!(
    /// A password or access token, kept exactly as typed.
    GitSecret,
    check_secret
);

/// What the probe is asked about: a URL that can't be cloned is simply not
/// reachable, so it is no error.
#[derive(Deserialize)]
#[serde(from = "String")]
pub(crate) struct ProbedRemote(Option<CloneUrl>);

impl From<String> for ProbedRemote {
    fn from(url: String) -> Self {
        Self(CloneUrl::try_from(url).ok())
    }
}

fn check_clone_url(url: &str) -> Result<(), &'static str> {
    if is_valid_clone_url(url) {
        Ok(())
    } else {
        Err("repository URL must use HTTPS or SSH")
    }
}

fn check_secret(secret: &str) -> Result<(), &'static str> {
    if secret.is_empty() {
        return Err("the value is empty");
    }
    Ok(check_optional_text(secret)?)
}

/// Clone transports accepted at the native boundary. Plain HTTP and `git://`
/// provide no server authentication, so the backend refuses them even if a
/// compromised renderer bypasses the form schema.
fn is_valid_clone_url(url: &str) -> bool {
    let has_forbidden_character = url
        .chars()
        .any(|character| character.is_control() || character.is_whitespace());
    let is_rejected_url = has_forbidden_character || url.len() > MAXIMUM_CLONE_URL_LENGTH;
    if is_rejected_url {
        return false;
    }
    if let Ok(parsed) = Url::parse(url) {
        let secure_scheme = matches!(parsed.scheme(), "https" | "ssh");
        let has_host_and_path = parsed.host_str().is_some() && parsed.path() != "/";
        let has_embedded_secret = parsed.password().is_some()
            || (parsed.scheme() == "https" && !parsed.username().is_empty());
        return secure_scheme && has_host_and_path && !has_embedded_secret;
    }

    let Some((user_host, path)) = url.split_once(':') else {
        return false;
    };
    let Some((user, host)) = user_host.split_once('@') else {
        return false;
    };
    !user.is_empty() && !host.is_empty() && !path.is_empty()
}

/// The clean `https://host/path` form of `url` - what the saved remote and any
/// surfaced error carry when credentials were used for the clone itself.
fn https_url(url: &str) -> Option<String> {
    host_and_path(url).map(|(host, path)| format!("https://{host}/{path}"))
}

/// The HTTPS form with only the non-secret username included. Git obtains the
/// password through askpass, so it never appears in argv or `.git/config`.
fn authenticated_url(url: &str, username: &str) -> Option<String> {
    let (host, path) = host_and_path(url)?;
    let user = percent_encode(username, &[]);
    Some(format!("https://{user}@{host}/{path}"))
}

struct AskPass {
    path: PathBuf,
}

impl AskPass {
    fn create() -> Result<Self, String> {
        let suffix = since_unix_epoch().as_nanos();
        let extension = if cfg!(windows) { "cmd" } else { "sh" };
        let path = std::env::temp_dir().join(format!(
            "pade-git-askpass-{}-{suffix}.{extension}",
            std::process::id()
        ));
        let script = if cfg!(windows) {
            format!(
                "@echo off\r\n\"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -Command \"[Console]::Out.Write($env:{PASSWORD_ENVIRONMENT_VARIABLE})\"\r\n"
            )
        } else {
            format!("#!/bin/sh\nprintf '%s' \"${PASSWORD_ENVIRONMENT_VARIABLE}\"\n")
        };
        std::fs::write(&path, script).map_err(|error| error.to_string())?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            const OWNER_ONLY_MODE: u32 = 0o700;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(OWNER_ONLY_MODE))
                .map_err(|error| error.to_string())?;
        }
        Ok(Self { path })
    }
}

impl Drop for AskPass {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Clone `url` into `root\name` and hand back the new project path. With
/// credentials the clone runs over HTTPS; the remote is then re-pointed at the
/// credential-free URL so nothing secret lands in `.git/config`.
// `async` + `spawn_blocking`: a clone runs for as long as the network transfer
// takes - never on the MAIN thread, and too long for an async worker.
#[tauri::command]
pub(crate) async fn vcs_clone(
    url: CloneUrl,
    root: PathText,
    name: FolderName,
    username: Option<GitUsername>,
    password: Option<GitSecret>,
) -> Result<String, String> {
    let url = String::from(url);
    let root = String::from(root);
    let username = username.map(String::from);
    let password = password.map(String::from);
    off_worker(move || clone_repository(&url, &root, &name, username, password)).await
}

/// The credential handling + `git clone` behind [`vcs_clone`].
fn clone_repository(
    url: &str,
    root: &str,
    name: &FolderName,
    username: Option<String>,
    password: Option<String>,
) -> Result<String, String> {
    let destination = name.path_in(Path::new(root));
    claim_destination(&destination)?;

    let credentials = username.zip(password);
    let clone_url = match &credentials {
        Some((user, _)) => authenticated_url(url, user).ok_or(UNRECOGNIZED_URL_MESSAGE)?,
        None => url.to_string(),
    };

    let mut clone = command("git");
    clone
        .args(["-c", "credential.helper=", "clone", "--", &clone_url])
        .arg(&destination);
    crate::vcs::harden_git(&mut clone);
    let askpass = credentials
        .as_ref()
        .map(|(_, password)| arm_askpass(&mut clone, password))
        .transpose()?;
    let output = clone.output().map_err(|error| {
        let _ = std::fs::remove_dir_all(&destination);
        format!("failed to run git: {error}")
    })?;
    drop(askpass);

    let is_credentialed = credentials.is_some();
    if !output.status.success() {
        // The folder is this clone's own (see `claim_destination`), so
        // clearing it never touches another clone's.
        let _ = std::fs::remove_dir_all(&destination);
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if !is_credentialed {
            return Err(stderr);
        }
        return Err(stderr.replace(&clone_url, &https_url(url).unwrap_or_default()));
    }

    if is_credentialed {
        let clean_url = https_url(url).ok_or(UNRECOGNIZED_URL_MESSAGE)?;
        remove_credentials_from_remote(&destination, &clean_url)?;
    }
    Ok(destination.to_string_lossy().into_owned())
}

const UNRECOGNIZED_URL_MESSAGE: &str = "unrecognized repository URL";

/// Create the clone's folder, failing when it already exists: creating it is
/// the one atomic check, so two clones to one name cannot both pass an
/// exists-check, and a failing clone only ever deletes the folder it made.
/// Git clones into an empty folder as readily as into a missing one.
fn claim_destination(destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    std::fs::create_dir(destination).map_err(|error| {
        let is_taken = error.kind() == std::io::ErrorKind::AlreadyExists;
        if is_taken {
            return "that folder already exists - pick another name".to_string();
        }
        error.to_string()
    })
}

/// Point `clone` at a fresh askpass script that hands git `password` from the
/// environment. The returned guard deletes the script when dropped.
fn arm_askpass(clone: &mut Command, password: &str) -> Result<AskPass, String> {
    let askpass = AskPass::create()?;
    clone
        .env("GIT_ASKPASS", &askpass.path)
        .env("GIT_ASKPASS_REQUIRE", "force")
        .env(PASSWORD_ENVIRONMENT_VARIABLE, password);
    Ok(askpass)
}

/// Re-point a credentialed clone's remote at `clean_url` and confirm it stuck,
/// deleting the clone when either step fails so no username-bearing remote is
/// left behind in `.git/config`.
fn remove_credentials_from_remote(destination: &Path, clean_url: &str) -> Result<(), String> {
    let git_in_clone = |arguments: &[&str]| {
        command("git")
            .arg("-C")
            .arg(destination)
            .args(arguments)
            .output()
    };
    let discard_clone = || {
        let _ = std::fs::remove_dir_all(destination);
    };

    let sanitized = git_in_clone(&["remote", "set-url", DEFAULT_REMOTE_NAME, clean_url])
        .map_err(|error| format!("failed to sanitize cloned remote: {error}"))?;
    if !sanitized.status.success() {
        discard_clone();
        return Err("could not remove credentials from the cloned remote".into());
    }
    let stored = git_in_clone(&["remote", "get-url", DEFAULT_REMOTE_NAME])
        .map_err(|error| format!("failed to verify cloned remote: {error}"))?;
    let is_clean =
        stored.status.success() && String::from_utf8_lossy(&stored.stdout).trim() == clean_url;
    if !is_clean {
        discard_clone();
        return Err("could not verify the credential-free cloned remote".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::vcs::clone::{
        authenticated_url, claim_destination, host_and_path, https_url, is_valid_clone_url,
    };

    /// Two clones to one name: only the first gets the folder, so the second
    /// fails before git runs and never deletes the first's work.
    #[test]
    fn a_second_clone_to_one_name_is_refused() {
        let root = std::env::temp_dir().join(format!("pade-clone-claim-{}", std::process::id()));
        let destination = root.join("repository");
        assert!(claim_destination(&destination).is_ok());
        assert!(claim_destination(&destination).is_err());
        assert!(destination.is_dir());
        std::fs::remove_dir_all(&root).expect("clean up");
    }

    #[test]
    fn host_and_path_reads_the_three_supported_shapes() {
        for url in [
            "https://github.com/org/repo.git",
            "ssh://git@github.com/org/repo.git",
            "git://github.com/org/repo.git",
            "git@github.com:org/repo.git",
        ] {
            assert_eq!(
                host_and_path(url),
                Some(("github.com".into(), "org/repo.git".into())),
                "shape: {url}"
            );
        }
    }

    #[test]
    fn host_and_path_rejects_a_windows_path_and_a_bare_word() {
        assert_eq!(host_and_path(r"C:\repositories\repo"), None);
        assert_eq!(host_and_path("repo"), None);
    }

    #[test]
    fn clone_urls_require_an_authenticated_transport() {
        assert!(is_valid_clone_url("https://github.com/org/repo.git"));
        assert!(is_valid_clone_url("ssh://git@github.com/org/repo.git"));
        assert!(is_valid_clone_url("git@github.com:org/repo.git"));
        assert!(!is_valid_clone_url("http://github.com/org/repo.git"));
        assert!(!is_valid_clone_url("git://github.com/org/repo.git"));
        assert!(!is_valid_clone_url("https://token@github.com/org/repo.git"));
        assert!(!is_valid_clone_url(
            "https://github.com/org/repo.git\n--upload-pack=bad"
        ));
    }

    #[test]
    fn https_url_normalizes_an_ssh_remote() {
        assert_eq!(
            https_url("git@github.com:org/repo.git"),
            Some("https://github.com/org/repo.git".into())
        );
    }

    #[test]
    fn authenticated_url_keeps_the_password_out_of_argv() {
        assert_eq!(
            authenticated_url("git@github.com:org/repo.git", "me@corp.com"),
            Some("https://me%40corp.com@github.com/org/repo.git".into())
        );
    }
}
