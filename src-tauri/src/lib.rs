use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Emitter;
use tauri::Manager;

pub mod cli;
pub mod conversion_graph;
pub mod downloader;
pub mod engine;
mod exports;
pub mod metadata;
pub mod pdf_ops;
mod preview;
mod scanner;
mod tools;
pub mod selftest;

#[derive(Serialize, Clone, Debug)]
pub struct DependencyStatus {
    pub name: String,
    pub found: bool,
    pub version: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct GpuInfo {
    pub name: String,
    pub vendor: String,
}

static DEPENDENCY_CACHE: Mutex<Option<Vec<DependencyStatus>>> = Mutex::new(None);
static GPU_CACHE: Mutex<Option<Vec<GpuInfo>>> = Mutex::new(None);

pub fn invalidate_dependency_cache() {
    if let Ok(mut guard) = DEPENDENCY_CACHE.lock() {
        *guard = None;
    }
}

pub(crate) fn candidate_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from(".bin"),
        PathBuf::from("src-tauri/.bin"),
        PathBuf::from("../.bin"),
        PathBuf::from("../../.bin"),
        PathBuf::from("../../../.bin"),
    ];

    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..5 {
            if let Some(p) = cur {
                let candidate = p.join(".bin");
                if !dirs.contains(&candidate) {
                    dirs.push(candidate);
                }
                cur = p.parent();
            } else {
                break;
            }
        }
    }

    dirs
}

pub(crate) fn primary_bin_dir() -> PathBuf {
    for dir in candidate_bin_dirs() {
        if dir.is_dir() {
            return dir;
        }
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".bin")
}

fn find_local_binary(file_names: &[&str]) -> Option<PathBuf> {
    for dir in candidate_bin_dirs() {
        for name in file_names {
            #[cfg(not(target_os = "windows"))]
            {
                if name.to_ascii_lowercase().ends_with(".exe") {
                    continue;
                }
            }

            let p = dir.join(name);
            if p.is_file() {
                #[cfg(windows)]
                if *name == "exiftool(-k).exe" { continue; }
                // For local Perl exiftool on Linux/macOS, ensure its companion `lib/Image/ExifTool.pm` exists
                #[cfg(not(target_os = "windows"))]
                if *name == "exiftool" && !dir.join("lib").join("Image").join("ExifTool.pm").is_file()
                {
                    continue;
                }
                return Some(p);
            }
        }
    }
    None
}

pub(crate) fn find_in_path(cmd_names: &[&str]) -> Option<PathBuf> {
    for name in cmd_names {
        if let Ok(p) = which::which(name) {
            return Some(p);
        }
    }
    None
}

pub(crate) fn find_binary(file_names: &[&str], cmd_names: &[&str]) -> Option<PathBuf> {
    find_local_binary(file_names).or_else(|| find_in_path(cmd_names))
}

fn get_version_line(bin: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command.args(args).output().ok()?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let text = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };

    // Guard against broken scripts (like Perl missing @INC modules)
    if text.contains("Can't locate ") || text.contains("BEGIN failed--compilation aborted") {
        return None;
    }

    let first_line = text
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .map(|l| l.to_string())?;

    // `pdftotext -v` exits with code 99 on Poppler/Xpdf while printing version to stderr
    if output.status.success() || first_line.to_ascii_lowercase().contains("pdftotext version") {
        Some(first_line)
    } else {
        None
    }
}

