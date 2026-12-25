//! Glint's chart analysis. It's compiled once, to WebAssembly, which both the
//! website and the server run, so an answer is the same wherever it's asked.
//!
//! Glint writes a request as JSON into memory from `reserve`, calls `analyze` or
//! `metric`, and reads the answer there: its length in 4 bytes, then its JSON.
//! Each request gets a fresh copy of the module, so nothing is ever freed.

use serde::{Serialize, de::DeserializeOwned};

pub mod analysis;
pub mod dates;
pub mod made_up;
pub mod metric;
pub mod request;
pub mod stats;
pub mod timeline;

fn reply<Q: DeserializeOwned, A: Serialize>(request: &[u8], ask: impl Fn(&Q) -> A) -> Vec<u8> {
    let result = serde_json::from_slice(request).and_then(|request| serde_json::to_vec(&ask(&request)));
    result.unwrap_or_else(|error| serde_json::json!({ "error": error.to_string() }).to_string().into_bytes())
}

pub fn answer(request: &[u8]) -> Vec<u8> {
    reply(request, analysis::analyze)
}

/// Leaves an answer in memory, after its length.
fn hand_over(answer: &[u8]) -> *const u8 {
    let mut out = (answer.len() as u32).to_le_bytes().to_vec();
    out.extend(answer);
    Box::leak(out.into_boxed_slice()).as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    Box::leak(vec![0u8; length].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `request` must come from `reserve`, with the same length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn analyze(request: *const u8, length: usize) -> *const u8 {
    hand_over(&answer(unsafe { std::slice::from_raw_parts(request, length) }))
}

/// # Safety
/// `request` must come from `reserve`, with the same length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn metric(request: *const u8, length: usize) -> *const u8 {
    hand_over(&reply(unsafe { std::slice::from_raw_parts(request, length) }, metric::facts))
}
