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
    handle.progress(true).map_err(|e| e.to_string())?;

    let mut last_percent = -1;
    handle
        .progress_function(move |total_dl, now_dl, _, _| {
            if total_dl > 0.0 {
                let pct = ((now_dl / total_dl) * 100.0).clamp(0.0, 100.0).round() as i32;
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
                Err(curl::easy::WriteError::Pause)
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

pub fn extract_dependency(zip_path: &Path, dest_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("Failed to create directory: {}", e))?;

    #[cfg(target_os = "windows")]
    let status = Command::new("powershell")
        .arg("-NoProfile")
        .arg("-Command")
        .arg("Expand-Archive")
        .arg("-Path")
        .arg(zip_path)
        .arg("-DestinationPath")
        .arg(dest_dir)
        .arg("-Force")
        .status();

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
                find_and_move_exe(dest_dir, dest_dir);
                Ok(())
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

fn find_and_move_exe(current_dir: &Path, final_dir: &Path) {
    let entries = match fs::read_dir(current_dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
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
                let _ = copy_dir_recursive(&path, &target_lib);
                continue;
            }
            // ExifTool on Windows requires `exiftool_files` next to `exiftool.exe`.
            if filename == "exiftool_files" && current_dir != final_dir {
                let target_files = final_dir.join("exiftool_files");
                let _ = copy_dir_recursive(&path, &target_files);
                continue;
            }
            find_and_move_exe(&path, final_dir);
            continue;
        }

        let is_target_binary = {
            #[cfg(target_os = "windows")]
            {
                path.extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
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
            let _ = fs::rename(&path, &new_location).or_else(|_| {
                fs::copy(&path, &new_location).map(|_| ())
            });
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = fs::metadata(&new_location) {
                    let mut perms = meta.permissions();
                    perms.set_mode(0o755);
                    let _ = fs::set_permissions(&new_location, perms);
                }
            }
        }
    }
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

    let (url, file_ext) = match name.as_str() {
        "ffmpeg" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz",
                    "tar.xz",
                )
            }
        }
        "exiftool" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://sourceforge.net/projects/exiftool/files/exiftool-13.52_64.zip/download",
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://sourceforge.net/projects/exiftool/files/Image-ExifTool-13.59.tar.gz/download",
                    "tar.gz",
                )
            }
        }
        "imagemagick" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://imagemagick.org/archive/binaries/ImageMagick-7.1.1-29-portable-Q16-x64.zip",
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                ("", "")
            }
        }
        "pandoc" => {
            #[cfg(target_os = "windows")]
            {
                (
                    "https://github.com/jgm/pandoc/releases/download/3.8.3/pandoc-3.8.3-windows-x86_64.zip",
                    "zip",
                )
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://github.com/jgm/pandoc/releases/download/3.8.3/pandoc-3.8.3-linux-amd64.tar.gz",
                    "tar.gz",
                )
            }
        }
        "xpdf" => {
            #[cfg(target_os = "windows")]
            {
                ("https://dl.xpdfreader.com/xpdf-tools-win-4.06.zip", "zip")
            }
            #[cfg(not(target_os = "windows"))]
            {
                (
                    "https://dl.xpdfreader.com/xpdf-tools-linux-4.06.tar.gz",
                    "tar.gz",
                )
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

    let temp_file = bin_dir.join(format!("temp_{}.{}", name, file_ext));
    let p = progress.clone();
    download_file_with_progress(url, &temp_file, move |pct, dl, total| p(pct, dl, total))?;
    progress(99, 0, 0);
    let extract_result = extract_dependency(&temp_file, &bin_dir);
    let _ = fs::remove_file(&temp_file);
    if extract_result.is_ok() {
        progress(100, 0, 0);
    }

    extract_result
}

