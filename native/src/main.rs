// SPDX-License-Identifier: AGPL-3.0-only
//! Optional native issuer for one gateway worker. No network socket or files.
//! Private inherited pipes carry bounded request/response pairs in FIFO order.
//! A broken pipe terminates this process, so it cannot outlive the gateway.
#[allow(dead_code)]
#[path = "../../engine/src/access.rs"]
mod access;

use access::ReadIssuer;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use serde::Deserialize;
use std::io::{self, BufRead, Read, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Init {
    seed: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Issue {
        key: String,
        epoch: u32,
        ticket: String,
    },
    Verify {
        key: String,
        epoch: u32,
        cursor: u32,
        proof: String,
    },
}

fn execute(issuer: &ReadIssuer, line: &[u8]) -> Result<String, ()> {
    let decode = |s: String| B64.decode(s).map_err(|_| ());
    match serde_json::from_slice(line).map_err(|_| ())? {
        Request::Issue { key, epoch, ticket } => {
            Ok(B64.encode(issuer.issue(&decode(key)?, epoch, &decode(ticket)?)?))
        }
        Request::Verify {
            key,
            epoch,
            cursor,
            proof,
        } => {
            issuer.verify(&decode(key)?, epoch, cursor, &decode(proof)?)?;
            Ok("valid".into())
        }
    }
}

const LIMIT: u64 = 4096;
fn line(input: &mut impl BufRead, buf: &mut Vec<u8>) -> io::Result<bool> {
    buf.clear();
    let n = input.take(LIMIT).read_until(b'\n', buf)?;
    if n == 0 {
        return Ok(false);
    }
    if buf.last() != Some(&b'\n') {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(true)
}

fn run() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut request = Vec::with_capacity(LIMIT as usize);
    if !line(&mut input, &mut request)? {
        return Ok(());
    }
    let issuer = {
        let first: Init =
            serde_json::from_slice(&request).map_err(|_| io::ErrorKind::InvalidInput)?;
        let raw = B64
            .decode(first.seed)
            .map_err(|_| io::ErrorKind::InvalidInput)?;
        ReadIssuer::new(&raw).map_err(|_| io::ErrorKind::InvalidInput)?
    };
    request.fill(0);
    let public = issuer
        .public_key()
        .map_err(|_| io::ErrorKind::InvalidInput)?;
    writeln!(output, "{}", B64.encode(public))?;
    output.flush()?;
    while line(&mut input, &mut request)? {
        let response = execute(&issuer, &request).unwrap_or_else(|_| "invalid".into());
        request.fill(0);
        writeln!(output, "{response}")?;
        output.flush()?;
    }
    Ok(())
}

fn main() -> std::process::ExitCode {
    // Never print a request, key, ticket or protocol error.
    std::panic::set_hook(Box::new(|_| {}));
    if run().is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}
