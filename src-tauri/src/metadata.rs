// METADATA MODULE
//
// Handles reading, writing, and stripping metadata (Exif, ID3, QuickTime, PDF/Doc info)
// using ExifTool, FFprobe, or FFmpeg commands.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct FileMetadata {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub comment: Option<String>,

    // Stores extended fields (albumArtist, composer, lyrics, copyright, encoder,
    // author, subject, keywords, description, creator, producer, fileSize, etc.)
    #[serde(flatten)]
    pub extra_tags: HashMap<String, String>,
}

impl FileMetadata {
    pub fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.artist.is_none()
            && self.album.is_none()
            && self.genre.is_none()
            && self.year.is_none()
            && self.comment.is_none()
            && self.extra_tags.is_empty()
    }
}

pub fn is_likely_media(file_path: &Path) -> bool {
    if let Some(ext) = file_path.extension().and_then(|e| e.to_str()) {
        matches!(
            ext.to_lowercase().as_str(),
            "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "mp4" | "mkv" | "avi" | "mov" | "webm"
        )
    } else {
        false
    }
}

pub fn is_read_only_key(key: &str) -> bool {
    matches!(
        key,
        "fileName"
            | "fileType"
            | "fileExt"
            | "mimeType"
            | "fileSize"
            | "fileModified"
            | "pageCount"
            | "SourceFile"
    ) || key.starts_with("File:")
        || key.starts_with("System:")
        || key.starts_with("Composite:")
        || key.starts_with("ExifTool:")
}

pub fn map_key_to_exiftool_tag(key: &str) -> Option<&'static str> {
    match key {
        "track" => Some("Track"),
        "albumArtist" | "album_artist" => Some("AlbumArtist"),
        "composer" => Some("Composer"),
        "lyrics" => Some("Lyrics"),
        "copyright" => Some("Copyright"),
        "encoder" => Some("Encoder"),
        "author" => Some("Author"),
        "subject" => Some("Subject"),
        "keywords" => Some("Keywords"),
        "description" => Some("Description"),
        "creator" => Some("Creator"),
        "producer" => Some("Producer"),
        "created" => Some("CreateDate"),
        "modified" => Some("ModifyDate"),
        _ => None,
    }
}

pub fn map_key_to_ffmpeg_tag(key: &str) -> Option<&'static str> {
    match key {
        "track" => Some("track"),
        "albumArtist" | "album_artist" => Some("album_artist"),
        "composer" => Some("composer"),
        "lyrics" => Some("lyrics"),
        "copyright" => Some("copyright"),
        "encoder" => Some("encoder"),
        "author" => Some("author"),
        "subject" => Some("subject"),
        "keywords" => Some("keywords"),
        "description" => Some("description"),
        "creator" => Some("creator"),
        "producer" => Some("producer"),
        "created" => Some("creation_time"),
        _ => None,
    }
}

fn json_val_to_string(v: &serde_json::Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        Some(s.to_string())
    } else if v.is_number() || v.is_boolean() {
        Some(v.to_string())
    } else if let Some(arr) = v.as_array() {
        let joined: Vec<String> = arr.iter().filter_map(json_val_to_string).collect();
        (!joined.is_empty()).then(|| joined.join("; "))
    } else {
        None
    }
}

fn find_tag(raw: &serde_json::Map<String, serde_json::Value>, suffixes: &[&str]) -> Option<String> {
    for wanted in suffixes {
        if let Some(val) = raw.get(*wanted).and_then(json_val_to_string) {
            return Some(val);
        }
        let colon_suffix = format!(":{wanted}");
        for (k, v) in raw {
            if k.eq_ignore_ascii_case(wanted)
                || k.to_ascii_lowercase().ends_with(&colon_suffix.to_ascii_lowercase())
            {
                if let Some(s) = json_val_to_string(v) {
                    return Some(s);
                }
            }
        }
    }
    None
}

