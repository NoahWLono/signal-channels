// SPDX-License-Identifier: AGPL-3.0-only
//! One-shot adapter. All ratchet operations and wire formats are libsignal's.
//! Callers persist the returned record atomically with the corresponding event.
mod access;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use libsignal_protocol::{
    DeviceId, InMemSenderKeyStore, ProtocolAddress, SenderKeyDistributionMessage, SenderKeyMessage,
    SenderKeyRecord, SenderKeyStore, create_sender_key_distribution_message, group_decrypt,
    group_encrypt, process_sender_key_distribution_message,
};
use serde_json::json;
use uuid::Uuid;
use wasm_bindgen::prelude::*;

fn invalid<T>(_: T) -> JsValue {
    JsValue::from_str("Sender Key operation failed")
}
fn addr() -> ProtocolAddress {
    // A local store with exactly one record. Never a Signal service identifier.
    ProtocolAddress::new("channel".into(), DeviceId::new(1).unwrap())
}
async fn save(store: &mut InMemSenderKeyStore, id: Uuid) -> Result<String, JsValue> {
    let record = store
        .load_sender_key(&addr(), id)
        .await
        .map_err(invalid)?
        .ok_or_else(|| invalid(()))?;
    Ok(B64.encode(record.serialize().map_err(invalid)?))
}
async fn load(record: &[u8], id: Uuid) -> Result<InMemSenderKeyStore, JsValue> {
    let r = SenderKeyRecord::deserialize(record).map_err(invalid)?;
    let mut s = InMemSenderKeyStore::new();
    s.store_sender_key(&addr(), id, &r).await.map_err(invalid)?;
    Ok(s)
}

#[wasm_bindgen]
pub async fn begin() -> Result<String, JsValue> {
    let mut s = InMemSenderKeyStore::new();
    let id = Uuid::new_v4();
    let m = create_sender_key_distribution_message(&addr(), id, &mut s, &mut rand::rng())
        .await
        .map_err(invalid)?;
    Ok(json!({"record":save(&mut s,id).await?, "id":id.to_string(),
        "distribution":B64.encode(m.serialized())})
    .to_string())
}

#[wasm_bindgen]
pub async fn receive(distribution: Vec<u8>, index: u32) -> Result<String, JsValue> {
    let m = SenderKeyDistributionMessage::try_from(distribution.as_slice()).map_err(invalid)?;
    if m.iteration().map_err(invalid)? != index {
        return Err(invalid(()));
    }
    let id = m.distribution_id().map_err(invalid)?;
    let mut s = InMemSenderKeyStore::new();
    process_sender_key_distribution_message(&addr(), &m, &mut s)
        .await
        .map_err(invalid)?;
    Ok(json!({"record":save(&mut s,id).await?, "id":id.to_string()}).to_string())
}

#[wasm_bindgen]
pub async fn seal(
    record: Vec<u8>,
    id: String,
    index: u32,
    data: Vec<u8>,
) -> Result<String, JsValue> {
    let id = Uuid::parse_str(&id).map_err(invalid)?;
    let mut s = load(&record, id).await?;
    let mut rng = rand::rng();
    let m = group_encrypt(&mut s, &addr(), id, &data, &mut rng)
        .await
        .map_err(invalid)?;
    if m.iteration() != index {
        return Err(invalid(()));
    }
    let next = create_sender_key_distribution_message(&addr(), id, &mut s, &mut rng)
        .await
        .map_err(invalid)?;
    Ok(
        json!({"record":save(&mut s,id).await?, "cipher":B64.encode(m.serialized()),
        "distribution":B64.encode(next.serialized())})
        .to_string(),
    )
}

#[wasm_bindgen]
pub async fn open_post(
    record: Vec<u8>,
    id: String,
    index: u32,
    cipher: Vec<u8>,
) -> Result<String, JsValue> {
    let id = Uuid::parse_str(&id).map_err(invalid)?;
    let m = SenderKeyMessage::try_from(cipher.as_slice()).map_err(invalid)?;
    if m.distribution_id() != id || m.iteration() != index {
        return Err(invalid(()));
    }
    let mut s = load(&record, id).await?;
    let data = group_decrypt(&cipher, &mut s, &addr())
        .await
        .map_err(invalid)?;
    Ok(json!({"record":save(&mut s,id).await?, "data":B64.encode(data)}).to_string())
}
