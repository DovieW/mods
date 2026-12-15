use chrono::{DateTime, SecondsFormat};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    net::Ipv6Addr,
    path::Path,
    process::{Command, Stdio},
};

const API: &str = "http://127.0.0.1:5600/api/0";
const CURL: &str = "/usr/bin/curl";
const CHROME_APP: &str =
    "(?i)^(google[-_ ]?chrome|chrome|chromium|ungoogled[-_ ]?chromium)([-. ]|$)";

pub fn request(value: &Value) -> Option<Value> {
    let result = match value["action"].as_str()? {
        "website-time-status" | "website-time-focus-status" if value.as_object()?.len() == 1 => {
            status()
        }
        "website-time-write" | "website-time-focus-write" => write_visit(value),
        _ => return None,
    };
    Some(match result {
        Ok(()) => json!({"ok":true}),
        Err(code) => json!({"ok":false,"code":code}),
    })
}

fn status() -> Result<(), &'static str> {
    let (_, hostname) = bucket_path()?;
    if !Path::new(CURL).is_file() || http("/info", None)? != 200 {
        return Err("activitywatch_unavailable");
    }
    if http(&format!("/buckets/aw-watcher-window_{hostname}"), None)? != 200 {
        return Err("desktop_focus_unavailable");
    }
    Ok(())
}

fn valid_hostname(host: &str) -> bool {
    if let Some(ipv6) = host
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
    {
        return ipv6.parse::<Ipv6Addr>().is_ok();
    }
    !host.is_empty()
        && host.len() <= 254
        && host.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || b".-_".contains(&byte)
        })
}

fn valid_timestamp(timestamp: &str) -> bool {
    timestamp.len() == 24
        && timestamp
            .bytes()
            .zip(b"0000-00-00T00:00:00.000Z")
            .all(|(actual, template)| {
                if *template == b'0' {
                    actual.is_ascii_digit()
                } else {
                    actual == *template
                }
            })
}

fn visit(value: &Value) -> Option<(&str, i64, i64)> {
    let hostname = value["hostname"].as_str()?;
    let timestamp = value["timestamp"].as_str()?;
    let millis = value["durationMs"].as_u64()?;
    if value.as_object()?.len() != 4
        || !valid_hostname(hostname)
        || !valid_timestamp(timestamp)
        || !(1..=60_000).contains(&millis)
    {
        return None;
    }
    let start = DateTime::parse_from_rfc3339(timestamp)
        .ok()?
        .timestamp_millis();
    Some((hostname, start, start + millis as i64))
}

fn iso(millis: i64) -> Option<String> {
    Some(DateTime::from_timestamp_millis(millis)?.to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn clip_visit(rows: &Value, hostname: &str, start: i64, end: i64) -> Vec<Value> {
    let mut ranges = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let timestamp = DateTime::parse_from_rfc3339(row["timestamp"].as_str()?).ok()?;
            let duration_ms = row["duration"].as_f64()? * 1_000.0;
            if !duration_ms.is_finite() || duration_ms <= 0.0 {
                return None;
            }
            let whole = timestamp.timestamp_millis();
            let nanos = timestamp.timestamp_subsec_nanos() % 1_000_000;
            let left = start.max(whole + i64::from(nanos > 0));
            let right = end.min(
                whole.saturating_add((duration_ms + f64::from(nanos) / 1_000_000.0).floor() as i64),
            );
            (left < right).then_some((left, right))
        })
        .collect::<Vec<_>>();
    ranges.sort_unstable();
    let mut confirmed: Vec<(i64, i64)> = Vec::new();
    for (left, right) in ranges {
        if let Some(previous) = confirmed.last_mut().filter(|previous| previous.1 >= left) {
            previous.1 = previous.1.max(right);
        } else {
            confirmed.push((left, right));
        }
    }
    confirmed
        .into_iter()
        .filter_map(|(left, right)| {
            Some(json!({
                "timestamp": iso(left)?,
                "duration": (right-left) as f64 / 1_000.0,
                "data": {
                    "url": format!("https://{hostname}"),
                    "title": hostname,
                    "audible": false,
                    "incognito": false
                }
            }))
        })
        .collect()
}

fn focus_periods(device: &str, start: i64, end: i64) -> Result<Value, &'static str> {
    let start = iso(start).ok_or("invalid_request")?;
    let end = iso(end).ok_or("invalid_request")?;
    // period_union returns intervals with empty event data. Window titles and
    // even app names stay in ActivityWatch.
    let query = json!({
        "timeperiods": [format!("{start}/{end}")],
        "query": [
            format!("windows = query_bucket(\"aw-watcher-window_{device}\");"),
            format!("chrome = filter_keyvals_regex(windows, \"app\", \"{CHROME_APP}\");"),
            "RETURN = period_union(chrome, []);"
        ],
    });
    let output = post(
        curl("/query/").args(["--fail", "--max-filesize", "1048576"]),
        &query,
    )?;
    if !output.status.success() {
        return Err(if output.status.code() == Some(22) {
            "desktop_focus_unavailable"
        } else {
            "activitywatch_unavailable"
        });
    }
    let reply: Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "desktop_focus_unavailable")?;
    reply
        .get(0)
        .filter(|row| row.is_array())
        .cloned()
        .ok_or("desktop_focus_unavailable")
}

