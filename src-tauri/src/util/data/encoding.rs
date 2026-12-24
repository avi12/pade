//! Percent, hexadecimal and base64 encoding, one home for each.

const NIBBLE_BITS: u64 = 4;
const NIBBLE_MASK: u8 = 0x0f;
const LAST_DECIMAL_NIBBLE: u8 = 9;
const FIRST_LETTER_NIBBLE: u8 = 10;
const SEXTET_MASK: u8 = 0x3f;
const BASE64_INPUT_CHUNK: usize = 3;
const BASE64_OUTPUT_CHUNK: usize = 4;
const SEXTET_BITS: u64 = 6;
const HEXADECIMAL: u32 = 16;

/// Percent-encode `value` per RFC 3986: the unreserved set (`A–Z a–z 0–9 - _ . ~`)
/// and any bytes in `extra` stay literal, everything else becomes `%XX`. Callers
/// pass `extra` for characters a target must keep verbatim (e.g. `/` and `:` in a
/// URL path). One authoritative encoder (DRY) for every `%XX` need.
pub(crate) fn percent_encode(value: &str, extra: &[u8]) -> String {
    let mut output = String::with_capacity(value.len());
    for &byte in value.as_bytes() {
        let literal = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~')
            || extra.contains(&byte);
        if literal {
            output.push(char::from(byte));
        } else {
            output.push('%');
            output.push(char::from(hex_nibble(byte >> NIBBLE_BITS)));
            output.push(char::from(hex_nibble(byte & NIBBLE_MASK)));
        }
    }
    output
}

/// Bytes as lowercase hex - the form digests are compared and written in.
pub(crate) fn lowercase_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // Writing into a `String` cannot fail.
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// The uppercase hex character for a nibble (0..=15).
fn hex_nibble(nibble: u8) -> u8 {
    match nibble {
        0..=LAST_DECIMAL_NIBBLE => b'0' + nibble,
        _ => b'A' + (nibble - FIRST_LETTER_NIBBLE),
    }
}

/// Standard-alphabet (RFC 4648) base64 for the data URLs - a few lines of std
/// rather than a new dependency (the only base64 the backend needs). Encodes
/// each three input bytes into four characters, padding a final partial group
/// with `=`.
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const PAD: char = '=';
    let sextet = |value: u8| {
        char::from(
            ALPHABET
                .get(usize::from(value & SEXTET_MASK))
                .copied()
                .unwrap_or(b'='),
        )
    };

    let mut encoded =
        String::with_capacity(bytes.len().div_ceil(BASE64_INPUT_CHUNK) * BASE64_OUTPUT_CHUNK);
    for chunk in bytes.chunks(BASE64_INPUT_CHUNK) {
        let first = chunk.first().copied().unwrap_or(0);
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        encoded.push(sextet(first >> 2));
        encoded.push(sextet((first << NIBBLE_BITS) | (second >> NIBBLE_BITS)));
        encoded.push({
            let has_second_byte = chunk.len() > 1;
            if has_second_byte {
                sextet((second << 2) | (third >> SEXTET_BITS))
            } else {
                PAD
            }
        });
        encoded.push({
            let has_third_byte = chunk.len() > 2;
            if has_third_byte {
                sextet(third)
            } else {
                PAD
            }
        });
    }
    encoded
}

/// The URL-safe alphabet without padding, as PKCE wants it.
pub(crate) fn base64_url_encode(bytes: &[u8]) -> String {
    base64_encode(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

/// Undo `%XX`; `None` for a cut or non-hexadecimal escape, or bytes that are
/// not UTF-8.
pub(crate) fn percent_decode(value: &str) -> Option<String> {
    let mut parts = value.split('%');
    let mut decoded = parts.next().unwrap_or_default().as_bytes().to_vec();
    for part in parts {
        let (escape, rest) = part.split_at_checked(2)?;
        if !escape.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }

        decoded.push(u8::from_str_radix(escape, HEXADECIMAL).ok()?);
        decoded.extend_from_slice(rest.as_bytes());
    }
    String::from_utf8(decoded).ok()
}

#[cfg(test)]
mod tests {
    use crate::util::data::encoding::*;

    /// The RFC 4648 test vectors - proof the hand-rolled encoder pads partial
    /// groups correctly (the case a data URL depends on).
    #[test]
    fn base64_encode_matches_the_rfc_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn the_url_alphabet_has_no_padding() {
        assert_eq!(base64_url_encode(&[0xfb, 0xff]), "-_8");
    }

    #[test]
    fn percent_escapes_are_undone_and_broken_ones_refused() {
        assert_eq!(percent_decode("4%2Fa%20b").as_deref(), Some("4/a b"));
        assert_eq!(percent_decode("%2"), None);
        assert_eq!(percent_decode("%+1"), None);
    }
}
