use std::{
    io, thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

// Keep the guard alive for the whole command or under an outer guard. The
// signal registry unregisters each action but does not restore OS defaults.
pub(crate) struct Signals {
    #[cfg(unix)]
    pending: Arc<AtomicUsize>,
    #[cfg(unix)]
    registrations: Vec<signal_hook::SigId>,
}

impl Signals {
    pub(crate) fn new(include_quit: bool) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use signal_hook::{
                consts::{SIGHUP, SIGINT, SIGQUIT, SIGTERM},
                flag,
            };
            let mut signals = Self {
                pending: Arc::new(AtomicUsize::new(0)),
                registrations: Vec::new(),
            };
            for signal in [SIGINT, SIGTERM, SIGHUP]
                .into_iter()
                .chain(include_quit.then_some(SIGQUIT))
            {
                let id =
                    flag::register_usize(signal, Arc::clone(&signals.pending), signal as usize)?;
                signals.registrations.push(id);
            }
            Ok(signals)
        }
        #[cfg(not(unix))]
        {
            let _ = include_quit;
            Ok(Self {})
        }
    }

    pub(crate) fn pending(&self) -> Option<&'static str> {
        #[cfg(unix)]
        {
            use signal_hook::consts::{SIGHUP, SIGINT, SIGQUIT, SIGTERM};
            match self.pending.load(Ordering::Relaxed) as i32 {
                SIGINT => Some("SIGINT"),
                SIGTERM => Some("SIGTERM"),
                SIGHUP => Some("SIGHUP"),
                SIGQUIT => Some("SIGQUIT"),
                _ => None,
            }
        }
        #[cfg(not(unix))]
        None
    }

    pub(crate) fn wait(&self, duration: Duration) -> Option<&'static str> {
        let start = Instant::now();
        loop {
            if let Some(signal) = self.pending() {
                return Some(signal);
            }
            let remaining = duration.saturating_sub(start.elapsed());
            if remaining.is_zero() {
                return None;
            }
            thread::sleep(remaining.min(Duration::from_millis(25)));
        }
    }
}

#[cfg(unix)]
impl Drop for Signals {
    fn drop(&mut self) {
        for id in self.registrations.drain(..) {
            signal_hook::low_level::unregister(id);
        }
    }
}
