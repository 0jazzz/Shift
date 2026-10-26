use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
use tauri::Emitter;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ConversionTask {
    pub task_id: String,
    pub input_path: String,
    pub target_format: String,
    pub output_dir: String,
    #[serde(default)]
    pub metadata: Option<crate::metadata::FileMetadata>,
    #[serde(default)]
    pub gpu_preference: Option<String>,
    #[serde(default)]
    pub quality_preset: Option<String>,
}

fn active_pids() -> &'static Mutex<HashMap<String, u32>> {
    static PIDS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
    PIDS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_pid(task_id: &str, pid: u32) {
    if let Ok(mut map) = active_pids().lock() {
        map.insert(task_id.to_string(), pid);
    }
}

fn unregister_pid(task_id: &str) {
    if let Ok(mut map) = active_pids().lock() {
        map.remove(task_id);
    }
}

pub fn cancel_task_process(task_id: &str) -> bool {
    let pid = active_pids()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(task_id));
    if let Some(pid) = pid {
        #[cfg(target_os = "windows")]
        {
            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &pid.to_string()])
                .status();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = Command::new("kill")
                .args(["-9", &pid.to_string()])
                .status();
        }
        true
    } else {
        false
    }
}

/// An exclusively created workspace. Only files in this directory are cleaned up.
pub(crate) struct Workspace(pub(crate) PathBuf);
impl Workspace {
    pub(crate) fn new(parent: &Path) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        for _ in 0..1000 {
            let path = parent.join(format!(
                ".shift-work-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!("Could not create conversion workspace: {error}"))
                }
            }
        }
        Err("Could not allocate a conversion workspace".into())
    }
}
impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Reserve a new name atomically so duplicate names and concurrent batches never overwrite.
fn publish(
    staged: &Path,
    directory: &Path,
    stem: &str,
    extension: &str,
) -> Result<PathBuf, String> {
    for suffix in 0..10000 {
        let name = if suffix == 0 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem} ({suffix}).{extension}")
        };
        let path = directory.join(name);
        let mut destination = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Could not create output: {error}")),
        };
        let result = File::open(staged)
            .and_then(|mut input| std::io::copy(&mut input, &mut destination))
            .and_then(|_| destination.sync_all());
        drop(destination);
        if let Err(error) = result {
            let _ = fs::remove_file(&path);
            return Err(format!("Could not save converted file: {error}"));
        }
        return Ok(path);
    }
    Err("Too many files with the same output name".into())
}

