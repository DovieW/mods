use super::protocol::{valid_alias, Enrollment};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    pub name: String,
    pub direct_url: Option<String>,
    pub listen: Option<String>,
    pub relay_url: Option<String>,
    pub receiver: Option<Enrollment>,
    pub folders: BTreeMap<String, PathBuf>,
    pub shift_paste: bool,
    pub keys: BTreeMap<Uuid, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_receiver: Option<Enrollment>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub trust: BTreeMap<Uuid, super::trust::Relationship>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub revocations: BTreeMap<Uuid, String>,
}

pub fn root() -> Result<PathBuf> {
    #[cfg(unix)]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")));
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    Ok(base
        .context("missing per-user data directory")?
        .join("desktop-mods"))
}
pub fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    let info = fs::symlink_metadata(path)?;
    ensure!(
        info.is_dir() && !info.file_type().is_symlink(),
        "expected a real private directory"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            info.permissions().mode() & 0o077 == 0,
            "desktop data directory must be user-private"
        );
    }
    Ok(())
}
pub fn read(root: &Path) -> Result<Config> {
    Ok(serde_json::from_reader(
        fs::File::open(root.join("remote.json")).context("run remote init first")?,
    )?)
}
pub fn write(root: &Path, value: &Config) -> Result<()> {
    private_dir(root)?;
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer_pretty(&mut temp, value)?;
    temp.flush()?;
    temp.as_file().sync_all()?;
    temp.persist(root.join("remote.json"))?;
    Ok(())
}
pub fn set_folder(config: &mut Config, alias: String, path: &Path) -> Result<()> {
    ensure!(valid_alias(&alias), "invalid folder alias");
    let path = path.canonicalize()?;
    ensure!(path.is_dir(), "destination must be an existing folder");
    config.folders.insert(alias, path);
    Ok(())
}
pub fn endpoint(value: &str) -> Result<String> {
    let parsed = url::Url::parse(value)?;
    ensure!(
        parsed.scheme() == "https"
            && parsed.host_str().is_some()
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.path() == "/"
            && parsed.query().is_none()
            && parsed.fragment().is_none(),
        "expected an HTTPS origin"
    );
    Ok(parsed.origin().ascii_serialization())
}
