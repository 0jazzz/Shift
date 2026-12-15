use std::{fs::File, io::Read, path::Path};

const MAX_PREVIEW_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PDF_BYTES: u64 = 128 * 1024 * 1024;

fn read_pdf(path: &Path) -> Result<Vec<u8>, String> {
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension != "pdf" {
        return Err("Only PDF files can be opened in PDF Studio.".into());
    }
    let file = File::open(path)
        .map_err(|_| "The PDF could not be opened. It may have moved or been deleted.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Could not read the PDF file size.")?;
    if !metadata.is_file() || metadata.len() > MAX_PDF_BYTES {
        return Err("PDF Studio supports files up to 128 MB.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the PDF file.")?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err("The PDF is too large to open in PDF Studio.".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn read_pdf_preview(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || read_pdf(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

fn read_image(path: &Path) -> Result<Vec<u8>, String> {
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif" | "svg"
    ) {
        return Err("This image format cannot be previewed. You can still convert it.".into());
    }
    let file = File::open(path)
        .map_err(|_| "The image could not be opened. It may have moved or been deleted.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Could not read the image size.")?;
    if !metadata.is_file() || metadata.len() > MAX_PREVIEW_BYTES {
        return Err(
            "Preview is available for images up to 32 MB. You can still convert this file.".into(),
        );
    }
    let mut bytes = Vec::new();
    file.take(MAX_PREVIEW_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the image.")?;
    if bytes.len() as u64 > MAX_PREVIEW_BYTES {
        return Err("The image is too large to preview.".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn read_image_preview(path: String) -> Result<tauri::ipc::Response, String> {
    // Keep disk reads off the UI thread; send bytes, not a large JSON/base64 string.
    let bytes = tauri::async_runtime::spawn_blocking(move || read_image(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_image_paths_before_reading() {
        assert!(read_image(Path::new("/missing/private.txt"))
            .unwrap_err()
            .contains("format"));
    }

    #[test]
    fn missing_images_report_a_useful_error() {
        assert!(read_image(Path::new("/missing/shift-preview-test.png"))
            .unwrap_err()
            .contains("moved"));
    }

    #[test]
    fn reads_bytes_and_rejects_oversized_images() {
        let path = std::env::temp_dir().join(format!("shift-preview-{}.png", std::process::id()));
        let bytes = b"\x89PNG\r\n\x1a\n";
        std::fs::write(&path, bytes).unwrap();
        assert_eq!(read_image(&path).unwrap(), bytes);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_PREVIEW_BYTES + 1)
            .unwrap();
        assert!(read_image(&path).unwrap_err().contains("32 MB"));
        std::fs::remove_file(path).unwrap();
    }
}