pub fn check_dependencies_sync() -> Vec<DependencyStatus> {
    if let Ok(guard) = DEPENDENCY_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            return cached.clone();
        }
    }

    let deps = std::thread::scope(|s| {
        let h_ffmpeg = s.spawn(|| {
            let bin = find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]);
            let ver = bin.as_deref().and_then(|p| get_version_line(p, &["-version"]));
            DependencyStatus {
                name: "ffmpeg".to_string(),
                found: ver.is_some(),
                version: ver,
            }
        });

        let h_exiftool = s.spawn(|| {
            let bin = find_binary(
                &["exiftool.exe", "exiftool(-k).exe", "exiftool"],
                &["exiftool"],
            );
            let ver = bin.as_deref().and_then(|p| get_version_line(p, &["-ver"]));
            DependencyStatus {
                name: "exiftool".to_string(),
                found: ver.is_some(),
                version: ver,
            }
        });

        let h_magick = s.spawn(|| {
            let bin = find_binary(
                &["magick.exe", "magick", "convert.exe", "convert"],
                &["magick", "convert"],
            );
            let ver = bin.as_deref().and_then(|p| get_version_line(p, &["-version"]));
            DependencyStatus {
                name: "imagemagick".to_string(),
                found: ver.is_some(),
                version: ver,
            }
        });

        let h_pandoc = s.spawn(|| {
            let bin = find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]);
            let ver = bin.as_deref().and_then(|p| get_version_line(p, &["--version"]));
            DependencyStatus {
                name: "pandoc".to_string(),
                found: ver.is_some(),
                version: ver,
            }
        });

        let h_xpdf = s.spawn(|| {
            let bin = find_binary(&["pdftotext.exe", "pdftotext"], &["pdftotext"]);
            let ver = bin.as_deref().and_then(|p| get_version_line(p, &["-v"]));
            DependencyStatus {
                name: "xpdf".to_string(),
                found: ver.is_some(),
                version: ver,
            }
        });

        let h_python = s.spawn(|| {
            let bin = find_in_path(&["python3", "python", "py"]);
            let ver = bin
                .as_deref()
                .and_then(|p| get_version_line(p, &["--version"]));
            let has_pdf2docx = bin.as_deref().is_some_and(|p| {
                Command::new(p)
                    .args(["-c", "import pdf2docx"])
                    .output()
                    .is_ok_and(|o| o.status.success())
            });
            let has_poppler_pandoc_fallback =
                find_binary(&["pdftohtml.exe", "pdftohtml", "pdftotext.exe", "pdftotext"], &["pdftohtml", "pdftotext"]).is_some()
                    && find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]).is_some();

            let py_status = DependencyStatus {
                name: "python".to_string(),
                found: ver.is_some(),
                version: ver,
            };
            let pdf2docx_status = DependencyStatus {
                name: "pdf2docx".to_string(),
                found: has_pdf2docx || has_poppler_pandoc_fallback,
                version: if has_pdf2docx {
                    Some("pdf2docx (Python)".to_string())
                } else if has_poppler_pandoc_fallback {
                    Some("Poppler + Pandoc DOCX Engine".to_string())
                } else {
                    None
                },
            };
            (py_status, pdf2docx_status)
        });

        let (py_status, pdf2docx_status) = h_python.join().unwrap();
        vec![
            h_ffmpeg.join().unwrap(),
            h_exiftool.join().unwrap(),
            h_magick.join().unwrap(),
            h_pandoc.join().unwrap(),
            h_xpdf.join().unwrap(),
            py_status,
            pdf2docx_status,
        ]
    });

    if let Ok(mut guard) = DEPENDENCY_CACHE.lock() {
        *guard = Some(deps.clone());
    }

    deps
}

#[tauri::command]
async fn check_dependencies() -> Vec<DependencyStatus> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut deps = check_dependencies_sync();
        deps.push(scanner::status());
        deps
    })
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn get_missing_dependencies() -> Vec<String> {
    let deps = tauri::async_runtime::spawn_blocking(check_dependencies_sync)
        .await
        .unwrap_or_default();
    deps.into_iter()
        .filter(|d| !d.found && !matches!(d.name.as_str(), "python" | "pdf2docx"))
        .map(|d| d.name)
        .collect()
}

#[cfg(any(windows, test))]
fn push_gpu_name(gpus: &mut Vec<GpuInfo>, raw: &str) {
    let name = raw.trim();
    if name.is_empty()
        || name.eq_ignore_ascii_case("Name")
        || gpus.iter().any(|g| g.name.eq_ignore_ascii_case(name))
    {
        return;
    }
    let lower = name.to_ascii_lowercase();
    let vendor = if lower.contains("nvidia")
        || lower.contains("geforce")
        || lower.contains("rtx")
        || lower.contains("gtx")
    {
        "NVIDIA"
    } else if lower.contains("amd") || lower.contains("radeon") || lower.starts_with("ati ") {
        "AMD"
    } else if lower.contains("intel")
        || lower.contains("arc")
        || lower.contains("iris")
        || lower.contains("uhd")
    {
        "Intel"
    } else {
        "Unknown"
    };
    gpus.push(GpuInfo {
        name: name.to_string(),
        vendor: vendor.to_string(),
    });
}

