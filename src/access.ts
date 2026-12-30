// SPDX-License-Identifier: AGPL-3.0-only
// Read is a client-side operation. Over OHTTP it becomes an occasional
// issuance request and then a separate randomized proof on each page.
// No reader ID or persistent proof is included in the page request.
import { ReadIssuer, ReadPass } from "../engine/pkg/sender.js";
import {
  b64,
  un64,
  token,
  exact,
  index,
  ensure,
  Failure,
  type Command,
  type RPC,
  type Read,
  type Answer,
} from "./wire.ts";

export const PERIOD = 15 * 60 * 1000;
const interval = (now: number) => Math.floor(now / PERIOD);
type Issue = { op: "issue"; key: string; pass: string };
type Page = { op: "page"; key: string; from: number; epoch: number; proof: string };
export type WireCall = Exclude<Command, Read> | Issue | Page;
type Issuance = { epoch: number; proof: string };
type Reply = Answer | Issuance;
export type Request = (msg: WireCall) => Promise<Reply>;

// A JSON value can never be this symbol. Only the verifier can request
// delivery through the network handler. Direct store reads are local.
export const VERIFIED = Symbol("verified presentation");
type Cleared = { op: "cleared"; key: string; from: number; verified: typeof VERIFIED };
export type StorageCall = Command | Issue | Cleared;
export type StorageRPC = (q: StorageCall) => Promise<Answer>;

function checkKey(key: string) {
  ensure(typeof key === "string" && key.length === 87 && key.startsWith("B"));
  return un64(key);
}
function checkProof(proof: string) {
  ensure(typeof proof === "string" && proof.length <= 2731, "AUTH");
  return un64(proof);
}
export type Issuer = {
  public_key(): Uint8Array;
  issue(key: Uint8Array, epoch: number, ticket: Uint8Array): Uint8Array | Promise<Uint8Array>;
  verify(key: Uint8Array, epoch: number, cursor: number, proof: Uint8Array): void | Promise<void>;
};
export function verifier(seed: string, dispatch: StorageRPC, now = Date.now, provider?: Issuer) {
  token(seed);
  const issuer = provider ?? new ReadIssuer(un64(seed));
  const process: Request = async (q) => {
    ensure(q && typeof q === "object");
    switch (q.op) {
      case "issue": {
        exact(q, "op key pass");
        token(q.pass);
        const key = checkKey(q.key);
        const epoch = interval(now());
        const ok = await dispatch(q);
        ensure("ok" in ok && ok.ok === true, "REVOKED");
        return { epoch, proof: b64(await issuer.issue(key, epoch, un64(q.pass))) };
      }
      case "page": {
        exact(q, "op key from epoch proof");
        index(q.from);
        ensure(q.epoch === interval(now()), "RENEW");
        try {
          await issuer.verify(checkKey(q.key), q.epoch, q.from, checkProof(q.proof));
        } catch (e) {
          if (e instanceof Failure && e.message === "UNAVAILABLE") throw e;
          throw new Failure("AUTH");
        }
        ensure(q.epoch === interval(now()), "RENEW");
        return dispatch({ op: "cleared", key: q.key, from: q.from, verified: VERIFIED });
      }
      // Never accept raw reads or the internal 'cleared' operation here.
      case "create":
      case "rotate":
      case "publish":
      case "stats":
      case "join":
      case "leave":
        return dispatch(q);
      default:
        throw new Failure("INVALID");
    }
  };
  return { issuer: b64(issuer.public_key()), process };
}

type Cached = { key: string; epoch: number; credential: ReadPass };
export function reader(issuer: string, request: Request, now = Date.now) {
  ensure(typeof issuer === "string" && issuer.length <= 512, "CONFIG");
  const pub = un64(issuer);
  ensure(pub.length === 224, "CONFIG");
  const cache = new Map<string, Cached>();
  let generation = 0;
  function forget(pass: string) {
    const value = cache.get(pass);
    if (value) {
      cache.delete(pass);
      value.credential.free();
    }
  }
  function clear() {
    generation++;
    for (const pass of cache.keys()) forget(pass);
  }
  const rpc: RPC = async (q) => {
    if (q.op !== "read") {
      if (q.op === "leave") forget(q.pass);
      const r = await request(q);
      ensure(!("proof" in r));
      return r;
    }
    const { key, pass, from } = q;
    index(from);
    token(pass);
    const start = generation;
    for (let i = 0; i < 2; i++) {
      ensure(start === generation, "LOCKED");
      let hit = cache.get(pass);
      if (!hit || hit.key !== key || hit.epoch !== interval(now())) {
        const response = await request({ op: "issue", pass, key });
        ensure(start === generation, "LOCKED");
        ensure("epoch" in response && "proof" in response);
        const { epoch, proof } = response;
        ensure(Number.isInteger(epoch) && Math.abs(epoch - interval(now())) <= 1, "CLOCK");
        let credential: ReadPass;
        try {
          credential = new ReadPass(pub, checkKey(key), epoch, un64(pass), checkProof(proof));
        } catch {
          throw new Failure("AUTH");
        }
        forget(pass);
        if (cache.size >= 128) forget(cache.keys().next().value!);
        hit = { key, epoch, credential };
        cache.set(pass, hit);
      }
      ensure(start === generation, "LOCKED");
      const proof = b64(hit.credential.present(from));
      try {
        const r = await request({ op: "page", key, epoch: hit.epoch, from, proof });
        ensure(start === generation, "LOCKED");
        ensure(!("proof" in r));
        return r;
      } catch (e) {
        if (i === 1 || !(e instanceof Failure) || e.message !== "RENEW") throw e;
        if (cache.get(pass) === hit) forget(pass);
      }
    }
    throw new Failure("CLOCK");
  };
  return Object.assign(rpc, { clear, forget });
}
