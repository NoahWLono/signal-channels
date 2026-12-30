// SPDX-License-Identifier: AGPL-3.0-only
//! Short-lived read credentials, using Signal's zkcredential API.
//! See libsignal/rust/zkgroup/src/crypto/zkcredential_examples.rs,
//! test_mac_generic_without_verifying_encryption_key. Every presentation
//! uses a new encryption key and new proof randomness. No decryption key
//! is disclosed. The issuer and verifier share a single pinned key pair.
use bincode::Options;
use curve25519_dalek::RistrettoPoint;
use poksho::{ShoApi, ShoSha256};
use serde::{Serialize, de::DeserializeOwned};
use std::sync::OnceLock;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;
use zkcredential::{
    attributes::{Ciphertext, Domain, KeyPair, derive_default_generator_points},
    credentials::{Credential, CredentialKeyPair, CredentialPublicKey, StandardMode},
    issuance::{IssuanceProof, IssuanceProofBuilder},
    presentation::{PresentationProof, PresentationProofBuilder, PresentationProofVerifier},
    sho::ShoExt,
};

const LABEL: &[u8] = b"PrivateChannels_1_ReadCredential";
struct Reader;
impl Domain for Reader {
    type Attribute = [RistrettoPoint; 2];
    const ID: &'static str = "PrivateChannels_1_Reader";
    fn G_a() -> [RistrettoPoint; 2] {
        static POINTS: OnceLock<[RistrettoPoint; 2]> = OnceLock::new();
        *derive_default_generator_points::<Self>(&POINTS)
    }
}

#[cfg(target_arch = "wasm32")]
type Error = JsValue;
#[cfg(not(target_arch = "wasm32"))]
type Error = ();

type Result<T> = std::result::Result<T, Error>;
#[cfg(not(target_arch = "wasm32"))]
fn invalid<T>(_: T) -> Error {}
#[cfg(target_arch = "wasm32")]
fn invalid<T>(_: T) -> Error {
    JsValue::from_str("Invalid read credential")
}
fn entropy() -> Result<[u8; 32]> {
    let mut out = [0u8; 32];
    getrandom::fill(&mut out).map_err(invalid)?;
    Ok(out)
}
fn encode<T: Serialize>(obj: &T) -> Result<Vec<u8>> {
    bincode::DefaultOptions::new()
        .with_fixint_encoding()
        .with_limit(2048)
        .serialize(obj)
        .map_err(invalid)
}
fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    bincode::DefaultOptions::new()
        .with_fixint_encoding()
        .with_limit(2048)
        .reject_trailing_bytes()
        .deserialize(bytes)
        .map_err(invalid)
}
fn attribute(ticket: &[u8]) -> Result<[RistrettoPoint; 2]> {
    if ticket.len() != 32 {
        return Err(invalid(()));
    }
    let mut h = ShoSha256::new(b"PrivateChannels_1_TicketAttribute");
    h.absorb_and_ratchet(ticket);
    Ok([h.get_point(), h.get_point()])
}
fn issuance(
    channel: &[u8; 65],
    epoch: u32,
    reader: &[RistrettoPoint; 2],
) -> IssuanceProofBuilder<'static> {
    IssuanceProofBuilder::new(LABEL)
        .add_public_attribute(channel)
        .add_public_attribute(&epoch)
        .add_attribute(reader)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct ReadIssuer {
    key: CredentialKeyPair<StandardMode>,
}
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl ReadIssuer {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(seed: &[u8]) -> Result<Self> {
        Ok(Self {
            key: CredentialKeyPair::generate(seed.try_into().map_err(invalid)?),
        })
    }
    pub fn public_key(&self) -> Result<Vec<u8>> {
        encode(self.key.public_key())
    }
    pub fn issue(&self, channel: &[u8], epoch: u32, ticket: &[u8]) -> Result<Vec<u8>> {
        let request = issuance(
            channel.try_into().map_err(invalid)?,
            epoch,
            &attribute(ticket)?,
        );
        encode(&request.issue(&self.key, entropy()?))
    }
    pub fn verify(&self, channel: &[u8], epoch: u32, cursor: u32, proof: &[u8]) -> Result<()> {
        let key: &[u8; 65] = channel.try_into().map_err(invalid)?;
        let (encrypted, presentation): (Ciphertext<Reader>, PresentationProof) = decode(proof)?;
        PresentationProofVerifier::with_authenticated_message(LABEL, &cursor.to_be_bytes())
            .add_public_attribute(key)
            .add_public_attribute(&epoch)
            .add_attribute_without_verified_key(&encrypted, Reader::ID)
            .verify(&self.key, &presentation)
            .map_err(invalid)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct ReadPass {
    public: CredentialPublicKey,
    credential: Credential,
    reader: [RistrettoPoint; 2],
}
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl ReadPass {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(
        issuer: &[u8],
        channel: &[u8],
        epoch: u32,
        ticket: &[u8],
        proof: &[u8],
    ) -> Result<Self> {
        let public: CredentialPublicKey = decode(issuer)?;
        let reader = attribute(ticket)?;
        let credential = issuance(channel.try_into().map_err(invalid)?, epoch, &reader)
            .verify(&public, decode::<IssuanceProof>(proof)?)
            .map_err(invalid)?;
        Ok(Self {
            public,
            reader,
            credential,
        })
    }
    pub fn present(&self, cursor: u32) -> Result<Vec<u8>> {
        let mut sho = ShoSha256::new(b"PrivateChannels_1_PresentationKey");
        sho.absorb_and_ratchet(&entropy()?);
        let ephemeral = KeyPair::<Reader>::derive_from(&mut sho);
        let presentation =
            PresentationProofBuilder::with_authenticated_message(LABEL, &cursor.to_be_bytes())
                .add_attribute_without_verified_key(&self.reader, &ephemeral)
                .present::<StandardMode>(&self.public, &self.credential, entropy()?);
        encode(&(ephemeral.encrypt(&self.reader), presentation))
    }
}