#[cfg(test)]
#[test]
fn windows_hybrid_gpu_names() {
    let mut devices = Vec::new();
    for line in "Name\r\nNVIDIA GeForce RTX 4060 Laptop GPU\r\nAMD Radeon(TM) Graphics\r\nAMD Radeon(TM) Graphics\r\n".lines() {
        push_gpu_name(&mut devices, line);
    }
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0].vendor, "NVIDIA");
    assert_eq!(devices[1].vendor, "AMD");
}

fn detect_gpus_sync() -> Vec<GpuInfo> {
    if let Ok(guard) = GPU_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            return cached.clone();
        }
    }

    let mut gpus = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // Windows 11 24H2+ removed wmic.exe, so query CIM via PowerShell first.
        if let Ok(output) = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance -ClassName Win32_VideoController | Select-Object -ExpandProperty Name",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                for line in text.lines() {
                    push_gpu_name(&mut gpus, line);
                }
            }
        }

        // Legacy fallback for older Windows systems if PowerShell/CIM returned nothing
        if gpus.is_empty() {
            if let Ok(output) = Command::new("wmic")
                .args(["path", "win32_VideoController", "get", "name"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                let text = String::from_utf8_lossy(&output.stdout);
                for line in text.lines().skip(1) {
                    push_gpu_name(&mut gpus, line);
                }
            }
        }

        // Drop generic fallback display adapters when real hardware GPUs were detected
        if gpus.iter().any(|g| g.vendor != "Unknown") {
            gpus.retain(|g| {
                let l = g.name.to_ascii_lowercase();
                !l.contains("microsoft basic") && !l.contains("microsoft remote")
            });
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(output) = Command::new("lspci").output() {
            if let Ok(text) = String::from_utf8(output.stdout) {
                for line in text.lines() {
                    if line.contains("VGA compatible controller") || line.contains("3D controller")
                    {
                        if let Some(pos) = line.find("controller:") {
                            let name = line[pos + 11..].trim().to_string();
                            let vendor = if name.to_lowercase().contains("nvidia") {
                                "NVIDIA"
                            } else if name.to_lowercase().contains("amd")
                                || name.to_lowercase().contains("ati")
                                || name.to_lowercase().contains("radeon")
                            {
                                "AMD"
                            } else if name.to_lowercase().contains("intel") {
                                "Intel"
                            } else {
                                "Unknown"
                            };
                            gpus.push(GpuInfo {
                                name,
                                vendor: vendor.to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    if gpus.is_empty() {
        gpus.push(GpuInfo {
            name: "Software Rendering / Unknown GPU".to_string(),
            vendor: "Unknown".to_string(),
        });
    }

    if let Ok(mut guard) = GPU_CACHE.lock() {
        *guard = Some(gpus.clone());
    }

    gpus
}

#[tauri::command]
async fn check_encoder(vendor: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let encoder = match vendor.as_str() {
            "NVIDIA" => "h264_nvenc",
            "AMD" if cfg!(windows) => "h264_amf",
            "Intel" => "h264_qsv",
            _ => return Err("Software encoding will be used.".to_string()),
        };
        let ffmpeg = find_binary(&["ffmpeg.exe","ffmpeg"], &["ffmpeg"])
            .ok_or_else(|| "Install FFmpeg to check hardware encoding.".to_string())?;
        let mut command = Command::new(ffmpeg);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.args(["-nostdin","-v","error","-f","lavfi","-i",
            "color=size=320x240:duration=0.1","-frames:v","1","-c:v",encoder,"-f","null","-"])
            .output().map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(format!("{encoder} verified with a test frame."))
        } else {
            Err(format!("{encoder} unavailable. Shift can fall back to software encoding."))
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn detect_gpus() -> Vec<GpuInfo> {
    tauri::async_runtime::spawn_blocking(detect_gpus_sync)
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn get_target_formats(ext: String) -> Vec<String> {
    conversion_graph::ConversionGraph::new()
        .get_targets(&ext)
        .into_iter()
        .map(|format| format.to_uppercase())
        .collect()
}

#[tauri::command]
fn show_item_in_folder(path: String) {
    let p = Path::new(&path);
    #[cfg(target_os = "windows")]
    {
        if p.exists() {
            let _ = Command::new("explorer")
                .arg(format!("/select,{}", p.display()))
                .spawn();
        } else if let Some(parent) = p.parent() {
            let _ = Command::new("explorer").arg(parent).spawn();
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let parent = if p.is_dir() {
            p
        } else {
            p.parent().unwrap_or(p)
        };
        #[cfg(target_os = "linux")]
        let _ = Command::new("xdg-open").arg(parent).spawn();
        #[cfg(target_os = "macos")]
        let _ = Command::new("open").arg(parent).spawn();
    }
}

#[tauri::command]
async fn start_conversion(payload: serde_json::Value, window: tauri::Window) -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(move || start_conversion_sync(payload, window))
        .await
        .unwrap_or_else(|error| serde_json::json!({ "success": false, "error": error.to_string() }))
}

fn start_conversion_sync(payload: serde_json::Value, window: tauri::Window) -> serde_json::Value {
    match serde_json::from_value::<crate::engine::ConversionTask>(payload) {
        Ok(task) => {
            let task_id = task.task_id.clone();
            match crate::engine::convert_file(task, window.clone()) {
                Ok(out_path) => {
                    let _ = window.emit(
                        "fromMain",
                        serde_json::json!({
                            "type": "conversionProgress",
                            "taskId": task_id,
                            "percent": 100,
                            "status": "done",
                            "outputPath": out_path.to_string_lossy()
                        }),
                    );
                    let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
                    serde_json::json!({
                        "success": true,
                        "outputPath": out_path.to_string_lossy(),
                        "outputSize": size
                    })
                }
                Err(err) => {
                    let _ = window.emit(
                        "fromMain",
                        serde_json::json!({
                            "type": "conversionProgress",
                            "taskId": task_id,
                            "percent": 0,
                            "status": "error",
                            "message": err
                        }),
                    );
                    serde_json::json!({
                        "success": false,
                        "error": err
                    })
                }
            }
        }
        Err(e) => {
            serde_json::json!({ "success": false, "error": e.to_string() })
        }
    }
}

#[tauri::command]
fn cancel_conversion(task_id: String) -> serde_json::Value {
    let cancelled = crate::engine::cancel_task_process(&task_id);
    serde_json::json!({ "success": cancelled })
}

fn verify_install(name: &str) -> Result<(), String> {
    if name == "clamav" {
        return if scanner::status().found {
            Ok(())
        } else {
            Err("ClamAV installation could not be verified".to_string())
        };
    }
    if name == "pdf2docx" {
        return find_in_path(&["python3", "python", "py"])
            .and_then(|py| Command::new(py).args(["-c", "import pdf2docx"]).output().ok())
            .filter(|o| o.status.success()).map(|_| ())
            .ok_or_else(|| "Python cannot load pdf2docx".to_string());
    }
    let (binary, flag) = match name {
        "ffmpeg" => ("ffmpeg", "-version"),
        "exiftool" => ("exiftool", "-ver"),
        "imagemagick" => ("magick", "-version"),
        "pandoc" => ("pandoc", "--version"),
        "xpdf" => ("pdftotext", "-v"),
        _ => return Err(format!("Unknown dependency: {name}")),
    };
    let path = primary_bin_dir().join(format!("{binary}{}", std::env::consts::EXE_SUFFIX));
    get_version_line(&path, &[flag]).map(|_| ())
        .ok_or_else(|| format!("{name} extracted but failed its version check at {}", path.display()))
}

#[tauri::command]
async fn download_dependency(dep_name: String, window: tauri::Window) -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(move || {
        let emit_name = dep_name.to_lowercase();
        let emit_name_cb = emit_name.clone();
        let win = window.clone();
        let res = match crate::downloader::handle_download_dependency_with_progress(
            dep_name,
            move |pct, dl, total| {
                let pct = pct.min(99);
                let status = if pct >= 99 {
                    "extracting"
                } else {
                    "downloading"
                };
                let _ = win.emit(
                    "fromMain",
                    serde_json::json!({
                        "type": "downloadProgress",
                        "depName": emit_name_cb,
                        "dependency": emit_name_cb,
                        "status": status,
                        "percent": pct,
                        "downloadedBytes": dl,
                        "totalBytes": total
                    }),
                );
            },
        ).and_then(|_| verify_install(&emit_name)) {
            Ok(_) => {
                let _ = window.emit(
                    "fromMain",
                    serde_json::json!({
                        "type": "downloadProgress",
                        "depName": emit_name,
                        "dependency": emit_name,
                        "status": "done",
                        "percent": 100
                    }),
                );
                serde_json::json!({ "success": true })
            }
            Err(e) => {
                let _ = window.emit(
                    "fromMain",
                    serde_json::json!({
                        "type": "downloadProgress",
                        "depName": emit_name,
                        "dependency": emit_name,
                        "status": "error",
                        "percent": 0,
                        "message": e
                    }),
                );
                serde_json::json!({ "success": false, "error": e })
            }
        };
        invalidate_dependency_cache();
        res
    })
    .await
    .unwrap_or_else(|e| serde_json::json!({ "success": false, "error": e.to_string() }))
}

#[tauri::command]
async fn delete_all_dependencies() -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(|| {
        let mut check = false;
        for i in &candidate_bin_dirs() {
            if i.exists() {
                let _ = std::fs::remove_dir_all(i);
                check = true;
            }
        }
        invalidate_dependency_cache();
        if check {
            serde_json::json!({ "success": true })
        } else {
            serde_json::json!({ "Failure": true })
        }
    })
    .await
    .unwrap_or_else(|e| serde_json::json!({ "Failure": true, "error": e.to_string() }))
}

#[tauri::command]
async fn run_self_test() -> Result<selftest::SelfTestReport, String> {
    tauri::async_runtime::spawn_blocking(selftest::run_all_tests)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn select_folder() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        return Some("C:\\Converted Files".to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        return Some(format!("{}/Converted Files", home));
    }
}

#[tauri::command]
async fn save_silent(app: tauri::AppHandle, payload: serde_json::Value) -> serde_json::Value {
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, String> {
        let kind = payload
            .get("type")
            .and_then(|value| value.as_str())
            .ok_or("Missing export type")?;
        let content = payload
            .get("content")
            .and_then(|value| value.as_str())
            .ok_or("Missing export content")?;
        let directory = app
            .path()
            .document_dir()
            .or_else(|_| app.path().home_dir())
            .map_err(|error| error.to_string())?
            .join("Shift Exports");
        exports::save(&directory, kind, content)
    })
    .await;
    match result {
        Ok(Ok(path)) => serde_json::json!({"success": true, "path": path}),
        Ok(Err(error)) => serde_json::json!({"success": false, "error": error}),
        Err(error) => serde_json::json!({"success": false, "error": error.to_string()}),
    }
}

#[tauri::command]
async fn read_metadata(path: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::fs::canonicalize(path).map_err(|error| error.to_string())?;
        let metadata =
            if let Some(binary) = find_binary(&["exiftool.exe", "exiftool"], &["exiftool"]) {
                metadata::read_with_exiftool(&path, &binary)?
            } else if metadata::is_likely_media(&path) {
                let binary = find_binary(&["ffprobe.exe", "ffprobe"], &["ffprobe"])
                    .ok_or("FFprobe or ExifTool is required to read media metadata")?;
                metadata::read_with_ffprobe(&path, &binary)?
            } else {
                return Err("ExifTool is required to read image and document metadata".into());
            };
        let mut value = serde_json::to_value(metadata).map_err(|error| error.to_string())?;
        value
            .as_object_mut()
            .unwrap()
            .retain(|_, value| !value.is_null());
        Ok(value)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn write_metadata(
    file_path: String,
    metadata: metadata::FileMetadata,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::fs::canonicalize(file_path).map_err(|error| error.to_string())?;
        if !path.is_file() {
            return Err("Choose a regular file".into());
        }
        let binary = find_binary(&["exiftool.exe", "exiftool"], &["exiftool"])
            .ok_or("ExifTool is required to edit original-file metadata")?;
        metadata::write_with_exiftool(&path, &metadata, &binary)?;
        Ok(serde_json::json!({"success":true}))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn window_minimize(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_maximize(window: tauri::Window) {
    if let Ok(maximized) = window.is_maximized() {
        if maximized {
            let _ = window.unmaximize();
        } else {
            let _ = window.maximize();
        }
    }
}

/// Discord-style close behavior: hide the window to the system tray / background
/// so reopening Shift is instantaneous.
#[tauri::command]
fn window_close(window: tauri::Window) {
    let _ = window.hide();
}

#[tauri::command]
fn window_start_dragging(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[derive(serde::Serialize)]
struct InitStatus {
    first_run: bool,
    recreated: bool,
    paths: Vec<String>,
}

#[tauri::command]
async fn initialize_output_directories(app: tauri::AppHandle) -> Result<InitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .map_err(|e| format!("Could not resolve user home directory: {}", e))?;
        let home_path = std::path::PathBuf::from(home);
        let converted_files_dir = home_path.join("Converted Files");

        let subdirs = vec!["Videos", "Audio", "Images", "Documents"];

        let app_config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
        if !app_config_dir.exists() {
            std::fs::create_dir_all(&app_config_dir)
                .map_err(|e| format!("Failed to create config dir: {}", e))?;
        }
        let flag_file = app_config_dir.join("init_flag.txt");

        let previously_initialized = flag_file.exists();
        let mut missing = false;
        for sub in &subdirs {
            if !converted_files_dir.join(sub).exists() {
                missing = true;
                break;
            }
        }

        let mut first_run = false;
        let mut recreated = false;

        if missing {
            if previously_initialized {
                recreated = true;
            } else {
                first_run = true;
            }

            for sub in &subdirs {
                let path = converted_files_dir.join(sub);
                std::fs::create_dir_all(&path)
                    .map_err(|e| format!("Failed to create output subdirectory {}: {}", sub, e))?;
            }

            if !previously_initialized {
                std::fs::write(&flag_file, "initialized")
                    .map_err(|e| format!("Failed to write initialization flag: {}", e))?;
            }
        }

        let paths = subdirs
            .iter()
            .map(|sub| converted_files_dir.join(sub).to_string_lossy().into_owned())
            .collect();

        Ok(InitStatus {
            first_run,
            recreated,
            paths,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_file_size(path: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::metadata(&path)
            .map(|m| m.len())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_default_file_manager() -> Result<(), String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|e| format!("Could not resolve user home directory: {}", e))?;

    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("xdg-open").arg(home).spawn();

    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(home).spawn();

    Ok(())
}

fn setup_system_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let open_item = MenuItem::with_id(app, "open", "Open Shift", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Shift", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Shift — Universal File Converter")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                scanner::shutdown();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _ = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Headless CLI fast-path: `Shift <file> to <format>`, `Shift test`, `Shift check`, etc.
    if let Some(exit_code) = cli::maybe_handle_cli() {
        std::process::exit(exit_code);
    }

    let start_hidden = std::env::args()
        .skip(1)
        .any(|a| matches!(a.as_str(), "--background" | "--tray" | "--minimized"));

    // Pre-warm dependency and GPU caches in the background so Settings opens in 0ms
    std::thread::spawn(|| {
        let _ = check_dependencies_sync();
        let _ = detect_gpus_sync();
    });

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let _ = setup_system_tray(app);

            if let Some(window) = app.get_webview_window("main") {
                // WebKitGTK normally consumes trackpad pinches as whole-window
                // magnification before the document receives a wheel event.
                #[cfg(target_os = "linux")]
                {
                    use gtk::{gdk::EventTouchpadPinch, glib::Propagation, prelude::WidgetExt};
                    let target = app.handle().clone();
                    window.with_webview(move |webview| {
                        use gtk::gdk::ffi::{
                            GDK_TOUCHPAD_GESTURE_PHASE_BEGIN, GDK_TOUCHPAD_GESTURE_PHASE_UPDATE,
                        };
                        webview.inner().connect_event(move |_, event| {
                            let Some(pinch) = event.downcast_ref::<EventTouchpadPinch>() else {
                                return Propagation::Proceed;
                            };
                            let phase = match pinch.as_ref().phase as i32 {
                                GDK_TOUCHPAD_GESTURE_PHASE_BEGIN => "begin",
                                GDK_TOUCHPAD_GESTURE_PHASE_UPDATE => "update",
                                _ => "end", // includes cancellation
                            };
                            let (x, y) = pinch.position();
                            let _ = target.emit("pdf-pinch", (phase, pinch.scale(), x, y));
                            Propagation::Stop
                        });
                    })?;
                }
                if start_hidden {
                    let _ = window.hide();
                } else {
                    #[cfg(target_os = "linux")]
                    {
                        let _ = window.show();
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            tools::run_tool,
            scanner::scan_file,
            scanner::update_clamav,
            pdf_ops::save_pdf_studio,
            pdf_ops::unlock_pdf_file,
            preview::read_image_preview,
            preview::read_pdf_preview,
            check_dependencies,
            get_missing_dependencies,
            detect_gpus,
            check_encoder,
            get_target_formats,
            start_conversion,
            cancel_conversion,
            download_dependency,
            delete_all_dependencies,
            run_self_test,
            select_folder,
            save_silent,
            read_metadata,
            write_metadata,
            window_minimize,
            window_maximize,
            window_close,
            window_start_dragging,
            show_item_in_folder,
            initialize_output_directories,
            open_default_file_manager,
            get_file_size
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                scanner::shutdown();
            }
        });
}
