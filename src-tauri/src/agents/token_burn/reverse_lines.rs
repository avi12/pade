//! Reading a file's lines newest first, a chunk at a time - so a caller that
//! stops early (at the first entry older than a window) never pays for the rest
//! of a transcript that grows all session long.

use std::io::{Read, Seek, SeekFrom};

const NEWLINE: u8 = b'\n';
const CARRIAGE_RETURN: u8 = b'\r';

/// How a transcript is read backwards: a chunk at a time, and never holding
/// more than one line's worth of bytes beyond that.
#[derive(Debug, Clone, Copy)]
pub(super) struct ReadLimits {
    pub(super) chunk_bytes: u64,
    /// A line longer than this (a huge pasted image, a giant tool result) is
    /// dropped unread - it carries no reply's usage worth the memory.
    pub(super) maximum_line_bytes: usize,
}

/// A file's lines, newest first, read backwards a chunk at a time - so a
/// caller that stops early never reads the rest of the file.
pub(super) struct ReverseLines<R> {
    reader: R,
    limits: ReadLimits,
    /// Where the part of the file not read yet ends.
    unread_end: u64,
    /// The complete lines of the chunks read so far, oldest first, handed out
    /// from the back.
    ready: Vec<String>,
    /// The end of a line whose start lies in a chunk not read yet.
    line_end: Vec<u8>,
    /// Whether the line being assembled outgrew `maximum_line_bytes` and is
    /// being dropped until its start is found.
    is_dropping_line: bool,
}

impl<R: Read + Seek> ReverseLines<R> {
    pub(super) fn new(mut reader: R, limits: ReadLimits) -> std::io::Result<Self> {
        let unread_end = reader.seek(SeekFrom::End(0))?;
        Ok(Self {
            reader,
            limits,
            unread_end,
            ready: Vec::new(),
            line_end: Vec::new(),
            is_dropping_line: false,
        })
    }

    /// Read the chunk before the part already read and split it into lines.
    /// Its first piece may be the end of a line that started further back; that
    /// piece waits for the next chunk, unless this one began the file.
    fn read_chunk(&mut self) -> std::io::Result<()> {
        let start = self.unread_end.saturating_sub(self.limits.chunk_bytes);
        let length = usize::try_from(self.unread_end - start).map_err(std::io::Error::other)?;
        let mut chunk = vec![0; length];
        self.reader.seek(SeekFrom::Start(start))?;
        self.reader.read_exact(&mut chunk)?;
        self.unread_end = start;
        chunk.append(&mut self.line_end);

        let pieces: Vec<&[u8]> = chunk.split(|byte| *byte == NEWLINE).collect();
        let Some((first, mut complete)) = pieces.split_first() else {
            return Ok(());
        };
        if self.is_dropping_line {
            // The newest piece is the dropped line's start; without a newline
            // the whole chunk still lies inside it.
            let Some((_, before_dropped)) = complete.split_last() else {
                return Ok(());
            };
            complete = before_dropped;
            self.is_dropping_line = false;
        }

        let is_file_start = self.unread_end == 0;
        let mut lines: Vec<&[u8]> = Vec::with_capacity(complete.len() + 1);
        if is_file_start {
            lines.push(first);
        } else {
            let is_line_too_long = first.len() > self.limits.maximum_line_bytes;
            if is_line_too_long {
                self.is_dropping_line = true;
            } else {
                self.line_end = first.to_vec();
            }
        }
        lines.extend(complete);
        self.ready = lines
            .into_iter()
            .map(|line| line.strip_suffix(&[CARRIAGE_RETURN]).unwrap_or(line))
            .filter(|line| !line.is_empty())
            .map(|line| String::from_utf8_lossy(line).into_owned())
            .collect();
        Ok(())
    }
}

impl<R: Read + Seek> Iterator for ReverseLines<R> {
    type Item = String;

    fn next(&mut self) -> Option<String> {
        loop {
            if let Some(line) = self.ready.pop() {
                return Some(line);
            }
            let is_nothing_unread = self.unread_end == 0;
            if is_nothing_unread {
                return None;
            }
            // A file that can no longer be read ends its lines where the read
            // failed - what came before is still a good measurement.
            if self.read_chunk().is_err() {
                return None;
            }
        }
    }
}
