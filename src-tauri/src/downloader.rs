// DOWNLOADER MODULE
//
// Handles downloading and extracting conversion dependencies
// (ffmpeg/ffprobe, exiftool + lib, pandoc, xpdf tools, imagemagick, pdf2docx)
// to the local `.bin` folder.

use curl::easy::Easy;
use std::fs;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

fn fetch_text(url: &str) -> Result<String, String> {
    let mut buf = Vec::new();
    let mut handle = Easy::new();
    handle.url(url).map_err(|e| e.to_string())?;
    handle.follow_location(true).map_err(|e| e.to_string())?;
    handle
        .timeout(Duration::from_secs(12))
        .map_err(|e| e.to_string())?;
    handle
        .useragent("Shift-Converter/1.0")
        .map_err(|e| e.to_string())?;
    {
        let mut transfer = handle.transfer();
        transfer
            .write_function(|data| {
                buf.extend_from_slice(data);
                Ok(data.len())
            })
            .map_err(|e| e.to_string())?;
        transfer.perform().map_err(|e| e.to_string())?;
    }
    let code = handle.response_code().unwrap_or(200);
    if code >= 400 {
        return Err(format!("HTTP {} for {}", code, url));
    }
    String::from_utf8(buf).map_err(|e| e.to_string())
}

fn parse_version_tuple(s: &str) -> (u32, u32) {
    let mut parts = s.split('.');
    let major = parts
        .next()
        .and_then(|p| p.parse::<u32>().ok())
        .unwrap_or(0);
    let minor = parts
        .next()
        .and_then(|p| p.parse::<u32>().ok())
        .unwrap_or(0);
    (major, minor)
}

/// Resolves the newest live ExifTool archive URL from SourceForge's RSS feed so
/// Shift never breaks with HTTP 404 when SourceForge prunes older ExifTool builds.
fn resolve_exiftool_url() -> (String, &'static str) {
    #[cfg(target_os = "windows")]
    let (prefix, suffix, fallback, ext) = (
        "https://sourceforge.net/projects/exiftool/files/exiftool-",
        "_64.zip/download",
        "https://sourceforge.net/projects/exiftool/files/exiftool-13.68_64.zip/download",
        "zip",
    );
    #[cfg(not(target_os = "windows"))]
    let (prefix, suffix, fallback, ext) = (
        "https://sourceforge.net/projects/exiftool/files/Image-ExifTool-",
        ".tar.gz/download",
        "https://sourceforge.net/projects/exiftool/files/Image-ExifTool-13.68.tar.gz/download",
        "tar.gz",
    );

    if let Ok(rss) = fetch_text("https://sourceforge.net/projects/exiftool/rss") {
        let mut best: Option<((u32, u32), String)> = None;
        let mut rest = rss.as_str();
        while let Some(start) = rest.find(prefix) {
            rest = &rest[start + prefix.len()..];
            if let Some(end) = rest.find(suffix) {
                let ver_str = &rest[..end];
                if ver_str.len() <= 10 && ver_str.chars().all(|c| c.is_ascii_digit() || c == '.') {
                    let ver = parse_version_tuple(ver_str);
                    if best.as_ref().is_none_or(|(b, _)| ver > *b) {
                        best = Some((ver, format!("{}{}{}", prefix, ver_str, suffix)));
                    }
                }
            }
        }
        if let Some((_, url)) = best {
            return (url, ext);
        }
    }

    (fallback.to_string(), ext)
}