pub fn read_with_exiftool(file_path: &Path, exiftool_path: &Path) -> Result<FileMetadata, String> {
    let output = std::process::Command::new(exiftool_path)
        .args(["-json", "-G1"])
        .arg(file_path)
        .output()
        .map_err(|e| format!("Failed to run ExifTool: {}", e))?;

    if !output.status.success() {
        return Err(format!(
            "ExifTool failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse ExifTool JSON: {}", e))?;

    let raw_obj = parsed
        .as_array()
        .and_then(|a| a.first())
        .unwrap_or(&parsed)
        .as_object()
        .ok_or("Unexpected ExifTool JSON structure")?;

    let mut metadata = FileMetadata::default();

    metadata.title = find_tag(raw_obj, &["Title"]);
    metadata.artist = find_tag(raw_obj, &["Artist"]);
    metadata.album = find_tag(raw_obj, &["Album"]);
    metadata.genre = find_tag(raw_obj, &["Genre"]);
    metadata.year = find_tag(raw_obj, &["Year", "Date", "CreateDate"]);
    metadata.comment = find_tag(raw_obj, &["Comment"]);

    // Standard UI fields
    for (ui_key, tag_candidates) in [
        ("track", &["Track", "TrackNumber"][..]),
        ("albumArtist", &["AlbumArtist", "Band"][..]),
        ("composer", &["Composer"][..]),
        ("lyrics", &["Lyrics", "UnsynchronizedLyrics"][..]),
        ("copyright", &["Copyright", "Rights"][..]),
        ("encoder", &["Encoder", "EncodedBy", "Software"][..]),
        ("author", &["Author", "Creator"][..]),
        ("subject", &["Subject"][..]),
        ("keywords", &["Keywords", "Subject"][..]),
        ("description", &["Description", "ImageDescription"][..]),
        ("creator", &["Creator", "CreatorTool"][..]),
        ("producer", &["Producer"][..]),
        ("created", &["CreateDate", "CreationDate"][..]),
        ("modified", &["ModifyDate"][..]),
        ("pageCount", &["PageCount", "Pages"][..]),
        ("fileName", &["FileName"][..]),
        ("fileType", &["FileType"][..]),
        ("fileExt", &["FileTypeExtension"][..]),
        ("mimeType", &["MIMEType"][..]),
        ("fileSize", &["FileSize"][..]),
        ("fileModified", &["FileModifyDate"][..]),
    ] {
        if let Some(val) = find_tag(raw_obj, tag_candidates) {
            metadata.extra_tags.insert(ui_key.to_string(), val);
        }
    }

    // Also include grouped raw tags (`EXIF:Make`, `File:ImageWidth`, etc.) for the "All Metadata" inspector table
    for (k, v) in raw_obj {
        if k == "SourceFile" || k.starts_with("ExifTool:") {
            continue;
        }
        if k.contains(':') {
            if let Some(val) = json_val_to_string(v) {
                metadata.extra_tags.insert(k.clone(), val);
            }
        }
    }

    Ok(metadata)
}

pub fn read_with_ffprobe(file_path: &Path, ffprobe_path: &Path) -> Result<FileMetadata, String> {
    let output = std::process::Command::new(ffprobe_path)
        .args(["-v", "error", "-show_entries", "format_tags", "-of", "json"])
        .arg(file_path)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())?;
    let tags = parsed
        .get("format")
        .and_then(|value| value.get("tags"))
        .and_then(|value| value.as_object());
    let mut normalized = serde_json::Map::new();
    if let Some(tags) = tags {
        for (key, value) in tags {
            let key = if key.eq_ignore_ascii_case("date") {
                "year".into()
            } else if key.eq_ignore_ascii_case("album_artist") {
                "albumArtist".into()
            } else {
                key.to_lowercase()
            };
            if value.is_string() {
                normalized.insert(key, value.clone());
            }
        }
    }
    serde_json::from_value(serde_json::Value::Object(normalized)).map_err(|error| error.to_string())
}

pub fn write_with_exiftool(
    file_path: &Path,
    metadata: &FileMetadata,
    exiftool_path: &Path,
) -> Result<(), String> {
    let mut cmd = std::process::Command::new(exiftool_path);

    if metadata
        .extra_tags
        .get("__strip_all")
        .is_some_and(|v| v == "true")
    {
        cmd.arg("-all=");
    }

    for (key, value) in &metadata.extra_tags {
        if key == "__strip_all" || is_read_only_key(key) {
            continue;
        }
        if let Some(tag) = map_key_to_exiftool_tag(key) {
            cmd.arg(format!("-{tag}={value}"));
        } else if key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == ':' || c == '-' || c == '_')
        {
            cmd.arg(format!("-{key}={value}"));
        } else {
            return Err(format!("Editing metadata field '{key}' is not supported"));
        }
    }

    if let Some(ref t) = metadata.title {
        cmd.arg(format!("-Title={}", t));
    }
    if let Some(ref a) = metadata.artist {
        cmd.arg(format!("-Artist={}", a));
    }
    if let Some(ref alb) = metadata.album {
        cmd.arg(format!("-Album={}", alb));
    }
    if let Some(ref g) = metadata.genre {
        cmd.arg(format!("-Genre={}", g));
    }
    if let Some(ref y) = metadata.year {
        cmd.arg(format!("-Year={}", y));
    }
    if let Some(ref c) = metadata.comment {
        cmd.arg(format!("-Comment={}", c));
    }

    cmd.arg("-overwrite_original");
    cmd.arg(file_path);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to spawn ExifTool: {}", e))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "ExifTool exited with error: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

pub fn write_with_ffmpeg(
    file_path: &Path,
    metadata: &FileMetadata,
    ffmpeg_path: &Path,
) -> Result<(), String> {
    let temp_file = file_path.with_extension("temp_meta.tmp");
    let mut cmd = std::process::Command::new(ffmpeg_path);
    cmd.arg("-i").arg(file_path);

    if metadata
        .extra_tags
        .get("__strip_all")
        .is_some_and(|v| v == "true")
    {
        cmd.args(["-map_metadata", "-1"]);
    }

    if let Some(ref t) = metadata.title {
        cmd.arg("-metadata").arg(format!("title={}", t));
    }
    if let Some(ref a) = metadata.artist {
        cmd.arg("-metadata").arg(format!("artist={}", a));
    }
    if let Some(ref alb) = metadata.album {
        cmd.arg("-metadata").arg(format!("album={}", alb));
    }
    if let Some(ref g) = metadata.genre {
        cmd.arg("-metadata").arg(format!("genre={}", g));
    }
    if let Some(ref y) = metadata.year {
        cmd.arg("-metadata").arg(format!("date={}", y));
    }
    if let Some(ref c) = metadata.comment {
        cmd.arg("-metadata").arg(format!("comment={}", c));
    }
    for (key, value) in &metadata.extra_tags {
        if let Some(ff_key) = map_key_to_ffmpeg_tag(key) {
            cmd.arg("-metadata").arg(format!("{ff_key}={value}"));
        }
    }

    cmd.arg("-codec").arg("copy").arg("-y").arg(&temp_file);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to spawn FFmpeg: {}", e))?;
    if output.status.success() {
        std::fs::rename(&temp_file, file_path)
            .map_err(|e| format!("Failed to replace file: {}", e))?;
        Ok(())
    } else {
        let _ = std::fs::remove_file(&temp_file);
        Err("FFmpeg metadata write failed".to_string())
    }
}
