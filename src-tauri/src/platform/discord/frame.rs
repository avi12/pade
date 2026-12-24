//! The Discord IPC wire format: an 8-byte little-endian header (opcode and
//! payload length) followed by a JSON payload, plus the opening handshake.

use std::io::{Read, Write};

use serde::Serialize;

use crate::platform::discord::{DiscordError, APPLICATION_ID};

/// Every IPC frame is an 8-byte header (opcode + length, both little-endian u32)
/// followed by the JSON payload.
pub(super) const FRAME_HEADER_LENGTH: usize = 8;

/// Reject a response frame claiming more than this many payload bytes - Discord's
/// frames are small, so an absurd length means a desynced/garbage pipe, not a
/// real message worth allocating for.
const MAXIMUM_FRAME_PAYLOAD: u64 = 64 * 1024;

/// IPC frame opcodes. Only the two PADE sends are modelled; the protocol's `Close`
/// (2) is never written (dropping the socket is enough), so it isn't represented.
#[derive(Debug, Clone, Copy)]
pub(super) enum Opcode {
    Handshake,
    Frame,
}

impl Opcode {
    /// The on-the-wire numeric code - kept as the enum's one authoritative mapping
    /// so no bare `0`/`1` leaks into the framing.
    pub(super) const fn code(self) -> u32 {
        match self {
            Opcode::Handshake => 0,
            Opcode::Frame => 1,
        }
    }
}

/// A duplex byte stream to the Discord IPC socket. Unifying the Windows named pipe
/// (a `std::fs::File`) and the Unix domain socket behind one trait keeps the
/// framing/handshake logic platform-agnostic; only [`connect`] is `cfg`-gated.
pub(super) trait DuplexStream: Read + Write + Send {}
impl<T: Read + Write + Send> DuplexStream for T {}

/// The IPC protocol version PADE speaks.
const PROTOCOL_VERSION: u32 = 1;

/// The handshake payload: protocol version and the application PADE reports as.
#[derive(Serialize)]
struct Handshake {
    #[serde(rename = "v")]
    version: u32,
    client_id: &'static str,
}

/// Perform the opening handshake and drain the READY dispatch that follows, so the
/// pipe buffer doesn't fill before the first command.
pub(super) fn handshake(stream: &mut dyn DuplexStream) -> Result<(), DiscordError> {
    let payload = Handshake {
        version: PROTOCOL_VERSION,
        client_id: APPLICATION_ID,
    };
    write_frame(stream, Opcode::Handshake, &payload)?;
    read_frame(stream)
}

/// Serialize `payload` as JSON, frame it under `opcode` and write it out.
pub(super) fn write_frame(
    stream: &mut dyn DuplexStream,
    opcode: Opcode,
    payload: &impl Serialize,
) -> Result<(), DiscordError> {
    let json = serde_json::to_vec(payload).map_err(std::io::Error::from)?;
    let frame = encode_frame(opcode, &json)?;
    stream.write_all(&frame)?;
    stream.flush()?;
    Ok(())
}

/// Encode one IPC frame: little-endian `opcode` and `length` headers followed by
/// the payload bytes.
pub(super) fn encode_frame(opcode: Opcode, payload: &[u8]) -> Result<Vec<u8>, DiscordError> {
    let length = u32::try_from(payload.len()).map_err(|_| DiscordError::OversizedFrame)?;
    let mut frame = Vec::with_capacity(FRAME_HEADER_LENGTH + payload.len());
    frame.extend_from_slice(&opcode.code().to_le_bytes());
    frame.extend_from_slice(&length.to_le_bytes());
    frame.extend_from_slice(payload);
    Ok(frame)
}

/// Read exactly one response frame and discard it - PADE never inspects Discord's
/// replies, it only needs to keep the stream drained.
pub(super) fn read_frame(stream: &mut dyn DuplexStream) -> Result<(), DiscordError> {
    let mut header = [0u8; FRAME_HEADER_LENGTH];
    stream.read_exact(&mut header)?;
    let [_, _, _, _, length @ ..] = header;
    let length = u64::from(u32::from_le_bytes(length));
    let is_payload_too_long = length > MAXIMUM_FRAME_PAYLOAD;
    if is_payload_too_long {
        return Err(DiscordError::OversizedFrame);
    }
    // Drained into a sink: the reply is never inspected, so it needs no buffer.
    let drained = std::io::copy(&mut stream.take(length), &mut std::io::sink())?;
    let has_more_to_drain = drained < length;
    if has_more_to_drain {
        return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
    }
    Ok(())
}
