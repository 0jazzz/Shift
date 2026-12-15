use serde::Serialize;
use std::{
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Serialize)]
pub struct PdfSaveResult {
    pub path: String,
    pub size_bytes: u64,
}

fn overwrites_any_source(dest: &Path, sources: &[String]) -> bool {
    let dest_canon = std::fs::canonicalize(dest).ok();
    sources.iter().any(|src| {
        let src_path = Path::new(src);
        if src_path == dest {
            return true;
        }
        match (&dest_canon, std::fs::canonicalize(src_path).ok()) {
            (Some(d), Some(s)) => d == &s,
            _ => false,
        }
    })
}

fn find_binary(name: &str) -> Option<PathBuf> {
    which::which(name).ok()
}

fn compress_pdf_file(input: &Path, output: &Path, level: &str) -> Result<(), String> {
    let gs_setting = match level {
        "extreme" => "/screen",
        "balanced" => "/ebook",
        "low" => "/printer",
        _ => return Ok(()),
    };

    if let Some(gs) = find_binary("gs").or_else(|| find_binary("gswin64c")) {
        let status = Command::new(gs)
            .args([
                "-sDEVICE=pdfwrite",
                "-dCompatibilityLevel=1.5",
                &format!("-dPDFSETTINGS={gs_setting}"),
                "-dNOPAUSE",
                "-dQUIET",
                "-dBATCH",
                &format!("-sOutputFile={}", output.display()),
            ])
            .arg(input)
            .status()
            .map_err(|e| format!("Failed to launch Ghostscript: {e}"))?;
        if status.success() && output.exists() {
            return Ok(());
        }
    }

    // Fallback: lossless stream compression via lopdf
    let mut doc = lopdf::Document::load(input).map_err(|e| e.to_string())?;
    doc.prune_objects();
    doc.compress();
    doc.save(output).map_err(|e| e.to_string())?;
    Ok(())
}

fn encrypt_pdf_file(
    input: &Path,
    output: &Path,
    user_pw: &str,
    owner_pw: &str,
) -> Result<(), String> {
    let qpdf = find_binary("qpdf").ok_or_else(|| {
        "Password encryption requires qpdf to be installed on your system.".to_string()
    })?;
    let effective_owner = if owner_pw.is_empty() { user_pw } else { owner_pw };
    let out = Command::new(qpdf)
        .arg("--encrypt")
        .arg(user_pw)
        .arg(effective_owner)
        .arg("256")
        .arg("--")
        .arg(input)
        .arg(output)
        .output()
        .map_err(|e| format!("Failed to run qpdf: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Encryption failed: {}", stderr.trim()));
    }
    Ok(())
}

#[tauri::command]
pub async fn save_pdf_studio(
    destination: String,
    source_paths: Vec<String>,
    bytes: Vec<u8>,
    user_password: Option<String>,
    owner_password: Option<String>,
    compress_level: Option<String>,
) -> Result<PdfSaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dest = Path::new(&destination);
        if overwrites_any_source(dest, &source_paths) {
            return Err("Choose a new filename to preserve the original source PDF.".into());
        }

        let work_dir = std::env::temp_dir().join(format!(
            "shift-pdf-export-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&work_dir).map_err(|e| e.to_string())?;

        let cleanup = || {
            let _ = std::fs::remove_dir_all(&work_dir);
        };

        let mut current = work_dir.join("stage0.pdf");
        {
            let mut f = File::create(&current).map_err(|e| {
                cleanup();
                e.to_string()
            })?;
            f.write_all(&bytes).map_err(|e| {
                cleanup();
                e.to_string()
            })?;
        }

        if let Some(level) = compress_level.as_deref() {
            if matches!(level, "extreme" | "balanced" | "low") {
                let next = work_dir.join("stage_compressed.pdf");
                if let Err(err) = compress_pdf_file(&current, &next, level) {
                    cleanup();
                    return Err(err);
                }
                current = next;
            }
        }

        let upw = user_password.unwrap_or_default();
        let opw = owner_password.unwrap_or_default();
        if !upw.is_empty() || !opw.is_empty() {
            let next = work_dir.join("stage_encrypted.pdf");
            if let Err(err) = encrypt_pdf_file(&current, &next, &upw, &opw) {
                cleanup();
                return Err(err);
            }
            current = next;
        }

        std::fs::copy(&current, dest).map_err(|e| {
            cleanup();
            format!("Could not write PDF to {}: {e}", dest.display())
        })?;
        let size_bytes = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        cleanup();

        Ok(PdfSaveResult {
            path: destination,
            size_bytes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn unlock_pdf_file(
    path: String,
    password: String,
    destination: String,
) -> Result<PdfSaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&path);
        let dest = Path::new(&destination);
        if overwrites_any_source(dest, &[path.clone()]) {
            return Err("Choose a new filename to preserve the original PDF.".into());
        }
        let qpdf = find_binary("qpdf").ok_or_else(|| {
            "Unlocking password-protected PDFs requires qpdf on your system.".to_string()
        })?;
        let out = Command::new(qpdf)
            .arg(format!("--password={password}"))
            .arg("--decrypt")
            .arg(src)
            .arg(dest)
            .output()
            .map_err(|e| format!("Failed to run qpdf: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if stderr.to_lowercase().contains("invalid password") {
                return Err("Incorrect password for this PDF.".into());
            }
            return Err(format!("Unlock failed: {}", stderr.trim()));
        }
        let size_bytes = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        Ok(PdfSaveResult {
            path: destination,
            size_bytes,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_source_from_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("orig.pdf");
        std::fs::write(&src, b"%PDF-1.7\n").unwrap();
        assert!(overwrites_any_source(&src, &[src.display().to_string()]));
        let other = dir.path().join("out.pdf");
        assert!(!overwrites_any_source(&other, &[src.display().to_string()]));
    }
}
