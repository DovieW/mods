use super::protocol::Kind;
use anyhow::{bail, ensure, Context, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[cfg(target_os = "linux")]
#[path = "wayland.rs"]
mod platform;
#[cfg(windows)]
#[path = "win32.rs"]
mod platform;

pub struct LocalItem {
    pub kind: Kind,
    pub mime: String,
    pub name: String,
    pub path: PathBuf,
}

pub fn uses_file_list(items: &[LocalItem]) -> bool {
    items.len() > 1 || items.first().is_some_and(|item| item.kind == Kind::File)
}

#[cfg(target_os = "linux")]
pub fn hold_clipboard() {
    platform::hold_clipboard();
}

pub fn copy(items: &[LocalItem]) -> Result<()> {
    ensure!(!items.is_empty(), "empty clipboard payload");
    if uses_file_list(items) {
        return platform::files(
            &items
                .iter()
                .map(|item| item.path.clone())
                .collect::<Vec<_>>(),
        );
    }
    ensure!(
        items.len() == 1,
        "clipboard supports one text or image, or an ordered file list"
    );
    let item = &items[0];
    ensure!(
        item.path.metadata()?.len() <= 64 << 20,
        "clipboard item too large"
    );
    let bytes = fs::read(&item.path)?;
    match item.kind {
        Kind::Text => {
            let text = std::str::from_utf8(&bytes)?;
            ensure!(!text.contains('\0'), "text contains NUL");
            platform::text(text)
        }
        Kind::Image => {
            let actual = image::guess_format(&bytes)?;
            ensure!(actual.to_mime_type() == item.mime, "image format mismatch");
            let mut reader = image::ImageReader::with_format(std::io::Cursor::new(&bytes), actual);
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(8192);
            limits.max_image_height = Some(8192);
            limits.max_alloc = Some(128 << 20);
            reader.limits(limits);
            let image = reader.decode()?.into_rgba8();
            platform::image(&image)
        }
        Kind::File => unreachable!(),
    }
}

pub fn verify_paste_clipboard(items: &[LocalItem]) -> Result<()> {
    if items.len() == 1 && items[0].kind == Kind::Text {
        return platform::verify_text(fs::read(&items[0].path)?);
    }
    let _ = items;
    Ok(())
}

pub fn select_all() -> Result<()> {
    platform::select_all()
}
pub fn enter() -> Result<()> {
    platform::enter()
}

pub fn paste(shift: bool) -> Result<()> {
    platform::paste(shift)
}
pub fn watch_sessions() {
    platform::watch_sessions();
}

pub fn watched_session() -> Option<(String, u64)> {
    platform::session_epoch().and_then(|epoch| platform::session().map(|session| (session, epoch)))
}

pub fn session() -> Option<String> {
    platform::session()
}

pub fn save(items: &[LocalItem], folder: &Path) -> Result<()> {
    let folder = folder.canonicalize()?;
    ensure!(folder.is_dir(), "configured folder unavailable");
    let mut staged = Vec::new();
    let mut names = std::collections::HashSet::new();
    for item in items {
        ensure!(
            super::protocol::valid_name(&item.name),
            "invalid save filename"
        );
        ensure!(
            names.insert(item.name.to_lowercase()),
            "duplicate save filenames"
        );
        let destination = folder.join(&item.name);
        match fs::symlink_metadata(&destination) {
            Ok(_) => bail!("destination already exists"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let mut temporary = tempfile::NamedTempFile::new_in(&folder)?;
        std::io::copy(&mut fs::File::open(&item.path)?, &mut temporary)?;
        temporary.as_file().sync_all()?;
        staged.push((temporary, destination));
    }
    for (file, destination) in staged {
        file.persist_noclobber(destination)
            .context("could not commit a new file")?;
    }
    Ok(())
}
