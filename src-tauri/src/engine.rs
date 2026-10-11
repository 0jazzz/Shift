use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use tauri::Emitter;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ConversionTask {
    pub task_id: String,
    pub input_path: String,
    pub target_format: String,
    pub output_dir: String,
    pub metadata: Option<crate::metadata::FileMetadata>,
}

/// An exclusively created workspace. Only files in this directory are cleaned up.
struct Workspace(PathBuf);
impl Workspace {
    fn new(parent: &Path) -> Result<Self, String> {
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

pub fn execute_step(
    input: &Path,
    output: &Path,
    converter: &str,
    metadata: Option<&crate::metadata::FileMetadata>,
    on_progress: impl Fn(f32) + Send + 'static,
) -> Result<(), String> {
    let binary = match converter {
        "ffmpeg" => crate::find_binary(&["ffmpeg.exe", "ffmpeg"], &["ffmpeg"]),
        "imagemagick" => crate::find_binary(
            &["magick.exe", "magick", "convert.exe", "convert"],
            &["magick", "convert"],
        ),
        "pandoc" => crate::find_binary(&["pandoc.exe", "pandoc"], &["pandoc"]),
        "libreoffice" => crate::find_binary(&["soffice.exe", "soffice"], &["soffice"]),
        "xpdf" => crate::find_binary(&["pdftotext.exe", "pdftotext"], &["pdftotext"]),
        "python" => crate::find_binary(
            &["python.exe", "python", "python3"],
            &["python", "python3", "py"],
        ),
        _ => return Err(format!("Unknown converter: {converter}")),
    }
    .ok_or_else(|| format!("Required binary for {converter} not found"))?;
    let mut command = Command::new(binary);
    match converter {
        "ffmpeg" => {
            command
                .args([
                    "-nostdin",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostats",
                    "-i",
                ])
                .arg(input)
                .args(["-y", "-progress", "pipe:1"]);
            if let Some(m) = metadata {
                for (key, value) in &m.extra_tags {
                    if !matches!(
                        key.as_str(),
                        "track"
                            | "author"
                            | "subject"
                            | "keywords"
                            | "description"
                            | "creator"
                            | "producer"
                    ) {
                        return Err(format!("Editing metadata field '{key}' is not supported"));
                    }
                    command.arg("-metadata").arg(format!("{key}={value}"));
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
            command.arg(input).arg(output);
        }
        "pandoc" => {
            if input
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
            {
                command.args(["-f", "markdown"]);
            }
            if output
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
            {
                command.args(["-t", "plain"]);
            }
            command.arg(input).arg("-o").arg(output);
        }
        "libreoffice" => {
            let directory = output.parent().ok_or("Missing output directory")?;
            let profile = tauri::Url::from_directory_path(directory.join("office-profile"))
                .map_err(|_| "Invalid office profile directory")?;
            command
                .arg(format!("-env:UserInstallation={profile}"))
                .args(["--headless", "--convert-to"])
                .arg(output.extension().ok_or("Missing target extension")?)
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
        "python" => {
            // Paths are arguments, never interpolated into Python code (quotes and backslashes are valid filenames).
            command.args(["-c", "import sys; from pdf2docx import Converter; cv = Converter(sys.argv[1]); cv.convert(sys.argv[2]); cv.close()"]).arg(input).arg(output);
        }
        _ => unreachable!(),
    }
    let duration = if converter == "ffmpeg" {
        media_duration(input)
    } else {
        None
    };
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Failed to start {converter}: {error}"))?;
    let stdout = child.stdout.take().ok_or("Missing process output pipe")?;
    let stderr = child.stderr.take().ok_or("Missing process error pipe")?;
    // Both pipes must be drained while the process runs, including successful conversions.
    let error_reader = std::thread::spawn(move || stderr_tail(stderr));
    let progress_reader = std::thread::spawn(move || {
        let mut last = -1;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let (Some(duration), Some(value)) = (duration, line.strip_prefix("out_time_us=")) {
                if let Ok(micros) = value.parse::<f64>() {
                    let percent = (micros / 1_000_000.0 / duration * 100.0).clamp(0.0, 99.0) as i32;
                    if percent > last {
                        last = percent;
                        on_progress(percent as f32);
                    }
                }
            }
        }
    });
    let status = child.wait();
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let _ = progress_reader.join();
    let errors = error_reader.join().unwrap_or_default();
    let status = status.map_err(|error| format!("Process failed: {error}"))?;
    if !status.success() {
        return Err(format!("{converter} failed ({status}): {errors}"));
    }
    if converter == "libreoffice" {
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
    if !output.is_file() {
        return Err(format!("{converter} finished without creating the expected output. Multi-page or multi-frame files may require a different target format."));
    }
    if output.metadata().map_err(|error| error.to_string())?.len() == 0 {
        return Err(format!("{converter} created an empty output file"));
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
    let target = task.target_format.trim().to_lowercase();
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
        execute_step(
            &current,
            &staged,
            &step.converter,
            if index + 1 == steps.len() {
                task.metadata.as_ref()
            } else {
                None
            },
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

    #[test]
    #[ignore = "Requires installed ImageMagick, FFmpeg and Pandoc; exercises real conversions"]
    fn real_conversions_preserve_inputs_clean_failures_and_report_progress() {
        let root = Workspace::new(&std::env::temp_dir()).unwrap();
        let input = root.0.join("a user's image.png");
        let magick = crate::find_binary(&["magick"], &["magick"]).expect("ImageMagick installed");
        assert!(Command::new(magick)
            .args(["-size", "16x16", "xc:red"])
            .arg(&input)
            .status()
            .unwrap()
            .success());
        let original = fs::read(&input).unwrap();
        let output = root.0.join("outputs");
        let one = convert_task(task(&input, &output, "JPG"), Arc::new(|_| {})).unwrap();
        let two = convert_task(task(&input, &output, "JPG"), Arc::new(|_| {})).unwrap();
        assert_ne!(one, two);
        assert_eq!(fs::read(&input).unwrap(), original);
        let corrupt = root.0.join("bad.png");
        fs::write(&corrupt, b"not an image").unwrap();
        assert!(convert_task(task(&corrupt, &output, "JPG"), Arc::new(|_| {})).is_err());
        assert_eq!(fs::read_dir(&output).unwrap().count(), 2);

        let text = root.0.join("notes.txt");
        fs::write(&text, "Conversion regression test").unwrap();
        let html = convert_task(task(&text, &output, "HTML"), Arc::new(|_| {})).unwrap();
        assert!(fs::read_to_string(html)
            .unwrap()
            .contains("Conversion regression test"));

        let audio = root.0.join("test.wav");
        let ffmpeg = crate::find_binary(&["ffmpeg"], &["ffmpeg"]).expect("FFmpeg installed");
        assert!(Command::new(ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1"
            ])
            .arg(&audio)
            .status()
            .unwrap()
            .success());
        let values = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = values.clone();
        let mut audio_task = task(&audio, &output, "MP3");
        audio_task.metadata = Some(
            serde_json::from_value(serde_json::json!({"title":"Regression title", "track":"2"}))
                .unwrap(),
        );
        let mp3 = convert_task(
            audio_task,
            Arc::new(move |value| captured.lock().unwrap().push(value)),
        )
        .unwrap();
        assert!(mp3.metadata().unwrap().len() > 0);
        let probe = crate::find_binary(&["ffprobe"], &["ffprobe"]).unwrap();
        let metadata = crate::metadata::read_with_ffprobe(&mp3, &probe).unwrap();
        assert_eq!(metadata.title.as_deref(), Some("Regression title"));
        assert_eq!(
            metadata.extra_tags.get("track").map(String::as_str),
            Some("2")
        );
        let values = values.lock().unwrap();
        assert_eq!(values.last(), Some(&100.0));
        assert!(values.windows(2).all(|pair| pair[0] <= pair[1]));
        assert!(!fs::read_dir(&output).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".shift-work-")));
    }
}
