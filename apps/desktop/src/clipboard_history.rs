//! On-demand Windows history lookup, never a clipboard listener.
use anyhow::{ensure, Result};
use std::io::Write;
use windows::{
    ApplicationModel::DataTransfer::{
        Clipboard, ClipboardHistoryItemsResultStatus, StandardDataFormats,
    },
    Storage::Streams::DataReader,
};

pub fn latest_image() -> Result<()> {
    let history = Clipboard::GetHistoryItemsAsync()?.join()?;
    ensure!(
        history.Status()? == ClipboardHistoryItemsResultStatus::Success,
        "history unavailable"
    );
    let format = StandardDataFormats::Bitmap()?;
    for item in history.Items()? {
        let content = item.Content()?;
        if !content.Contains(&format)? {
            continue;
        }
        let stream = content.GetBitmapAsync()?.join()?.OpenReadAsync()?.join()?;
        let size = stream.Size()?;
        ensure!((1..=64 * 1024 * 1024).contains(&size), "image too large");
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        ensure!(
            reader.LoadAsync(size as u32)?.join()? == size as u32,
            "incomplete image"
        );
        let mut bytes = vec![0; size as usize];
        reader.ReadBytes(&mut bytes)?;
        std::io::stdout().lock().write_all(&bytes)?;
        break;
    }
    Ok(())
}
