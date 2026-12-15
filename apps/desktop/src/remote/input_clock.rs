//! Seat activity only. No key codes, pointer coordinates or application events.
use anyhow::Result;
use std::{
    os::unix::net::UnixStream,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use wayland_client::{
    delegate_noop,
    globals::{registry_queue_init, GlobalListContents},
    protocol::{wl_registry, wl_seat},
    Connection, Dispatch, QueueHandle,
};
use wayland_protocols::ext::idle_notify::v1::client::{
    ext_idle_notification_v1 as idle, ext_idle_notifier_v1 as notifier,
};

const GAP: Duration = Duration::from_millis(160);

#[derive(Default)]
struct Clock {
    started: Option<Instant>,
    last: Option<Instant>,
    active: bool,
    suppress_until: Option<Instant>,
}
impl Clock {
    fn age(&self, now: Instant) -> Option<u64> {
        let since = self.started?;
        if self.active {
            return Some(0);
        }
        match self.last {
            Some(last) => Some(now.saturating_duration_since(last).as_millis() as u64),
            // The compositor doesn't backfill historical input on subscription.
            None if now.duration_since(since) >= Duration::from_secs(600) => {
                Some(now.duration_since(since).as_millis() as u64)
            }
            None => None,
        }
    }
    fn event(&mut self, resumed: bool, now: Instant) {
        if self.suppress_until.is_some_and(|until| now <= until) {
            self.active = false;
            return;
        }
        if resumed {
            self.active = true;
            self.last = Some(now);
        } else if self.active {
            self.active = false;
            self.last = Some(now - GAP);
        }
    }
}

struct Monitor {
    stop: UnixStream,
    state: Arc<Mutex<Clock>>,
}
static WATCH: Mutex<Option<Monitor>> = Mutex::new(None);
pub fn age() -> Option<u64> {
    let watch = WATCH.lock().ok()?;
    let clock = watch.as_ref()?.state.lock().ok()?;
    clock.age(Instant::now())
}
pub fn injected() {
    if let Some(w) = WATCH.lock().unwrap().as_ref() {
        let mut clock = w.state.lock().unwrap();
        let now = Instant::now();
        if clock.active {
            clock.last = Some(now);
            clock.active = false;
        }
        clock.suppress_until = Some(now + Duration::from_millis(400));
    }
}
pub fn enable(enabled: bool) {
    let mut watch = WATCH.lock().unwrap();
    if !enabled {
        if let Some(w) = watch.take() {
            let _ = w.stop.shutdown(std::net::Shutdown::Both);
        }
        return;
    }
    if watch.is_some() {
        return;
    }
    let Ok((stop, end)) = UnixStream::pair() else {
        return;
    };
    let state = Arc::new(Mutex::new(Clock::default()));
    *watch = Some(Monitor {
        stop,
        state: state.clone(),
    });
    std::thread::spawn(move || {
        let mut client = Client(state);
        let _ = client.listen(end);
        *client.0.lock().unwrap() = Clock::default();
    });
}
struct Client(Arc<Mutex<Clock>>);
impl Client {
    fn listen(&mut self, end: UnixStream) -> Result<()> {
        use rustix::event::{poll, PollFd, PollFlags};
        let conn = Connection::connect_to_env()?;
        let (globals, mut queue) = registry_queue_init::<Self>(&conn)?;
        let handle = queue.handle();
        let seat: wl_seat::WlSeat = globals.bind(&handle, 1..=1, ())?;
        let factory: notifier::ExtIdleNotifierV1 = globals.bind(&handle, 2..=2, ())?;
        let _subscription =
            factory.get_input_idle_notification(GAP.as_millis() as u32, &seat, &handle, ());
        self.0.lock().unwrap().started = Some(Instant::now());
        loop {
            queue.dispatch_pending(self)?;
            queue.flush()?;
            let Some(read) = queue.prepare_read() else {
                continue;
            };
            let mut fds = [
                PollFd::new(&conn, PollFlags::IN),
                PollFd::new(&end, PollFlags::IN),
            ];
            poll(&mut fds, None)?;
            if !fds[1].revents().is_empty() {
                return Ok(());
            }
            read.read()?;
        }
    }
}
delegate_noop!(Client: ignore wl_seat::WlSeat);
delegate_noop!(Client: ignore notifier::ExtIdleNotifierV1);
impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for Client {
    fn event(
        _: &mut Self,
        _: &wl_registry::WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
impl Dispatch<idle::ExtIdleNotificationV1, ()> for Client {
    fn event(
        this: &mut Self,
        _: &idle::ExtIdleNotificationV1,
        event: idle::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let mut clock = this.0.lock().unwrap();
        match event {
            idle::Event::Idled => clock.event(false, Instant::now()),
            idle::Event::Resumed => clock.event(true, Instant::now()),
            _ => {}
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_subscription_is_not_input() {
        let now = Instant::now();
        let mut c = Clock {
            started: Some(now),
            ..Clock::default()
        };
        c.event(false, now + GAP);
        assert_eq!(c.age(now + Duration::from_secs(3)), None);
        assert_eq!(c.age(now + Duration::from_secs(600)), Some(600_000));
        c.event(true, now + Duration::from_secs(620));
        c.event(false, now + Duration::from_secs(621) + GAP);
        assert_eq!(c.age(now + Duration::from_secs(635)), Some(14000));
        c.suppress_until = Some(now + Duration::from_secs(637));
        c.event(true, now + Duration::from_secs(636));
        assert_eq!(c.age(now + Duration::from_secs(637)), Some(16000));
    }
}