fn media_duration(input: &Path) -> Option<f64> {
    let probe = crate::find_binary(&["ffprobe.exe", "ffprobe"], &["ffprobe"])?;
    let result = Command::new(probe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(input)
        .output()
        .ok()?;
    let duration = String::from_utf8_lossy(&result.stdout)
        .trim()
        .parse::<f64>()
        .ok()?;
    (result.status.success() && duration.is_finite() && duration > 0.0).then_some(duration)
}

fn stderr_tail(mut stream: impl Read) -> String {
    let mut tail = Vec::new();
    let mut chunk = [0u8; 4096];
    while let Ok(count) = stream.read(&mut chunk) {
        if count == 0 {
            break;
        }
        tail.extend_from_slice(&chunk[..count]);
        if tail.len() > 16384 {
            tail.drain(..tail.len() - 16384);
        }
    }
    String::from_utf8_lossy(&tail).trim().to_string()
}

fn detect_pandoc_pdf_engine() -> Option<PathBuf> {
    crate::find_binary(
        &[
            "weasyprint.exe",
            "weasyprint",
            "typst.exe",
            "typst",
            "wkhtmltopdf.exe",
            "wkhtmltopdf",
            "pdflatex.exe",
            "pdflatex",
            "xelatex.exe",
            "xelatex",
            "lualatex.exe",
            "lualatex",
        ],
        &[
            "weasyprint",
            "typst",
            "wkhtmltopdf",
            "pdflatex",
            "xelatex",
            "lualatex",
        ],
    )
}

fn convert_pdf_to_docx_fallback(input: &Path, output: &Path) -> Result<(), String> {
    let pandoc = crate::find_binary(&["pandoc.exe", "pandoc"], &["pandoc"])
        .ok_or_else(|| "Pandoc is required for PDF to DOCX conversion".to_string())?;
    let parent = output.parent().unwrap_or_else(|| Path::new("."));

    if let Some(pdftohtml) = crate::find_binary(&["pdftohtml.exe", "pdftohtml"], &["pdftohtml"]) {
        let html_out = parent.join("pdf_extract.html");
        if let Ok(res) = Command::new(pdftohtml)
            .args(["-s", "-i", "-noframes", "-enc", "UTF-8", "-stdout"])
            .arg(input)
            .output()
        {
            if res.status.success() && !res.stdout.is_empty() {
                if fs::write(&html_out, &res.stdout).is_ok() {
                    let status = Command::new(&pandoc)
                        .args(["-f", "html", "-t", "docx"])
                        .arg(&html_out)
                        .arg("-o")
                        .arg(output)
                        .status();
                    let _ = fs::remove_file(&html_out);
                    if status.is_ok_and(|s| s.success())
                        && output.is_file()
                        && output.metadata().map(|m| m.len()).unwrap_or(0) > 0
                    {
                        return Ok(());
                    }
                }
            }
        }
    }

    let pdftotext = crate::find_binary(&["pdftotext.exe", "pdftotext"], &["pdftotext"])
        .ok_or_else(|| "pdftotext or pdf2docx is required for PDF to DOCX conversion".to_string())?;
    let txt_out = parent.join("pdf_extract.txt");
    let status = Command::new(pdftotext)
        .args(["-enc", "UTF-8"])
        .arg(input)
        .arg(&txt_out)
        .status()
        .map_err(|e| format!("Failed to run pdftotext: {e}"))?;
    if !status.success() || !txt_out.is_file() {
        return Err("pdftotext failed to extract text from PDF".into());
    }

    let status = Command::new(&pandoc)
        .args(["-f", "markdown", "-t", "docx"])
        .arg(&txt_out)
        .arg("-o")
        .arg(output)
        .status()
        .map_err(|e| format!("Failed to run pandoc: {e}"))?;
    let _ = fs::remove_file(&txt_out);
    if !status.success() {
        return Err("Pandoc failed to build DOCX from extracted PDF text".into());
    }
    Ok(())
}

pub fn execute_step(
    input: &Path,
    output: &Path,
    converter: &str,
    metadata: Option<&crate::metadata::FileMetadata>,
    on_progress: impl Fn(f32) + Send + Sync + 'static,
) -> Result<(), String> {
    execute_step_with_options(input, output, converter, metadata, None, None, None, on_progress)
}

#[allow(clippy::too_many_arguments)]
pub fn execute_step_with_options(
    input: &Path,
    output: &Path,
    converter: &str,
    metadata: Option<&crate::metadata::FileMetadata>,
    gpu_preference: Option<&str>,
    quality_preset: Option<&str>,
    task_id: Option<&str>,
    on_progress: impl Fn(f32) + Send + Sync + 'static,
) -> Result<(), String> {
    let input_ext = input
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let output_ext = output
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let preset = quality_preset.unwrap_or("balanced").to_ascii_lowercase();

    let effective_converter = if converter == "libreoffice"
        && crate::find_binary(
            &["soffice.exe", "soffice", "libreoffice"],
            &["soffice", "libreoffice"],
        )
        .is_none()
    {
        if crate::find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]).is_some()
            && !matches!(input_ext.as_str(), "doc")
        {
            "pandoc"
        } else if crate::find_binary(&["ebook-convert.exe", "ebook-convert"], &["ebook-convert"])
            .is_some()
        {
            "ebook-convert"
        } else {
            "libreoffice"
        }
    } else {
        converter
    };

    if effective_converter == "python" {
        if let Some(py) = crate::find_binary(
            &["python.exe", "python", "python3"],
            &["python3", "python", "py"],
        ) {
            let has_pdf2docx = Command::new(&py)
                .args(["-c", "import pdf2docx"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if has_pdf2docx {
                let res = Command::new(&py)
                    .args([
                        "-c",
                        "import sys; from pdf2docx import Converter; cv = Converter(sys.argv[1]); cv.convert(sys.argv[2]); cv.close()",
                    ])
                    .arg(input)
                    .arg(output)
                    .output();
                if let Ok(out) = res {
                    if out.status.success()
                        && output.is_file()
                        && output.metadata().map(|m| m.len()).unwrap_or(0) > 0
                    {
                        on_progress(100.0);
                        return Ok(());
                    }
                }
            }
        }
        convert_pdf_to_docx_fallback(input, output)?;
        on_progress(100.0);
        return Ok(());
    }

    let binary = match effective_converter {
        "ffmpeg" => crate::find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]),
        "imagemagick" => crate::find_binary(
            &["magick.exe", "magick", "convert.exe", "convert"],
            &["magick", "convert"],
        ),
        "pandoc" => crate::find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]),
        "libreoffice" => crate::find_binary(
            &["soffice.exe", "soffice", "libreoffice"],
            &["soffice", "libreoffice"],
        ),
        "ebook-convert" => {
            crate::find_binary(&["ebook-convert.exe", "ebook-convert"], &["ebook-convert"])
        }
        "xpdf" => crate::find_binary(&["pdftotext.exe", "pdftotext"], &["pdftotext"]),
        _ => return Err(format!("Unknown converter: {effective_converter}")),
    }
    .ok_or_else(|| format!("Required binary for {effective_converter} not found"))?;

    let is_video_out = matches!(output_ext.as_str(), "mp4" | "mkv" | "mov" | "avi");
    let hw_encoder: Option<&'static str> = if effective_converter == "ffmpeg" && is_video_out {
        gpu_preference.and_then(|gpu| {
            let lower = gpu.to_ascii_lowercase();
            if lower.contains("nvidia") || lower.contains("geforce") || lower.contains("rtx") || lower.contains("gtx") {
                Some("h264_nvenc")
            } else if lower.contains("amd") || lower.contains("radeon") {
                #[cfg(target_os = "windows")]
                {
                    Some("h264_amf")
                }
                #[cfg(not(target_os = "windows"))]
                {
                    None
                }
            } else if lower.contains("intel") || lower.contains("arc") || lower.contains("iris") {
                Some("h264_qsv")
            } else {
                None
            }
        })
    } else {
        None
    };

    let build_command = |use_hw_encoder: Option<&str>| -> Command {
        let mut command = Command::new(&binary);
        match effective_converter {
            "ffmpeg" => {
                command
                    .args([
                        "-nostdin",
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-nostats",
                        "-threads",
                        "0",
                        "-i",
                    ])
                    .arg(input)
                    .args(["-y", "-progress", "pipe:1"]);

                if input_ext == "gif"
                    && matches!(output_ext.as_str(), "mp4" | "mov" | "mkv" | "webm")
                {
                    command.args([
                        "-vf",
                        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                        "-pix_fmt",
                        "yuv420p",
                    ]);
                }

                if is_video_out {
                    if let Some(hw) = use_hw_encoder {
                        command.args(["-c:v", hw]);
                    } else if matches!(output_ext.as_str(), "mp4" | "mkv" | "mov") {
                        let crf = match preset.as_str() {
                            "high" | "lossless" => "18",
                            "compact" => "28",
                            _ => "23",
                        };
                        command.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", crf]);
                    }
                } else if matches!(output_ext.as_str(), "mp3" | "aac" | "ogg" | "m4a") {
                    let bitrate = match preset.as_str() {
                        "high" | "lossless" => "320k",
                        "compact" => "128k",
                        _ => "192k",
                    };
                    command.args(["-b:a", bitrate]);
                }

                if let Some(m) = metadata {
                    if m.extra_tags.get("__strip_all").is_some_and(|v| v == "true") {
                        command.args(["-map_metadata", "-1"]);
                    }
                    for (key, value) in &m.extra_tags {
                        if key == "__strip_all" || crate::metadata::is_read_only_key(key) {
                            continue;
                        }
                        if let Some(ff_key) = crate::metadata::map_key_to_ffmpeg_tag(key) {
                            command.arg("-metadata").arg(format!("{ff_key}={value}"));
                        } else if key
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                        {
                            command.arg("-metadata").arg(format!("{key}={value}"));
                        }
                    }
                    for (key, value) in [
                        ("title", &m.title),
                        ("artist", &m.artist),
                        ("album", &m.album),
                        ("genre", &m.genre),
                        ("date", &m.year),
                        ("comment", &m.comment),
                    ] {
                        if let Some(value) = value {
                            command.arg("-metadata").arg(format!("{key}={value}"));
                        }
                    }
                }
                command.arg(output);
            }
            "imagemagick" => {
                if input_ext == "pdf" {
                    command.args(["-density", "150"]);
                }
                if matches!(
                    input_ext.as_str(),
                    "pdf" | "gif" | "tiff" | "tif" | "ico" | "webp"
                ) && matches!(
                    output_ext.as_str(),
                    "jpg" | "jpeg" | "png" | "webp" | "bmp" | "ico" | "avif"
                ) {
                    let first_frame = format!("{}[0]", input.display());
                    command.arg(first_frame);
                } else {
                    command.arg(input);
                }

                if matches!(output_ext.as_str(), "jpg" | "jpeg") && input_ext == "pdf" {
                    command.args(["-background", "white", "-alpha", "remove", "-alpha", "off"]);
                }
                if matches!(output_ext.as_str(), "jpg" | "jpeg" | "webp" | "avif") {
                    let q = match preset.as_str() {
                        "high" | "lossless" => "95",
                        "compact" => "72",
                        _ => "86",
                    };
                    command.args(["-quality", q]);
                }
                if preset == "compact" {
                    command.arg("-strip");
                }
                if output_ext == "ico" {
                    command.args(["-define", "icon:auto-resize=256,128,64,48,32,16"]);
                }
                command.arg(output);
            }
            "pandoc" => {
                if input_ext == "txt" {
                    command.args(["-f", "markdown"]);
                }
                if output_ext == "txt" {
                    command.args(["-t", "plain"]);
                }
                if output_ext == "pdf" {
                    if let Some(pdf_engine) = detect_pandoc_pdf_engine() {
                        command.arg(format!("--pdf-engine={}", pdf_engine.display()));
                    } else if let Some(ebook) = crate::find_binary(
                        &["ebook-convert.exe", "ebook-convert"],
                        &["ebook-convert"],
                    ) {
                        command = Command::new(ebook);
                        command.arg(input).arg(output);
                    }
                }
                if command.get_program() == binary.as_os_str() {
                    command.arg("--quiet").arg(input).arg("-o").arg(output);
                }
            }
            "ebook-convert" => {
                command.arg(input).arg(output);
            }
            "libreoffice" => {
                let directory = output.parent().unwrap_or_else(|| Path::new("."));
                if let Ok(profile) =
                    tauri::Url::from_directory_path(directory.join("office-profile"))
                {
                    command.arg(format!("-env:UserInstallation={profile}"));
                }
                command
                    .args(["--headless", "--convert-to"])
                    .arg(output.extension().unwrap_or_default())
                    .arg("--outdir")
                    .arg(directory)
                    .arg(input);
            }
            "xpdf" => {
                command
                    .args(["-enc", "UTF-8", "-layout"])
                    .arg(input)
                    .arg(output);
            }
            _ => unreachable!(),
        }
        command
    };

    let duration = if effective_converter == "ffmpeg" {
        media_duration(input)
    } else {
        None
    };

    let progress_cb: Arc<dyn Fn(f32) + Send + Sync> = Arc::new(on_progress);

    let run_cmd =
        |mut cmd: Command, progress_cb: Arc<dyn Fn(f32) + Send + Sync>| -> Result<(), String> {
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Failed to start {effective_converter}: {error}"))?;

        if let Some(id) = task_id {
            register_pid(id, child.id());
        }

        let stdout = child.stdout.take().ok_or("Missing process output pipe")?;
        let stderr = child.stderr.take().ok_or("Missing process error pipe")?;
        let error_reader = std::thread::spawn(move || stderr_tail(stderr));
        let progress_reader = std::thread::spawn(move || {
            let mut last = -1;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let (Some(duration), Some(value)) = (duration, line.strip_prefix("out_time_us="))
                {
                    if let Ok(micros) = value.parse::<f64>() {
                        let percent =
                            (micros / 1_000_000.0 / duration * 100.0).clamp(0.0, 99.0) as i32;
                        if percent > last {
                            last = percent;
                            progress_cb(percent as f32);
                        }
                    }
                }
            }
        });
        let status = child.wait();
        if let Some(id) = task_id {
            unregister_pid(id);
        }
        if status.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = progress_reader.join();
        let errors = error_reader.join().unwrap_or_default();
        let status = status.map_err(|error| format!("Process failed: {error}"))?;
        if !status.success() {
            if effective_converter == "ffmpeg"
                && errors.contains("Output file does not contain any stream")
            {
                return Err("This video file does not contain an audio track to extract.".into());
            }
            return Err(format!("{effective_converter} failed ({status}): {errors}"));
        }
        Ok(())
    };

    if let Some(hw) = hw_encoder {
        if run_cmd(build_command(Some(hw)), progress_cb.clone()).is_err() {
            let _ = fs::remove_file(output);
            run_cmd(build_command(None), progress_cb)?;
        }
    } else {
        run_cmd(build_command(None), progress_cb)?;
    }

    if effective_converter == "libreoffice" {
        let generated = output
            .parent()
            .unwrap()
            .join(input.file_stem().ok_or("Invalid input name")?)
            .with_extension(output.extension().unwrap());
        if generated != output && generated.is_file() {
            fs::rename(generated, output)
                .map_err(|error| format!("Could not collect office output: {error}"))?;
        }
    }
    if effective_converter == "imagemagick" && !output.is_file() {
        if let (Some(parent), Some(stem), Some(ext)) = (
            output.parent(),
            output.file_stem().and_then(|s| s.to_str()),
            output.extension().and_then(|e| e.to_str()),
        ) {
            let first_page = parent.join(format!("{stem}-0.{ext}"));
            if first_page.is_file() {
                let _ = fs::rename(&first_page, output);
            }
        }
    }
    if !output.is_file() {
        return Err(format!("{effective_converter} finished without creating the expected output. Multi-page or multi-frame files may require a different target format."));
    }
    if output.metadata().map_err(|error| error.to_string())?.len() == 0 {
        return Err(format!("{effective_converter} created an empty output file"));
    }
    Ok(())
}

