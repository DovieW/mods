pub(crate) mod config;
mod direct;
mod events;
mod follow;
#[cfg(target_os = "linux")]
mod input_clock;
mod native;
mod protocol;
mod receiver;
mod trust;
#[cfg(windows)]
mod windows_focus;

use anyhow::{ensure, Context, Result};
use clap::{Parser, Subcommand};
use fs2::FileExt;
use protocol::{Action, Kind};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read},
    path::PathBuf,
    process::ExitCode,
};
use uuid::Uuid;

#[derive(Parser)]
#[command(name = "desktop-mods remote")]
struct Args {
    #[command(subcommand)]
    command: Operation,
}
#[derive(Subcommand)]
enum Operation {
    /// Configure a direct loopback server behind existing tailnet HTTPS.
    InitDirect {
        url: String,
        #[arg(long, default_value = "127.0.0.1:8877")]
        listen: String,
        #[arg(long, default_value = "Desktop Mods")]
        name: String,
    },
    /// Enroll with the NAS. Read the operator-provided token from stdin.
    Enroll {
        url: String,
        #[arg(long, default_value = "Desktop Mods")]
        name: String,
    },
    /// Start the per-user receiver.
    Run,
    /// Configure an existing desktop folder as a save destination.
    Folder { alias: String, path: PathBuf },
    /// Configure the single paste chord.
    PasteChord {
        #[arg(value_enum)]
        chord: Chord,
    },
    /// Print an invitation for a new phone. Treat stdout as a credential.
    Invite,
    /// Print a scoped invitation or proof for an additional route. The output is a credential.
    InviteScoped {
        #[arg(long)]
        name: String,
        #[arg(long, value_delimiter = ',', required = true)]
        allow: Vec<String>,
        #[arg(long)]
        link: Option<Uuid>,
        #[arg(long)]
        work: bool,
        /// Personal Tailnet HTTPS origin of the same Mods Relay for a phone invitation.
        #[arg(long, conflicts_with = "work")]
        personal_relay: Option<String>,
    },
    /// Revoke all routes for a device.
    Revoke { pair_id: String },
    /// Exercise native clipboard and file operations with Chrome closed.
    Local {
        #[arg(value_enum)]
        action: Action,
        #[arg(value_enum)]
        kind: Kind,
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        #[arg(long)]
        mime: Option<String>,
        #[arg(long)]
        folder: Option<String>,
        #[arg(long)]
        shift: bool,
        #[arg(long, hide = true)]
        hold: bool,
    },
}
#[derive(Clone, clap::ValueEnum)]
enum Chord {
    CtrlV,
    CtrlShiftV,
}