#[cfg(target_os = "windows")]
fn resolve_imagemagick_windows_url() -> (String, &'static str) {
    if let Ok(body) =
        fetch_text("https://api.github.com/repos/ImageMagick/ImageMagick/releases/latest")
    {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body) {
            if let Some(assets) = json.get("assets").and_then(|a| a.as_array()) {
                for want_ext in [".zip", ".7z"] {
                    for asset in assets {
                        let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if name.contains("portable-Q16-x64") && name.ends_with(want_ext) {
                            if let Some(url) =
                                asset.get("browser_download_url").and_then(|v| v.as_str())
                            {
                                return (
                                    url.to_string(),
                                    if want_ext == ".zip" { "zip" } else { "7z" },
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    (
        "https://github.com/ImageMagick/ImageMagick/releases/download/7.1.2-38/ImageMagick-7.1.2-38-portable-Q16-x64.7z".to_string(),
        "7z",
    )
}

#[cfg(target_os = "windows")]
fn resolve_clamav_windows_url() -> (String, &'static str) {
    let arch_suffix = if cfg!(target_arch = "aarch64") {
        ".win.arm64.zip"
    } else {
        ".win.x64.zip"
    };

    if let Ok(body) = fetch_text("https://api.github.com/repos/Cisco-Talos/clamav/releases/latest")
    {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&body) {
            if let Some(assets) = json.get("assets").and_then(|a| a.as_array()) {
                for asset in assets {
                    let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    if name.ends_with(arch_suffix) && !name.ends_with(".sig") {
                        if let Some(url) =
                            asset.get("browser_download_url").and_then(|v| v.as_str())
                        {
                            return (url.to_string(), "zip");
                        }
                    }
                }
            }
        }
    }

    let fallback = if cfg!(target_arch = "aarch64") {
        "https://github.com/Cisco-Talos/clamav/releases/download/clamav-1.5.5/clamav-1.5.5.win.arm64.zip"
    } else {
        "https://github.com/Cisco-Talos/clamav/releases/download/clamav-1.5.5/clamav-1.5.5.win.x64.zip"
    };
    (fallback.to_string(), "zip")
}

pub fn download_file(url: &str, destination: &Path) -> Result<(), String> {
    download_file_with_progress(url, destination, |_, _, _| {})
}

pub fn download_file_with_progress(
    url: &str,
    destination: &Path,
    on_progress: impl Fn(i32, u64, u64) + Send + Sync + 'static,
) -> Result<(), String> {
    println!("Starting download for: {}", url);
    let mut file = File::create(destination)
        .map_err(|e| format!("Failed to create file at {:?}: {}", destination, e))?;

    let mut handle = Easy::new();
    handle.url(url).map_err(|e| e.to_string())?;
    handle.follow_location(true).map_err(|e| e.to_string())?;
    handle
        .useragent("Shift-Converter/1.0")
        .map_err(|e| e.to_string())?;
    handle
        .connect_timeout(Duration::from_secs(15))
        .map_err(|e| e.to_string())?;
    handle
        .timeout(Duration::from_secs(600))
        .map_err(|e| e.to_string())?;
    handle.progress(true).map_err(|e| e.to_string())?;

    let mut last_percent = -1;
    handle
        .progress_function(move |total_dl, now_dl, _, _| {
            if total_dl > 0.0 {
                let pct = ((now_dl / total_dl) * 100.0).clamp(0.0, 98.0).round() as i32;
                if pct != last_percent {
                    last_percent = pct;
                    on_progress(pct, now_dl as u64, total_dl as u64);
                }
            }
            true
        })
        .map_err(|e| e.to_string())?;

    handle
        .write_function(move |data| match file.write_all(data) {
            Ok(_) => Ok(data.len()),
            Err(e) => {
                eprintln!("Failed to write to file: {}", e);
                Ok(0)
            }
        })
        .map_err(|e| e.to_string())?;

    handle
        .perform()
        .map_err(|e| format!("Download failed: {}", e))?;

    let code = handle.response_code().unwrap_or(200);
    if code >= 400 {
        let _ = fs::remove_file(destination);
        return Err(format!("Server returned HTTP {} for {}", code, url));
    }

    println!("Download completed successfully to: {:?}", destination);
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let dest_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &dest_path)?;
        } else {
            fs::copy(entry.path(), dest_path)?;
        }
    }
    Ok(())
}

// ExifTool ships a launcher plus a sibling Perl runtime. Keep the runtime intact.
#[cfg(any(windows, test))]
fn install_windows_exiftool(archive: &Path, dest: &Path) -> Result<(), String> {
    let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(File::open(archive).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let launcher = zip
        .file_names()
        .find(|name| name.ends_with("exiftool(-k).exe"))
        .ok_or("Missing ExifTool launcher")?
        .to_owned();
    let path = zip
        .by_name(&launcher)
        .map_err(|e| e.to_string())?
        .enclosed_name()
        .ok_or("Invalid ExifTool path")?;
    zip.extract(scratch.path()).map_err(|e| e.to_string())?;
    let exe = scratch.path().join(path);
    let runtime = exe.with_file_name("exiftool_files");
    if !runtime.join("perl.exe").is_file() {
        return Err("Missing ExifTool runtime".into());
    }
    copy_dir_recursive(&runtime, &dest.join("exiftool_files")).map_err(|e| e.to_string())?;
    fs::copy(exe, dest.join("exiftool.exe")).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn find_dir_containing(root: &Path, target_file: &str, depth: usize) -> Option<std::path::PathBuf> {
    if root.join(target_file).is_file() {
        return Some(root.to_path_buf());
    }
    if depth == 0 {
        return None;
    }
    for entry in fs::read_dir(root).ok()?.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(found) = find_dir_containing(&p, target_file, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn install_windows_clamav(archive: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let dest = crate::scanner::install_dir()
        .ok_or_else(|| "Could not determine ClamAV install directory".to_string())?;
    let staging = tempfile::tempdir().map_err(|e| e.to_string())?;

    let tar_ok = Command::new("tar")
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(staging.path())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .is_ok_and(|s| s.success());

    if !tar_ok {
        let file = File::open(archive).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
        zip.extract(staging.path()).map_err(|e| e.to_string())?;
    }

    let root = find_dir_containing(staging.path(), "clamscan.exe", 3)
        .ok_or_else(|| "ClamAV archive did not contain clamscan.exe".to_string())?;

    fs::create_dir_all(&dest).map_err(|e| format!("Failed to create ClamAV directory: {e}"))?;
    for entry in fs::read_dir(&root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        // Skip sample configs and docs; keep executables, DLLs, and certs
        if name_str.eq_ignore_ascii_case("conf_examples")
            || name_str.eq_ignore_ascii_case("doc")
            || name_str.eq_ignore_ascii_case("include")
            || name_str.eq_ignore_ascii_case("lib")
        {
            continue;
        }
        let target = dest.join(&name);
        if src.is_dir() {
            copy_dir_recursive(&src, &target).map_err(|e| e.to_string())?;
        } else {
            fs::copy(&src, &target).map_err(|e| e.to_string())?;
        }
    }

    crate::scanner::ensure_windows_config(&dest, &dest)?;
    // Download virus definitions immediately so ClamAV is ready to scan out of the box.
    crate::scanner::update_definitions_sync()?;
    Ok(())
}

#[cfg(test)]
#[test]
#[ignore = "requires the official Windows archive and an empty destination"]
fn windows_exiftool_archive() {
    let input = std::env::var("SHIFT_EXIF_ZIP").unwrap();
    let output = std::env::var("SHIFT_EXIF_DEST").unwrap();
    let dest = Path::new(&output);
    fs::create_dir(dest).unwrap();
    install_windows_exiftool(Path::new(&input), dest).unwrap();
    assert!(dest.join("exiftool.exe").is_file());
    assert!(dest.join("exiftool_files/perl.exe").is_file());
}

pub fn extract_dependency(zip_path: &Path, install_dir: &Path) -> Result<(), String> {
    // Isolate concurrent extractions from other tools and existing installs.
    let staging = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dest_dir = staging.path();
    fs::create_dir_all(dest_dir).map_err(|e| format!("Failed to create directory: {}", e))?;

    #[cfg(target_os = "windows")]
    let status = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        // Windows 10/11 built-in bsdtar extracts both .zip and .7z quickly with no console flash.
        let tar_res = Command::new("tar")
            .arg("-xf")
            .arg(zip_path)
            .arg("-C")
            .arg(dest_dir)
            .creation_flags(CREATE_NO_WINDOW)
            .status();

        match tar_res {
            Ok(s) if s.success() => Ok(s),
            _ if zip_path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("zip")) =>
            {
                Command::new("powershell")
                    .arg("-NoProfile")
                    .arg("-NonInteractive")
                    .arg("-Command")
                    .arg("Expand-Archive")
                    .arg("-Path")
                    .arg(zip_path)
                    .arg("-DestinationPath")
                    .arg(dest_dir)
                    .arg("-Force")
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
            }
            other => other,
        }
    };

    #[cfg(not(target_os = "windows"))]
    let status = {
        let path_str = zip_path.to_string_lossy();
        if path_str.ends_with(".tar.gz") || path_str.ends_with(".tgz") {
            Command::new("tar")
                .arg("-xzf")
                .arg(zip_path)
                .arg("-C")
                .arg(dest_dir)
                .status()
        } else if path_str.ends_with(".tar.xz") {
            Command::new("tar")
                .arg("-xJf")
                .arg(zip_path)
                .arg("-C")
                .arg(dest_dir)
                .status()
        } else {
            Command::new("unzip")
                .arg("-o")
                .arg(zip_path)
                .arg("-d")
                .arg(dest_dir)
                .status()
        }
    };

    match status {
        Ok(exit_status) => {
            if exit_status.success() {
                println!("Successfully extracted {:?}", zip_path);
                find_and_move_exe(dest_dir, install_dir)
                    .map_err(|e| format!("Installation failed: {e}"))
            } else {
                let err_msg = format!("Failed to extract {:?}", zip_path);
                eprintln!("{}", err_msg);
                Err(err_msg)
            }
        }
        Err(e) => {
            let err_msg = format!("Failed to launch extraction process: {}", e);
            eprintln!("{}", err_msg);
            Err(err_msg)
        }
    }
}

fn find_and_move_exe(current_dir: &Path, final_dir: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(current_dir)? {
        let entry = entry?;
        if entry.file_type()?.is_symlink() {
            continue;
        }
        let path = entry.path();
        let filename = path.file_name().and_then(|f| f.to_str()).unwrap_or("");

        if path.is_dir() {
            // Skip 32-bit xpdf binaries when 64-bit exists
            if filename == "bin32" {
                continue;
            }
            // ExifTool on Linux/macOS requires its Perl `lib/Image/ExifTool.pm` directory
            // right next to the `exiftool` script inside `.bin/lib`.
            if filename == "lib" && current_dir != final_dir && path.join("Image").is_dir() {
                let target_lib = final_dir.join("lib");
                copy_dir_recursive(&path, &target_lib)?;
                continue;
            }
            // ExifTool on Windows requires `exiftool_files` next to `exiftool.exe`.
            if filename == "exiftool_files" && current_dir != final_dir {
                let target_files = final_dir.join("exiftool_files");
                copy_dir_recursive(&path, &target_files)?;
                continue;
            }
            find_and_move_exe(&path, final_dir)?;
            continue;
        }

        let is_target_binary = {
            #[cfg(target_os = "windows")]
            {
                path.extension().is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("exe")
                        || ext.eq_ignore_ascii_case("dll")
                        || ext.eq_ignore_ascii_case("xml")
                })
            }
            #[cfg(not(target_os = "windows"))]
            {
                path.is_file()
                    && matches!(
                        filename,
                        "ffmpeg"
                            | "ffprobe"
                            | "exiftool"
                            | "pandoc"
                            | "pdftotext"
                            | "pdftohtml"
                            | "pdftoppm"
                            | "pdfinfo"
                            | "pdfimages"
                            | "magick"
                            | "convert"
                    )
            }
        };

        if is_target_binary && current_dir != final_dir {
            let dest_name = if filename.eq_ignore_ascii_case("exiftool(-k).exe") {
                "exiftool.exe"
            } else {
                filename
            };
            let new_location = final_dir.join(dest_name);
            fs::copy(&path, &new_location)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = fs::metadata(&new_location) {
                    let mut perms = meta.permissions();
                    perms.set_mode(0o755);
                    fs::set_permissions(&new_location, perms)?;
                }
            }
        }
    }
    Ok(())
}

pub fn install_pip_package(package_name: &str) -> Result<(), String> {
    let python = crate::find_in_path(&["python3", "python", "py"])
        .ok_or_else(|| "Python is not installed or not in PATH".to_string())?;

    let mut cmd = Command::new(&python);
    cmd.arg("-m").arg("pip").arg("install").arg(package_name);

    #[cfg(not(target_os = "windows"))]
    {
        cmd.arg("--break-system-packages");
    }

    match cmd.status() {
        Ok(exit_status) if exit_status.success() => {
            println!("Successfully installed {}", package_name);
            Ok(())
        }
        Ok(status) => Err(format!(
            "pip exited with {} while installing {}",
            status, package_name
        )),
        Err(e) => Err(format!("Failed to launch Python ({:?}): {}", python, e)),
    }
}

pub fn handle_download_dependency(dep_name: String) -> Result<(), String> {
    handle_download_dependency_with_progress(dep_name, |_, _, _| {})
}

pub fn handle_download_dependency_with_progress(
    dep_name: String,
    on_progress: impl Fn(i32, u64, u64) + Send + Sync + 'static,
) -> Result<(), String> {
    let progress = std::sync::Arc::new(on_progress);
    let name = dep_name.to_lowercase();
    let bin_dir = crate::primary_bin_dir();
    if !bin_dir.exists() {
        fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
    }

    if name == "pdf2docx" {
        progress(15, 0, 0);
        let res = install_pip_package("pdf2docx");
        if res.is_ok() {
            progress(100, 0, 0);
        }
        return res;
    }

    // Special case on Linux: ImageMagick provides a standalone static AppImage binary (`magick`)
    #[cfg(target_os = "linux")]
    if name == "imagemagick" {
        let magick_dest = bin_dir.join("magick");
        let p = progress.clone();
        download_file_with_progress(
            "https://imagemagick.org/archive/binaries/magick",
            &magick_dest,
            move |pct, dl, total| p(pct, dl, total),
        )?;
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(&magick_dest) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = fs::set_permissions(&magick_dest, perms);
        }
        progress(100, 0, 0);
        return Ok(());
    }

    let (url, file_ext): (String, &str) = match name.as_str() {
        "ffmpeg" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip".to_string(),
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
                        .to_string(),
                    "tar.xz",
                )
            }
        }
        "exiftool" => resolve_exiftool_url(),
        "imagemagick" => {
            #[cfg(target_os = "windows")]
            {
                resolve_imagemagick_windows_url()
            }
            #[cfg(not(target_os = "windows"))]
            {
                (String::new(), "")
            }
        }
        "pandoc" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://github.com/jgm/pandoc/releases/download/3.8.3/pandoc-3.8.3-windows-x86_64.zip".to_string(),
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://github.com/jgm/pandoc/releases/download/3.8.3/pandoc-3.8.3-linux-amd64.tar.gz".to_string(),
                    "tar.gz",
                )
            }
        }
        "xpdf" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://dl.xpdfreader.com/xpdf-tools-win-4.06.zip".to_string(),
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://dl.xpdfreader.com/xpdf-tools-linux-4.06.tar.gz".to_string(),
                    "tar.gz",
                )
            }
        }
        "clamav" => {
            #[cfg(target_os = "windows")]
            {
                resolve_clamav_windows_url()
            }
            #[cfg(not(target_os = "windows"))]
            {
                (String::new(), "")
            }
        }
        _ => return Err(format!("Unknown dependency: {}", dep_name)),
    };

    if url.is_empty() {
        return Err(format!(
            "No download URL available for {} on this platform",
            dep_name
        ));
    }

    let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
    let temp_file = scratch.path().join(format!("temp_{}.{}", name, file_ext));
    let download = |source: &str| -> Result<(), String> {
        let p = progress.clone();
        download_file_with_progress(source, &temp_file, move |pct, dl, total| p(pct, dl, total))?;
        if file_ext == "zip" {
            let f = File::open(&temp_file).map_err(|e| e.to_string())?;
            zip::ZipArchive::new(f).map_err(|_| format!("{name} download was not a valid ZIP"))?;
        }
        Ok(())
    };
    let fallback = "https://sourceforge.net/projects/exiftool/files/exiftool-13.68_64.zip/download";
    if let Err(error) = download(&url) {
        if !cfg!(windows) || name != "exiftool" || url == fallback {
            return Err(error);
        }
        download(fallback)?;
    }
    progress(99, 0, 0);
    #[cfg(windows)]
    if name == "exiftool" {
        return install_windows_exiftool(&temp_file, &bin_dir);
    }
    #[cfg(windows)]
    if name == "clamav" {
        install_windows_clamav(&temp_file)?;
        progress(100, 0, 0);
        return Ok(());
    }
    let extract_result = extract_dependency(&temp_file, &bin_dir);
    let _ = fs::remove_file(&temp_file);
    if extract_result.is_ok() {
        progress(100, 0, 0);
    }

    extract_result
}