pub fn convert_task(
    task: ConversionTask,
    on_progress: Arc<dyn Fn(f32) + Send + Sync>,
) -> Result<PathBuf, String> {
    let input = fs::canonicalize(&task.input_path)
        .map_err(|_| "Input file does not exist or cannot be accessed")?;
    if !input.is_file() {
        return Err("Choose a file, not a directory".into());
    }
    let extension = input
        .extension()
        .and_then(|v| v.to_str())
        .ok_or("Input file has no extension")?
        .to_lowercase();
    let target = task
        .target_format
        .trim()
        .trim_start_matches('.')
        .to_lowercase();
    let graph = crate::conversion_graph::ConversionGraph::new();
    if !graph.get_targets(&extension).contains(&target) {
        return Err(format!(
            "Conversion from {extension} to {target} is not supported"
        ));
    }
    let steps = graph
        .find_path(&extension, &target)
        .ok_or("No conversion route")?;
    if task.output_dir.trim().is_empty() {
        return Err("Choose an output folder".into());
    }
    fs::create_dir_all(&task.output_dir)
        .map_err(|error| format!("Could not create output folder: {error}"))?;
    let directory = fs::canonicalize(&task.output_dir).map_err(|error| error.to_string())?;
    let workspace = Workspace::new(&directory)?;
    let mut current = input.clone();
    for (index, step) in steps.iter().enumerate() {
        let staged = workspace.0.join(format!("step-{index}.{}", step.target));
        let start = index as f32 / steps.len() as f32 * 100.0;
        on_progress(start);
        let progress = on_progress.clone();
        let count = steps.len() as f32;
        execute_step_with_options(
            &current,
            &staged,
            &step.converter,
            if index + 1 == steps.len() {
                task.metadata.as_ref()
            } else {
                None
            },
            task.gpu_preference.as_deref(),
            task.quality_preset.as_deref(),
            Some(&task.task_id),
            move |percent| progress(start + percent / count),
        )?;
        current = staged;
    }
    if let Some(metadata) = task.metadata.as_ref().filter(|metadata| {
        !metadata.is_empty() && steps.last().is_some_and(|step| step.converter != "ffmpeg")
    }) {
        let exiftool = crate::find_binary(&["exiftool.exe", "exiftool"], &["exiftool"])
            .ok_or("ExifTool is required to apply the requested metadata")?;
        crate::metadata::write_with_exiftool(&current, metadata, &exiftool)?;
    }
    let stem = input
        .file_stem()
        .and_then(|v| v.to_str())
        .ok_or("Invalid input filename")?;
    let output = publish(&current, &directory, stem, &target)?;
    on_progress(100.0);
    Ok(output)
}

