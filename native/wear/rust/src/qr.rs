//! The sign-in QR: `Session.verificationUrl` as the rows of 0 and 1 that
//! `QrPlate` paints (native/wear/DESIGN.md, "Wiring"): joined by `\n`, error
//! correction level L, no quiet zone (the plate draws its own margin), and
//! at most [`MAX_MODULES`] modules a side (version 5: the plate's 96 dp
//! stays three pixels a module on a 466 px dial).

use std::ffi::{c_char, CStr};

use qrcode::{Color, EcLevel, QrCode};

/// Version 5, the largest the plate paints at whole pixels.
const MAX_MODULES: usize = 37;

/// The matrix for `text`: empty when it does not fit [`MAX_MODULES`] (the
/// page then shows the code alone).
pub fn matrix(text: &str) -> String {
    let Ok(code) = QrCode::with_error_correction_level(text, EcLevel::L) else {
        return String::new();
    };
    let width = code.width();
    if width > MAX_MODULES {
        return String::new();
    }
    code.to_colors()
        .chunks(width)
        .map(|row| {
            row.iter()
                .map(|module| if *module == Color::Dark { '1' } else { '0' })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// cpp/main.cpp's `WearShell::qr`: writes [`matrix`] of the NUL-terminated
/// UTF-8 `text` into `out` (`cap` bytes, NUL-terminated) and returns its
/// length, or 0 for none (an empty text, a text too long, a buffer too small).
///
/// # Safety
/// `text` is null or a NUL-terminated string; `out` is null or `cap` writable
/// bytes.
#[no_mangle]
pub unsafe extern "C" fn yap_wear_qr(text: *const c_char, out: *mut c_char, cap: usize) -> usize {
    if text.is_null() || out.is_null() || cap == 0 {
        return 0;
    }
    // SAFETY: the caller's guarantee.
    let text = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    let rows = if text.is_empty() {
        String::new()
    } else {
        matrix(&text)
    };
    let bytes = rows.as_bytes();
    if bytes.len() + 1 > cap {
        // SAFETY: `cap` is at least 1.
        unsafe { *out = 0 };
        return 0;
    }
    // SAFETY: `bytes.len() + 1 <= cap` writable bytes.
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out.cast::<u8>(), bytes.len());
        *out.add(bytes.len()) = 0;
    }
    bytes.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_link_should_fit_and_be_square() {
        let url = "https://auth.example.invalid/device?user_code=WDJB-MJHT";
        let rows: Vec<String> = matrix(url).split('\n').map(str::to_owned).collect();
        assert!(rows.len() >= 21 && rows.len() <= MAX_MODULES, "{}", rows.len());
        assert!(rows.iter().all(|row| row.len() == rows.len()));
        assert!(rows
            .iter()
            .all(|row| row.chars().all(|module| module == '0' || module == '1')));
        // The finder pattern's corner is dark: no quiet zone around it.
        assert!(rows[0].starts_with("1111111"), "{}", rows[0]);
    }

    #[test]
    fn a_link_too_long_for_version_five_should_give_nothing() {
        assert_eq!(matrix(&format!("https://x.invalid/{}", "a".repeat(200))), "");
    }

    #[test]
    fn the_c_entry_should_write_the_rows_and_refuse_a_small_buffer() {
        let text = std::ffi::CString::new("https://x.invalid/d?c=ABCD-EFGH").unwrap();
        let want = matrix("https://x.invalid/d?c=ABCD-EFGH");
        let mut out = vec![0 as c_char; 2048];
        let len = unsafe { yap_wear_qr(text.as_ptr(), out.as_mut_ptr(), out.len()) };
        assert_eq!(len, want.len());
        let mut small = [0 as c_char; 8];
        assert_eq!(unsafe { yap_wear_qr(text.as_ptr(), small.as_mut_ptr(), small.len()) }, 0);
    }
}