pub fn entry(args: &[String]) -> ExitCode {
    let parsed = match Args::try_parse_from(
        std::iter::once("desktop-mods remote").chain(args.iter().map(String::as_str)),
    ) {
        Ok(parsed) => parsed,
        Err(error) => {
            let code = error.exit_code();
            let _ = error.print();
            return ExitCode::from(code as u8);
        }
    };
    match run(parsed.command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}
fn new(name: String) -> config::Config {
    config::Config {
        name,
        direct_url: None,
        listen: None,
        relay_url: None,
        receiver: None,
        folders: BTreeMap::new(),
        shift_paste: false,
        keys: BTreeMap::new(),
        trust: BTreeMap::new(),
        revocations: BTreeMap::new(),
        relay_receiver: None,
    }
}
fn run(command: Operation) -> Result<()> {
    let root = config::root()?;
    if matches!(command, Operation::Run) {
        ensure!(
            !root.join("remote-send.disabled").exists(),
            "Remote Send is disabled"
        );
    }
    config::private_dir(&root)?;
    let _configuration = if matches!(command, Operation::Run | Operation::Local { .. }) {
        None
    } else {
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("configuration.lock"))?;
        file.try_lock_exclusive()
            .context("another Desktop Mods configuration change is in progress")?;
        Some(file)
    };
    match command {
        Operation::InitDirect { url, listen, name } => {
            let mut settings = if root.join("remote.json").exists() {
                let mut cfg = config::read(&root)?;
                ensure!(
                    cfg.listen.is_none() && cfg.relay_url.is_some(),
                    "direct route already configured"
                );
                cfg.keep_legacy_routes()?;
                cfg.relay_receiver = cfg.receiver.take();
                cfg
            } else {
                new(name)
            };
            let address: std::net::SocketAddr = listen.parse()?;
            ensure!(
                address.ip().is_loopback() && address.port() != 0,
                "direct receiver must use a fixed loopback address"
            );
            settings.direct_url = Some(config::endpoint(&url)?);
            settings.listen = Some(listen);
            settings.receiver = Some(protocol::Enrollment {
                receiver_id: Uuid::new_v4(),
                token: protocol::random_secret(),
            });
            config::write(&root, &settings)
        }
        Operation::Enroll { url, name } => {
            let mut settings = if root.join("remote.json").exists() {
                let mut cfg = config::read(&root)?;
                ensure!(
                    cfg.relay_url.is_none() && cfg.listen.is_some(),
                    "relay route already configured"
                );
                cfg.keep_legacy_routes()?;
                cfg
            } else {
                new(name)
            };
            let url = config::endpoint(&url)?;
            let mut token = zeroize::Zeroizing::new(String::new());
            io::stdin().take(4096).read_to_string(&mut token)?;
            let enrolled = receiver::call(
                &receiver::client(&url)?,
                &url,
                "/v1/enroll",
                token.trim(),
                &serde_json::json!({"name":settings.name}),
            )?;
            settings.relay_url = Some(url);
            if settings.listen.is_some() {
                settings.relay_receiver = Some(enrolled)
            } else {
                settings.receiver = Some(enrolled)
            }
            config::write(&root, &settings)
        }
        Operation::Folder { alias, path } => {
            let mut settings = config::read(&root)?;
            config::set_folder(&mut settings, alias, &path)?;
            config::write(&root, &settings)
        }
        Operation::PasteChord { chord } => {
            let mut settings = config::read(&root)?;
            settings.shift_paste = matches!(chord, Chord::CtrlShiftV);
            config::write(&root, &settings)
        }
        Operation::Invite => {
            let mut settings = config::read(&root)?;
            let url = settings
                .direct_url
                .clone()
                .or(settings.relay_url.clone())
                .context("missing invitation URL")?;
            let route = settings
                .routes()
                .into_iter()
                .next()
                .context("missing route")?;
            let pair = settings.receiver_for(route)?.grant()?;
            ensure!(!settings.keys.contains_key(&pair.pair_id), "duplicate pair");
            let key = protocol::random_secret();
            settings.keys.insert(pair.pair_id, key.clone());
            config::write(&root, &settings)?;
            println!(
                "{}",
                protocol::encode(&serde_json::to_vec(&protocol::Invite {
                    version: 1,
                    url,
                    pair_id: pair.pair_id,
                    token: pair.token,
                    key,
                    expires_at: pair.expires_at
                })?)
            );
            Ok(())
        }
        Operation::InviteScoped {
            name,
            allow,
            link,
            work,
            personal_relay,
        } => trust::invite(&root, name, allow, link, work, personal_relay),
        Operation::Revoke { pair_id } => trust::revoke(&root, protocol::parse_id(&pair_id)?),
        Operation::Run => {
            let lock = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(root.join("receiver.lock"))?;
            lock.try_lock_exclusive()
                .context("the receiver is already running")?;
            let settings = config::read(&root)?;
            let clients = settings
                .routes()
                .into_iter()
                .map(|route| settings.receiver_for(route))
                .collect::<Result<Vec<_>>>()?;
            if let Some(address) = settings.listen {
                let client = clients.first().context("missing direct client")?;
                let server = direct::bind(&root, &address, settings.name.clone(), &client.token)?;
                let base = root.clone();
                let name = settings.name;
                let token = client.token.clone();
                std::thread::spawn(move || {
                    if direct::serve(server, &base, name, token).is_err() {
                        eprintln!("Direct receiver stopped");
                        std::process::exit(1);
                    }
                });
            }
            receiver::run(clients, &root)
        }
        Operation::Local {
            action,
            kind,
            paths,
            mime,
            folder,
            shift,
            hold,
        } => {
            let items = paths
                .into_iter()
                .map(|path| {
                    let path = std::path::absolute(path)?;
                    ensure!(path.is_file(), "expected a regular file");
                    let name = path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .context("invalid filename")?
                        .to_string();
                    let mime = mime.clone().unwrap_or_else(|| {
                        match kind {
                            Kind::Text => "text/plain",
                            Kind::Image => "image/png",
                            Kind::File => "application/octet-stream",
                        }
                        .into()
                    });
                    Ok(native::LocalItem {
                        kind,
                        mime,
                        name,
                        path,
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            if action == Action::Save {
                let alias = folder.context("save requires --folder")?;
                let cfg = config::read(&root)?;
                native::save(
                    &items,
                    cfg.folders.get(&alias).context("unknown folder alias")?,
                )?;
                println!("saved");
            } else {
                if action == Action::Paste {
                    ensure!(native::session().is_some(), "no live interactive session");
                }
                #[cfg(target_os = "linux")]
                if !hold {
                    use std::io::{BufRead, BufReader};
                    use std::process::{Command, Stdio};
                    let mut args = vec![
                        "remote".into(),
                        "local".into(),
                        "copy".into(),
                        match kind {
                            Kind::Text => "text",
                            Kind::Image => "image",
                            Kind::File => "file",
                        }
                        .into(),
                        "--hold".into(),
                    ];
                    if let Some(mime) = mime {
                        args.push("--mime".into());
                        args.push(mime.into());
                    }
                    args.push("--".into());
                    args.extend(items.iter().map(|item| item.path.as_os_str().to_owned()));
                    let mut child = Command::new(std::env::current_exe()?)
                        .args(args)
                        .stdin(Stdio::null())
                        .stdout(Stdio::piped())
                        .spawn()?;
                    let mut message = String::new();
                    BufReader::new(child.stdout.take().context("no clipboard worker output")?)
                        .read_line(&mut message)?;
                    if message.trim() != "ready" {
                        let _ = child.wait();
                        anyhow::bail!("could not publish Wayland clipboard");
                    }
                } else {
                    ensure!(action == Action::Copy, "clipboard owner accepts copy only");
                    native::hold_clipboard();
                    return native::copy(&items);
                }
                #[cfg(windows)]
                {
                    ensure!(!hold, "clipboard owner mode is not available");
                    native::copy(&items)?;
                }
                if action == Action::Paste {
                    native::paste(shift)?;
                    println!("paste_requested");
                } else {
                    println!("copied");
                }
            }
            Ok(())
        }
    }
}