pub fn convert_file(task: ConversionTask, window: tauri::Window) -> Result<PathBuf, String> {
    let id = task.task_id.clone();
    convert_task(
        task,
        Arc::new(move |percent| {
            let _ = window.emit("fromMain", serde_json::json!({ "type": "conversionProgress", "taskId": id, "percent": percent.round() as i32, "status": "converting" }));
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(input: &Path, output: &Path, target: &str) -> ConversionTask {
        ConversionTask {
            task_id: "test".into(),
            input_path: input.to_string_lossy().into(),
            output_dir: output.to_string_lossy().into(),
            target_format: target.into(),
            metadata: None,
            gpu_preference: None,
            quality_preset: None,
        }
    }

    #[test]
    fn output_names_never_overwrite_existing_files() {
        let root = Workspace::new(&std::env::temp_dir()).unwrap();
        let staged = root.0.join("staged");
        fs::write(&staged, b"new").unwrap();
        fs::write(root.0.join("photo.jpg"), b"original").unwrap();
        assert_eq!(
            publish(&staged, &root.0, "photo", "jpg").unwrap(),
            root.0.join("photo (1).jpg")
        );
        assert_eq!(
            publish(&staged, &root.0, "photo", "jpg").unwrap(),
            root.0.join("photo (2).jpg")
        );
        assert_eq!(fs::read(root.0.join("photo.jpg")).unwrap(), b"original");
    }

    #[test]
    fn metadata_payload_does_not_require_extra_tags() {
        let parsed: ConversionTask = serde_json::from_value(serde_json::json!({"taskId":"1", "inputPath":"a.mp3", "targetFormat":"WAV", "outputDir":"out", "metadata":{"title":"A title"}})).unwrap();
        assert_eq!(parsed.metadata.unwrap().title.as_deref(), Some("A title"));
    }

    #[test]
    fn invalid_targets_cannot_create_outputs() {
        let root = Workspace::new(&std::env::temp_dir()).unwrap();
        let input = root.0.join("image.png");
        fs::write(&input, b"unchanged").unwrap();
        for target in ["PNG", "MP3", "../escape", "unknown"] {
            assert!(
                convert_task(task(&input, &root.0.join("out"), target), Arc::new(|_| {})).is_err()
            );
        }
        assert!(!root.0.join("out").exists());
        assert_eq!(fs::read(input).unwrap(), b"unchanged");
    }

    #[test]
    fn export_writes_content_without_overwriting() {
        let root = Workspace::new(&std::env::temp_dir()).unwrap();
        let first = crate::exports::save(&root.0, "logs", "First log\n").unwrap();
        let second = crate::exports::save(&root.0, "logs", "Second log\n").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(first).unwrap(), "First log\n");
        assert!(crate::exports::save(&root.0, "../escape", "test").is_err());
    }
}
