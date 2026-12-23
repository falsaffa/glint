//! Glint's chart analysis. It's compiled once, to WebAssembly, which both the
//! website and the server run, so an answer is the same wherever it's asked.
//!
//! Glint writes a request as JSON into memory from `reserve`, calls `analyze`,
//! and reads the answer there: its length in 4 bytes, then its JSON. Each
//! request gets a fresh copy of the module, so nothing is ever freed.

pub mod analysis;
pub mod dates;
pub mod made_up;
pub mod request;
pub mod stats;
pub mod timeline;

pub fn answer(request: &[u8]) -> Vec<u8> {
    let result = serde_json::from_slice::<request::Request>(request)
        .and_then(|request| serde_json::to_vec(&analysis::analyze(&request)));
    result.unwrap_or_else(|error| serde_json::json!({ "error": error.to_string() }).to_string().into_bytes())
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    Box::leak(vec![0u8; length].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `request` must come from `reserve`, with the same length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn analyze(request: *const u8, length: usize) -> *const u8 {
    let answer = answer(unsafe { std::slice::from_raw_parts(request, length) });
    let mut out = (answer.len() as u32).to_le_bytes().to_vec();
    out.extend(answer);
    Box::leak(out.into_boxed_slice()).as_ptr()
}
