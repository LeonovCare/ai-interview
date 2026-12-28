//! Platform-native OCR: Apple Vision (macOS) / Windows.Media.Ocr (Windows).
//! Input: base64-encoded image (PNG/JPEG). Output: recognized text.

use base64::Engine;
#[cfg(target_os = "windows")]
use std::{fs, path::PathBuf, process::Command};
#[cfg(target_os = "windows")]
use uuid::Uuid;

#[cfg(target_os = "windows")]
struct TempFileCleanup {
    path: PathBuf,
}

#[cfg(target_os = "windows")]
impl TempFileCleanup {
    fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

#[cfg(target_os = "windows")]
impl Drop for TempFileCleanup {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Runs OCR on a base64-encoded image. Returns recognized text or error.
/// language_hint: e.g. "en-US", "ru" — used when the platform supports it.
pub fn ocr_image_base64(
    image_base64: String,
    language_hint: Option<String>,
) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    return ocr_macos(image_base64, language_hint);

    #[cfg(target_os = "windows")]
    return ocr_windows(image_base64, language_hint);

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (image_base64, language_hint);
        Err("OCR is not implemented on this platform.".to_string())
    }
}

#[cfg(target_os = "macos")]
fn ocr_macos(image_base64: String, language_hint: Option<String>) -> Result<String, String> {
    use std::ffi::{c_char, CStr, CString};

    extern "C" {
        fn interview_recognize_text(
            bytes: *const u8,
            length: usize,
            language: *const c_char,
        ) -> *mut c_char;
        fn interview_release_text(text: *mut c_char);
    }

    let image = decode_image_payload(&image_base64)?;
    let language = CString::new(normalize_language_hint(language_hint.as_deref()))
        .map_err(|_| "Invalid OCR language".to_string())?;
    // SAFETY: both arguments live for the entire synchronous call. Vision copies
    // the bytes and returns either a null pointer or an owned C string.
    let result =
        unsafe { interview_recognize_text(image.as_ptr(), image.len(), language.as_ptr()) };
    if result.is_null() {
        return Err("macOS Vision OCR failed.".into());
    }
    // SAFETY: copy the NUL-terminated result before calling its matching deallocator.
    let text = unsafe {
        let text = CStr::from_ptr(result).to_string_lossy().trim().to_owned();
        interview_release_text(result);
        text
    };
    if text.is_empty() {
        Err("macOS Vision OCR returned empty text.".into())
    } else {
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn ocr_windows(image_base64: String, language_hint: Option<String>) -> Result<String, String> {
    let image_path = write_temp_image(&image_base64)?;
    let _image_cleanup = TempFileCleanup::new(image_path.clone());
    let script_path = write_temp_windows_ocr_script()?;
    let _script_cleanup = TempFileCleanup::new(script_path.clone());
    let language = normalize_language_hint(language_hint.as_deref());

    use std::os::windows::process::CommandExt;
    // Without this the GUI app flashes a PowerShell console window on every OCR call.
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let output = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .arg("-NoProfile")
        .arg("-NonInteractive")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-File")
        .arg(&script_path)
        .arg(&image_path)
        .arg(&language)
        .output()
        .map_err(|e| format!("Failed to launch PowerShell OCR: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Windows OCR failed: {}", stderr.trim()));
    }

    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        Err("Windows OCR returned empty text.".to_string())
    } else {
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn write_temp_image(image_base64: &str) -> Result<PathBuf, String> {
    let bytes = decode_image_payload(image_base64)?;
    let ext = detect_image_extension(&bytes);
    let path = std::env::temp_dir().join(format!("ai-interview-ocr-{}.{}", Uuid::new_v4(), ext));
    fs::write(&path, bytes).map_err(|e| format!("Failed to write temporary OCR image: {}", e))?;
    Ok(path)
}

fn decode_image_payload(image_base64: &str) -> Result<Vec<u8>, String> {
    let cleaned = image_base64
        .trim()
        .split(',')
        .next_back()
        .ok_or_else(|| "Invalid base64 image payload".to_string())?;

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .map_err(|e| format!("Invalid base64 image payload: {}", e))?;
    if bytes.is_empty() {
        return Err("Empty image payload.".to_string());
    }
    Ok(bytes)
}

#[cfg(target_os = "windows")]
fn detect_image_extension(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "jpg"
    } else {
        "png"
    }
}

fn normalize_language_hint(language_hint: Option<&str>) -> String {
    match language_hint.map(str::trim).filter(|s| !s.is_empty()) {
        Some("auto") | None => "auto".to_string(),
        Some("en") => "en-US".to_string(),
        Some("ru") => "ru-RU".to_string(),
        Some(value) => value.to_string(),
    }
}
#[cfg(target_os = "windows")]
fn write_temp_windows_ocr_script() -> Result<PathBuf, String> {
    let script = r#"
param(
  [Parameter(Mandatory=$true)][string]$ImagePath,
  [Parameter(Mandatory=$false)][string]$LanguageHint = "auto"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

# Windows PowerShell projects IAsyncOperation<T> as a COM object. Convert each
# operation to a typed .NET Task before waiting for its result.
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq "AsTask" -and $_.IsGenericMethodDefinition -and
  $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-InterviewOcrOperation($Operation, [Type]$ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  return $task.GetAwaiter().GetResult()
}

$file = Wait-InterviewOcrOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream = Wait-InterviewOcrOperation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$bitmap = $null
try {
  $decoder = Wait-InterviewOcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Wait-InterviewOcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = $null
  if ($LanguageHint -and $LanguageHint -ne "auto") {
    $lang = [Windows.Globalization.Language]::new($LanguageHint)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    }
  }
  if ($null -eq $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if ($null -eq $engine) {
    throw "Failed to create OCR engine."
  }
  $result = Wait-InterviewOcrOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  [Console]::Write($result.Text)
} finally {
  if ($null -ne $bitmap) { $bitmap.Dispose() }
  $stream.Dispose()
}
"#;

    let path = std::env::temp_dir().join(format!("ai-interview-ocr-{}.ps1", Uuid::new_v4()));
    fs::write(&path, script).map_err(|e| format!("Failed to write temporary OCR script: {}", e))?;
    Ok(path)
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    use super::*;

    #[test]
    fn rejects_an_empty_payload() {
        assert!(ocr_image_base64(String::new(), None).is_err());
    }

    #[test]
    fn recognizes_a_synthetic_query() {
        // Exercise the real OS engine and subprocess/FFI boundary with a text-only fixture.
        let image = include_bytes!("../tests/fixtures/ocr-query.png");
        let encoded = base64::engine::general_purpose::STANDARD.encode(image);
        let text = ocr_image_base64(encoded, Some("en-US".to_string())).unwrap();
        assert_eq!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase(),
            "how to read a query plan"
        );
    }
}
