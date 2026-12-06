use std::io;
use std::time::Duration;

use zeroize::{Zeroize, Zeroizing};

pub(super) const LIMIT: usize = 1_797 + 64;
const STDIN: libc::c_int = libc::STDIN_FILENO;

pub(super) enum Input {
    Idle,
    End,
    Bytes(usize),
}

pub(super) fn read(bytes: &mut [u8], wait: Duration) -> io::Result<Input> {
    let mut fd = libc::pollfd {
        fd: STDIN,
        events: libc::POLLIN,
        revents: 0,
    };
    let timeout = wait.as_millis().min(libc::c_int::MAX as u128) as libc::c_int;
    // Polling permits deadlines and signal delivery even when stdin never closes.
    let ready = unsafe { libc::poll(&mut fd, 1, timeout) };
    if ready == 0 {
        return Ok(Input::Idle);
    }
    if ready < 0 {
        return interrupted();
    }
    let n = unsafe { libc::read(STDIN, bytes.as_mut_ptr().cast(), bytes.len()) };
    match n {
        0 => Ok(Input::End),
        n if n < 0 => interrupted(),
        n => Ok(Input::Bytes(n as usize)),
    }
}

fn interrupted() -> io::Result<Input> {
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::Interrupted {
        return Ok(Input::Idle);
    }
    Err(error)
}

pub(super) fn size() -> (usize, usize) {
    let mut dimensions = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // A terminal which does not report its size simply leaves both values zero.
    unsafe { libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut dimensions) };
    (dimensions.ws_col.into(), dimensions.ws_row.into())
}

pub(super) fn host_name() -> String {
    let mut name = [0; 256];
    if unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } != 0 {
        return String::new();
    }
    let end = name
        .iter()
        .position(|&b| b == 0 || b == b'.')
        .unwrap_or(name.len());
    std::str::from_utf8(&name[..end])
        .unwrap_or_default()
        .to_owned()
}

pub(super) enum Event {
    Line(Zeroizing<Vec<u8>>),
    TooLong,
    Signal(&'static str),
    End,
}

pub(super) struct Hidden {
    original: libc::termios,
    line: Zeroizing<Vec<u8>>,
    too_long: bool,
}

impl Hidden {
    pub(super) fn new() -> io::Result<Self> {
        let mut original = std::mem::MaybeUninit::<libc::termios>::uninit();
        if unsafe { libc::tcgetattr(STDIN, original.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // The successful getter initialized the terminal's full state, including platform flags.
        let original = unsafe { original.assume_init() };
        let mut raw = original;
        unsafe { libc::cfmakeraw(&mut raw) };
        // Only input should change. On a PTY the output flags also affect stdout and stderr.
        raw.c_oflag = original.c_oflag;
        if unsafe { libc::tcsetattr(STDIN, libc::TCSAFLUSH, &raw) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            original,
            line: Zeroizing::new(Vec::with_capacity(LIMIT)),
            too_long: false,
        })
    }

    pub(super) fn swallow(&mut self) {
        self.line.zeroize();
        self.too_long = false;
    }

    pub(super) fn event(&mut self, wait: Duration, swallowing: bool) -> io::Result<Option<Event>> {
        let mut bytes = Zeroizing::new([0; 256]);
        let mut wait = wait;
        // Stop at a complete line without pulling a later line out of the terminal. Once a
        // scan wins, drain as fast as the person can paste, while still noticing Ctrl-C.
        let read_size = if swallowing { bytes.len() } else { 1 };
        for _ in 0..(LIMIT + 1) {
            let available = match read(&mut bytes[..read_size], wait)? {
                Input::End => return Ok(Some(Event::End)),
                Input::Idle => return Ok(None),
                Input::Bytes(n) => n,
            };
            wait = Duration::ZERO;
            for &byte in &bytes[..available] {
                let event = match byte {
                    3 => Event::Signal("SIGINT"),
                    28 => Event::Signal("SIGQUIT"),
                    _ if swallowing => continue,
                    26 => continue, // A suspended process would leave raw mode enabled.
                    b'\n' | b'\r' | 4 if self.too_long => {
                        self.too_long = false;
                        Event::TooLong
                    }
                    b'\n' | b'\r' | 4 => Event::Line(std::mem::replace(
                        &mut self.line,
                        Zeroizing::new(Vec::with_capacity(LIMIT)),
                    )),
                    _ if self.too_long => continue,
                    8 | 127 => {
                        // Restore scalar-oriented backspace while also allowing malformed input to be
                        // refused as typed if the person leaves it in the line.
                        while let Some(&last) = self.line.last() {
                            let index = self.line.len() - 1;
                            self.line[index] = 0;
                            self.line.pop();
                            if last & 0xc0 != 0x80 {
                                break;
                            }
                        }
                        continue;
                    }
                    _ if self.line.len() == LIMIT => {
                        self.line.zeroize();
                        self.too_long = true;
                        continue;
                    }
                    _ => {
                        self.line.push(byte);
                        continue;
                    }
                };
                return Ok(Some(event));
            }
        }
        Ok(None)
    }
}

impl Drop for Hidden {
    fn drop(&mut self) {
        // Atomically restore the prior mode and discard bytes a paste left in the terminal queue.
        // A hangup can remove the terminal before we get here.
        unsafe { libc::tcsetattr(STDIN, libc::TCSAFLUSH, &self.original) };
    }
}

pub(super) fn prevent_core_dump() {
    let limits = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // A secret may outlive the prompt, including during welcome delivery. No user setting is
    // changed, only the child command's own limit.
    unsafe { libc::setrlimit(libc::RLIMIT_CORE, &limits) };
}
