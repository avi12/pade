//! Where Google sends the browser back: a listener on 127.0.0.1, on a port the
//! system picks, open for one sign-in. Only a request carrying that sign-in's
//! `state` counts; the wait is bounded and can be cancelled.

use std::io::{self, ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::calendar::auth::redirect::{redirect_of, Redirect, RedirectUri};
use crate::calendar::auth::secret::{AuthorizationCode, SignInState};

const ACCEPT_PAUSE: Duration = Duration::from_millis(100);
/// How long one connection has to send its request.
const REQUEST_WAIT: Duration = Duration::from_secs(2);
const MAXIMUM_REQUEST_BYTES: usize = 16 * 1024;
const READ_CHUNK_BYTES: usize = 1024;
const HEADERS_END: &[u8] = b"\r\n\r\n";
const ANSWERED_STATUS: &str = "200 OK";
const IGNORED_STATUS: &str = "404 Not Found";
const ANSWERED_PAGE: &str = "You can close this tab and go back to PADE";
const IGNORED_PAGE: &str = "Nothing here";

/// Why the wait ended without a code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::calendar) enum WaitError {
    Cancelled,
    TimedOut,
    /// The user, or an administrator's policy, said no.
    Declined,
    Listener,
}

fn read_request(stream: &mut TcpStream) -> io::Result<String> {
    // Windows hands an accepted socket the listener's non-blocking mode.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(REQUEST_WAIT))?;
    let started = Instant::now();
    let mut request = Vec::new();
    let mut chunk = [0; READ_CHUNK_BYTES];
    while !request
        .windows(HEADERS_END.len())
        .any(|part| part == HEADERS_END)
    {
        let is_too_much = request.len() > MAXIMUM_REQUEST_BYTES || started.elapsed() > REQUEST_WAIT;
        if is_too_much {
            return Err(io::Error::from(ErrorKind::InvalidData));
        }

        let read = stream.read(&mut chunk)?;
        let is_closed = read == 0;
        if is_closed {
            break;
        }

        request.extend(chunk.iter().take(read));
    }
    Ok(String::from_utf8_lossy(&request).into_owned())
}

fn answer(stream: &mut TcpStream, status: &str, page: &str) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{page}",
        page.len()
    )?;
    stream.flush()
}

/// Read one connection and answer it. One that fails is just not the answer.
fn serve(mut stream: TcpStream, state: &SignInState) -> Option<Redirect> {
    let request = read_request(&mut stream).ok()?;
    let redirect = redirect_of(&request, state);
    let (status, page) = if redirect.is_some() {
        (ANSWERED_STATUS, ANSWERED_PAGE)
    } else {
        (IGNORED_STATUS, IGNORED_PAGE)
    };
    if let Err(error) = answer(&mut stream, status, page) {
        eprintln!("[pade] calendar: the browser got no page: {}", error.kind());
    }
    redirect
}

pub(in crate::calendar) struct Loopback {
    listener: TcpListener,
    port: u16,
}

impl Loopback {
    pub(in crate::calendar) fn bind() -> Result<Self, WaitError> {
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| WaitError::Listener)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| WaitError::Listener)?;
        let port = listener
            .local_addr()
            .map_err(|_| WaitError::Listener)?
            .port();
        Ok(Self { listener, port })
    }

    pub(in crate::calendar) fn redirect_uri(&self) -> RedirectUri {
        RedirectUri::on_port(self.port)
    }

    /// Block until the code arrives, `wait` runs out or `is_cancelled` is set.
    pub(in crate::calendar) fn wait_for_code(
        &self,
        state: &SignInState,
        wait: Duration,
        is_cancelled: &AtomicBool,
    ) -> Result<AuthorizationCode, WaitError> {
        let started = Instant::now();
        loop {
            if is_cancelled.load(Ordering::Relaxed) {
                return Err(WaitError::Cancelled);
            }
            let is_out_of_time = started.elapsed() >= wait;
            if is_out_of_time {
                return Err(WaitError::TimedOut);
            }

            match self.listener.accept() {
                Ok((stream, _)) => match serve(stream, state) {
                    Some(Redirect::Code(code)) => return Ok(code),
                    Some(Redirect::Declined) => return Err(WaitError::Declined),
                    None => {}
                },
                Err(error) if error.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(ACCEPT_PAUSE);
                }
                Err(_) => return Err(WaitError::Listener),
            }
        }
    }
}
