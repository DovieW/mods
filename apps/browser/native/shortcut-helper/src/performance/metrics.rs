use serde::Serialize;
use std::{collections::HashMap, io, time::Instant};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
pub mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
pub mod platform;

#[derive(Default)]
pub struct Process {
    pub started: u64,
    pub ticks: u64,
    pub resident: Option<u64>,
    pub private: Option<u64>,
    pub io: Option<(u64, u64)>,
}

pub struct Counters {
    pub cpu: (u64, u64),
    pub memory: (u64, u64),
    pub swap: (u64, u64),
    pub commit: Option<(u64, u64)>,
    pub pagefile: Option<f64>,
    pub pressure: (Option<f64>, Option<f64>),
    pub chrome: HashMap<u32, Process>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub at: u64,
    pub system_cpu: Option<f64>,
    pub chrome_cpu: Option<f64>,
    pub ram_available: u64,
    pub ram_total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
    pub commit_used: Option<u64>,
    pub commit_limit: Option<u64>,
    pub pagefile_percent: Option<f64>,
    pub chrome_resident: Option<u64>,
    pub chrome_private: Option<u64>,
    pub chrome_read_per_sec: Option<u64>,
    pub chrome_write_per_sec: Option<u64>,
    pub chrome_processes: usize,
    pub cpu_pressure: Option<f64>,
    pub memory_pressure: Option<f64>,
}

#[derive(Default)]
pub struct Sampler {
    previous: Option<(Instant, Counters)>,
}

fn total(
    processes: &HashMap<u32, Process>,
    measure: impl Fn(&Process) -> Option<u64>,
) -> Option<u64> {
    processes.values().try_fold(0u64, |sum, process| {
        Some(sum.saturating_add(measure(process)?))
    })
}

impl Sampler {
    pub fn sample(&mut self, at: u64) -> io::Result<Sample> {
        let current = platform::read()?;
        let now = Instant::now();
        let mut sample = Sample {
            at,
            system_cpu: None,
            chrome_cpu: None,
            ram_available: current.memory.0,
            ram_total: current.memory.1,
            swap_used: current.swap.0,
            swap_total: current.swap.1,
            commit_used: current.commit.map(|commit| commit.0),
            commit_limit: current.commit.map(|commit| commit.1),
            pagefile_percent: current.pagefile,
            chrome_resident: total(&current.chrome, |process| process.resident),
            chrome_private: total(&current.chrome, |process| process.private),
            chrome_read_per_sec: None,
            chrome_write_per_sec: None,
            chrome_processes: current.chrome.len(),
            cpu_pressure: current.pressure.0,
            memory_pressure: current.pressure.1,
        };
        if let Some((previous_time, previous)) = &self.previous {
            let elapsed = now.duration_since(*previous_time).as_secs_f64();
            let ticks = current.cpu.0.saturating_sub(previous.cpu.0);
            // Skip stale deltas after sleep, and preserve missing measurements.
            if ticks > 0 && (1.0..=40.0).contains(&elapsed) {
                let busy = current.cpu.1.saturating_sub(previous.cpu.1);
                sample.system_cpu = Some(percent(busy, ticks));
                let mut chrome_ticks = 0u64;
                let mut io = Some((0u64, 0u64));
                for (id, process) in &current.chrome {
                    if let Some(prior) = previous
                        .chrome
                        .get(id)
                        .filter(|prior| prior.started == process.started)
                    {
                        chrome_ticks =
                            chrome_ticks.saturating_add(process.ticks.saturating_sub(prior.ticks));
                        io = io.zip(process.io.zip(prior.io)).map(
                            |((read, write), (after, before))| {
                                (
                                    read.saturating_add(after.0.saturating_sub(before.0)),
                                    write.saturating_add(after.1.saturating_sub(before.1)),
                                )
                            },
                        );
                    }
                }
                sample.chrome_cpu = Some(percent(chrome_ticks, ticks));
                if let Some((read, write)) = io {
                    sample.chrome_read_per_sec = Some((read as f64 / elapsed).round() as u64);
                    sample.chrome_write_per_sec = Some((write as f64 / elapsed).round() as u64);
                }
            }
        }
        self.previous = Some((now, current));
        Ok(sample)
    }
}

fn percent(numerator: u64, denominator: u64) -> f64 {
    (1000.0 * numerator as f64 / denominator as f64)
        .round()
        .min(1000.0)
        / 10.0
}
