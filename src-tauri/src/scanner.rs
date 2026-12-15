use crate::DependencyStatus;
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};

static ENGINE: Mutex<()> = Mutex::new(());

// Prefer the per-user installation; never look for binaries beside the input file.
fn local() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("HOME")?).join(".local/share/shift/clamav");
    dir.join("usr/bin/clamscan").is_file().then_some(dir)
}

fn command(update: bool) -> Command {
    let name = if update { "freshclam" } else { "clamscan" };
    let mut cmd = if let Some(dir) = local() {
        let mut c = Command::new(dir.join("usr/bin").join(name));
        c.env("LD_LIBRARY_PATH", dir.join("usr/lib"))
            .env("CVD_CERTS_DIR", dir.join("etc/clamav/certs"));
        if update {
            c.arg(format!(
                "--config-file={}",
                dir.join("freshclam.conf").display()
            ));
        } else {
            c.arg("-d").arg(dir.join("db"));
        }
        c
    } else {
        Command::new(name)
    };
    cmd.env("LC_ALL", "C");
    cmd
}

pub fn status() -> DependencyStatus {
    let version = command(false)
        .arg("-V")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
    DependencyStatus {
        name: "ClamAV".into(),
        found: version.is_some(),
        version,
    }
}

#[tauri::command]
pub async fn update_clamav() -> Result<DependencyStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = ENGINE.try_lock().map_err(|_| "ClamAV is busy.")?;
        let output = command(true)
            .output()
            .map_err(|_| "Install ClamAV and FreshClam first.")?;
        if !output.status.success() {
            return Err(
                "Update failed. Check your connection or system FreshClam service.".to_owned(),
            );
        }
        Ok(status())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize, Debug)]
pub struct Report {
    verdict: &'static str,
    details: String,
}

fn classify(code: Option<i32>, output: &str, warnings: bool) -> &'static str {
    match code {
        Some(1)
            if output.contains("Heuristics.Encrypted") || output.contains("Heuristics.Limits.") =>
        {
            "incomplete"
        }
        Some(1) => "detected",
        Some(0)
            if !warnings
                && output.lines().any(|line| line.trim() == "Scanned files: 1")
                && !output.contains("WARNING:")
                && !output.contains("ERROR:") =>
        {
            "clear"
        }
        _ => "incomplete",
    }
}

fn scan(path: &Path) -> Result<Report, String> {
    let _guard = ENGINE
        .try_lock()
        .map_err(|_| "Another scan or update is running.")?;
    let file = path
        .canonicalize()
        .map_err(|_| "File is no longer accessible.")?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 512 * 1024 * 1024 {
        return Err("Choose a nonempty file up to 512 MiB. This file was not scanned.".into());
    }
    let output = command(false)
        .args([
            "--scan-archive=yes",
            "--archive-verbose",
            "--alert-encrypted=yes",
            "--alert-exceeds-max=yes",
            "--max-filesize=512M",
            "--max-scansize=1024M",
            "--max-recursion=16",
            "--max-scantime=120000",
            "--fail-if-cvd-older-than=7",
        ])
        .arg(file)
        .output()
        .map_err(|_| {
            "Could not start clamscan. Install ClamAV and update its definitions in Settings."
        })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let verdict = classify(output.status.code(), &stdout, !stderr.trim().is_empty());
    Ok(Report {
        verdict,
        details: format!("{stdout}\n{stderr}")
            .trim()
            .chars()
            .take(8000)
            .collect(),
    })
}

#[tauri::command]
pub async fn scan_file(path: String) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || scan(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_false_clear() {
        for (code, text) in [
            (1, "Heuristics.Encrypted.Zip"),
            (1, "Heuristics.Limits.Exceeded.MaxFileSize"),
            (2, "Error"),
            (0, "Scanned files: 0"),
        ] {
            assert_eq!(classify(Some(code), text, false), "incomplete");
        }
        assert_eq!(classify(Some(0), "Scanned files: 1", true), "incomplete");
    }

    #[test]
    #[ignore = "requires ClamAV and two local fixtures"]
    fn local_zip_scan() {
        for (key, expected) in [
            ("SHIFT_TEST_EICAR", "detected"),
            ("SHIFT_TEST_NORMAL", "clear"),
        ] {
            let report =
                tauri::async_runtime::block_on(scan_file(std::env::var(key).unwrap())).unwrap();
            println!("{report:?}");
            assert_eq!(report.verdict, expected);
        }
    }
}
