use anyhow::{bail, ensure, Context, Result};
use fs2::FileExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path, process::ExitCode};

pub fn entry(args: &[String]) -> ExitCode {
    match change(args) {
        Ok(message) => {
            println!("{message}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

fn commit(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut temp =
        tempfile::NamedTempFile::new_in(path.parent().context("missing manifest directory")?)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

fn change(args: &[String]) -> Result<&'static str> {
    let (_, directory) = crate::backend::install_paths()?;
    let manifest = directory.join(format!("{}.json", crate::HOST));
    fs::create_dir_all(&directory)?;
    let transaction = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("desktop-mods-migration.lock"))?;
    transaction
        .try_lock_exclusive()
        .context("another browser migration is running")?;
    let original = directory.join("desktop-mods-browser-host.original.json");
    let active = directory.join("desktop-mods-browser-host.active.json");
    let mut installed: Vec<String> = match fs::read(&active) {
        Ok(data) => serde_json::from_slice(&data)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.into()),
    };
    if args == ["rollback"] {
        let prior = fs::read(&original).context("no legacy registration backup")?;
        let current = fs::read(&manifest)?;
        ensure!(
            current == prior || installed.contains(&digest(&current)),
            "Chrome registration changed independently"
        );
        let value: Value = serde_json::from_slice(&prior)?;
        ensure!(
            value["path"]
                .as_str()
                .is_some_and(|path| Path::new(path).is_file()),
            "original helper executable unavailable"
        );
        commit(&manifest, &prior)?;
        if active.exists() {
            fs::remove_file(active)?;
        }
        fs::remove_file(original)?;
        return Ok("Restored the previous Browser Mods native host");
    }
    let [command] = args else {
        bail!("usage: browser-host migrate | rollback")
    };
    ensure!(
        command == "migrate",
        "usage: browser-host migrate | rollback"
    );
    let executable = std::env::current_exe()?;
    ensure!(
        executable
            .with_file_name(crate::openai::COMPANION)
            .is_file(),
        "install the full Desktop Mods archive first"
    );
    let previous = fs::read(&manifest).context("existing Browser Mods host not found")?;
    let mut value: Value = serde_json::from_slice(&previous)?;
    ensure!(
        value["name"] == crate::HOST && value["type"] == "stdio",
        "invalid Browser Mods registration"
    );
    let origin = value["allowed_origins"]
        .as_array()
        .filter(|list| list.len() == 1)
        .and_then(|list| list[0].as_str())
        .and_then(|origin| origin.strip_prefix("chrome-extension://"))
        .and_then(|origin| origin.strip_suffix('/'))
        .context("invalid extension origin")?;
    ensure!(crate::extension_id(origin), "invalid extension origin");
    let old_path = value["path"]
        .as_str()
        .context("missing legacy executable")?;
    if Path::new(old_path) == executable {
        ensure!(
            original.is_file() && installed.contains(&digest(&previous)),
            "Desktop Mods registration has no rollback record"
        );
        return Ok("Desktop Mods already owns the Browser Mods native host");
    }
    ensure!(
        Path::new(old_path).is_file(),
        "legacy executable not available for rollback"
    );
    if original.exists() {
        ensure!(
            fs::read(&original)? == previous || installed.contains(&digest(&previous)),
            "legacy registration changed since backup"
        );
    } else {
        commit(&original, &previous)?;
    }
    value["path"] = json!(executable);
    let replacement = serde_json::to_vec_pretty(&value)?;
    installed.push(digest(&replacement));
    commit(&active, &serde_json::to_vec(&installed)?)?;
    // Chrome's existing registration still points to this same manifest.
    commit(&manifest, &replacement)?;
    Ok("Migrated the Browser Mods native host. The previous executable and settings are available for rollback.")
}

fn digest(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}