fn bucket_path() -> Result<(String, String), &'static str> {
    let hostname =
        fs::read_to_string("/proc/sys/kernel/hostname").map_err(|_| "activitywatch_unavailable")?;
    let hostname = hostname.trim();
    if hostname.is_empty()
        || !hostname
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err("activitywatch_unavailable");
    }
    Ok((
        format!("/buckets/aw-watcher-web-chrome_{hostname}"),
        hostname.to_owned(),
    ))
}

fn write_visit(value: &Value) -> Result<(), &'static str> {
    let (site, start, end) = visit(value).ok_or("invalid_request")?;
    let (bucket, device) = bucket_path()?;
    let rows = focus_periods(&device, start, end)?;
    let clipped = clip_visit(&rows, site, start, end);
    if clipped.is_empty() {
        return Ok(());
    }
    let event = Value::Array(clipped);
    let events = format!("{bucket}/events");
    let mut status = http(&events, Some(&event))?;
    if status == 404 {
        let metadata = json!({"type":"web.tab.current","client":"aw-client-web","hostname":device});
        if !matches!(http(&bucket, Some(&metadata))?, 200..=299 | 304) {
            return Err("activitywatch_write_failed");
        }
        status = http(&events, Some(&event))?;
    }
    match status {
        200..=299 => Ok(()),
        _ => Err("activitywatch_write_failed"),
    }
}

fn curl(path: &str) -> Command {
    let mut curl = Command::new(CURL);
    // Disable user config and proxies. This command never follows redirects
    // and has no caller-supplied destination.
    curl.args(["-q", "--noproxy", "*", "--max-time", "2", "--silent"]);
    curl.arg(format!("{API}{path}"));
    curl
}

fn post(curl: &mut Command, body: &Value) -> Result<std::process::Output, &'static str> {
    let mut child = curl
        .args([
            "--header",
            "Content-Type: application/json",
            "--data-binary",
            "@-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "activitywatch_unavailable")?;
    let written = child
        .stdin
        .take()
        .unwrap()
        .write_all(body.to_string().as_bytes());
    let result = child
        .wait_with_output()
        .map_err(|_| "activitywatch_unavailable")?;
    written.map_err(|_| "activitywatch_unavailable")?;
    Ok(result)
}

fn http(path: &str, body: Option<&Value>) -> Result<u16, &'static str> {
    let mut curl = curl(path);
    curl.args(["--output", "/dev/null", "--write-out", "%{http_code}"]);
    let output = if let Some(body) = body {
        post(&mut curl, body)?
    } else {
        curl.output().map_err(|_| "activitywatch_unavailable")?
    };
    if !output.status.success() {
        return Err("activitywatch_unavailable");
    }
    let code = std::str::from_utf8(&output.stdout)
        .ok()
        .and_then(|code| code.parse().ok());
    code.ok_or("activitywatch_unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_hostname_and_bounded_time() {
        let mut input = json!({
            "action": "website-time-write",
            "hostname": "shop.example",
            "timestamp": "2026-12-10T14:30:25.133Z",
            "durationMs": 2500
        });
        let (hostname, start, end) = visit(&input).unwrap();
        assert_eq!(hostname, "shop.example");
        assert_eq!(end - start, 2500);
        for hostname in [
            "user@shop.example",
            "shop.example:80",
            "shop.example/path",
            "shop.example?q=secret",
            "shop.example#fragment",
            "shop.example\n",
        ] {
            input["hostname"] = json!(hostname);
            assert!(visit(&input).is_none());
        }
        input["hostname"] = json!("[::1]");
        assert!(visit(&input).is_some());
        input["title"] = json!("secret");
        assert!(visit(&input).is_none());
    }

    #[test]
    fn clips_missed_blur_and_merges_only_confirmed_overlaps() {
        let input = json!({
            "action":"website-time-focus-write",
            "hostname":"shop.example",
            "timestamp":"2026-12-10T12:08:23.869Z",
            "durationMs":8600
        });
        let (hostname, start, end) = visit(&input).unwrap();
        let rows = json!([
            {"timestamp":"2026-12-10T12:08:25.000Z","duration":0.92076773},
            {"timestamp":"2026-12-10T13:08:19.000+01:00","duration":6.2},
            {"timestamp":"2026-12-10T12:08:32.936842302Z","duration":3.063}
        ]);
        let events = clip_visit(&rows, hostname, start, end);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["timestamp"], input["timestamp"]);
        assert_eq!(events[0]["duration"], 2.051);
        assert_eq!(events[0]["data"]["url"], "https://shop.example");
        assert!(clip_visit(&json!([]), hostname, start, end).is_empty());
        let return_visit = clip_visit(&rows, hostname, start, end + 1000);
        assert_eq!(return_visit.len(), 2);
        assert_eq!(return_visit[1]["timestamp"], "2026-12-10T12:08:32.937Z");
        assert_eq!(return_visit[1]["duration"], 0.532);
    }
}
