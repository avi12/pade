//! Reads a runner's pipe as lines without letting one endless line fill the heap.
//!
//! `BufRead::lines` holds a whole line until its `\n`. A build tool redrawing a
//! progress bar with `\r` (or a child that never prints a newline) writes one
//! line that never ends, and the buffer behind it grows until the allocator
//! gives up. The dock only ever shows the text after a line's last `\r`, so
//! everything before it is dropped as it arrives, and a line is cut at a fixed
//! length.

use std::io::{self, BufRead};

/// The most bytes one line keeps; the rest of it is dropped.
const MAXIMUM_LINE_BYTES: usize = 64 * 1024;

/// The lines of `reader`, split at `\n`, each holding at most
/// [`MAXIMUM_LINE_BYTES`] of its last `\r` frame.
pub(super) struct CappedLines<R> {
    reader: R,
}

impl<R: BufRead> CappedLines<R> {
    pub(super) fn new(reader: R) -> Self {
        Self { reader }
    }
}

/// Add `chunk` to `line`: a `\r` with text after it starts the frame over, and
/// the line stops growing at the cap.
fn append_frame(line: &mut Vec<u8>, chunk: &[u8]) {
    let frame_start = chunk
        .iter()
        .rposition(|&byte| byte == b'\r')
        .map(|position| position + 1)
        .filter(|&start| start < chunk.len());
    let frame = match frame_start {
        Some(start) => {
            line.clear();
            chunk.get(start..).unwrap_or_default()
        }
        None => chunk,
    };
    let room = MAXIMUM_LINE_BYTES.saturating_sub(line.len());
    line.extend_from_slice(frame.get(..room.min(frame.len())).unwrap_or_default());
}

/// A finished line as text, without the `\r` a `\r\n` ending leaves behind.
fn finished(mut line: Vec<u8>) -> String {
    let is_carriage_return_last = line.last() == Some(&b'\r');
    if is_carriage_return_last {
        line.pop();
    }
    String::from_utf8_lossy(&line).into_owned()
}

impl<R: BufRead> Iterator for CappedLines<R> {
    type Item = io::Result<String>;

    fn next(&mut self) -> Option<Self::Item> {
        let mut line = Vec::new();
        let mut is_started = false;
        loop {
            let available = match self.reader.fill_buf() {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Some(Err(error)),
            };
            if available.is_empty() {
                return is_started.then(|| Ok(finished(line)));
            }

            is_started = true;
            let newline = available.iter().position(|&byte| byte == b'\n');
            let consumed = newline.map_or(available.len(), |position| position + 1);
            append_frame(
                &mut line,
                available
                    .get(..newline.unwrap_or(available.len()))
                    .unwrap_or_default(),
            );
            self.reader.consume(consumed);
            if newline.is_some() {
                return Some(Ok(finished(line)));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::terminal::runner::lines::{CappedLines, MAXIMUM_LINE_BYTES};
    use std::io::BufReader;

    const TEST_BUFFER_BYTES: usize = 8192;

    fn read(input: &[u8], buffer_bytes: usize) -> Vec<String> {
        CappedLines::new(BufReader::with_capacity(buffer_bytes, input))
            .map(|line| line.expect("an in-memory read"))
            .collect()
    }

    #[test]
    fn splits_at_newlines_and_drops_the_crlf_carriage_return() {
        assert_eq!(read(b"one\r\ntwo\nthree", 1024), ["one", "two", "three"]);
    }

    #[test]
    fn keeps_a_crlf_split_across_reads_whole() {
        assert_eq!(read(b"one\r\ntwo\r\n", 4), ["one", "two"]);
    }

    #[test]
    fn keeps_only_the_last_progress_frame() {
        assert_eq!(
            read(b"Building 1/3\rBuilding 2/3\rBuilding 3/3\ndone\n", 5),
            ["Building 3/3", "done"]
        );
    }

    #[test]
    fn an_endless_progress_line_stays_small() {
        let frame = b"Building 417/462\r";
        let input = frame.repeat(MAXIMUM_LINE_BYTES);
        let lines = read(&input, TEST_BUFFER_BYTES);

        assert_eq!(lines.len(), 1);
        assert!(lines.iter().all(|line| line.len() <= MAXIMUM_LINE_BYTES));
    }

    #[test]
    fn cuts_a_line_that_never_ends_at_the_cap() {
        let input = vec![b'a'; MAXIMUM_LINE_BYTES * 3];
        let lines = read(&input, TEST_BUFFER_BYTES);

        assert_eq!(lines.len(), 1);
        assert_eq!(lines.first().map(String::len), Some(MAXIMUM_LINE_BYTES));
    }

    #[test]
    fn a_stream_with_no_output_has_no_lines() {
        assert_eq!(read(b"", 1024).len(), 0);
    }
}
